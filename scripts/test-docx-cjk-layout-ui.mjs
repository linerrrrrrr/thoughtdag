import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { AlignmentType, Document, LevelFormat, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const title = '题 目：跨语言文档排版中的自动断行与字间距精确复现';
const reference = '文档排版小组. 技术规范与浏览器编辑一致性报告（2024-2025）[R]. 发行机构对跨语言文档的逐页排版与校对效果进行了复核。';
const paragraphFont = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', cs: 'Times New Roman', eastAsia: 'SimSun' };
const file = await Packer.toBuffer(new Document({
  styles: {
    default: { document: { run: { font: paragraphFont, size: 21 } } },
    paragraphStyles: [{ id: 'ReferenceEntry', name: 'Reference entry', basedOn: 'Normal' }],
  },
  numbering: { config: [{ reference: 'refs', levels: [{
    level: 0, format: LevelFormat.DECIMAL, text: '[%1]', alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 425, hanging: 425 } } },
  }] }] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1701, bottom: 1418, left: 1418, right: 1418 } } },
    children: [
      new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({
        text: title, bold: true, size: 44, font: { ...paragraphFont, eastAsia: 'SimHei' },
      })] }),
      new Paragraph({ alignment: AlignmentType.JUSTIFIED, numbering: { reference: 'refs', level: 0 }, children: [new TextRun(reference)] }),
    ],
  }],
}));
const executablePath = process.env.CHROME_PATH || [
  chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null, open: false } });
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1020 }, serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(async ({ content, size }) => {
    const { docxReadingMetadata } = await import('/src/lib/document-highlights.ts');
    const { docxPaper } = await docxReadingMetadata(content);
    const node = { id: 'cjk-layout', type: 'thought', position: { x: 180, y: 100 }, width: 850, height: 730,
      dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
        tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
        attachments: [{ id: 'cjk-file', name: 'Layout.docx', content, size, docxPaper,
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] } };
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  }, { content: file.toString('base64'), size: file.length });
  const card = page.locator('.react-flow__node[data-id="cjk-layout"]');
  await card.locator('.docx-preview-sheet').click({ position: { x: 55, y: 55 } });
  const engine = card.locator('[data-superdoc-scroll="cjk-file"]');
  await engine.locator('.superdoc-text-run').first().waitFor();
  const downloadDocx = async () => {
    const pending = page.waitForEvent('download');
    await page.locator('[data-docx-export]').click();
    return readFile(await (await pending).path());
  };
  assert.deepEqual(await downloadDocx(), file, 'Opening the CJK editor must preserve a clean DOCX export byte for byte.');
  const snapshot = () => engine.evaluate(root => {
    const sheet = root.querySelector('.superdoc-page');
    const lines = [...sheet.querySelectorAll('.superdoc-line')];
    const title = lines.find(line => line.textContent.startsWith('题'));
    const ref = lines.find(line => line.textContent.includes('文档排版小组.'));
    const spaces = [];
    const walker = document.createTreeWalker(ref, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      for (const { index } of text.data.matchAll(/ /g)) {
        const range = new Range();
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        spaces.push(range.getBoundingClientRect().width);
      }
    }
    const paper = sheet.getBoundingClientRect();
    const clip = root.parentElement.getBoundingClientRect();
    return { title: title.textContent, ref: ref.textContent, maxSpace: Math.max(...spaces),
      paper: paper.width, left: paper.left - clip.left, right: clip.right - paper.right };
  });
  const original = await snapshot();
  assert.match(original.title, /^题\s*目/u);
  assert.match(original.ref, /发行机构/u);
  assert.ok(original.maxSpace < 16, 'A justified line must not consume its residual width in one large space.');

  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 100, zoom: 0.8 }, { duration: 200 }));
  await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
  const handle = card.locator('[data-resize-edge="right"]');
  const bounds = await handle.boundingBox();
  assert.ok(bounds);
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 245, y, { steps: 7 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__store.getState().nodes[0].width < 600);
  await page.waitForFunction(() => {
    const engine = document.querySelector('[data-superdoc-scroll="cjk-file"]');
    const paper = engine.querySelector('.superdoc-page').getBoundingClientRect();
    const clip = engine.parentElement.getBoundingClientRect();
    return paper.right <= clip.right + 1 && paper.left >= clip.left - 1;
  });
  const narrow = await snapshot();
  assert.equal(narrow.title, original.title);
  assert.equal(narrow.ref, original.ref);
  assert.ok(narrow.paper < original.paper * 0.8);

  // Real pointer selection and typing on the painted page, at a compensated
  // canvas zoom. The exported package must retain the authored spaces.
  const target = await engine.evaluate(root => {
    const run = [...root.querySelectorAll('.superdoc-text-run')].find(el => el.textContent.includes('文档排版小组.'));
    const text = run.firstChild;
    const offset = text.data.indexOf('文档排版');
    const range = new Range();
    range.setStart(text, offset);
    range.setEnd(text, offset + 4);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(target.left + 0.6, target.y);
  await page.mouse.down();
  await page.mouse.move(target.right - 0.6, target.y, { steps: 5 });
  await page.mouse.up();
  const selected = await engine.evaluate(root => root.__docxSession.instance.ui.selection.getSnapshot().quotedText);
  assert.equal(selected, '文档排版');
  await page.keyboard.insertText('编辑校对');
  await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="cjk-file"]').__docxSession.dirty);
  const archive = await JSZip.loadAsync(await downloadDocx());
  const xml = await archive.file('word/document.xml').async('string');
  const text = [...xml.matchAll(/<w:t(?:\s[^>]*?)?>([\s\S]*?)<\/w:t>/g)].map(match => match[1]).join('');
  assert.equal(text, title + reference.replace('文档排版', '编辑校对'));
  await engine.evaluate(root => root.__docxSession.instance.focus({ preventScroll: true }));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => !document.querySelector('[data-superdoc-scroll="cjk-file"]').__docxSession.dirty);
  await page.mouse.move(target.left + 0.6, target.y);
  await page.mouse.down();
  await page.mouse.move(target.right - 0.6, target.y, { steps: 5 });
  await page.mouse.up();
  const bold = page.locator('[data-docx-command="bold"]');
  await bold.click();
  await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="cjk-file"]').__docxSession.dirty);
  await page.locator('[data-docx-tab="paragraph"]').click();
  await page.locator('[data-docx-style]').selectOption('ReferenceEntry');
  await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="cjk-file"]').__docxSession
    .instance.ui.styles.getSnapshot().activeParagraphStyleId === 'ReferenceEntry');
  await page.locator('[data-docx-panel-trigger="paragraph"]').click();
  await page.locator('[data-docx-field="before"]').fill('4.5');
  await page.locator('[data-docx-apply-paragraph]').click();
  await page.locator('[data-docx-field="before"]').waitFor({ state: 'detached' });
  const draft = await downloadDocx();
  const draftXml = await (await JSZip.loadAsync(draft)).file('word/document.xml').async('string');
  assert.match(draftXml, /<w:pStyle\s+w:val="ReferenceEntry"/);
  assert.match(draftXml, /<w:spacing\s+[^>]*w:before="90"/);
  await page.locator('[data-docx-save]').click();
  await page.waitForFunction(() => {
    const session = document.querySelector('[data-superdoc-scroll="cjk-file"]').__docxSession;
    return !!session.attachment.editedDocxRevision && !session.dirty && !session.saving;
  });
  const savedArchive = await JSZip.loadAsync(await downloadDocx());
  assert.equal(await savedArchive.file('word/document.xml').async('string'), draftXml);
  assert.deepEqual(errors, []);
  console.log('PASS CJK wraps, native selection, edit, undo, formatting, save and byte-preserving clean export.');
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
