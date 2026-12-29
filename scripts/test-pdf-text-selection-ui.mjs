// Select from independently known PDF glyph positions, including on a rotated page.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts, degrees } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const pdf = await PDFDocument.create();
pdf.setLanguage('zh-CN');
const regular = await pdf.embedFont(StandardFonts.Courier);
const bold = await pdf.embedFont(StandardFonts.CourierBold);
const pages = [{ width: 500, height: 310, lines: 12 }, { width: 470, height: 280, lines: 8 }];
const fontSize = 12, advance = fontSize * 0.6, margin = 35;
const lineText = (page, line) => `p${page}/${String(line + 1).padStart(2, '0')} ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789`;
const baseline = line => 32 + 21 * line;
for (const [index, { width, height, lines }] of pages.entries()) {
  const rotated = index === 1;
  const sheet = pdf.addPage(rotated ? [height + 60, width + 90] : [width, height]);
  if (rotated) {
    sheet.setRotation(degrees(90));
    sheet.setCropBox(12, 24, height, width);
    sheet.node.set(PDFName.of('UserUnit'), pdf.context.obj(2));
  }
  for (let line = 0; line < lines; line++) {
    const text = lineText(index + 1, line);
    const runs = rotated ? [[0, text.slice(0, 19), regular], [19, text.slice(19), bold]]
      : Array.from(text, (char, i) => [i, char, i % 2 ? bold : regular]);
    for (const [start, run, font] of runs) {
      const x = margin + start * advance, y = baseline(line);
      sheet.drawText(run, { font, size: fontSize, ...(rotated ? { x: 12 + y, y: 24 + x, rotate: degrees(90) } : { x, y: height - y }) });
    }
  }
}
const bytes = Buffer.from(await pdf.save());
const attachment = { id: 'pdf-geometry-att', name: 'Selection.pdf', type: 'application/pdf', content: bytes.toString('base64'), size: bytes.length, numPages: 2 };
const node = { id: 'pdf-geometry', type: 'thought', position: { x: 100, y: 100 }, width: 800, height: 1100,
  data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
    highlights: [], detailLevel: 'full', attachments: [attachment] } };
const { context, close } = await documentBrowser(appUrl, { executablePath, viewport: { width: 1600, height: 1160 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce', locale: 'zh-CN' });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1'); localStorage.setItem('thoughtdag.lang', 'zh');
});

const marks = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'pdf-geometry').data.attachments[0].pdfAnnotations ?? []);
const compact = page.locator('.react-flow__node[data-id="pdf-geometry"]');
const reader = page.locator('[data-reader-body] [data-pdf-document]');
const normalize = text => text.replace(/\s+/g, '');
async function point(root, pageNo, line, offset) {
  const sheet = root.locator(`[data-pdf-page][data-page="${pageNo}"]`);
  await sheet.locator('.tdag-textlayer span').first().waitFor();
  const box = await sheet.boundingBox(), geometry = pages[pageNo - 1];
  return { x: box.x + (margin + advance * (offset + .05)) * box.width / geometry.width,
    y: box.y + (baseline(line) - fontSize * .35) * box.height / geometry.height };
}
async function drag(root, from, to) {
  const a = await point(root, ...from), b = await point(root, ...to);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 20 }); await page.mouse.up();
}

const selectedText = async () => normalize(await page.evaluate(() => window.getSelection().toString()));
const excerpt = page.locator('[data-reader-clip-markdown]');

