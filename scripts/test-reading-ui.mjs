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
    await card.locator(count ? '.rc-bin[data-visits="' + count + '"]' : '.rc-quiet').waitFor();
    await card.locator('[data-review-controls]').getByRole('slider').waitFor();
    assert.equal(await host.locator('[data-stats-toggle],.pdf-document-toolbar [data-review-controls]').count(), 0);
    assert.equal(await card.locator('[data-total-count],[data-total-days],[data-total-seconds],.rc-dates').count(), 0);
    assert.equal(await card.locator('[data-reading-mode]').count(), 0, 'Tracking does not require a mode');
  };
  const checkReviewClosed = async host => {
    await card.waitFor({ state: 'detached' });
    await host.locator('[data-reading-paper][data-heat]').waitFor({ state: 'detached' });
    assert.equal(await host.locator('[data-review-controls],[data-heat-layer],[data-heat-map]').count(), 0);
    await host.waitFor();
    await settle();
  };
  const exitReview = async host => {
    if (host === reader) await card.getByRole('button', { name: '关闭阅读记录', exact: true }).click();
    else await host.locator('[data-flow-fold]').click();
    await checkReviewClosed(host);
  };
  const openLog = async () => {
    await card.getByRole('tab', { name: '划读与停留次数' }).click();
    await card.getByRole('searchbox').waitFor();
    await card.locator('[data-review-controls]').getByRole('slider').waitFor();
    assert.equal(await card.locator('[data-reading-log] .reading-history, [data-reading-words]').count(), 0,
      'The PDF card does not list recent passages');
    assert.doesNotMatch(await card.locator('[data-reading-log]').innerText(), /最近记录|划读\s*\d+\s*次/);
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
  await paper.waitFor();
  const noAids = async () => {
    assert.equal(await reader.locator('[data-reading-tools],[data-wave-tools],[data-reading-lens],[data-wave-position]').count(), 0);
    assert.equal(await page.locator('[data-focus-guide]:visible').count(), 0);
  };
  await noAids();
  const { stop, y } = await lineBounds(sheet);
  await page.mouse.move(stop, y);
  await page.waitForTimeout(1360);
  await page.mouse.move(16, 16);
  assert.deepEqual(await record(), {}, 'A resting pointer never provides reading evidence');

  await drag(sheet, true);
  await page.keyboard.press('Control+c');
  assert.deepEqual(await record(), {}, 'Copying the selection also discards its temporary endpoint time');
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
  assert.equal(await card.locator('.hist-head [role=status]').count(), 0);
  assert.equal(await card.locator('.rc-bin[data-visits="2"]').count(), 1);
  assert.equal(Number(await card.locator('.rc-bin[data-today]').getAttribute('data-seconds')), dwell.ms / 1000);
  await card.locator('.rc-switch').getByRole('button', { name: '次数' }).click();
  const opacity = card.locator('[data-review-controls] input[type=range]');
  assert.equal(await opacity.inputValue(), '0');
  assert.equal(await reader.locator('[data-heat-layer]').count(), 0);
  await opacity.fill('32');
  await reader.locator('[data-heat-layer="2"] [data-value="2"]').first().waitFor();
  const originalOpacity = await opacity.inputValue();
  const overview = reader.locator('[data-heat-map] [data-overview]');
  await overview.waitFor();
  await opacity.press('Home');
  await reader.locator('[data-heat-layer]').waitFor({ state: 'detached' });
  assert.ok(await overview.isVisible());
  await opacity.fill(originalOpacity);
  await reader.locator('[data-heat-layer="2"] [data-value="2"]').first().waitFor();
  await card.locator('[data-time-source=tip]').waitFor();
  assert.ok(await card.locator('[data-chart-plot]').isVisible());
  assert.equal(Number(await card.locator('[data-time-source=tip]').getAttribute('data-ms')), dwell.ms);
  await openLog();
  assert.equal(await card.locator('[data-count-kind=selections] .rc-count-total').getAttribute('data-count'), '2');
  assert.equal(await card.locator('[data-kind=tip]').getAttribute('data-count'), '1');
  await card.getByRole('tab', { name: '阅读概览' }).click();
  await card.locator('[data-chart-plot]').waitFor();
  await page.keyboard.press('Escape');
  await checkReviewClosed(reader);
  assert.deepEqual(await record(), after, 'Reviewing a heatmap does not record activity');

  await openReview(reader, 2);
  assert.equal(await card.locator('[data-reading-log]').count(), 0);
  await openLog();
  const search = card.getByRole('searchbox');
  await search.fill('absent');
  assert.equal(await card.locator('[data-reading-words]').count(), 0);
  assert.ok(await card.getByText('未找到相符的段落').isVisible());
  await search.fill('r');
  await card.locator('[data-reading-words] button').first().waitFor();
  assert.equal(await card.locator('.reading-history').count(), 0, 'Search does not duplicate located passages');
  assert.equal(await card.getByText('未找到相符的段落').count(), 0);
  assert.ok((await card.locator('[data-reading-words]').innerText()).includes((dwell.ms / 1000).toFixed(1)),
    'The endpoint shows its measured dwell time in seconds');
  await search.clear();
  assert.equal(await card.locator('[data-reading-words], .reading-history, [data-reading-log] h3').count(), 0);
  assert.equal(await card.getByText('还没有划读或停留记录。').count(), 0);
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

  await noAids();
  await openReview(reader, 2);
  assert.equal(await card.locator('[data-action=guide]').getAttribute('aria-pressed'), 'true');
  // Move the frame over the text, pin it, then switch to the lens.
  const frame = page.locator('[data-focus-guide]');
  await frame.waitFor();
  await settle();
  const row = await lineBounds(sheet);
  const guide = await frame.boundingBox();
  const panel = await card.boundingBox();
  const center = guide.x + guide.width / 2;
  assert.ok(panel.x >= guide.x + guide.width, 'The statistics card leaves the docked paper readable');
  await page.mouse.click(center, guide.y + guide.height / 2);
  await page.locator('[data-focus-guide][data-follow]').waitFor();
  await page.mouse.move(center, row.y, { steps: 5 });
  await page.mouse.click(center, row.y);
  await page.waitForTimeout(430);
  const heatRow = card.locator('[data-review-controls]');
  const heatTop = (await heatRow.boundingBox()).y;
  await card.locator('[data-action=wave]').click();
  const lensSettings = card.locator('[data-action=wave-settings]');
  const popover = page.getByRole('dialog', { name: '逐字镜设置' });
  assert.equal(await page.locator('[data-wave-tools]').count(), 0);
  await lensSettings.click();
  await popover.waitFor();
  const lensBox = await popover.boundingBox();
  assert.ok(Math.abs(lensBox.x - panel.x) < 1 && Math.abs(lensBox.width - panel.width) < 1,
    'The text lens settings span the whole reading panel in the reader');
  assert.equal((await heatRow.boundingBox()).y, heatTop, 'Lens settings must not move the statistics');
  const gain = popover.locator('[data-zoom]');
  await gain.press('End');
  assert.equal(await gain.getAttribute('aria-valuetext'), '2.00×');
  await page.keyboard.press('Escape');
  await popover.waitFor({ state: 'detached' });
  assert.equal(await lensSettings.evaluate(el => document.activeElement === el), true);
  await lensSettings.click();
  assert.equal(await gain.inputValue(), '2');
  const line = await lineBounds(sheet);
  await page.mouse.click(line.left + 1, line.y);
  await popover.waitFor({ state: 'detached' });
  await reader.locator('[data-wave-position="2:0"]').waitFor();
  await page.keyboard.press('ArrowRight');
  // English steps are whole words, with positions in the compact page index.
  await reader.locator('[data-wave-position="2:4"]').waitFor();
  await paper.locator('[data-reading-lens]').first().waitFor();
  await page.waitForTimeout(420);
  await exitReview(reader);
  await noAids();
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
  assert.equal(await card.locator('[data-breakdown] [data-ms]').evaluateAll(rows =>
    rows.reduce((sum, el) => sum + Number(el.dataset.ms), 0)), measured);
  assert.equal(Number(await card.locator('.rc-bin[data-today]').getAttribute('data-seconds')), measured / 1000,
    'Time includes endpoint, frame, lens movement and lens rest without counting the drag duration');
  await card.locator('[data-reading-pause]').click();
  const paused = await record();
  assert.equal(paused.paused, true);
  assert.equal(await card.locator('.hist-head [role=status]').innerText(), '已暂停');
  await exitReview(reader);
  await noAids();
  await paper.locator('.pdf-page-viewport').focus();
  await page.keyboard.press('ArrowRight');
  await noAids();
  await openReview(reader, 2);
  await reader.locator('[data-wave-position="2:4"]').waitFor();
  await card.locator('[data-action=wave]').evaluate(el => el.blur());
  await paper.locator('.pdf-page-viewport').focus();
  await page.keyboard.press('ArrowRight');
  await reader.locator('[data-wave-position="2:7"]').waitFor();
  await page.waitForTimeout(420);
  await exitReview(reader);
  await drag(sheet, true);
  assert.deepEqual(await record(), paused, 'Paused reading changes neither activity nor the saved position');
  await page.evaluate(async () => { await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  assert.deepEqual(await record(), paused);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('material', { attachmentId: 'paper' }));
  await reader.locator('[data-reading-paper]').waitFor();
  await noAids();
  await openReview(reader, 2);
  await reader.locator('[data-wave-position="2:4"]').waitFor();
  await card.locator('[data-reading-pause]').click();
  assert.equal((await record()).paused, false);
  assert.equal(await card.locator('.hist-head [role=status]').count(), 0);
  await openLog();
  for (const kind of ['tip', 'wave-rest', 'frame']) assert.equal(await card.locator('[data-kind="' + kind + '"]').getAttribute('data-count'), '1');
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
    window.__store.setState({ nodes: [{ ...material, position: { x: 0, y: 0 }, width: 420, height: 580 }],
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
  assert.equal(Number(await card.locator('.rc-bin[data-today]').getAttribute('data-seconds')), measured / 1000,
    'The node shares measured time with the reader');
  await node.locator('[data-reading-slot][data-side-placement=left]').waitFor();
  await card.locator('.rc-switch').getByRole('button', { name: '次数' }).click();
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
  assert.equal(await card.locator('.rc-bin:not([data-visits="0"])').count(), 0);
  assert.equal(await card.locator('.rc-bin[data-today]').getAttribute('data-seconds'), '0');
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

await withInteractionApp(async (page, settle) => {
  const original = 'A sample passage about rivers and hills. Read this and revise it.';
  await page.evaluate(async text => {
    const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
    const node = buildContentNode('markdown', { x: 0, y: 0 });
    Object.assign(node, { id: 'prose', width: 580, height: 460 });
    node.data.question = text;
    window.__store.setState({ nodes: [node], edges: [], readingRecords: {}, selectedNodeId: null, selectedNodeIds: [] });
    await window.__rf.setViewport({ x: 380, y: 180, zoom: 1 });
  }, original);
  const node = page.locator('.react-flow__node[data-id="prose"]');
  const para = node.locator('[data-reading-text] p').first();
  const record = () => page.evaluate(async () => {
    const { readingSource } = await window.__importLive('/src/lib/reading/sources.ts');
    const { recordKey } = await window.__importLive('/src/lib/reading/model.ts');
    const { nodes, readingRecords } = window.__store.getState();
    return readingRecords[recordKey(readingSource('prose', nodes[0].data))] ?? {};
  });
  const drag = async paragraph => {
    await paragraph.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await paragraph.hover({ trial: true });
    await settle();
    const b = await paragraph.evaluate(p => {
      const r = document.createRange();
      r.selectNodeContents(p);
      const t = r.getClientRects()[0];
      return { x: t.left + 1, y: t.top + t.height / 2, end: Math.min(t.left + 160, t.right - 2) };
    });
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.mouse.move(b.end, b.y, { steps: 15 });
    await page.mouse.up();
    await settle();
  };
  await para.waitFor();
  await page.waitForTimeout(550);
  await drag(para);
  const first = await record();
  assert.equal(first.gestures, 1);
  assert.equal(first.reads[0].surface, 'node');
  await page.keyboard.press('Control+c');
  assert.deepEqual(await record(), {}, 'Copying a native selection cancels that pass');
  await page.evaluate(() => {
    getSelection().removeAllRanges();
    window.__ui.getState().setCanvasDetail('compact');
  });
  await node.locator('[data-glyph-node]').waitFor();
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('full'));
  await para.waitFor();
  await page.waitForTimeout(300);
  await drag(para);
  assert.equal((await record()).gestures, 1, 'Returning from a reduced canvas card restores native selection observation');
  await para.dblclick({ position: { x: 12, y: 8 } });
  const input = node.locator('[data-markdown-editor] textarea');
  await input.waitFor();
  const selectWord = async field => {
    await field.press('Control+Home');
    await field.press('Control+Shift+ArrowRight');
  };
  const bounds = await input.boundingBox();
  await page.mouse.move(bounds.x + 20, bounds.y + 15);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 144, bounds.y + 15, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(550);
  assert.equal((await record()).gestures, 2, 'Mouse reading still works while editing');
  await input.press('Control+c');
  assert.equal((await record()).gestures, 1, 'Copy cancels even after a pause');
  await selectWord(input);
  await input.press('Control+Shift+ArrowRight');
  await page.waitForTimeout(550);
  assert.equal((await record()).gestures, 2, 'One continuous selection in the editor is a single read');
  await input.press('End');
  await input.pressSequentially(' newDraft');
  await input.press('Control+Shift+ArrowLeft');
  await page.waitForTimeout(550);
  assert.doesNotMatch(JSON.stringify(await record()), /newDraft/);
  await input.press('End');
  await selectWord(input);
  await page.waitForTimeout(550);
  await input.press('Backspace');
  assert.equal((await record()).gestures, 2, 'A delayed deletion revokes only the last selection');
  await input.press('Control+z');
  await selectWord(input);
  await input.press('Control+c');
  await selectWord(input);
  await input.dispatchEvent('compositionstart');
  await input.dispatchEvent('compositionend');
  await input.press('Control+a');
  await page.waitForTimeout(550);
  assert.equal((await record()).gestures, 2, 'Copy, IME and select-all are not reading');
  await input.press('End');
  await node.locator('[data-editor-action="save"]').click();
  await para.waitFor();
  const saved = await record();
  assert.equal(saved.gestures, 3, 'Saving remaps matching selections and publishes the draft-only read');
  assert.equal(saved.reads.at(-1).text, 'newDraft');
  await node.locator('[data-reading-entry]').first().click();
  await page.locator('[data-reading-mode]').first().click();
  await drag(para);
  assert.equal((await record()).gestures, 4, 'Explicit reading and automatic tracking never double count a drag');
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('Escape');
  await node.locator('[data-markdown-edit-surface]').waitFor();
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('prose'));
  const reader = page.locator('[data-material-reader]');
  const prose = reader.locator('[data-reader-highlight-content] p').first();
  await drag(prose);
  assert.equal((await record()).gestures, 5);
  const pen = reader.locator('.highlighter-toggle').first();
  await pen.click();
  assert.equal((await record()).gestures, 5, 'Highlighting the same selection is still one pass');
  await pen.click();
  await prose.click({ position: { x: 210, y: 7 } });
  const editor = reader.locator('[data-reader-markdown-editor] textarea');
  await editor.waitFor();
  await selectWord(editor);
  await editor.press('x');
  await page.waitForTimeout(550);
  assert.equal((await record()).gestures, 5, 'An immediate replacement is an edit');
  await selectWord(editor);
  await editor.press('Control+Shift+ArrowRight');
  await editor.press('ArrowRight');
  await editor.press('Control+Shift+ArrowRight');
  await page.waitForTimeout(550);
  assert.equal((await record()).gestures, 6);
  assert.equal((await record()).reads.at(-1).surface, 'detail');
  await editor.press('Control+Enter');
  await editor.waitFor({ state: 'detached' });
  assert.ok((await record()).reads.some(mark => mark.surface === 'detail'), 'The save shortcut keeps the last selection');
  console.log('PASS ordinary reading, Markdown draft selections, command filtering, explicit save and shared reader counts');
});
