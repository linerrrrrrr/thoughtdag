// Select printed Chinese glyphs by independent page coordinates, never by the text layer.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const quote = '邮电业务总量';
const line = '【邮电业务总量】统计本年度各地的邮件数量和各类服务项目及工程项目完成情况';
const width = 612, height = 180, left = 84, cell = 10.5;
const edge = i => left + i * cell;

async function makeFixture(context) {
  // Print real embedded glyphs, then cover a shortened text copy with the
  // original ink. This recreates the bearings lost by a hidden recognition line.
  const sample = await context.newPage();
  await sample.setViewportSize({ width: 816, height: 240 });
  await sample.setContent(`<html lang="zh-CN"><style>
    @page { size: 612pt 180pt; margin: 0 }
    body { margin: 0; font: 14px/24px SimSun, "Noto Serif CJK SC", serif }
    p { position: absolute; left: 112px; top: 108px; margin: 0; }
  </style><p>${line}</p></html>`);
  const pdf = await PDFDocument.load(await sample.pdf({ preferCSSPageSize: true }));
  const image = await pdf.embedPng(await sample.screenshot());
  await sample.close();
  pdf.setLanguage('zh-CN');
  const [hidden] = await pdf.copyPages(pdf, [0]);
  pdf.addPage(hidden);
  const scale = 1 - .44 / line.length;
  hidden.scaleContent(scale, .86);
  hidden.translateContent(left * (1 - scale) + .44 * cell, height / 2 * .14);
  hidden.resetPosition();
  hidden.drawImage(image, { x: 0, y: 0, width, height });
  const bytes = await pdf.save();
  const legacy = { id: 'legacy', page: 2, text: quote, kind: 'highlight', color: '#f4cc48',
    rects: [[(edge(1) + .43 * cell) / width, .475, quote.length * cell * scale / width, .05]] };
  const between = (line.indexOf('项目') + line.lastIndexOf('项目')) / 2;
  const ambiguous = { ...legacy, page: 1, id: 'ambiguous', text: '项目',
    rects: [[edge(between) / width, .475, 2 * cell / width, .05]] };
  const missing = { ...legacy, page: 1, id: 'missing', text: '原文已被修改' };
  const attachment = { id: 'cjk', type: 'application/pdf', name: 'Chinese.pdf', content: Buffer.from(bytes).toString('base64'),
    size: bytes.length, numPages: 2, pdfAnnotations: [legacy, ambiguous, missing] };
  return { id: 'pdf-cjk', type: 'thought', position: { x: 100, y: 100 }, width: 890, height: 940,
    data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [],
      detailLevel: 'full', attachments: [attachment] } };
}