// Sweep a fixed column. The only legal selections end at that column on
// either side of the gap. A jump can disappear on the very next mousemove.
async function checkGap(root, upper, lower, reverse) {
  const [first, last] = reverse ? [lower, upper] : [upper, lower];
  const start = reverse ? 35 : 8, column = 21;
  const anchor = await point(root, ...first, start);
  const a = await point(root, ...first, column), b = await point(root, ...last, column);
  const sameLine = offset => normalize(lineText(...first).slice(Math.min(start, offset), Math.max(start, offset)));
  const before = sameLine(column);
  const after = normalize(lineText(...upper).slice(reverse ? column : start)
    + lineText(...lower).slice(0, reverse ? start : column));
  const pageBreak = first[0] !== last[0];
  const label = `${root === reader ? 'reader' : 'canvas'} ${pageBreak ? 'page' : 'line'} gap ${reverse ? 'up' : 'down'}`;
  let gap = (a.y + b.y) / 2;
  if (pageBreak) {
    const sheet = n => root.locator(`[data-pdf-page][data-page="${n}"]`).boundingBox();
    const top = await sheet(upper[0]), bottom = await sheet(lower[0]);
    gap = (top.y + top.height + bottom.y) / 2;
  }

  async function cross(from, to, initial, expected) {
    let current = initial;
    // The next page may have a different width. Change x only inside the gutter.
    for (const [x, y0, y1] of [[from.x, from.y, gap], [to.x, gap, to.y]]) {
      const steps = Math.ceil(Math.abs(y1 - y0));
      for (let i = 1; i <= steps; i++) {
        const y = y0 + (y1 - y0) * i / steps;
        await page.mouse.move(x, y);
        const text = await selectedText();
        if (y0 === gap && text === expected) current = expected;
        assert.equal(text, current, `${label} at y=${y.toFixed(2)}`);
      }
      if (y1 === gap) {
        await page.waitForTimeout(120);
        assert.equal(await selectedText(), initial, label + ' moved while paused');
      }
    }
    assert.equal(current, expected, label + ' must resume on the printed glyph');
  }

  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.down();
  try {
    const count = Math.abs(column - start);
    for (let i = 1; i <= count; i++) {
      await page.mouse.move(anchor.x + (a.x - anchor.x) * i / count, a.y);
      assert.equal(await selectedText(), sameLine(start + Math.sign(column - start) * i), label);
    }
    await cross(a, b, before, after);
    if (!pageBreak) {
      await cross(b, a, after, before);
      await cross(a, b, before, after);
    }
  } finally { await page.mouse.up(); }
  assert.equal(await selectedText(), after, label + ' changed on release');
  if (root === reader) await excerpt.waitFor();
  const margin = await point(root, ...first, -2);
  await page.mouse.click(margin.x, margin.y);
  assert.equal(await selectedText(), '', label + ' blank click must clear the previous selection');
  if (root === reader) await excerpt.waitFor({ state: 'hidden' });
}

async function checkDragPath(root) {
  for (const reverse of [false, true]) {
    await checkGap(root, [1, 6], [1, 7], reverse);
    await checkGap(root, [1, pages[0].lines - 1], [2, 0], reverse);
  }
  // A press on blank paper must not anchor a selection at a hidden line break.
  const blank = await point(root, 1, 6.5, -2), target = await point(root, 1, 7, 21);
  await page.mouse.move(blank.x, blank.y);
  await page.mouse.down();
  try {
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(blank.x + (target.x - blank.x) * i / 12, blank.y + (target.y - blank.y) * i / 12);
      assert.equal(await selectedText(), '', 'Dragging from the margin must not pick an unrelated anchor');
    }
  } finally { await page.mouse.up(); }
  console.log('PASS', root === reader ? 'reader' : 'zoomed canvas', 'continuous forward and reverse PDF drag, line and page gaps, blank clicks and starts');
}

// Release beyond the last glyph without touching the next line.
async function dragPastLineEnd(root) {
  const full = lineText(1, 6).length;
  const from = await point(root, 1, 6, 8), tail = await point(root, 1, 6, full - .25);
  const gap = await point(root, 1, 6.45, full + 3);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  try {
    await page.mouse.move(tail.x, tail.y, { steps: 10 });
    const expected = normalize(lineText(1, 6).slice(8));
    assert.equal(await selectedText(), expected);
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(tail.x + (gap.x - tail.x) * i / 6, tail.y + (gap.y - tail.y) * i / 6);
      assert.equal(await selectedText(), expected, 'Moving into the blank area after a line must not select extra text');
    }
  } finally { await page.mouse.up(); }
}

async function checkPenRelease(root) {
  const count = (await marks()).length;
  await dragPastLineEnd(root);
  const added = (await marks()).slice(count);
  assert.equal(added.length, 1);
  checkSelection(added[0], 1, 6, 8, 6, lineText(1, 6).length);
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await marks()).length, count);
  console.log('PASS', root === reader ? 'reader' : 'canvas', 'pen released in blank space saves just the selected glyphs');
}

