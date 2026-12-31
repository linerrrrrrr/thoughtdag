// PDF originals, highlights and comments in an isolated browser profile.
import assert from 'node:assert/strict';
import { expectPenCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { assertDocumentOutline, documentBrowser } from './fixtures/original-file-browser.mjs';
import { openDocumentMenu } from './fixtures/node-header-actions.mjs';

const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath);
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const output = 'local-tests/pdf-document';
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl, { executablePath, viewport: { width: 1500, height: 1050 }, reducedMotion: 'reduce', locale: 'zh-CN' });
const page = await context.newPage();
page.setDefaultTimeout(15000);
const checks = [], errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh'); localStorage.setItem('thoughtdag.lighting', 'light');
});

function pdfFixture() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [index, stream] of ['BT /F1 18 Tf 42 720 Td (Original PDF paragraph for native selection.) Tj ET', '.8 .9 1 rg 40 100 530 580 re f'].entries()) {
    const geometry = index === 0 ? '/Annots [8 0 R]' : '/CropBox [20 40 592 752] /Rotate 90';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${geometry} /Resources << /Font << /F1 3 0 R >> >> /Contents ${index * 2 + 5} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects.push('<< /Type /Annot /Subtype /Text /Rect [90 90 110 110] /NM (existing) /Contents (Existing note) >>');
  let raw = '%PDF-1.4\n'; const offsets = [];
  for (const [index, value] of objects.entries()) { offsets.push(Buffer.byteLength(raw)); raw += `${index + 1} 0 obj\n${value}\nendobj\n`; }
  const xref = Buffer.byteLength(raw);
  raw += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(value => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(raw).toString('base64');
}
const source = pdfFixture();
const fixture = { id: 'pdf-original', type: 'thought', dragHandle: '.drag-handle', position: { x: 140, y: 100 }, width: 570, height: 720,
  data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full',
    attachments: [{ id: 'pdf-original-att', name: '原页与扫描页.pdf', type: 'application/pdf', size: 1300, content: source, extractedText: 'Original source text.', numPages: 2 }] } };
