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
  const node = page.locator('.react-flow__node[data-id="material"]');
  const card = page.locator('[data-history-card]');
  const paper = reader.locator('[data-reading-paper]');
  const openReview = async (host, count) => {
    await host.locator('[data-document-more]').click();
    await page.locator('[data-review-entry]').click();
    await card.locator('[data-total-count="' + count + '"]').waitFor();
    await host.locator('[data-reading-return]').waitFor();
    assert.equal(await card.locator('[data-reading-mode]').count(), 0, 'Tracking does not require a mode');
  };
  const exitReview = async host => {
    await host.locator('[data-reading-return]').click();
    await card.waitFor({ state: 'detached' });
    await settle();
  };
  const openLog = async () => {
    await card.locator('[data-reading-log] summary').click();
    await card.locator('[data-reading-log][open]').waitFor();
  };
  const closeReader = () => reader.locator('[data-material-reader-close]').click();
  const selected = () => page.evaluate(() => getSelection().toString().trim());
  // The same endpoint on both surfaces, independent of the document and canvas zoom.
  const lineBounds = async sheet => {
    const layer = sheet.locator('.tdag-textlayer');
    const first = layer.locator('span').first();
    await first.waitFor();
    await first.evaluate(el => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    await settle();
    await first.waitFor();
    return layer.evaluate(el => {
      const range = document.createRange();
      const glyph = offset => {
        for (const span of el.querySelectorAll('span')) {
          const node = span.firstChild;
          if (!node?.length) continue;
          if (offset >= node.length) { offset -= node.length; continue; }
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          return range.getBoundingClientRect();
        }
        throw Error('Synthetic PDF text was not rendered');
      };
      const first = glyph(0), last = glyph(el.textContent.length - 1), r = glyph(el.textContent.indexOf('row'));
      return { left: first.left + 1, right: last.right - 1, stop: r.right - 1, y: first.top + first.height / 2 };
    });
  };
  const drag = async (sheet, rest = false) => {
    const { left, right, stop, y } = await lineBounds(sheet);
    await page.mouse.move(left, y);
    await page.mouse.down();
    if (rest) {
      await page.mouse.move(stop, y, { steps: 8 });
      await page.waitForFunction(() => getSelection().toString().endsWith('r'));
      await page.waitForTimeout(600);
    }
    await page.mouse.move(right, y, { steps: 20 });
    await page.mouse.up();
    await settle();
    assert.equal(await selected(), lines[1]);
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
  await paper.locator('[data-action=guide]').waitFor();
  assert.equal(await paper.locator('[data-action=guide]').getAttribute('aria-pressed'), 'true');
  const { stop, y } = await lineBounds(sheet);
  await page.mouse.move(stop, y);
  await page.waitForTimeout(1360);
  await page.mouse.move(16, 16);
  assert.deepEqual(await record(), {}, 'A resting pointer never provides reading evidence');

  await drag(sheet, true);
  await drag(sheet);
  const after = await record();
  const mark = after.reads.find(m => m.kind === 'drag');
  assert.equal(after.gestures, 2);
  assert.equal(mark.text, lines[1]);
  assert.equal(mark.count, 2);
  assert.equal(mark.page, 2);
  assert.equal(mark.surface, 'detail');
  const dwell = after.reads.find(m => m.kind === 'dwell' && m.page === 2);
  assert.equal(dwell.text, 'r');
  assert.ok(dwell.ms >= 500 && dwell.ms <= 30000, 'Dwell requires holding the moving end of the selection');
  assert.deepEqual(after.pdfJournal.map(([, , , e]) => e.kind), ['tip', 'drag', 'drag']);
  await page.waitForTimeout(320);
  assert.deepEqual(await record(), after, 'The selection remains visible without accruing time after mouseup');
  assert.equal(await page.locator('[data-reading-menu]').count(), 0);
  await page.locator('[data-reader-clip-markdown]').waitFor();

  await openReview(reader, 2);
  assert.equal(await card.locator('[data-total-days]').getAttribute('data-total-days'), '1');
  assert.equal(Number(await card.locator('[data-total-seconds]').getAttribute('data-total-seconds')), dwell.ms / 1000);
  await card.locator('[data-total-count]').click();
  await reader.locator('[data-heat-layer="2"] [data-value="2"]').first().waitFor();
  await card.locator('[data-breakdown]').click();
  await card.locator('[data-time-source=tip]').waitFor();
  await page.keyboard.press('Escape');
  await card.locator('[data-chart-plot]').waitFor();
  await page.keyboard.press('Escape');
  await card.waitFor({ state: 'hidden' });
  await reader.locator('[data-reading-return]').waitFor();
  await page.keyboard.press('Escape');
  await reader.locator('[data-reading-return]').waitFor({ state: 'hidden' });
  await reader.waitFor();
  assert.deepEqual(await record(), after, 'Reviewing a heatmap does not record activity');

  await openReview(reader, 2);
  assert.equal(await card.locator('[data-reading-log][open]').count(), 0);
  await openLog();
  const search = card.getByRole('searchbox');
  await search.fill('absent');
  assert.equal(await card.locator('[data-reading-words]').count(), 0);
  await search.fill('r');
  await card.locator('[data-reading-words] button').first().waitFor();
  assert.ok((await card.locator('[data-reading-words]').innerText()).includes((dwell.ms / 1000).toFixed(1)),
    'The endpoint shows its measured dwell time in seconds');
  await search.fill('row');
  const hit = card.locator('[data-reading-words] button');
  await hit.waitFor();
  assert.equal(await hit.count(), 1);
  assert.match(await hit.innerText(), /Keep the row/);
  await hit.click();
  await card.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => [...(CSS.highlights.get('ruler-destination') ?? [])]
    .filter(range => range.startContainer.parentElement?.closest('[data-page="2"]')).join('') === 'row');
  assert.deepEqual(await record(), after, 'Returning to a passage does not record another pass');

  // Move the frame over the text, pin it, then switch to the lens.
  const frame = page.locator('[data-focus-guide]');
  await frame.waitFor();
  await settle();
  const row = await lineBounds(sheet);
  const guide = await frame.boundingBox();
  const center = guide.x + guide.width / 2;
  await page.mouse.click(center, guide.y + guide.height / 2);
  await page.locator('[data-focus-guide][data-follow]').waitFor();
  await page.mouse.move(center, row.y, { steps: 5 });
  await page.mouse.click(center, row.y);
  await page.waitForTimeout(430);
  await paper.locator('[data-action=wave]').click();
  await paper.locator('[data-wave-tools]').waitFor();
  const line = await lineBounds(sheet);
  await page.mouse.click(line.left + 1, line.y);
  await reader.locator('[data-wave-position="2:0"]').waitFor();
  await page.keyboard.press('ArrowRight');
  // English steps are whole words, with positions in the compact page index.
  await reader.locator('[data-wave-position="2:4"]').waitFor();
  await paper.locator('[data-reading-lens]').first().waitFor();
  await page.waitForTimeout(420);
  await openReview(reader, 2);
  const guided = await record();
  assert.deepEqual(guided.pdfProgress, { aid: 'wave', bookmark: { page: 2, a: 4 } });
  assert.equal(guided.gestures, 2, 'Advancing the lens is not a selection');
  const events = guided.pdfJournal.map(row => row[3]);
  const framed = events.find(e => e.kind === 'frame');
  assert.deepEqual(framed.spans, [[2, 0, 29]]);
  assert.ok(framed.ms >= 400, 'The frame records time while pinned over text');
  const steps = events.filter(e => e.kind === 'advance');
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].spans, [[2, 4, 7]]);
  assert.equal(steps[0].surface, 'detail');
  const rest = events.find(e => e.kind === 'wave-rest');
  assert.equal(rest.pass, steps[0].pass);
  assert.deepEqual(rest.spans, steps[0].spans);
  assert.ok(rest.ms >= 400);
  const measured = dwell.ms + framed.ms + steps[0].ms + rest.ms;
  assert.equal(Number(await card.locator('[data-total-seconds]').getAttribute('data-total-seconds')), measured / 1000,
    'Time includes endpoint, frame, lens movement and lens rest without counting the drag duration');
  await card.locator('[data-reading-pause]').click();
  const paused = await record();
  assert.equal(paused.paused, true);
  await exitReview(reader);
  // A tap during the width change resumes from the saved word, even before PDF.js repaints.
  await reader.locator('[data-wave-position="2:4"]').waitFor();
  await page.keyboard.press('ArrowRight');
  await reader.locator('[data-wave-position="2:7"]').waitFor();
  await page.waitForTimeout(420);
  await drag(sheet, true);
  assert.deepEqual(await record(), paused, 'Paused reading changes neither activity nor the saved position');
  await page.evaluate(async () => { await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  assert.deepEqual(await record(), paused);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('material', { attachmentId: 'paper' }));
  await reader.locator('[data-wave-position="2:4"]').waitFor();
  await openReview(reader, 2);
  await card.locator('[data-reading-pause]').click();
  assert.equal((await record()).paused, false);
  await card.locator('[data-reading-resume]').click();
  await card.waitFor({ state: 'hidden' });
  await sheet.locator('.tdag-textlayer span').first().waitFor();
  assert.equal((await record()).gestures, 2);
  console.log('PASS three reading methods, layered Escape, search, heatmap, pause and reload');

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
  await drag(compact);
  const initialWidth = await compact.locator('canvas.pdf-document-canvas').evaluate(el => el.width);
  await page.evaluate(() => window.__rf.setViewport({ x: 115, y: 45, zoom: 2.1 }));
  await page.waitForFunction(initial => {
    const bitmap = document.querySelector('.react-flow__node[data-id="material"] [data-page="2"] canvas.pdf-document-canvas');
    return bitmap && bitmap.width > initial && bitmap.width >= bitmap.getBoundingClientRect().width - 2;
  }, initialWidth);
  assert.equal(await selected(), lines[1], 'A sharper bitmap must preserve the live text range');
  const current = await record();
  assert.equal(current.gestures, before.gestures + 1);
  assert.equal(current.reads.find(m => m.text === lines[1] && m.kind === 'drag').count, 3);
  assert.equal(current.reads.find(m => m.text === lines[1] && m.kind === 'drag').surface, 'node');
  assert.equal(await page.locator('[data-material-reader],[data-reader-clip-markdown]').count(), 0);
  console.log('PASS node and reader share passage counts, zoom sharpens the PDF without clearing the selection');

  await page.evaluate(() => window.__rf.setViewport({ x: 760, y: 85, zoom: 1 }));
  await settle();
  await openReview(node, 3);
  assert.equal(await card.getAttribute('data-reading-stats'), 'document');
  assert.equal(Number(await card.locator('[data-total-seconds]').getAttribute('data-total-seconds')), measured / 1000,
    'The node shares measured time with the reader');
  await node.locator('[data-reading-slot][data-side-placement=left]').waitFor();
  await card.locator('[data-total-count]').click();
  await node.locator('[data-heat-layer="2"] [data-value="3"]').first().waitFor();
  const clear = async () => {
    await openLog();
    await card.getByRole('button', { name: '清除这份材料的记录' }).click();
    await page.getByRole('alertdialog').waitFor();
  };
  await clear();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  assert.deepEqual(await record(), current, 'Escape cancels clearing the document');
  await openReview(node, 3);
  await clear();
  await page.locator('[role=alertdialog] [data-button=danger]').click();
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  assert.deepEqual(await record(), { paused: false });
  await openReview(node, 0);
  assert.equal(await card.locator('[data-total-days]').getAttribute('data-total-days'), '0');
  assert.equal(await card.locator('[data-total-seconds]').getAttribute('data-total-seconds'), '0');
  assert.equal(await node.locator('[data-heat-layer]').count(), 0);
  await exitReview(node);
  console.log('PASS shared totals, attached card, clear cancellation, confirmed removal and reset');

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