async function verify(deviceScaleFactor) {
  const { context, close } = await documentBrowser(appUrl, { executablePath, deviceScaleFactor,
    viewport: { width: 1600, height: 1150 }, locale: 'zh-CN', reducedMotion: 'reduce' });
  try {
    const node = await makeFixture(context);
    await context.routeWebSocket('**', socket => socket.close());
    await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
    await context.addInitScript(() => {
      localStorage.setItem('thoughtdag.seeded', 'yes');
      localStorage.setItem('thoughtdag.tutorialDone', '1');
      localStorage.setItem('thoughtdag.lang', 'zh');
    });
    const page = await newIsolatedCanvasPage(context);
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated());
    await page.evaluate(node => {
      window.__store.setState({ nodes: [node], edges: [], selectedNodeId: null, selectedNodeIds: [] });
      const ui = window.__ui.getState();
      ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setReaderMode('full');
    }, node);
    const card = page.locator('.react-flow__node[data-id="pdf-cjk"]');
    const reader = page.locator('[data-reader-body] [data-pdf-document]');
    const sheet = (root, n) => root.locator(`[data-pdf-page][data-page="${n}"]`);
    const marks = () => page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].pdfAnnotations);
    const changeZoom = factor => page.evaluate(async factor => {
      const { browserZoom } = await import('/src/lib/ui-scale.ts');
      document.documentElement.style.setProperty('--app-zoom', String(factor));
      browserZoom.setState(factor);
      window.dispatchEvent(new Event('resize'));
    }, factor);
    const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    async function drag(root, n, start, end) {
      const target = sheet(root, n);
      const inset = Math.sign(end - start) * .16;
      // Zoom can leave a stale text layer mounted until the new bitmap arrives.
      // Wait for a hit at the printed coordinate without deriving it from the text layer.
      await page.waitForFunction(({ sheet, at }) => {
        const layer = sheet.querySelector('.tdag-textlayer');
        if (!layer || layer.style.width !== sheet.style.width) return false;
        const box = sheet.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width * at, box.top + box.height / 2);
        return sheet.contains(hit) && hit?.matches('.tdag-textlayer span[data-pdf-advance]');
      }, { sheet: await target.elementHandle(), at: edge(start + inset) / width });
      const box = await target.boundingBox();
      const x = i => box.x + edge(i) * box.width / width;
      const y = box.y + box.height / 2;
      await page.mouse.move(x(start + inset), y);
      await page.mouse.down();
      await page.mouse.move(x(end - inset), y, { steps: 10 });
      const selected = await page.evaluate(() => window.getSelection().toString());
      await page.mouse.up();
      assert.equal(selected, line.slice(Math.min(start, end), Math.max(start, end)), 'Printed glyphs on page ' + n);
      assert.equal(await root.locator('[data-pdf-comment-editor]').count(), 0, 'Dragging across a highlight cannot open it');
    }
    const checkBox = async root => {
      const target = sheet(root, 2);
      await target.locator('.tdag-textlayer span').first().waitFor();
      // React reconciles legacy marks after the text layer is attached.
      await settle();
      const box = await target.boundingBox();
      const rect = await target.locator('[data-pdf-annotation="legacy"]').boundingBox();
      const start = (rect.x - box.x) / box.width * width, end = start + rect.width / box.width * width;
      assert.ok(Math.abs(start - edge(1)) < cell * .15 && Math.abs(end - edge(7)) < cell * .15,
        'Repaired quote should follow the printed cells: ' + JSON.stringify({ start, end }));
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    };
    await sheet(card, 2).locator('.tdag-textlayer span').first().waitFor();
    await waitForInitialCamera(page);
    for (const [size, zoom] of [[890, 1], [800, .65]]) {
      const previous = await sheet(card, 2).locator('.tdag-textlayer span').first().elementHandle();
      await page.evaluate(({ size, zoom }) => {
        window.__store.setState(state => ({ nodes: state.nodes.map(n => ({ ...n, width: size })) }));
        window.__rf.setViewport({ x: 100, y: 35, zoom }, { duration: 0 });
      }, { size, zoom });
      if (size !== node.width) await page.waitForFunction(el => !el.isConnected, previous);
      await settle();
      await checkBox(card);
      for (const [n, start, end] of [[1, 1, 7], [1, 19, 12], [1, line.length - 6, line.length],
        [2, 1, 7], [2, 6, 2], [2, 4, 13]]) {
        await drag(card, n, start, end);
        await page.evaluate(() => window.getSelection().removeAllRanges());
      }
    }
    assert.deepEqual(await marks(), node.data.attachments[0].pdfAnnotations, 'Reading cannot write corrections');
    const at = await checkBox(card);
    await page.mouse.click(at.x, at.y);
    assert.equal(await page.locator('[data-pdf-comment-editor]').count(), 0);
    await card.locator('[data-pdf-mode="comment"]').click();
    await page.mouse.click(at.x, at.y);
    const editor = page.locator('[data-pdf-comment-editor="legacy"]');
    await editor.waitFor();
    assert.equal(await editor.locator('blockquote').count(), 0);
    assert.equal(await card.locator('[data-pdf-annotation="legacy"]').first().getAttribute('aria-label'), quote);
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__ui.getState().setReaderNodeId('pdf-cjk', { attachmentId: 'cjk' }));
    await checkBox(reader);
    for (const factor of [.8, 1.25, 1]) {
      await changeZoom(factor);
      await settle();
      await drag(reader, 1, line.length - 8, line.length - 2);
      await page.locator('[data-reader-clip-markdown]').waitFor();
      await page.keyboard.press('Escape');
    }
    await drag(reader, 2, 7, 1);
    await page.locator('[data-reader-clip-markdown]').waitFor();
    await reader.locator('[data-pdf-mode="highlight"]').click();
    const created = (await marks()).at(-1);
    assert.equal(created.text, quote);
    assert.equal(created.page, 2);
    assert.ok(Math.abs(created.rects[0][0] * width - edge(1)) < .15 * cell);
    await page.locator('[data-reader-heading] [data-pdf-save]').click();
    await page.waitForFunction(() => window.__store.getState().nodes[0].data.attachments[0].pdfSavedAnnotations?.length === 4);
    const [saved, ambiguous, missing] = await marks();
    assert.deepEqual([ambiguous, missing], node.data.attachments[0].pdfAnnotations.slice(1), 'Uncertain quotes keep their original geometry');
    assert.ok(Math.abs(saved.rects[0][0] * width - edge(1)) < .15 * cell);
    assert.equal(saved.id, 'legacy');
    assert.equal(saved.text, quote);
    const content = await page.evaluate(async () => {
      const { loadNodePdfFile } = await import('/src/lib/attachment-vault.ts');
      return loadNodePdfFile(window.__store.getState().nodes[0].data.attachments[0]);
    });
    const reopened = await PDFDocument.load(Buffer.from(content, 'base64'));
    const written = reopened.getPage(1).node.Annots().asArray().map(ref => reopened.context.lookup(ref));
    for (const mark of [saved, created]) {
      const annotation = written.find(item => item.lookup(PDFName.of('NM')).decodeText() === mark.id);
      const xs = annotation.lookup(PDFName.of('QuadPoints')).asArray().filter((_, i) => i % 2 === 0).map(n => n.asNumber());
      assert.ok(Math.abs(Math.min(...xs) - edge(1)) < cell * .15 && Math.abs(Math.max(...xs) - edge(7)) < cell * .15);
    }
    await checkBox(reader);
    assert.deepEqual(errors, []);
    console.log('PASS Chinese PDF text, hidden bearings, legacy marks, mouse and save at DPR', deviceScaleFactor);
  } finally { await close(); }
}

for (const dpr of [1, 1.5, 2]) await verify(dpr);