const originalPath = `${output}/${fixture.data.attachments[0].name}`;
await writeFile(originalPath, Buffer.from(source, 'base64'));
const savedPdf = () => page.evaluate(async () => {
  const { loadNodePdfFile } = await import('/src/lib/attachment-vault.ts');
  return loadNodePdfFile(window.__store.getState().nodes[0].data.attachments[0]);
});
async function savedAnnotations() {
  const content = await savedPdf();
  const pdf = await PDFDocument.load(Buffer.from(content, 'base64'));
  return pdf.getPages().flatMap((page, index) => (page.node.Annots()?.asArray() ?? []).map(ref => {
    const dict = pdf.context.lookup(ref, PDFDict);
    return { page: index + 1, type: dict.get(PDFName.of('Subtype')).asString().slice(1),
      id: dict.get(PDFName.of('NM')).decodeText(), comment: dict.get(PDFName.of('Contents')).decodeText(),
      color: dict.lookupMaybe(PDFName.of('C'), PDFArray)?.asArray().map(n => Math.round(255 * n.asNumber())),
      quad: dict.lookupMaybe(PDFName.of('QuadPoints'), PDFArray)?.asArray().map(n => n.asNumber()),
      appearance: dict.has(PDFName.of('AP')) };
  }));
}
const root = () => page.locator('[data-pdf-document="pdf-original-att"]');
const canvasNode = () => page.locator('.react-flow__node[data-id="pdf-original"]');
const comment = () => page.locator('[data-pdf-comment-editor]');
const preview = () => page.locator('[data-pdf-comment-preview]');
const clickHighlight = async (doc, id) => {
  const tool = doc.locator('[data-pdf-mode="comment"]');
  if (await tool.getAttribute('aria-pressed') !== 'true') await tool.click();
  await doc.locator(`[data-pdf-annotation="${id}"]`).first().click();
};
const annotations = () => page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'pdf-original').data.attachments[0].pdfAnnotations ?? []);
const waitCount = count => page.waitForFunction(count => (window.__store.getState().nodes.find(node => node.id === 'pdf-original').data.attachments[0].pdfAnnotations ?? []).length === count, count);
const check = name => { checks.push(name); console.log('PASS', name); };
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
function holdPdfWrite() {
  return page.evaluate(() => {
    delete window.finishReaderPdfSave;
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      if (this.type === 'application/pdf') {
        Blob.prototype.arrayBuffer = read;
        await new Promise((resolve, reject) => {
          window.finishReaderPdfSave = success => success ? resolve() : reject(new Error('PDF write interrupted'));
        });
      }
      return read.call(this);
    };
  });
}

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated());
  await page.evaluate(node => {
    const nodes = [node]; window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [] });
    const ui = window.__ui.getState(); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderMode('full');
  }, fixture);
  await root().locator('[data-pdf-page][data-page="2"]').waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__rf.setViewport({ x: 50, y: 20, zoom: 1 }, { duration: 0 }));
  // Wait for the rendered transform as well as the store. A busy renderer
  // can still be showing the initial fit when the viewport promise resolves.
  await page.waitForFunction(() => {
    const element = document.querySelector('.react-flow__viewport');
    const matrix = element && new DOMMatrix(getComputedStyle(element).transform);
    return matrix && !document.querySelector('.react-flow[data-reading-zoom-pending]') && Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e - 50) < .1 && Math.abs(matrix.f - 20) < .1;
  });
  await settle();
  assert.equal(await root().locator('[data-pdf-page]').count(), 2);
  await assertDocumentOutline(page, fixture.id);
  assert.equal(await canvasNode().locator('[data-document-edit], [data-document-copy-editor], [data-rich-document-editor]').count(), 0);
  const before = await page.evaluate(() => window.__rf.getViewport());
  const body = canvasNode().locator('[data-content-body]');
  const chromePositions = () => canvasNode().evaluate(node => {
    const rect = selector => {
      const { top, bottom } = node.querySelector(selector).getBoundingClientRect();
      return { top, bottom };
    };
    return { header: rect('[data-file-header]'), toolbar: rect('.pdf-document-toolbar'), viewport: rect('[data-content-body]') };
  });
  const positions = await chromePositions();
  const modes = ['highlight', 'erase', 'read', 'comment'];
  const checkModes = async scope => {
    assert.deepEqual(await scope.locator('.pdf-document-toolbar [data-pdf-mode]').evaluateAll(buttons =>
      buttons.map(button => button.dataset.pdfMode)), modes);
    const ink = scope.locator('[data-pdf-ink-tools]');
    assert.deepEqual(await ink.locator('button,input').evaluateAll(items => items.map(el =>
      el.dataset.pdfMode ?? (el.matches('[data-pdf-ink-color]') ? 'color' : el.matches('[data-pdf-highlight-toggle]') ? 'list' : '?'))),
      ['highlight', 'color', 'erase', 'list']);
    assert.equal(await ink.locator('input[type=color]').inputValue(), '#ffdf00');
    const [paper, tools] = await Promise.all([scope.locator('[data-pdf-page-tools]').boundingBox(), ink.boundingBox()]);
    assert.ok(Math.abs(tools.y - paper.y) < 1 && tools.height === paper.height && tools.x > paper.x + paper.width,
      'The compact ink tools sit next to the pager');
  };
  await checkModes(root());
  const emptyHighlights = root().locator('[data-pdf-highlight-toggle]');
  assert.equal(await emptyHighlights.getAttribute('aria-label'), '高亮 0');
  await emptyHighlights.click();
  await root().locator('[data-pdf-highlight-list] [data-empty-highlights]').waitFor();
  await emptyHighlights.click();
  await root().locator('[data-pdf-highlight-list]').waitFor({ state: 'hidden' });
  check('The PDF highlight list opens at zero without counting an existing point note');
  assert.ok(Math.abs(positions.header.bottom - positions.viewport.top) < 2 && positions.toolbar.top > positions.viewport.top,
    'Floating ink tools leave the full area below the filename to the page');
  await body.hover(); await page.waitForTimeout(100); await page.mouse.wheel(0, 420);
  await page.waitForFunction(() => document.querySelector('[data-content-body]').scrollTop > 100);
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), before);
  assert.deepEqual(await chromePositions(), positions, 'Reading the next page leaves the file header and annotation tools in place');
  await body.evaluate(element => { element.scrollTop = 0; });
  check('PDF uses continuous immutable original pages inside the canvas without moving the viewport');

  const navigation = root().locator('[data-pdf-page-tools]');
  const toolsBox = await navigation.boundingBox();
  const portBox = await body.boundingBox();
  assert.ok(Math.abs(toolsBox.x - portBox.x - 8) < 1 && Math.abs(toolsBox.y - portBox.y - 8) < 1,
    'The pager floats in the top left of the page viewport beside the annotation controls');
  assert.ok(toolsBox.height <= 26 && toolsBox.width < 195, 'The compact pager fits on a short card');
  for (const button of await navigation.locator('button, input').all()) {
    const hit = await button.boundingBox();
    assert.ok(hit.width >= 24 && hit.height >= 24, 'The compact layout preserves a complete hit area');
  }
  const pageNumber = navigation.locator('[data-page-jump]');
  await navigation.locator('[data-page-prev]:disabled').waitFor();
  assert.equal(await navigation.count(), 1);
  assert.equal(await root().locator('.pdf-document-page-label').count(), 0);
  const secondSheet = root().locator('[data-pdf-page][data-page="2"]');
  const initialWidth = (await secondSheet.boundingBox()).width;
  await navigation.locator('[data-page-next]').click();
  assert.equal(await pageNumber.inputValue(), '2');
  assert.ok(await navigation.locator('[data-page-next]').isDisabled());
  await navigation.locator('[data-page-plus]').click();
  await settle();
  assert.ok(Math.abs((await secondSheet.boundingBox()).width - initialWidth * 1.25) < 1);
  assert.equal(await pageNumber.inputValue(), '2');
  assert.ok(await body.evaluate(el => el.scrollLeft > 0 && el.scrollWidth > el.clientWidth));
  assert.deepEqual(await navigation.boundingBox(), toolsBox, 'Zoom and two-axis scrolling keep the page controls in place');
  await navigation.locator('[data-page-reset]').click();
  await navigation.locator('[data-page-minus]').click();
  assert.ok(Math.abs((await secondSheet.boundingBox()).width - initialWidth * .75) < 1);
  await navigation.locator('[data-page-reset]').click();
  await pageNumber.fill('1'); await pageNumber.press('Escape');
  assert.equal(await pageNumber.inputValue(), '2');
  await pageNumber.fill('1'); await pageNumber.press('Enter');
  assert.equal(await body.evaluate(el => el.scrollTop), 0);
  assert.deepEqual(await chromePositions(), positions);
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), before);
  await root().locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  check('One floating toolbar turns pages and zooms the original without moving the canvas or taking reading space');

  await root().locator('[data-pdf-ink-color]').fill('#45b271');
  assert.deepEqual(await annotations(), [], 'Choosing a color does not mark the document');
  await root().locator('[data-pdf-mode="highlight"]').click();
  await root().locator('[data-pdf-mode="highlight"]').click();
  assert.equal(await root().locator('[data-pdf-mode="read"]').getAttribute('aria-pressed'), 'true');
  await root().locator('[data-pdf-mode="highlight"]').click();
  const span = root().locator('[data-page="1"] .tdag-textlayer span').first();
  await span.waitFor();
  const textBox = await span.boundingBox(); assert.ok(textBox);
  await page.mouse.move(textBox.x + 2, textBox.y + textBox.height / 2); await page.mouse.down();
  await page.mouse.move(textBox.x + textBox.width - 2, textBox.y + textBox.height / 2, { steps: 12 }); await page.mouse.up();
  await waitCount(1);
  const first = (await annotations())[0];
  assert.equal(first.color, '#45b271');
  assert.ok(first.text.includes('Original PDF'));
  assert.equal(first.page, 1);
  assert.ok(first.rects.every(rect => rect.every(value => value >= 0 && value <= 1) && rect[2] > 0 && rect[3] > 0));
  await page.evaluate(() => window.__store.getState().undo()); await waitCount(0);
  await page.evaluate(() => window.__store.getState().redo()); await waitCount(1);
  check('native text selection creates normalized highlights with one-step undo and redo');

  const resize = (width, height) => page.evaluate(({ width, height }) => {
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'pdf-original' ? { ...node, width, height } : node) }));
  }, { width, height });
  const setNames = (displayName, name) => page.evaluate(({ displayName, name }) => {
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'pdf-original'
      ? { ...node, data: { ...node.data, displayName, attachments: node.data.attachments.map(att => ({ ...att, name })) } }
      : node) }));
  }, { displayName, name });
  await setNames('两行自定义材料节点名称用于确认原页工具和带引用的评论始终保留可阅读空间', '研究文档原始附件的长文件名用于验证标题换行和文档工具栏的布局.pdf');
  const heights = [];
  for (const height of [221, 240, 300, 420]) {
    await resize(340, height);
    const sizes = { height };
    for (const mode of modes) {
      await canvasNode().locator(`[data-pdf-mode="${mode}"]`).click();
      sizes[mode] = await body.evaluate(el => el.clientHeight);
    }
    await clickHighlight(root(), first.id);
    await comment().locator('textarea').waitFor();
    assert.equal(await comment().locator('blockquote').count(), 0);
    sizes.editor = await body.evaluate(el => el.clientHeight);
    assert.equal(sizes.editor, sizes.comment, 'Opening a comment preserves the PDF reading height');
    assert.ok(await body.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.left + 8, rect.top + rect.height / 2));
    }), 'The page remains reachable beside the comment editor');
    heights.push(sizes);
    await comment().locator('textarea').press('Escape');
  }
  assert.ok(heights.every(row => [...modes, 'editor'].every(key => row[key] >= 20)), JSON.stringify(heights));
  await setNames(undefined, fixture.data.attachments[0].name);
  console.log('PDF page viewport heights:', heights);
  await resize(340, 120);
  const fileHeader = canvasNode().locator('[data-file-header]');
  assert.equal(await fileHeader.locator('[data-pdf-mode]').count(), 0, 'A short card keeps a separate PDF toolbar');
  await root().locator('[data-pdf-mode="read"]').click();
  await root().locator('[data-pdf-mode="comment"]').click();
  const shortViewport = await body.boundingBox();
  assert.ok(shortViewport && shortViewport.height > 8, 'Annotation mode leaves a usable PDF viewport at minimum node height');
  await clickHighlight(root(), first.id);
  await comment().locator('textarea').fill('short-card comment draft');
  await comment().locator('textarea').press('Escape');
  await comment().waitFor({ state: 'hidden' });
  await resize(fixture.width, fixture.height);
  await body.evaluate(element => { element.scrollTop = 0; });
  check('minimum-height PDF keeps reading tools and the comment editor reachable');

  await root().locator('[data-pdf-mode="read"]').click();
  const mark = root().locator(`[data-pdf-annotation="${first.id}"]`).first();
  const point = await mark.boundingBox();
  const clickMark = () => page.mouse.click(point.x + point.width * .5, point.y + point.height * .5);
  assert.equal(await root().locator('[data-pdf-comment-pin]').count(), 0, 'Plain highlights have no pins');
  await clickMark();
  assert.equal(await comment().count(), 0, 'Read mode cannot enter comments');
  await root().locator('[data-pdf-mode="highlight"]').click();
  await clickMark();
  assert.equal(await comment().count(), 0, 'Highlight mode cannot enter comments');
  // A pen tap over text adds a word on top of the existing passage.
  await waitCount(2);
  const word = (await annotations()).find(mark => mark.id !== first.id);
  assert.ok(word.text?.trim() && first.text.includes(word.text), 'The new mark belongs to the tapped passage');
  await page.evaluate(() => window.__store.getState().undo());
  await waitCount(1);
  assert.equal((await annotations())[0].id, first.id);
  await clickHighlight(root(), first.id);
  assert.equal(await mark.evaluate(el => getComputedStyle(el).cursor), 'pointer');
  assert.equal(await comment().getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  assert.equal(await comment().locator('button').count(), 1, 'The inline editor only shows the save action');
  assert.equal(await comment().locator('textarea').getAttribute('rows'), '1');
  await comment().locator('textarea').fill('这是一条待保存的评论');
  await page.mouse.click(1250, 900);
  await comment().waitFor({ state: 'hidden' });
  assert.equal((await annotations())[0].comment, undefined);
  await clickHighlight(root(), first.id);
  assert.equal(await comment().locator('textarea').inputValue(), '这是一条待保存的评论');
  const saveComment = comment().getByRole('button', { name: '保存', exact: true });
  await page.evaluate(() => { window.showOpenFilePicker = () => { throw new Error('Unexpected external file request'); }; });
  await saveComment.click();
  await comment().waitFor({ state: 'hidden' });
  assert.equal((await annotations())[0].comment, '这是一条待保存的评论');
  assert.deepEqual(await readFile(originalPath), Buffer.from(source, 'base64'));
  const firstSave = await savedAnnotations();
  assert.equal(firstSave.length, 2);
  assert.equal(firstSave.find(mark => mark.id === 'existing').comment, 'Existing note');
  assert.equal(firstSave.find(mark => mark.id === first.id).comment, '这是一条待保存的评论');
  assert.equal(firstSave.find(mark => mark.id === first.id).appearance, true);
  assert.deepEqual(firstSave.find(mark => mark.id === first.id).color, [69, 178, 113]);
  await mark.focus();
  await mark.press('Enter');
  assert.equal(await preview().locator('p').innerText(), '这是一条待保存的评论');
  assert.equal(await preview().locator('[data-pdf-edit-comment]').evaluate(el => el === document.activeElement), true);
  assert.equal(await comment().count(), 0);
  await page.keyboard.press('Enter');
  await comment().locator('textarea').fill('');
  await page.mouse.click(1250, 900);
  await comment().waitFor({ state: 'hidden' });
  await clickHighlight(root(), first.id);
  assert.equal(await comment().locator('textarea').inputValue(), '');
  await comment().locator('textarea').press('Escape');
  assert.equal((await annotations())[0].comment, '这是一条待保存的评论');
  check('comments require explicit saving; outside dismissal preserves even empty drafts and Escape cancels');

  assert.equal(await root().locator('[data-pdf-mode="comment"]').getAttribute('aria-pressed'), 'true');
  await root().locator('[data-pdf-mode="erase"]').click();
  await mark.click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  assert.equal(await comment().count(), 0);
  assert.match(await confirm.innerText(), /这是一条待保存的评论/);
  await confirm.getByRole('button', { name: '取消' }).click();
  assert.equal((await annotations())[0].comment, '这是一条待保存的评论');
  await mark.click();
  await confirm.getByRole('button', { name: '删除' }).click();
  await waitCount(0);
  await page.evaluate(() => window.__store.getState().undo());
  await waitCount(1);
  assert.equal((await annotations())[0].comment, '这是一条待保存的评论');
  check('eraser asks before removing a comment, supports cancellation and single-step undo');
  await root().locator('[data-pdf-mode="comment"]').click();
  const selectBox = await span.boundingBox(); assert.ok(selectBox);
  await page.mouse.move(selectBox.x + 2, selectBox.y + selectBox.height / 2); await page.mouse.down();
  await page.mouse.move(selectBox.x + selectBox.width - 2, selectBox.y + selectBox.height / 2, { steps: 12 }); await page.mouse.up();
  assert.equal(await comment().count(), 0, 'Dragging across a highlight is not a click');
  const paper = await root().locator('[data-pdf-page]').first().boundingBox();
  await page.mouse.click(paper.x + 24, paper.y + 160);
  assert.equal(await comment().count(), 0, 'No point comments on blank areas');
  await waitCount(1);
  check('only an explicit click on highlighted text in comment mode enters a comment');
  await root().locator('[data-pdf-mode="highlight"]').click();
  const scan = root().locator('[data-page="2"] [data-pdf-region-layer]');
  await scan.scrollIntoViewIfNeeded();
  await expectPenCursor(scan);
  const box = await scan.boundingBox(); assert.ok(box);
  const y = Math.max(box.y + 40, 350);
  await page.mouse.move(box.x + 60, y); await page.mouse.down();
  await page.mouse.move(box.x + 210, y + 60, { steps: 12 }); await page.mouse.up();
  await waitCount(2);
  assert.equal((await annotations())[1].page, 2);
  assert.equal((await annotations())[1].text, undefined);
  await root().locator('[data-pdf-mode="comment"]').click();
  assert.equal(await root().locator('[data-pdf-region-layer]').count(), 0);
  const scanPage = root().locator('[data-pdf-page][data-page="2"]');
  await scanPage.click({ position: { x: 95, y: 80 } });
  assert.equal(await comment().count(), 0, 'A scanned page has no text to comment on');
  await waitCount(2);
  await root().locator('[data-pdf-mode="erase"]').click();
  await scanPage.locator('[data-pdf-erasable]').click();
  await waitCount(1);
  assert.equal(await comment().count(), 0);
  await page.evaluate(() => window.__store.getState().undo());
  await waitCount(2);
  check('eraser removes a scanned highlight and undo restores the area');
  // Existing point notes must still round-trip, even though new ones cannot be created.
  await page.evaluate(() => {
    const state = window.__store.getState();
    const att = state.nodes.find(n => n.id === 'pdf-original').data.attachments[0];
    state.setAttachmentData('pdf-original', att.id, { pdfAnnotations: [...att.pdfAnnotations, {
      id: 'legacy-note', kind: 'note', page: 2, rects: [[.2,.2,.025,.018]], comment: '扫描页位置评论', createdAt: new Date().toISOString(),
    }] });
  });
  await canvasNode().locator('[data-pdf-save]').click();
  await page.waitForFunction(() => window.__store.getState().nodes[0].data.attachments[0].pdfSavedAnnotations?.length === 3);
  const written = await savedAnnotations();
  assert.equal(written.length, 4);
  const [highlight, note] = (await annotations()).slice(1);
  const region = written.find(mark => mark.id === highlight.id);
  assert.equal(region.type, 'Highlight'); assert.equal(region.page, 2); assert.equal(region.appearance, true);
  const [left, top, width, height] = highlight.rects[0];
  const corners = [[left, top], [left + width, top], [left, top + height], [left + width, top + height]]
    .flatMap(([u, v]) => [20 + v * 572, 40 + u * 712]);
  region.quad.forEach((value,index) => assert.ok(Math.abs(value-corners[index]) < .001));
  const diskNote = written.find(mark => mark.id === note.id);
  assert.equal(diskNote.type, 'Text'); assert.equal(diskNote.comment, '扫描页位置评论');
  check('Saved PDF bytes preserve the existing note, Chinese comments and cropped, rotated highlight coordinates without duplicates');

  await root().locator('[data-pdf-mode="read"]').click();
  await body.evaluate(element => { element.scrollTop = 0; });
  await clickHighlight(root(), first.id);
  await preview().locator('[data-pdf-delete-comment]').click();
  await preview().waitFor({ state: 'detached' });
  assert.equal((await annotations()).length, 3, 'Deleting the comment keeps the highlight');
  await root().locator('[data-pdf-mode="erase"]').click();
  await mark.click();
  await waitCount(2);
  await canvasNode().locator('[data-pdf-save]').click();
  await page.waitForFunction(() => document.querySelector('[data-pdf-save]')?.disabled && document.querySelector('[data-file-header]').textContent.includes('已保存'));
  assert.equal((await savedAnnotations()).some(mark => mark.id === first.id), false);
  await page.evaluate(() => window.__store.getState().undo());
  await page.evaluate(() => window.__store.getState().undo()); await waitCount(3);
  const preserved = await page.evaluate(async () => {
    const { loadAttachmentContent } = await import('/src/lib/attachment-vault.ts');
    const attachment = window.__store.getState().nodes[0].data.attachments[0];
    return { source: await loadAttachmentContent(attachment), extractedText: attachment.extractedText, editedText: attachment.editedText };
  });
  assert.equal(preserved.source, source); assert.equal(preserved.extractedText, 'Original source text.'); assert.equal(preserved.editedText, undefined);
  check('Save writes annotation deletion to disk, and canvas undo retains the import snapshot and source text');
  await page.screenshot({ path: `${output}/canvas-pdf-annotations.png` });

  assert.equal(await fileHeader.locator('[data-document-reader-open], [data-pdf-reader-open]').count(), 0);
  const nodeMenu = await openDocumentMenu(fileHeader);
  await nodeMenu.getByRole('menuitem', { name: '查看详情', exact: true }).click();
  await page.locator('[data-reader-body] [data-pdf-page][data-page="2"]').waitFor();
  assert.equal(await page.locator('[data-reader-edit-toggle]').count(), 0);
  const readerPdf = page.locator('[data-reader-body] [data-pdf-document]');
  await checkModes(readerPdf);
  const readerNavigation = readerPdf.locator('[data-pdf-page-tools]');
  const readerToolsBox = await readerNavigation.boundingBox();
  const readerPage = await readerPdf.locator('[data-pdf-page]').first().boundingBox();
  assert.ok(Math.abs(readerToolsBox.x - readerPage.x) < 10 && Math.abs(readerToolsBox.y - readerPage.y) < 10,
    'The reader anchors the controls to the top left of the page');
  await readerNavigation.locator('[data-page-next]').click();
  assert.equal(await readerNavigation.locator('[data-page-jump]').inputValue(), '2');
  assert.deepEqual(await readerNavigation.boundingBox(), readerToolsBox, 'The reader keeps page controls in place after a jump');
  assert.equal(await canvasNode().locator('[data-page-jump]').inputValue(), '1');
  await readerNavigation.locator('[data-page-prev]').click();
  await readerNavigation.locator('[data-page-jump]').fill('2');
  await page.keyboard.press('Escape');
  assert.equal(await readerNavigation.locator('[data-page-jump]').inputValue(), '1');
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'pdf-original');
  const readerSave = page.locator('[data-reader-heading] [data-pdf-save]');
  if (await readerSave.isEnabled()) await readerSave.click();
  await page.waitForFunction(() => document.querySelector('[data-reader-heading] [data-pdf-save]')?.disabled && document.querySelector('[data-reader-heading] [data-pdf-save-status]').textContent.includes('已保存'));
  assert.equal(await readerSave.isVisible(), false, 'The saved PDF releases its Save slot');
  assert.equal((await savedAnnotations()).length, 4);
  const heading = page.locator('[data-reader-heading]');
  assert.equal(await heading.locator('[data-structure-open], [data-document-freeze], [data-document-original]').count(), 0);
  const menu = await openDocumentMenu(heading);
  for (const action of ['data-structure-open', 'data-document-freeze', 'data-document-original']) {
    assert.ok(await menu.locator(`[role="menuitem"][${action}="pdf-original-att"]`).isVisible(), action);
  }
  const [download] = await Promise.all([page.waitForEvent('download'), menu.locator('[data-document-original]').click()]);
  await menu.waitFor({ state: 'detached' });
  assert.equal(download.suggestedFilename(), fixture.data.attachments[0].name);
  assert.equal((await readFile(await download.path())).toString('base64'), await savedPdf());
  check('PDF reader hides idle Save and downloads the saved revision from its own menu');
  await readerPdf.locator('[data-pdf-mode="highlight"]').click();
  await clickHighlight(readerPdf, first.id);
  await comment().locator('textarea').fill('不保存的修改');
  await comment().locator('textarea').press('Escape');
  assert.equal(await readerPdf.locator('[data-pdf-mode="comment"]').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await readerPdf.locator('[data-pdf-mode="read"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'pdf-original');
  check('Escape closes comment editing before comment mode and leaves the reader open');

  // Hold the generated PDF bytes so the reader can be closed mid-write.
  await holdPdfWrite();
  await clickHighlight(readerPdf, first.id);
  await comment().locator('textarea').fill('关闭阅读器时保存的评论');
  await comment().getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => typeof window.finishReaderPdfSave === 'function');
  await page.locator('[data-material-reader-close]').click();
  await page.waitForFunction(() => !window.__ui.getState().readerNodeId);
  const savingStatus = await canvasNode().locator('[data-pdf-save-status]').textContent();
  await page.evaluate(() => window.finishReaderPdfSave(true));
  await page.waitForFunction(id => window.__store.getState().nodes[0].data.attachments[0].pdfSavedAnnotations
    ?.find(mark => mark.id === id)?.comment === '关闭阅读器时保存的评论', first.id);
  assert.match(savingStatus, /保存中|正在保存/);
  assert.equal((await savedAnnotations()).find(mark => mark.id === first.id).comment, '关闭阅读器时保存的评论');
  check('Closing the reader keeps its explicit PDF save running and the canvas reports its progress');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('pdf-original', { attachmentId: 'pdf-original-att' }));
  await readerPdf.locator('[data-pdf-page]').first().waitFor();

  // An application close during a failed explicit write must retain the draft and report the file.
  await holdPdfWrite();
  await clickHighlight(readerPdf, first.id);
  await preview().locator('[data-pdf-edit-comment]').click();
  await comment().locator('textarea').fill('等待重试的评论');
  await comment().getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => typeof window.finishReaderPdfSave === 'function');
  await page.locator('[data-material-reader-close]').click();
  await page.waitForFunction(() => !window.__ui.getState().readerNodeId);
  assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true);
  const exit = page.locator('[data-window-exit]');
  await settle();
  assert.equal(await exit.count(), 0, 'A pending PDF write waits without a prompt');
  await page.evaluate(() => window.finishReaderPdfSave(false));
  await page.waitForFunction(async () => {
    const { getExitPdfFailures } = await import('/src/lib/pdf-document-cache.ts');
    return getExitPdfFailures().some(doc => doc.attachmentId === 'pdf-original-att' && doc.error === 'document.writeFailed');
  });
  await exit.getByRole('alert').filter({ hasText: fixture.data.attachments[0].name }).waitFor();
  await exit.getByRole('button', { name: '返回文档' }).click();
  await exit.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'pdf-original');
  if (!await comment().isVisible()) await clickHighlight(readerPdf, first.id);
  assert.equal(await comment().locator('textarea').inputValue(), '等待重试的评论');
  assert.equal((await savedAnnotations()).find(mark => mark.id === first.id).comment, '关闭阅读器时保存的评论');
  await comment().locator('textarea').press('Escape');
  check('A failed PDF write during window close reports its document and keeps the comment available for retry');
  await page.setViewportSize({ width: 900, height: 750 });
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await page.screenshot({ path: `${output}/reader-pdf-narrow-dark.png` });

  const viewer = await context.newPage();
  const shareUrl = await page.evaluate(async () => {
    const { buildViewerLink } = await import('/src/lib/viewer.ts');
    const state = window.__store.getState();
    return buildViewerLink(state.nodes, state.edges);
  });
  await viewer.goto(`${appUrl}/${new URL(shareUrl).hash}`, { waitUntil: 'domcontentloaded' });
  await viewer.waitForFunction(() => window.__ui && window.__rf && window.__store);
  await viewer.locator('[data-pdf-fallback]').waitFor();
  assert.equal(await viewer.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].content), '');
  assert.equal(await viewer.locator('[data-pdf-mode], [data-pdf-erasable]').count(), 0);
  assert.equal(await viewer.locator('[data-pdf-page]').count(), 0);
  assert.match(await viewer.locator('[data-pdf-fallback-text]').textContent(), /Original source text/);
  assert.match(await viewer.locator('[data-pdf-fallback-annotations]').textContent(), /关闭阅读器时保存的评论/);
  assert.match(await viewer.locator('[data-pdf-fallback-annotations]').textContent(), /扫描页位置评论/);
  assert.equal(await viewer.locator('[data-pdf-fallback] textarea').count(), 0);
  await viewer.evaluate(() => window.__ui.getState().setReaderNodeId('pdf-original', { attachmentId: 'pdf-original-att' }));
  await viewer.locator('[data-reader-body] [data-pdf-fallback]').waitFor();
  assert.match(await viewer.locator('[data-reader-body] [data-pdf-fallback-annotations]').textContent(), /扫描页位置评论/);
  assert.equal(await viewer.locator('[data-reader-body] [data-pdf-mode], [data-reader-edit-toggle]').count(), 0);
  await viewer.screenshot({ path: `${output}/share-pdf-fallback.png` });
  await viewer.close();
  check('real share links without PDF bytes show extracted text and saved annotations read-only in cards and readers');
  await page.evaluate(node => {
    const attachment = { ...node.data.attachments[0], id: 'pdf-missing-att', content: '', contentInVault: false };
    window.__ui.getState().setReaderNodeId(null);
    window.__store.setState({ nodes: [{ ...node, id: 'pdf-missing', data: { ...node.data, attachments: [attachment] } }], edges: [] });
  }, fixture);
  const missing = page.locator('[data-pdf-document="pdf-missing-att"]');
  await missing.locator('[data-pdf-fallback]').waitFor();
  assert.equal(await missing.locator('[data-pdf-mode]').count(), 0);
  assert.equal(await missing.locator('[data-pdf-page]').count(), 0);
  assert.match(await missing.locator('[data-pdf-fallback-text]').textContent(), /Original source text/);
  check('missing local PDF originals also disable annotation creation and retain readable fallback text');

  // Keep the last-page ruler handle of the full-height fixture on screen.
  await page.setViewportSize({ width: 1500, height: 1050 });
  const longPdf = await PDFDocument.create();
  for (let i = 1; i <= 530; i++) {
    const sheet = longPdf.addPage(i === 530 ? [450, 1100] : i === 1 ? [540, 960] : [960, 540]);
    if (i === 1) sheet.setRotation(degrees(90));
    sheet.drawText(`Page ${i}`, { x: 40, y: 80 });
  }
  const longBytes = Buffer.from(await longPdf.save());
  await page.evaluate(({ node, content, size }) => {
    const att = { ...node.data.attachments[0], id: 'long-pdf-att', content, size, numPages: 530,
      pdfAnnotations: [{ id: 'end-mark', page: 530, kind: 'highlight', rects: [[0.2, 0.8, 0.3, 0.04]], color: '#ffcc00' }] };
    window.__store.setState({ nodes: [{ ...node, id: 'long-pdf', data: { ...node.data, attachments: [att] } }], edges: [] });
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  }, { node: fixture, size: longBytes.length, content: longBytes.toString('base64') });
  const book = page.locator('.react-flow__node[data-id="long-pdf"]');
  await book.locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  assert.equal(await book.locator('[data-pdf-page]').count(), 530);
  assert.ok(await book.locator('[data-pdf-sized]').count() < 12, 'Opening the file must not request 530 page geometries');
  const jump = await book.evaluate(async element => {
    const { peekPdfDocument, pdfDocumentKey } = await import('/src/lib/pdf-document-cache.ts');
    const node = window.__store.getState().nodes.find(item => item.id === 'long-pdf');
    const attachment = node.data.attachments[0];
    const key = pdfDocumentKey(window.__projects.getState().activeId, node.id, attachment.id);
    const resource = peekPdfDocument(key, attachment);
    const doc = resource.document;
    const getPage = doc.getPage;
    const viewport = element.querySelector('.pdf-page-viewport');
    const centrePage = number => {
      const sheet = element.querySelector(`[data-page="${number}"]`);
      const rect = sheet.getBoundingClientRect(), view = viewport.getBoundingClientRect();
      viewport.scrollTop += (rect.top + rect.bottom - view.top - view.bottom) / 2 * viewport.offsetHeight / view.height;
      return sheet;
    };
    const until = async (condition, failure) => {
      const deadline = performance.now() + 15000;
      while (!condition()) {
        if (performance.now() > deadline) throw new Error(failure);
        await new Promise(requestAnimationFrame);
      }
    };

    // Hold two real page replies across separate jumps. Even a responsive
    // PDF worker can deliver a result after its page has left the viewport.
    const abandoned = [80, 160];
    const held = new Set();
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    let observeTarget = false, firstRequest;
    doc.getPage = async function (number) {
      if (observeTarget) firstRequest ??= number;
      const sheet = await getPage.call(this, number);
      if (abandoned.includes(number)) {
        held.add(number);
        await gate;
      }
      return sheet;
    };
    try {
      for (const number of abandoned) {
        centrePage(number);
        await until(() => held.has(number), `Page ${number} never acquired a render slot`);
      }
      observeTarget = true;
      const target = centrePage(20);
      await until(() => target.querySelector('.tdag-textlayer span'), 'Page 20 could not render while abandoned page replies were held');
      resume();
      // Let both late continuations run before inspecting their effects.
      await new Promise(requestAnimationFrame);
      const latePages = abandoned.filter(number => resource.pageRatios.has(number) || resource.pages.has(number));
      viewport.scrollTop = 0;
      return { firstRequest, latePages };
    } finally {
      resume();
      doc.getPage = getPage;
    }
  });
  assert.equal(jump.firstRequest, 20, 'A cold jump must request the centred page before the overscan pages');
  assert.deepEqual(jump.latePages, [], 'Abandoned page replies must not size or cache obsolete pages');
  await book.locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  check('A cold jump renders the visible page first while two abandoned replies are pending and discards both late results');
  const lastPage = book.locator('[data-pdf-page][data-page="530"]');
  const pageRatio = element => parseFloat(element.style.height) / parseFloat(element.style.width);
  assert.equal(await lastPage.getAttribute('data-pdf-sized'), null, 'An estimated page remains unmeasured');
  assert.ok(Math.abs(await lastPage.evaluate(pageRatio) - 540 / 960) < 0.001,
    'Unvisited pages use the displayed orientation of the first page');
  await book.locator('[data-overview-ruler-mark]').click();
  await book.locator('[data-page="530"] .tdag-textlayer span').first().waitFor();
  assert.ok(await lastPage.evaluate(element => element.hasAttribute('data-pdf-sized')));
  assert.ok(Math.abs(await lastPage.evaluate(pageRatio) - 1100 / 450) < 0.001,
    'Visiting a different page size replaces its estimate with its own ratio');
  await page.waitForFunction(() => {
    const node = document.querySelector('.react-flow__node[data-id="long-pdf"]');
    const viewport = node.querySelector('.pdf-page-viewport').getBoundingClientRect();
    const mark = node.querySelector('[data-pdf-annotation="end-mark"]').getBoundingClientRect();
    return mark.top >= viewport.top && mark.bottom <= viewport.bottom && !node.querySelector('[data-page="1"] canvas');
  });
  const loadedPages = await book.locator('[data-pdf-sized]').count();
  const canvases = await book.locator('.pdf-document-page canvas').count();
  assert.ok(loadedPages < 16 && canvases < 10, 'A jump to the last page must skip the intervening pages');
  await book.locator('.pdf-page-viewport').evaluate(viewport => { viewport.scrollTop = 0; });
  await book.locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  assert.equal(await book.locator('[data-page="530"] canvas').count(), 0);
  check(`530-page PDF jumps to a highlighted area and back with ${loadedPages} measured pages and ${canvases} mounted canvas(es) at the destination`);
  const fallback = await page.evaluate(async attachment => {
    const { acquirePdfDocument, releasePdfDocument, peekPdfDocument, pdfDocumentKey } = await import('/src/lib/pdf-document-cache.ts');
    const projectId = window.__projects.getState().activeId;
    const node = window.__store.getState().nodes.find(item => item.id === 'long-pdf');
    const open = peekPdfDocument(pdfDocumentKey(projectId, node.id, node.data.attachments[0].id), node.data.attachments[0]);
    const proto = Object.getPrototypeOf(open.document);
    const getPage = proto.getPage;
    let failedFirstPage = false;
    proto.getPage = function (number) {
      if (number === 1 && this !== open.document) {
        failedFirstPage = true;
        return Promise.reject(new Error('Unreadable first page'));
      }
      return getPage.call(this, number);
    };
    const resource = acquirePdfDocument(pdfDocumentKey(projectId, 'unreadable-first-page', attachment.id), attachment);
    try {
      const { doc } = await resource.promise;
      const pageTwo = await doc.getPage(2);
      return { failedFirstPage, estimated: resource.pageRatios.has(1), readablePage: pageTwo.pageNumber };
    } finally {
      proto.getPage = getPage;
      releasePdfDocument(resource);
    }
  }, fixture.data.attachments[0]);
  assert.deepEqual(fallback, { failedFirstPage: true, estimated: false, readablePage: 2 });
  check('Missing geometry on the first page preserves access to later PDF pages');
  assert.deepEqual(errors, []); assert.deepEqual(writes, []);
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes, failure: String(error) }, null, 2));
  throw error;
} finally { await close(); }
