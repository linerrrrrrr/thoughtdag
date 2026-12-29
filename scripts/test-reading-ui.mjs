// An isolated synthetic PDF exercises the same reading record on both surfaces.
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const lines = ['The first chapter is optional.', 'Keep the row and replace the value.'];
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Courier);
for (const line of lines) {
  pdf.addPage([500, 520]).drawText(line, { x: 45, y: 345, font, size: 14 });
}
const bytes = Buffer.from(await pdf.save());
const file = { id: 'paper', name: 'Data.pdf', type: 'application/pdf', numPages: 2,
  size: bytes.length, content: bytes.toString('base64'), extractedText: lines.join('\n\n'), pdfHighlightsIndexed: true };

await withInteractionApp(async (page, settle) => {
  const reader = page.locator('[data-material-reader]');
  const menu = page.locator('[data-reading-menu]');
  const mode = menu.locator('[data-reading-mode]');
  const openMenu = () => reader.locator('[data-reading-entry]').click();
  const closeReader = () => reader.locator('[data-material-reader-close]').click();
  const drag = async (a, b, y) => {
    await page.mouse.move(a, y);
    await page.mouse.down();
    await page.mouse.move(b, y, { steps: 20 });
    await page.mouse.up();
    await settle();
  };
  const recordKey = await page.evaluate(async file => {
    const load = window.__importLive;
    const { internAttachment } = await load('/src/lib/attachment-vault.ts');
    const { buildContentNode } = await load('/src/lib/content.ts');
    const { readingSource } = await load('/src/lib/reading/sources.ts');
    const { recordKey } = await load('/src/lib/reading/model.ts');
    const node = buildContentNode('file', { x: 0, y: 0 });
    node.id = 'material';
    node.data.attachments = [await internAttachment(file)];
    const source = readingSource(node.id, node.data);
    const passage = source.parts.find(part => part.page === 2);
    window.__store.setState({ nodes: [node], edges: [], readingRecords: {} });
    await window.__rf.setViewport({ x: 80, y: 90, zoom: .75 });
    window.__ui.getState().setReaderNodeId(node.id, {
      attachmentId: file.id, page: 2, passageText: passage.text, passageStart: passage.start,
    });
    return recordKey(source);
  }, file);
  const record = () => page.evaluate(key => window.__store.getState().readingRecords[key] ?? {}, recordKey);
  const sheet = reader.locator('[data-pdf-page][data-page="2"]');
  await sheet.locator('.tdag-textlayer span').first().waitFor();
  await openMenu();
  await mode.click();
  await settle();
  await openMenu();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await reader.waitFor();
  const r = await sheet.boundingBox();
  const x = r.x + r.width * 45 / 500, end = x + r.width * (lines[1].length * 8.4) / 500;
  const y = r.y + r.height * (520 - 345 - 5) / 520;
  for (let i = 0; i < 2; i++) await drag(x + 1, end - 1, y);
  const after = await record();
  assert.equal(after.gestures, 2);
  assert.equal(after.reads[0].text, lines[1]);
  assert.equal(after.reads[0].count, 2);
  assert.equal(after.reads[0].page, 2);
  assert.equal(after.reads[0].surface, 'detail');
  assert.equal(await page.locator('[data-reading-menu],[data-reader-clip-markdown]').count(), 0);
  await page.mouse.click(x + 20, y);
  await page.mouse.click(x + 70, y, { delay: 520 });
  const started = await page.evaluate(() => performance.now());
  await page.mouse.move(x + 125, y);
  await page.waitForTimeout(1360);
  await page.mouse.move(16, 16);
  const elapsed = await page.evaluate(() => performance.now()) - started;
  const observed = await record();
  assert.equal(observed.gestures, 4);
  for (const kind of ['click', 'hold']) assert.ok(observed.reads.some(m => m.kind === kind), kind);
  const dwell = observed.reads.find(m => m.kind === 'dwell' && m.page === 2);
  assert.ok(dwell && dwell.ms >= 1200 && dwell.ms <= Math.min(30000, Math.ceil(elapsed)),
    `Expected a timed hover on page 2, got ${dwell?.ms} ms in ${elapsed} ms`);
  await openMenu();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true', 'Closing the menu keeps reading active');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await reader.waitFor();
  await openMenu();
  assert.equal(await mode.getAttribute('aria-pressed'), 'false', 'The second Escape exits reading only');
  assert.equal(await menu.locator('[data-reading-log][open]').count(), 0);
  await menu.locator('[data-reading-log] summary').click();
  await menu.locator('[data-reading-log][open]').waitFor();
  const search = menu.getByRole('searchbox');
  await search.fill('absent');
  assert.equal(await menu.locator('[data-reading-words]').count(), 0);
  await search.fill('row');
  const hit = menu.locator('[data-reading-words] button');
  await hit.waitFor();
  assert.equal(await hit.count(), 1);
  assert.match(await hit.innerText(), /Keep the row/);
  assert.ok((await hit.innerText()).includes((dwell.ms / 1000).toFixed(1)), 'The word shows its dwell time in seconds');
  await hit.click();
  await menu.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => [...(CSS.highlights.get('ruler-destination') ?? [])]
    .filter(range => range.startContainer.parentElement?.closest('[data-page="2"]')).join('') === 'row');
  assert.equal((await record()).gestures, observed.gestures, 'Returning to a passage does not record another pass');
  await openMenu();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  await menu.locator('[data-reading-pause]').click();
  const paused = await record();
  assert.equal(paused.paused, true);
  assert.equal(await mode.count(), 0);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await reader.waitFor();
  await page.mouse.move(x + 125, y);
  await page.waitForTimeout(1360);
  await page.mouse.move(16, 16);
  assert.deepEqual(await record(), paused, 'Hover is inactive while paused');
  await page.evaluate(async () => { await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  assert.deepEqual(await record(), paused);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('material', { attachmentId: 'paper' }));
  await openMenu();
  await menu.locator('[data-reading-pause]').click();
  assert.equal((await record()).paused, false);
  await menu.locator('[data-reading-resume]').click();
  await menu.waitFor({ state: 'hidden' });
  await sheet.locator('.tdag-textlayer span').first().waitFor();
  console.log('PASS layered Escape, repeat, click, hold, dwell time, word search, pause and resume after reload');

  const archive = await page.evaluate(async key => {
    const { buildCanvasBackup } = await window.__importLive('/src/lib/export.ts');
    const project = { id: null, name: 'Reading export test' };
    const graph = window.__store.getState();
    const personal = await buildCanvasBackup(project, graph);
    const shared = await buildCanvasBackup(project, graph, { sharedReadonly: true });
    return { saved: personal.readingRecords?.[key], sharedRecords: 'readingRecords' in shared };
  }, recordKey);
  assert.deepEqual(archive, { saved: await record(), sharedRecords: false });
  console.log('PASS personal backups retain readings, shared copies omit them');

  await closeReader();
  await page.evaluate(async () => {
    const { nodes } = window.__store.getState();
    const material = nodes.find(node => node.id === 'material');
    window.__store.setState({ nodes: [{ ...material, position: { x: 0, y: 0 }, width: 420, height: 480 }],
      edges: [], selectedNodeId: null, selectedNodeIds: [] });
    window.__ui.getState().setCanvasDetail('full');
    await window.__rf.setViewport({ x: 115, y: 65, zoom: 1.05 });
  });
  const compact = page.locator('.react-flow__node[data-id="material"] [data-pdf-page][data-page="2"]');
  await compact.locator('.tdag-textlayer span').first().waitFor();
  await compact.evaluate(el => {
    const parent = el.closest('.pdf-page-viewport');
    parent.scrollTop = parent.scrollHeight;
  });
  await page.waitForTimeout(550);
  const before = await record();
  const box = await compact.boundingBox();
  const left = box.x + box.width * 45 / 500;
  await drag(left + 1, left + box.width * lines[1].length * 8.4 / 500 - 1, box.y + box.height * 170 / 520);
  const selected = () => page.evaluate(() => getSelection().toString().trim());
  assert.equal(await selected(), lines[1]);
  const initialWidth = await compact.locator('canvas').evaluate(el => el.width);
  await page.evaluate(() => window.__rf.setViewport({ x: 115, y: 45, zoom: 2.1 }));
  await page.waitForFunction(initial => {
    const bitmap = document.querySelector('.react-flow__node[data-id="material"] [data-page="2"] canvas');
    return bitmap && bitmap.width > initial && bitmap.width >= bitmap.getBoundingClientRect().width - 2;
  }, initialWidth);
  assert.equal(await selected(), lines[1], 'A sharper bitmap must preserve the live text range');
  const current = await record();
  assert.equal(current.gestures, before.gestures + 1);
  assert.equal(current.reads.find(m => m.text === lines[1] && m.kind === 'drag').count, 3);
  assert.equal(current.reads.find(m => m.text === lines[1] && m.kind === 'drag').surface, 'node');
  assert.equal(await page.locator('[data-material-reader],[data-reader-clip-markdown]').count(), 0);
  console.log('PASS node and reader share passage counts, zoom sharpens the PDF without clearing the selection');

  // Import a mixed legacy file through the product boundary. A personal copy
  // retains material gestures only, and neither copy carries retired content.
  const original = 'Keep the original study notes and private-label examples.';
  const restored = await page.evaluate(async original => {
    const load = window.__importLive;
    const { buildContentNode } = await load('/src/lib/content.ts');
    const { importNativeCanvas, buildCanvasBackup } = await load('/src/lib/export.ts');
    const { readingSource } = await load('/src/lib/reading/sources.ts');
    const { recordKey } = await load('/src/lib/reading/model.ts');
    const note = buildContentNode('markdown', { x: 0, y: 0 });
    note.data.question = original;
    note.data.study = { kind: 'plan', conversation: [{ user: 'private-plan' }] };
    note.data.studyCards = [{ id: 'card', answer: 'private-answer' }];
    const key = recordKey(readingSource(note.id, note.data));
    const mark = { text: 'Keep', start: 0, count: 2, ms: 370, at: 100 };
    const legacy = { nodes: [note], edges: [], studyNotebooks: { draft: { text: 'private-note' } },
      studyRecords: { [key]: { gestures: 2, reads: [{ ...mark, kind: 'drag' },
        { ...mark, kind: 'dwell', ms: 1700 }, { ...mark, kind: 'copy', text: 'private-copy' }] } } };
    const imported = await importNativeCanvas(new File([JSON.stringify(legacy)], 'legacy.thoughtdag.json'), { quiet: true });
    const graph = window.__store.getState();
    const project = { id: null, name: 'Imported' };
    const personal = await buildCanvasBackup(project, graph);
    const shared = await buildCanvasBackup(project, graph, { sharedReadonly: true });
    const copies = [graph, personal, shared];
    return { imported, texts: copies.map(copy => copy.nodes[0].data.question), count: personal.readingRecords?.[key]?.gestures,
      marks: personal.readingRecords?.[key]?.reads.map(m => [m.kind, m.ms]),
      retiredFields: copies.flatMap(copy => [
        ...['studyRecords', 'studyNotebooks'].filter(key => Object.hasOwn(copy, key)),
        ...['study', 'studyCards'].filter(key => Object.hasOwn(copy.nodes[0].data, key)),
      ]),
      sharedRecords: 'readingRecords' in shared };
  }, original);
  assert.deepEqual(restored, { imported: 'imported', texts: [original, original, original], count: 2,
    marks: [['drag', 370], ['dwell', 1700]], retiredFields: [], sharedRecords: false });
  console.log('PASS old files keep original text, reading counts and dwell time without exporting retired data');
});
