// Exercise native branch links on a synthetic conversation and a two-page PDF.
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const pdf = await PDFDocument.create();
const annotation = (id, lines, y) => {
  const sheet = pdf.addPage([480, 720]);
  const rects = lines.map((line, i) => {
    const top = y + i * 20;
    sheet.drawText(line, { x: 36, y: 720 - top - 12, size: 12 });
    return [36 / 480, top / 720, .84, 15 / 720];
  });
  return { id, page: pdf.getPageCount(), kind: 'highlight', color: '#ffdd22', rects, text: lines.join('\n'),
    textAligned: true, createdAt: '2026-01-01T00:00:00Z' };
};
const first = annotation('bridge', ['Start at the bridge.'], 96);
const last = annotation('review', [
  'Compare the two observation times before adding the numbers.',
  'If a flock disappears behind the reeds, record both counts.',
  'Write down when the birds reappear and where they land.',
  'Check the direction of travel against the earlier notes.',
  'Keep both entries if you cannot identify the flock.',
], 466);
const bytes = Buffer.from(await pdf.save());
// Creation order differs from page order. The list, pins and connected ruler should agree.
const file = { id: 'guide', type: 'application/pdf', name: 'Guide.pdf', size: bytes.length,
  content: bytes.toString('base64'), numPages: 2, pdfHighlightsIndexed: true,
  pdfAnnotations: [last, first], pdfSavedAnnotations: [last, first] };

