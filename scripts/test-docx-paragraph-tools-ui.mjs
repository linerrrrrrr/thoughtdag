import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { inspectDocx } from './fixtures/superdoc-fixture.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const { context, close } = await documentBrowser(appUrl, { executablePath, viewport: { width: 1520, height: 1000 }, locale: 'zh-CN' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const errors = [], writes = [], engineRequests = [];
page.on('pageerror', err => errors.push(err.message));
page.on('request', req => { if (/\/superdoc\.js\?|\/superdoc\/dist\/superdoc\.es\.js/.test(req.url())) engineRequests.push(req.url()); });
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], topics: [], sessions: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const output = 'local-tests/superdoc/paragraph-tools';
await mkdir(output, { recursive: true });
const names = ['Sample source text', 'Character target here', 'Paragraph target here', 'Untouched paragraph'];
const body = [...names, ...Array.from({ length: 220 }, (_, i) => 'Reading block ' + i + ' ' + 'Reference material. '.repeat(6))];
const file = await Packer.toBuffer(new Document({
  styles: { paragraphStyles: [
    { id: 'ManuscriptBody', name: 'Manuscript body', basedOn: 'Normal' },
    { id: 'PlateCaption', name: 'Plate caption', basedOn: 'Normal' },
  ], characterStyles: [{ id: 'InlineOnly', name: 'Character only', run: { italics: true } }] },
  sections: [{ children: body.map((text, i) => new Paragraph({
    style: 'ManuscriptBody', spacing: { before: 80, after: 160 }, indent: { left: 100, right: 40 },
    children: [new TextRun({ text, ...(i === 0 && { bold: true, color: '9A302F' }) })],
  })) }],
}));
const dock = page.locator('[data-docx-toolbar]');
const preview = page.locator('[data-docx-preview]');
const field = name => dock.locator('[data-docx-field="' + name + '"]');
const painter = dock.locator('[data-docx-command="copy-format"]');
const openParagraph = async () => {
  await dock.locator('[data-docx-tab="paragraph"]').click();
  await dock.locator('[data-docx-panel-trigger="paragraph"]').click();
  await field('before').waitFor();
};
const select = async (index, start, end = start, endIndex = index) => {
  await page.evaluate(async ({ index, start, end, endIndex }) => {
    const doc = window.testDoc;
    doc.focus({ preventScroll: true });
    const point = (i, offset) => ({ kind: 'text', blockId: window.testBlocks[i], offset });
    const result = await doc.ui.selection.applyAndWait({ kind: 'selection', start: point(index, start), end: point(endIndex, end) });
    if (!result.ok) throw new Error(JSON.stringify(result));
  }, { index, start, end, endIndex });
};
const selection = () => page.evaluate(() => {
  const { start, end, story } = window.testDoc.ui.selection.getSnapshot().selectionTarget;
  return { start, end, story };
});
const properties = index => page.evaluate(async i => {
  const { node } = await window.testDoc.activeEditor.doc.getNodeById({ nodeId: window.testBlocks[i] });
  return (node.paragraph ?? node.heading).props;
}, index);
const brushPoint = async (index, offset) => page.evaluate(({ index, offset }) => {
  const target = { kind: 'text', blockId: window.testBlocks[index], range: { start: offset, end: offset + 1 } };
  const r = window.testDoc.ui.viewport.getRect({ target }).rect;
  return { x: r.left + 1, y: r.top + r.height / 2 };
}, { index, offset });
const arm = async () => {
  await dock.locator('[data-docx-tab="text"]').click();
  await painter.click();
  await page.waitForFunction(() => window.testDoc.ui.toolbar.getSnapshot().copyFormatActive);
};
const idle = () => page.waitForFunction(() => !window.testDoc.ui.toolbar.getSnapshot().copyFormatActive);
try {
  await page.goto(appUrl);
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(({ content, extractedText }) => {
    const node = { id: 'tools-node', type: 'thought', position: { x: 80, y: 260 }, width: 760, height: 650, dragHandle: '.drag-handle',
      data: { stepKind: 'file', question: '', response: '', responses: [], highlights: [], detailLevel: 'full', isCollapsed: false,
        attachments: [{ id: 'tools-docx', name: 'Manuscript.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          content, extractedText, size: content.length }] } };
    window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
  }, { content: file.toString('base64'), extractedText: body.join('\n\n') });
  await preview.getByText(names[0], { exact: true }).waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  assert.equal(engineRequests.length, 0);
  await preview.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await preview.getByText(/Reading block 219/).waitFor();
  assert.equal(await preview.getByText(names[0], { exact: true }).count(), 0);
  await page.waitForFunction(() => {
    const view = document.querySelector('[data-docx-preview]');
    const bounds = view.getBoundingClientRect();
    const blocks = [...view.querySelectorAll('[data-docx-block]')];
    return blocks.length > 0 && blocks.length < 224 && blocks.every(block => {
      const rect = block.getBoundingClientRect();
      return rect.bottom > Math.max(bounds.top, 0) - 1 && rect.top < Math.min(bounds.bottom, innerHeight) + 1;
    });
  });
  await preview.evaluate(el => { el.scrollTop = 0; });
  await preview.getByText(names[0], { exact: true }).click();
  await dock.waitFor();
  await page.evaluate(async names => {
    window.testSession = document.querySelector('[data-superdoc-scroll]').__docxSession;
    window.testDoc = window.testSession.instance;
    window.testBlocks = await Promise.all(names.map(async pattern => {
      const matches = await window.testDoc.activeEditor.doc.query.match({ select: { type: 'text', pattern } });
      return matches.items[0].blocks[0].blockId;
    }));
  }, names);
  await select(0, 3, 8);
  const range = await selection();
  // Exercise the clean engine's normal idle release without a minute-long wait.
  await page.evaluate(() => {
    const schedule = window.setTimeout;
    window.setTimeout = function (fn, delay, ...args) {
      return schedule.call(window, fn, delay === 60_000 ? 120 : delay, ...args);
    };
    window.restoreIdleDelay = () => { window.setTimeout = schedule; };
    return window.__rf.setViewport({ x: 0, y: 0, zoom: .98 }, { duration: 0 });
  });
  await page.waitForFunction(() => !window.testSession.instance);
  await page.evaluate(() => window.restoreIdleDelay());
  await preview.getByRole('button').evaluate(button => button.click());
  await dock.waitFor();
  await page.waitForFunction(() => window.testSession.instance?.ui.selection.getSnapshot().selectionTarget?.start.offset === 3);
  await page.evaluate(() => { window.testDoc = window.testSession.instance; });
  assert.deepEqual(await selection(), range);
  await openParagraph();
  assert.equal(await field('before').inputValue(), '4');
  await field('before').fill('7.25'); await field('after').fill('13.5');
  await field('rule').selectOption('exact'); await field('line').fill('17.25');
  await field('left').fill('-2.5'); await field('right').fill('11.25');
  await field('special').selectOption('firstLine'); await field('amount').fill('9.5');
  await page.screenshot({ path: output + '/paragraph-panel.png' });
  await dock.locator('[data-docx-apply-paragraph]').click();
  await field('before').waitFor({ state: 'detached' });
  assert.deepEqual(await selection(), range);
  assert.deepEqual((await properties(0)).spacing, { before: 7.25, after: 13.5, line: 17.25, lineRule: 'exact' });
  await openParagraph(); await field('special').selectOption('hanging'); await field('amount').fill('6.5');
  await dock.locator('[data-docx-apply-paragraph]').click(); await field('before').waitFor({ state: 'detached' });
  const indent = (await properties(0)).indent;
  assert.equal(indent.hanging, 6.5); assert.ok(!indent.firstLine);
  await openParagraph(); await field('before').fill('81'); await page.keyboard.press('Escape');
  assert.equal((await properties(0)).spacing.before, 7.25);
  const style = dock.locator('[data-docx-style]');
  assert.equal(await style.inputValue(), 'ManuscriptBody');
  assert.equal(await style.locator('option[value="InlineOnly"]').count(), 0);
  await style.focus(); await style.selectOption('PlateCaption');
  await page.waitForFunction(() => window.testDoc.ui.styles.getActiveParagraphStyle().styleId === 'PlateCaption');
  assert.deepEqual(await selection(), range);
  await select(0, 3, 6, 1);
  await page.waitForFunction(() => window.testDoc.ui.styles.getActiveParagraphStyle().mixed);
  assert.equal(await style.locator('option:checked').textContent(), '混合');
  await style.focus();
  await style.selectOption('PlateCaption');
  await page.waitForFunction(() => window.testDoc.ui.styles.getActiveParagraphStyle().styleId === 'PlateCaption');
  assert.equal((await selection()).end.blockId, await page.evaluate(() => window.testBlocks[1]));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(async () => (await window.testDoc.activeEditor.doc.getNodeById({ nodeId: window.testBlocks[1] })).node.paragraph.styleRef === 'ManuscriptBody');
  await select(0, 3, 6, 1);
  await openParagraph(); assert.equal(await field('before').inputValue(), '');
  await field('after').fill('18.5'); await dock.locator('[data-docx-apply-paragraph]').click();
  await field('after').waitFor({ state: 'detached' });
  assert.equal((await properties(0)).spacing.after, 18.5); assert.equal((await properties(1)).spacing.after, 18.5);
  assert.equal((await properties(0)).spacing.before, 7.25); assert.equal((await properties(1)).spacing.before, 4);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(async () => {
    const doc = window.testDoc.activeEditor.doc;
    const after = async nodeId => (await doc.getNodeById({ nodeId })).node.paragraph.props.spacing.after;
    return await after(window.testBlocks[0]) === 13.5 && await after(window.testBlocks[1]) === 8;
  });
  // Use an independently verified bold source for the character-only stroke.
  await dock.locator('[data-docx-tab="text"]').click();
  await select(0, 0, 6);
  const bold = dock.locator('[data-docx-command="bold"]');
  if (await bold.getAttribute('aria-pressed') !== 'true') await bold.click();
  const targetBefore = await properties(1);
  await arm();
  const from = await brushPoint(1, 1), to = await brushPoint(1, 8);
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 }); await page.mouse.up(); await idle();
  assert.deepEqual(await properties(1), targetBefore);
  const painted = await page.evaluate(async () => {
    const point = offset => ({ kind: 'text', blockId: window.testBlocks[1], offset });
    return window.testDoc.activeEditor.doc.format.readSelection({
      target: { kind: 'selection', start: point(3), end: point(5) }, keys: ['bold'],
    });
  });
  assert.equal(painted.properties.bold.value, true);
  // Include the paragraph mark, then click inside a destination paragraph.
  await select(0, 0, 0, 1); await arm();
  const dest = await brushPoint(2, 4);
  await page.mouse.click(dest.x, dest.y); await idle();
  assert.equal((await properties(2)).spacing.before, 7.25);
  assert.equal((await properties(2)).indent.hanging, 6.5);
  await select(2, 4); await arm(); await page.keyboard.press('Escape'); await idle();
  assert.equal(await dock.count(), 1);
  await openParagraph(); await field('rule').selectOption('atLeast'); await field('line').fill('15.5');
  await field('special').selectOption('none');
  await dock.locator('[data-docx-apply-paragraph]').click(); await field('before').waitFor({ state: 'detached' });
  assert.equal((await properties(2)).spacing.lineRule, 'atLeast'); assert.equal((await properties(2)).spacing.line, 15.5);
  assert.ok(!(await properties(2)).indent.hanging);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(async () => (await window.testDoc.activeEditor.doc.getNodeById({ nodeId: window.testBlocks[2] })).node.paragraph.props.indent.hanging === 6.5);
  await openParagraph(); await field('rule').selectOption('auto'); await field('line').fill('1.375');
  await dock.locator('[data-docx-apply-paragraph]').click(); await field('before').waitFor({ state: 'detached' });
  assert.equal((await selection()).start.offset, 4);
  const downloadEvent = page.waitForEvent('download'); await dock.locator('[data-docx-export]').click();
  const xml = (await inspectDocx(await readFile(await (await downloadEvent).path()))).document;
  const exported = await page.evaluate(xml => {
    const root = new DOMParser().parseFromString(xml, 'application/xml');
    const tags = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
    return tags(root, 'p').slice(0, 4).map(p => {
      const attr = (tag, key) => tags(p, tag)[0]?.getAttribute('w:' + key);
      return { text: tags(p, 't').map(t => t.textContent).join(''), style: attr('pStyle', 'val'),
        before: attr('spacing', 'before'), after: attr('spacing', 'after'), line: attr('spacing', 'line'),
        rule: attr('spacing', 'lineRule'), hanging: attr('ind', 'hanging'), right: attr('ind', 'right'), left: attr('ind', 'left') };
    });
  }, xml);
  assert.deepEqual(exported.map(p => p.text), names);
  assert.deepEqual(exported[0], { text: names[0], style: 'PlateCaption', before: '145', after: '270', line: '345', rule: 'exact', left: '-50', right: '225', hanging: '130' });
  assert.equal(exported[2].style, 'PlateCaption'); assert.equal(exported[2].line, '330');
  assert.equal(exported[1].style, 'ManuscriptBody'); assert.equal(exported[3].style, 'ManuscriptBody');
  console.log('PASS native paragraph properties, authored styles, character and paragraph painting, Escape, selection and DOCX export');
  await select(2, 4); await page.keyboard.type('DRAFT'); await select(2, 9);
  await page.mouse.move(1150, 740); await page.mouse.down({ button: 'middle' });
  await page.mouse.move(1090, 740, { steps: 8 }); await page.mouse.up({ button: 'middle' });
  await preview.waitFor(); assert.equal(await page.locator('.docx-engine, [data-docx-toolbar]').count(), 0);
  assert.ok(await page.evaluate(() => window.testSession.dirty && !window.testSession.owner));
  await preview.getByText(/ParaDRAFTgraph target/).waitFor();
  const resumeStart = performance.now();
  await preview.getByRole('button').focus(); await page.keyboard.press('Enter'); await dock.waitFor();
  assert.ok(await page.evaluate(() => window.testSession.instance === window.testDoc));
  assert.equal((await selection()).start.offset, 9);
  await page.keyboard.type('!');
  await page.waitForFunction(() => window.testSession.element.innerText.includes('ParaDRAFT!graph'));
  console.log('Warm DOCX preview to resumed input (ms)', Math.round(performance.now() - resumeStart));
  await page.mouse.move(1140, 720); await page.keyboard.down('Control');
  await page.mouse.wheel(0, -58); await page.keyboard.up('Control');
  await preview.waitFor(); assert.equal(await page.locator('.docx-engine, [data-docx-toolbar]').count(), 0);
  await preview.getByRole('button').evaluate(button => button.click()); await dock.waitFor();
  const header = page.locator('.react-flow__node[data-id="tools-node"] .drag-handle').first();
  const rect = await header.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down(); await page.mouse.move(rect.x + rect.width / 2 + 55, rect.y + rect.height / 2 + 40, { steps: 7 });
  await preview.waitFor(); await page.mouse.up();
  assert.equal(await page.locator('.docx-engine, [data-docx-toolbar]').count(), 0);
  assert.deepEqual(writes, []); assert.deepEqual(errors, []);
  console.log('PASS cold loading, visible preview blocks, pan and zoom exit, draft and caret after re-entry');
} catch (error) {
  await page.screenshot({ path: output + '/failure.png' });
  console.error(await page.evaluate(async () => {
    const ui = window.testDoc?.ui;
    return { selection: ui?.selection.getSnapshot().selectionTarget, style: ui?.styles.getActiveParagraphStyle(),
      source: window.testBlocks && (await window.testDoc.activeEditor.doc.getNodeById({ nodeId: window.testBlocks[0] })).node,
      focus: document.activeElement?.tagName };
  }));
  throw error;
} finally { await close(); }