// Full interior lines, partial endpoints and whitespace between baselines all have independent expected bounds.
function checkSelection(mark, pageNo, firstLine, start, lastLine, end) {
  const { width, height } = pages[pageNo - 1];
  const texts = [];
  for (let line = firstLine; line <= lastLine; line++) {
    const text = lineText(pageNo, line);
    const a = line === firstLine ? start : 0, b = line === lastLine ? end : text.length;
    texts.push(text.slice(a, b));
    const y = (baseline(line) - 4) / height;
    const covers = x => mark.rects.some(([left, top, w, h]) => x / width >= left && x / width < left + w && y >= top && y < top + h);
    for (let char = 0; char < text.length; char++) {
      assert.equal(covers(margin + (char + .5) * advance), char >= a && char < b, `page ${pageNo}, line ${line + 1}, glyph ${char + 1}`);
    }
  }
  for (const [x, y, w, h] of mark.rects) {
    assert.ok(x >= 0 && y >= 0 && x + w <= 1.00001 && y + h <= 1.00001);
    assert.ok(h > 0 && h * height < 21 && w > 0, 'A text rectangle must fit one printed line');
    const center = (y + h / 2) * height;
    assert.ok(center > baseline(firstLine) - fontSize - 2 && center < baseline(lastLine) + 2);
  }
  if (mark.text !== undefined) assert.equal(normalize(mark.text), normalize(texts.join(' ')));
  return texts.join(' ');
}