await withInteractionApp(async page => {
  await page.evaluate(file => {
    const card = (id, x, y, height, data) => ({
      id, type: 'thought', position: { x, y }, width: 520, height, dragHandle: '.drag-handle',
      data: { question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
        detailLevel: 'full', highlightMode: 'tag', highlights: [], attachments: [], ...data },
    });
    const response = '沿湖岸分区记录。核对飞行方向。';
    const nodes = [
      card('answer', 0, 0, 410, { question: '怎样清点白鹭？', response, responses: [response],
        highlights: [{ id: 'area', text: '分区记录' }, { id: 'direction', text: '核对飞行方向' }] }),
      card('document', 600, 0, 545, { stepKind: 'file', attachments: [file] }),
      card('check', 0, 465, 340, { question: '如何核对？' }),
      card('start', 600, 590, 285, { question: '从哪里开始？' }),
    ];
    const branch = (id, source, target, sourceHandle) => ({ id, source, target, type: 'smoothstep',
      sourceHandle, targetHandle: 'in-left', data: { highlightPrompt: { before: '', after: '' } } });
    const edges = [branch('also', 'answer', 'start', 'ruler/text//direction/0'),
      branch('qa', 'answer', 'check', 'ruler/text//direction/0'),
      branch('pdf', 'document', 'start', 'ruler/mark/guide/bridge')];
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [],
      history: [{ nodes, edges }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setReaderMode('dock');
    ui.setReaderWidth(550);
  }, file);
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const answer = card('answer'), pdfCard = card('document');
  const resetCamera = () => setInitialCamera(page, { x: 100, y: 100, zoom: 1 });
  const link = '[data-highlight-branch-link]';
  const number = '[data-overview-ruler] [data-pdf-highlight-number]';
  const shape = el => {
    const css = getComputedStyle(el);
    return [css.padding, css.borderRadius, css.fontSize, css.lineHeight];
  };
  const checkBranch = async (target, edge, text) => {
    const panel = page.locator(`[data-focus-panel][data-focus-node-id="${target}"]`);
    await panel.waitFor();
    for (const surface of [card(target), panel]) {
      const bubble = surface.locator(`[data-highlight-branch-for="${edge}"]`);
      assert.equal(await bubble.textContent(), text, 'Only the saved branch prompt appears in the message');
      assert.equal(await bubble.evaluate(el => getComputedStyle(el).backgroundColor), highlightColor);
      assert.deepEqual(await bubble.evaluate(shape), await surface.locator('[data-conversation-user-message]').evaluate(shape));
    }
    await page.evaluate(() => {
      window.__ui.getState().setPanelOpen(false);
      window.__store.getState().setSelectedNodeId(null);
    });
    await panel.waitFor({ state: 'hidden' });
    await resetCamera();
  };

  await pdfCard.locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  await resetCamera();
  const highlightColor = await answer.locator('[data-ruler-kind="highlight"]').first()
    .evaluate(el => getComputedStyle(el).backgroundColor);
  await answer.locator('[data-highlight-disclosure]').click();
  const rows = answer.locator('.node-highlight-item');
  const chooser = rows.last().locator(link);
  await chooser.click();
  const choices = page.locator('[data-highlight-branch-target]');
  await choices.first().waitFor();
  assert.equal(await choices.count(), 2);
  assert.equal(await rows.first().locator(link).count(), 0);
  assert.equal(await answer.locator(number).count(), 0, 'PDF numbering stays off conversation rulers');
  await page.keyboard.press('Escape');
  await choices.first().waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-focus-panel]').count(), 0);
  await chooser.press('Enter');
  await page.locator('[data-highlight-branch-target="check"]').click();
  await checkBranch('check', 'qa', '核对飞行方向');
  console.log('PASS conversation branch chooser dismisses or opens the selected question with its native message');

  const toggle = pdfCard.locator('[data-pdf-highlight-toggle]');
  const items = pdfCard.locator('[data-pdf-highlight-list] li');
  assert.equal(await pdfCard.locator('[data-page="1"] [data-pdf-highlight-pin]').textContent(), '01');
  assert.deepEqual(await pdfCard.locator(number).allTextContents(), ['01'], 'Only linked PDF marks get ruler badges');
  await toggle.click();
  await items.first().waitFor();
  assert.deepEqual(await items.locator('.node-highlight-number').allTextContents(), ['01', '02']);
  assert.equal(await items.last().locator(link).count(), 0);
  await items.first().hover();
  await pdfCard.locator('[data-pdf-highlight-pin="1"][data-highlight-paired]').waitFor();
  assert.equal(await pdfCard.locator(number + '[data-highlight-paired]').count(), 1);
  const expand = items.last().locator('.node-highlight-toggle button');
  const lineCount = host => host.locator('[data-pdf-highlight-list] .node-highlight-passage').last()
    .evaluate(el => Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)));
  assert.equal(await lineCount(pdfCard), 2);
  await expand.click();
  assert.equal(await expand.getAttribute('aria-expanded'), 'true');
  assert.ok(await lineCount(pdfCard) >= 5, 'Expanded passage retains every line');
  await expand.click();
  assert.equal(await lineCount(pdfCard), 2);
  console.log('PASS PDF highlights share numbering and a multi-line excerpt expands and folds independently');

  // A rendered page can still be outside the scroll pane. Check the target ink, not just its presence.
  const jump = async (host, pane, mark) => {
    await host.locator(`[data-pdf-highlight-page="${mark.page}"]`).click();
    await page.waitForFunction(({ pane, id }) => {
      const viewport = document.querySelector(pane);
      const rect = viewport?.querySelector(`[data-pdf-annotation="${id}"]`)?.getBoundingClientRect();
      const bounds = viewport?.getBoundingClientRect();
      const bar = viewport?.querySelector('.pdf-document-controls')?.getBoundingClientRect();
      return rect?.height && rect.top >= (bar?.bottom ?? bounds.top) && rect.bottom <= bounds.bottom;
    }, { pane, id: mark.id });
  };
  await jump(pdfCard, '.react-flow__node[data-id="document"] .pdf-page-viewport', last);
  assert.equal(await pdfCard.locator('[data-page="2"] [data-pdf-highlight-pin]').textContent(), '02');
  await items.first().locator(link).click();
  await checkBranch('start', 'pdf', first.text);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('document', { attachmentId: 'guide' }));
  const reader = page.locator('[data-material-reader]');
  await reader.locator('[data-pdf-highlight-toggle]').click();
  assert.equal(await lineCount(reader), 3);
  await jump(reader, '[data-reader-body]', last);
  await jump(pdfCard, '[data-reader-body]', first);
  await page.evaluate(() => {
    window.__ui.getState().setReaderNodeId(null);
    window.__store.setState(state => ({ nodes: state.nodes.map(node =>
      node.id === 'document' ? { ...node, width: 340, height: 120 } : node) }));
  });
  await reader.waitFor({ state: 'hidden' });
  await resetCamera();
  await jump(pdfCard, '.react-flow__node[data-id="document"] .pdf-page-viewport', last);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'A short card makes room for the destination');
  assert.ok(await toggle.evaluate(el => el === document.activeElement));
  console.log('PASS minimum-height cards fold the list and return focus to the disclosure');
  assert.deepEqual(await page.evaluate(() => window.__store.getState().edges.map(edge => edge.id)), ['also', 'qa', 'pdf']);
  console.log('PASS PDF page links reveal the annotated text in the card and reader without changing the graph');
});
