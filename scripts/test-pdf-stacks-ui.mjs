// Real, compressed external annotations with missing and duplicate names.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString, degrees, StandardFonts } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const dense = 2048;
const doc = await PDFDocument.create();
const pageOne = doc.addPage([540, 560]);
const font = await doc.embedFont(StandardFonts.Helvetica);
pageOne.drawText('City streets and shade', { x: 32, y: 488, font, size: 23 });
pageOne.drawText('Trees cool the pavement on a hot afternoon.', { x: 32, y: 422, font, size: 17 });
pageOne.drawText('Compare the sunny street with the shaded path.', { x: 32, y: 380, font, size: 17 });
const stamp = (page, entries) => {
  const dict = doc.context.obj({ Type: 'Annot', Subtype: 'Highlight', F: 4, ...entries });
  page.node.addAnnot(doc.context.register(dict));
};
const wide = { Rect: [30, 418, 370, 439], QuadPoints: [30, 439, 370, 439, 30, 418, 370, 418] };
const name = PDFString.of('duplicate');
const appearance = doc.context.register(doc.context.formXObject([], { BBox: wide.Rect }));
stamp(pageOne, { ...wide, C: [1, .9, 0], CA: .65, T: PDFHexString.fromText('甲'), NM: name, AP: { N: appearance } });
stamp(pageOne, { ...wide, C: [1, .95, 0], CA: .48, NM: name, T: PDFHexString.fromText('乙'), Contents: PDFHexString.fromText('原评论') });
stamp(pageOne, { Rect: [86, 418, 226, 439], QuadPoints: [86, 418, 226, 418, 226, 439, 86, 439], C: [0, .4, 1, 0], T: PDFHexString.fromText('丙') });
stamp(pageOne, { Rect: [30, 372, 310, 398], QuadPoints: [30, 394, 310, 398, 30, 372, 310, 376], C: [.58] });
stamp(pageOne, { Rect: [30, 238, 150, 250], C: [0, .7, .3], F: 132 });
stamp(pageOne, { Subtype: 'Link', Rect: [22, 10, 70, 40], NM: name });
stamp(pageOne, { Subtype: 'Text', Rect: [310, 80, 330, 95], Contents: PDFString.of('Original note') });
const scan = doc.addPage([620, 840]);
scan.setCropBox(10, 30, 570, 720);
scan.setRotation(degrees(90));
for (let i = 0; i < dense; i++) stamp(scan, { Rect: [40, 110, 110, 270], C: [1, .94, .15], CA: .32 });
const source = Buffer.from(await doc.save()).toString('base64');
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const output = 'local-tests/pdf-stacks';
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl, { executablePath, viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(9000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => route.fulfill({ json: { numPages: 2, text: 'City streets', models: [], providers: [], sessions: [], topics: [] } }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh'); localStorage.setItem('thoughtdag.lighting', 'light');
});
const card = page.locator('.react-flow__node[data-id="stacks"]');
const root = card.locator('[data-pdf-document]');
const tool = mode => root.locator('[data-pdf-mode="' + mode + '"]');
const picker = page.locator('[data-pdf-layer-picker]');
const layers = picker.locator('[data-pdf-layer]');
const mark = id => root.locator('[data-pdf-annotation="' + id + '"]').first();
const data = () => page.evaluate(() => {
  const att = window.__store.getState().nodes[0].data.attachments[0];
  return { count: att.pdfAnnotations.length, first: att.pdfAnnotations.slice(0, 5) };
});
try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated());
  const ms = await page.evaluate(async source => {
    const { processFile } = await import('/src/lib/attachments.ts');
    const bytes = Uint8Array.from(atob(source), c => c.charCodeAt(0));
    let attachment;
    const started = performance.now();
    await processFile(new File([bytes], '外部批注样本.pdf', { type: 'application/pdf' }), {
      add(value) { attachment = value; },
      update(id, patch) { Object.assign(attachment, patch); },
    }, 'external');
    const elapsed = performance.now() - started;
    if (!attachment.pdfAnnotations) throw new Error('No imported index');
    const nodes = [{ id: 'stacks', type: 'thought', dragHandle: '.drag-handle', position: { x: 100, y: 70 }, width: 660, height: 720,
      data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [attachment] } }];
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [] });
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false);
    return Math.round(elapsed);
  }, source);
  const { count, first } = await data();
  console.log('Indexed', count, 'in', ms, 'ms', first.map(m => [m.id, m.text, m.color]));
  assert.equal(count, dense + 4);
  const [a,b,c,slanted,area] = first;
  assert.equal(b.comment, '原评论');
  assert.match(a.text, /Trees cool/);
  assert.equal(a.native.author, '甲');
  assert.ok(a.id !== b.id && c.id !== b.id);
  assert.equal(a.color, '#ffe600');
  assert.equal(c.color, '#ff9900');
  assert.ok(slanted.native.quads);
  assert.equal(area.page, 2);
  assert.ok(Math.abs(area.rects[0][0] - 80 / 720) < .00001);
  assert.equal(area.text, undefined);
  await mark(a.id).waitFor();
  await page.waitForTimeout(380);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 12, zoom: 1 }, { duration: 0 }));
  await page.waitForTimeout(220);
  assert.equal(await root.locator('[data-pdf-annotation]').count(), 4);
  assert.equal(await card.locator('[data-overview-ruler-mark]').count(), 3);
  assert.equal(await card.locator('[data-pdf-save]').isDisabled(), true);
  const stacks = card.locator('[data-ruler-kind="highlight"][data-ruler-stacked]');
  assert.equal(await stacks.count(), 2);
  assert.equal(await card.locator('[data-ruler-kind="highlight"][data-pdf-count]').count(), 0);
  const denseTick = stacks.last();
  await denseTick.click();
  assert.equal(await layers.count(), 8);
  await picker.getByRole('button', { name: '下一组高亮' }).click();
  assert.equal(await picker.locator('[aria-live]').innerText(), '2/256');
  await picker.getByRole('textbox').fill('2048');
  assert.equal(await layers.count(), 1);
  assert.ok((await layers.first().innerText()).startsWith('2048'));
  assert.equal(await denseTick.locator('[data-ruler-stack]').getAttribute('data-ruler-stack'), '5');
  const filtered = await layers.first().getAttribute('data-pdf-layer');
  const row = await layers.first().boundingBox();
  await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(1220, 460, { steps: 10 });
  await page.locator('body.tdag-connecting .react-flow__connection').waitFor();
  assert.equal(await card.locator('[data-ruler-alias]').count(), 1);
  assert.equal(await card.locator('[data-ruler-alias]').getAttribute('data-handleid'), filtered);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await picker.waitFor({ state: 'hidden' });
  await card.locator('[data-ruler-alias]').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 0);
  const tick = stacks.first();
  // A hover fill can use an empty pseudo-element. Check for labels in both
  // generated content and the tick itself, regardless of how the fill is drawn.
  const stackLabel = () => tick.evaluate(el => {
    const content = ['::before', '::after'].map(part => getComputedStyle(el, part).content);
    return [el.innerText, ...content].filter(text => text && text !== 'none' && text !== '""').join('');
  });
  await page.mouse.move(28, 32);
  assert.equal(await stackLabel(), '');
  await tick.hover();
  assert.equal(await stackLabel(), '', 'Hovering a shared highlight does not add a number');
  await tick.click();
  await layers.nth(1).click();
  assert.ok((await tick.getAttribute('data-overview-ruler-mark')).endsWith('/' + b.id));
  assert.equal(await page.locator('[data-pdf-comment-preview]').count(), 0);
  console.log('PASS dense marks use 3 ruler slots, 4 painted regions and 8 choices per page');
  await tool('comment').click();
  await mark(c.id).click();
  assert.equal(await layers.count(), 3);
  await page.screenshot({ path: output + '/layers.png' });
  const targetLayer = picker.locator('[data-pdf-layer="' + b.id + '"]');
  const hint = page.getByRole('tooltip');
  await targetLayer.hover();
  await hint.waitFor();
  assert.equal(await hint.innerText(), b.text + '\n乙 · 原评论');
  await page.mouse.move(1340, 650);
  await hint.waitFor({ state: 'hidden' });
  await targetLayer.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await hint.waitFor();
  assert.equal(await hint.innerText(), b.text + '\n乙 · 原评论');
  assert.ok(await targetLayer.evaluate(el => el === document.activeElement));
  await targetLayer.click();
  const preview = page.locator('[data-pdf-comment-preview]');
  assert.equal(await preview.locator('p').innerText(), '原评论');
  await preview.locator('[data-pdf-edit-comment]').click();
  const input = page.locator('[data-pdf-comment-editor] textarea');
  await input.fill('修改第二层');
  await input.press('Control+Enter');
  await input.waitFor({ state: 'hidden' });
  assert.equal((await data()).first[1].comment, '修改第二层');
  await tool('erase').click();
  await mark(c.id).click();
  await picker.locator('[data-pdf-layer="' + c.id + '"]').click();
  assert.equal((await data()).count, dense + 3);
  await card.locator('[data-pdf-save]').click();
  await page.waitForFunction(n => window.__store.getState().nodes[0].data.attachments[0].pdfSavedAnnotations?.length === n, dense + 3);
  const { content, updated } = await page.evaluate(async () => {
    const { loadNodePdfFile } = await import('/src/lib/attachment-vault.ts');
    const { openPdf } = await import('/src/lib/attachments.ts');
    const { readSavedCanvasMarks } = await import('/src/lib/pdf-annotations.ts');
    const att = window.__store.getState().nodes[0].data.attachments[0];
    const content = await loadNodePdfFile(att);
    const doc = await openPdf(content);
    try {
      const marks = await readSavedCanvasMarks(await doc.getData(), doc, att.pdfSavedAnnotations);
      return { content, updated: { count: marks.length, names: marks.slice(0,3).map(m => m.id) } };
    } finally { await doc.destroy(); }
  });
  assert.equal(updated.count, dense + 3);
  assert.deepEqual(updated.names, [a.id, b.id, slanted.id]);
  const written = await PDFDocument.load(Buffer.from(content, 'base64'));
  const anns = written.getPage(0).node.Annots().asArray().map(ref => written.context.lookup(ref, PDFDict));
  assert.equal(anns.length, 6);
  assert.equal(anns[0].lookup(PDFName.of('T')).decodeText(), '甲');
  assert.ok(anns[0].lookup(PDFName.of('AP')));
  assert.equal(anns[1].lookup(PDFName.of('Contents')).decodeText(), '修改第二层');
  assert.equal(anns.filter(d => d.lookup(PDFName.of('NM'))?.decodeText() === 'duplicate').length, 3);
  assert.equal(anns[3].lookup(PDFName.of('F')).asNumber(), 132);
  assert.equal(anns[4].lookup(PDFName.of('Subtype')).toString(), '/Link');
  assert.equal(anns[5].lookup(PDFName.of('Contents')).decodeText(), 'Original note');
  // External editors can rewrite all object numbers and reorder duplicate names.
  const refs = written.getPage(0).node.Annots();
  refs.set(0, written.context.register(anns[1].clone()));
  refs.set(1, written.context.register(anns[0].clone()));
  // A later local-file edit introduces many distinct ranges on a new page.
  const added = written.addPage([600, 900]);
  for (let i = 0; i < 1536; i++) {
    const x = 28 + i % 12 * 42, y = 38 + Math.floor(i / 12) * 6;
    added.node.addAnnot(written.context.register(written.context.obj({ Type: 'Annot', Subtype: 'Highlight',
      Rect: [x, y, x + 75, y + 9], C: [1, .84, .19] })));
  }
  const edited = Buffer.from(await written.save()).toString('base64');
  const report = await page.evaluate(async content => {
    const { applyNodeFile } = await import('/src/lib/node-file-edits.ts');
    const { resolveEdgeAnchors } = await import('/src/lib/edge-anchors.ts');
    const { overviewRulerMarks, overviewRulerTicks } = await import('/src/lib/overview-ruler.ts');
    const node = window.__store.getState().nodes[0];
    const old = overviewRulerMarks(node.data);
    const key = old[1].id;
    const edge = { id: 'wire', source: 'stacks', target: 'child', sourceHandle: key };
    const dest = { ...node, id: 'child', position: { x: 1100, y: 160 } };
    await applyNodeFile(window.__store.getState, node.id, node.data.attachments[0], content, 'base64', () => true, 'v2');
    const updated = window.__store.getState().nodes[0];
    const all = overviewRulerMarks(updated.data);
    const rows = [110, 380, 720, 1400].map(height => {
      const ticks = overviewRulerTicks(all, height);
      const handles = ticks.flatMap(t => t.members ?? [t.mark]).map(m => m.id);
      const source = { ...updated, height, measured: { width: 660, height } };
      const anchor = resolveEdgeAnchors(edge, [source, dest]);
      return { height, count: ticks.length, ids: new Set(handles).size, samePort: anchor.sourceHandle === key };
    });
    const ids = new Set(all.map(mark => mark.id));
    return { rows, count: all.length, retained: old.every(mark => ids.has(mark.id)),
      swapped: all[0].id === old[1].id && all[1].id === old[0].id && all[0].comment === '修改第二层' };
  }, edited);
  console.log('Dense document', JSON.stringify(report));
  assert.equal(report.count, dense + 3 + 1536);
  assert.equal(report.retained, true);
  assert.equal(report.swapped, true);
  for (const row of report.rows) {
    assert.ok(row.count <= Math.ceil(row.height / 14) + 1);
    assert.equal(row.ids, report.count);
    assert.equal(row.samePort, true);
  }
  await root.locator('[data-pdf-page][data-page="3"]').waitFor();
  await page.waitForTimeout(180);
  assert.ok(await card.locator('[data-overview-ruler-mark]').count() <= 53);
  const last = await root.evaluate(async host => {
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    const { revealMountedPdfHighlight } = await import('/src/lib/highlight-navigation.ts');
    const end = overviewRulerMarks(window.__store.getState().nodes[0].data).at(-1);
    if (!revealMountedPdfHighlight(host, end)) throw new Error('Could not reveal distant mark');
    return end.documentMarkId;
  });
  await mark(last).waitFor();
  await page.waitForFunction(id => {
    const viewport = document.querySelector('.pdf-page-viewport').getBoundingClientRect();
    const box = document.querySelector('[data-pdf-annotation="' + id + '"]')?.getBoundingClientRect();
    return box && box.top >= viewport.top && box.bottom <= viewport.bottom;
  }, last);
  assert.deepEqual(errors, []);
  console.log('PASS per-layer edit and erase, save and reimport without duplicate ink or loss of native entries');
} catch (error) {
  await page.screenshot({ path: output + '/failure.png' }).catch(() => {});
  console.log('Browser errors', errors);
  throw error;
} finally { await close(); }