try {
  // The first navigation may also compile the app on an isolated Vite server.
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated());
  // Hold just this fixture page's text request. The bitmap must already be
  // readable while selection is still waiting for the worker.
  const textGate = await page.evaluateHandle(async ({ id, attachment }) => {
    const { acquirePdfDocument, pdfDocumentKey, releasePdfDocument } = await import('/src/lib/pdf-document-cache.ts');
    const key = pdfDocumentKey(window.__projects.getState().activeId, id, attachment.id);
    const resource = acquirePdfDocument(key, attachment);
    const { doc } = await resource.promise;
    const firstPage = await doc.getPage(1);
    const original = firstPage.getTextContent;
    let unblock;
    const gate = new Promise(resolve => { unblock = resolve; });
    let waiting = false;
    firstPage.getTextContent = async function (...args) {
      waiting = true;
      await gate;
      return original.apply(this, args);
    };
    return {
      isWaiting: () => waiting,
      release() { firstPage.getTextContent = original; unblock(); releasePdfDocument(resource); },
    };
  }, { id: node.id, attachment });
  // A cold page must not insert its glyphs one by one into the live document.
  const liveTextWrites = await page.evaluateHandle(() => {
    const incrementalLayers = new WeakSet();
    const observer = new MutationObserver(records => {
      for (const { target, addedNodes } of records) {
        if (target instanceof Element && target.matches('.tdag-textlayer') && addedNodes.length === 1
          && addedNodes[0] instanceof Element && addedNodes[0].matches('span, br')) {
          incrementalLayers.add(target);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return { incrementalLayers, observer };
  });
  await page.evaluate(node => {
    window.__store.setState({ nodes: [node], edges: [], selectedNodeId: null, selectedNodeIds: [] });
    const ui = window.__ui.getState(); ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setReaderMode('full');
  }, node);
  try {
    await page.waitForFunction(gate => gate.isWaiting(), textGate);
    const sheet = compact.locator('[data-page="1"]');
    assert.equal(await sheet.locator('.tdag-textlayer span').count(), 0);
    const hasPrintedInk = await sheet.locator('canvas').evaluate(canvas => {
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 200 && data[i] < 100 && data[i + 1] < 100 && data[i + 2] < 100) return true;
      }
      return false;
    });
    assert.ok(hasPrintedInk, 'The page bitmap must display printed ink before text extraction completes');
    console.log('PASS cold PDF bitmap is readable while text extraction is pending');
  } finally {
    await textGate.evaluate(gate => gate.release());
    await textGate.dispose();
  }
  await compact.locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  const firstLayer = compact.locator('[data-page="1"] .tdag-textlayer');
  assert.ok(await firstLayer.locator('span').count() > 200, 'Fixture exercises many separately positioned runs');
  const wroteSingleRuns = await firstLayer.evaluate((layer, tracker) => {
    tracker.observer.disconnect();
    return tracker.incrementalLayers.has(layer);
  }, liveTextWrites);
  await liveTextWrites.dispose();
  assert.equal(wroteSingleRuns, false, 'Cold page inserted individual text runs into the live document');
  console.log('PASS cold PDF text is published without per-run DOM inserts');
  assert.equal(await firstLayer.getAttribute('lang'), 'zh-CN');
  // Adding the fixture node schedules a 400ms camera animation after 100ms.
  await page.waitForTimeout(550);
  const camera = { x: 90, y: 10, zoom: .65 };
  await page.evaluate(camera => window.__rf.setViewport(camera, { duration: 0 }), camera);
  // Pointer input uses painted screen coordinates. The flow store can already
  // hold the requested transform while the PDF is still at its previous position.
  await page.waitForFunction(({ camera, position, width }) => {
    const flow = document.querySelector('.react-flow').getBoundingClientRect();
    const card = document.querySelector('.react-flow__node[data-id="pdf-geometry"]').getBoundingClientRect();
    return Math.abs(card.left - flow.left - camera.x - position.x * camera.zoom) < 1
      && Math.abs(card.top - flow.top - camera.y - position.y * camera.zoom) < 1
      && Math.abs(card.width - width * camera.zoom) < 1;
  }, { camera, position: node.position, width: node.width });
  await checkDragPath(compact);
  const canvasPen = compact.locator('[data-pdf-mode="highlight"]');
  await drag(compact, [1, 0, 7], [1, 0, 19]);
  assert.equal((await marks()).length, 0, 'Reading a passage does not annotate it');
  await canvasPen.click();
  assert.equal(await canvasPen.getAttribute('aria-pressed'), 'true');
  assert.equal((await marks()).length, 1);
  checkSelection((await marks())[0], 1, 0, 7, 0, 19);
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await marks()).length, 0);
  console.log('PASS canvas PDF selection before the first pen click and one-step undo');
  await checkPenRelease(compact);
  await drag(compact, [1, 4, 36], [1, 0, 24]);
  await page.waitForFunction(() => window.__store.getState().nodes[0].data.attachments[0].pdfAnnotations?.length === 1);
  checkSelection((await marks())[0], 1, 0, 24, 4, 36);
  console.log('PASS reverse multiline drag from printed glyphs on the zoomed canvas');

  await page.evaluate(() => window.__ui.getState().setReaderNodeId('pdf-geometry', { attachmentId: 'pdf-geometry-att' }));
  const readerPen = reader.locator('[data-pdf-mode="highlight"]');
  await readerPen.waitFor();
  await checkDragPath(reader);
  await drag(reader, [1, 0, 7], [2, 2, 25]);
  await excerpt.waitFor();
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await readerPen.click();
  assert.equal(await readerPen.getAttribute('aria-pressed'), 'true');
  assert.equal(await excerpt.count(), 0);
  assert.equal(await page.locator('[data-pdf-comment-editor]').count(), 0);
  const selected = (await marks()).slice(1);
  assert.equal(selected.length, 2);
  assert.ok(selected.every(item => !item.comment && item.kind === 'highlight'));
  assert.ok(selected[0].commentGroupId && selected[0].commentGroupId === selected[1].commentGroupId,
    'The two page fragments share a target without opening a comment');
  checkSelection(selected[0], 1, 0, 7, 11, lineText(1, 0).length);
  checkSelection(selected[1], 2, 0, 0, 2, 25);
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await marks()).length, 1);
  await reader.locator('[data-pdf-mode="read"]').click();
  // Lines 0–4 still belong to the saved annotation.
  await drag(reader, [1, 6, 4], [1, 6, 12]);
  await excerpt.waitFor();
  await page.keyboard.press('Escape');
  await excerpt.waitFor({ state: 'hidden' });
  await readerPen.click();
  assert.equal((await marks()).length, 1, 'Dismissed selections cannot be applied later');
  console.log('PASS cross-page selection survives until pen click and Escape dismisses the selection');
  await checkPenRelease(reader);
  await drag(reader, [1, 0, 7], [2, 2, 25]);
  const cross = (await marks()).slice(1);
  assert.equal(cross.length, 2);
  const full = lineText(1, 0).length;
  const prefix = checkSelection(cross[0], 1, 0, 7, 11, full);
  const suffix = checkSelection(cross[1], 2, 0, 0, 2, 25);
  console.log('PASS page-local text and rectangles across a page break and a rotated text layer');

  await reader.locator('[data-pdf-mode="read"]').click();
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await marks()).length, 1, 'One undo removes the entire cross-page drag');
  await dragPastLineEnd(reader);
  await excerpt.click();
  const clipped = await page.evaluate(() => window.__store.getState().nodes.find(n => n.data.stepKind === 'markdown').data);
  assert.equal(clipped.anchor.page, 1);
  assert.equal(clipped.anchor.additionalPages?.length ?? 0, 0);
  assert.equal(normalize(clipped.question), normalize(checkSelection(clipped.anchor, 1, 6, 8, 6, full)));
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 1);
  console.log('PASS releasing in the gap after a line clips only that line and its source rectangles');
  // The last 60 canvas units of a new 800-wide clip intersect the wider existing note.
  await page.evaluate(() => {
    const { nodes } = window.__store.getState();
    const obstacle = { ...nodes[0], id: 'clip-obstacle', position: { x: 1700, y: 100 }, width: 1000, height: 400,
      data: { ...nodes[0].data, stepKind: 'markdown', question: 'Obstacle', attachments: [] } };
    window.__store.setState({ nodes: [...nodes, obstacle] });
  });
  await drag(reader, [1, 0, 7], [2, 2, 25]);
  await excerpt.click();
  const { data: note, width, position } = await page.evaluate(() => window.__store.getState().nodes.find(n => n.data.stepKind === 'markdown' && n.id !== 'clip-obstacle'));
  assert.equal(width, 800);
  assert.deepEqual(position, { x: 960, y: 524 }, 'Clipped Markdown node clears the obstacle with its actual width');
  assert.equal(normalize(note.question), normalize(prefix + suffix));
  assert.equal(note.anchor.attId, attachment.id);
  checkSelection(note.anchor, 1, 0, 7, 11, full);
  assert.equal(note.anchor.additionalPages.length, 1);
  checkSelection(note.anchor.additionalPages[0], 2, 0, 0, 2, 25);
  assert.equal(await reader.locator('[data-page="2"] [data-anchor-bubble]').count(), 1);
  console.log('PASS excerpt anchors retain all lines and the source page of each rectangle');

  const commentTool = reader.locator('[data-pdf-mode="comment"]');
  const editor = page.locator('[data-pdf-comment-editor]');
  await commentTool.click();
  await drag(reader, [1, 0, 7], [2, 2, 25]);
  assert.equal(await editor.count(), 0, 'A drag in comment mode cannot make a new highlight or comment');
  assert.equal((await marks()).length, 1);
  await readerPen.click();
  await drag(reader, [1, 0, 7], [2, 2, 25]);
  const group = (await marks()).slice(1);
  assert.equal(group.length, 2);
  await commentTool.click();
  await reader.locator(`[data-pdf-annotation="${group[0].id}"]`).last().click();
  await editor.waitFor();
  assert.equal(await editor.locator('blockquote').count(), 0);
  assert.equal((await marks()).length, 3, 'A comment reuses the highlighted passage');
  await editor.locator('textarea').fill('跨页评论');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await editor.waitFor({ state: 'hidden' });
  const saved = (await marks()).slice(1);
  assert.equal(saved.length, 2);
  assert.ok(saved[0].commentGroupId);
  assert.equal(saved[1].commentGroupId, saved[0].commentGroupId);
  assert.ok(saved.every(mark => mark.comment === '跨页评论'));
  checkSelection(saved[0], 1, 0, 7, 11, full);
  checkSelection(saved[1], 2, 0, 0, 2, 25);
  const recovered = await page.evaluate(async () => {
    const { loadNodePdfFile } = await import('/src/lib/attachment-vault.ts');
    const { loadPdfjs } = await import('/src/lib/pdf-document-cache.ts');
    const { readSavedCanvasMarks } = await import('/src/lib/pdf-annotations.ts');
    const file = window.__store.getState().nodes.find(n => n.id === 'pdf-geometry').data.attachments[0];
    const data = Uint8Array.from(atob(await loadNodePdfFile(file)), char => char.charCodeAt(0));
    const pdfjs = await loadPdfjs();
    const savedDoc = await pdfjs.getDocument({ data: data.slice() }).promise;
    try { return await readSavedCanvasMarks(data, savedDoc, file.pdfSavedAnnotations); }
    finally { await savedDoc.destroy(); }
  });
  for (const mark of saved) {
    const written = recovered.find(item => item.id === mark.id);
    assert.equal(written.comment, '跨页评论');
    assert.equal(written.rects.length, mark.rects.length);
    const expected = mark.rects.flat();
    written.rects.flat().forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6));
  }
  await reader.locator(`[data-pdf-annotation="${saved[1].id}"]`).last().click();
  const preview = page.locator('[data-pdf-comment-preview]');
  assert.equal(await preview.locator('p').innerText(), '跨页评论');
  assert.equal(await editor.count(), 0);
  await preview.locator('[data-pdf-delete-comment]').click();
  await preview.waitFor({ state: 'detached' });
  assert.ok((await marks()).slice(1).every(mark => !mark.comment));
  assert.equal((await marks()).length, 3, 'Deleting a comment keeps its highlight');
  await reader.locator('[data-pdf-mode="erase"]').click();
  await reader.locator(`[data-pdf-annotation="${saved[1].id}"]`).last().click();
  assert.equal(await editor.count(), 0);
  assert.equal((await marks()).length, 1);
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await marks()).length, 3);
  console.log('PASS a cross-page comment saves, reopens from page two, deletes, and undoes as one comment');

  assert.deepEqual(errors, []);
} finally { await close(); }
