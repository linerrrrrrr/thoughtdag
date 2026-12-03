// Cross-surface note edits, draft boundaries, responsive actions and read-only exports.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1500, height: 760 } });
const page = await context.newPage();
const errors = [];
const writes = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404, body: '' }));
await context.route('**/api/**', route => {
  if (route.request().method() !== 'POST') return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  writes.push(route.request().url());
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const fixture = (id, stepKind, question, extra = {}) => ({
  id, type: 'thought', position: { x: 0, y: 0 }, selected: true,
  data: { stepKind, question, response: '', responses: [], responseIndex: 0, isCollapsed: false, isEditing: false,
    isEditingResponse: false, isLoading: false, tokenCount: 0, highlights: [], highlightMode: 'tag',
    attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], ...extra },
});
const install = async (nodes, edges = []) => {
  await page.evaluate(({ nodes, edges }) => {
    window.__store.getState().setNodes(nodes);
    window.__store.getState().setEdges(edges);
    window.__store.getState().setSelectedNodeId(nodes[0].id);
    window.__ui.getState().setPanelOpen(false);
    window.__rf.setViewport({ x: 120, y: 120, zoom: 1 }, { duration: 0 });
  }, { nodes, edges });
};
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const current = id => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, id);
const outside = () => page.mouse.click(700, 710);
const check = name => console.log(`PASS ${name}`);

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5189', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(() => { window.__ui.getState().setTutorialOpen(false); window.__ui.getState().setReleaseNotesOpen(false); window.__ui.getState().setCanvasDetail('full'); });

  const child = fixture('waiting-step', 'prompt', 'Waiting');
  child.position = { x: 650, y: 0 };
  const noteEditor = node('note-test').locator('[data-note-editor]');
  await page.evaluate(() => { window.__testCascadeCount = 0; window.__store.setState({ rerunNode: async () => { window.__testCascadeCount++; } }); });
  const source = '# **Reading** and [recall](https://example.org)\n\nSaved paragraph.';
  const nextText = '# *Reading* revisited\n\nA new paragraph.';
  await install([fixture('note-test', 'note', source), child,
    { ...fixture('named-note', 'note', '# First line', { displayName: 'My **own** title' }), position: { x: 0, y: 850 } }],
    [{ id: 'note-edge', source: 'note-test', target: 'waiting-step' }]);
  await page.evaluate(() => { window.__ui.getState().setReaderMode('dock'); window.__ui.getState().setReaderNodeId('note-test'); });
  const reader = page.locator('[data-material-reader]');
  const noteEdit = reader.locator('[data-reader-note-edit]');
  const readerEditor = reader.locator('[data-reader-note-editor]');
  const noteInput = readerEditor.getByRole('textbox');
  const title = reader.locator('.reader-heading-name');
  assert.equal(await title.innerText(), 'Reading and recall');
  await noteEdit.click();
  await noteInput.fill(nextText);
  await noteInput.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await noteInput.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  assert.equal(await noteInput.inputValue(), nextText);
  assert.equal(await title.innerText(), 'Reading and recall');
  await noteInput.press('Escape');
  assert.equal(await noteEdit.innerText(), '继续编辑');
  await page.waitForFunction(() => document.activeElement?.matches('[data-reader-note-edit]'));
  assert.equal((await current('note-test')).question, source);
  await noteEdit.click();
  assert.equal(await noteInput.inputValue(), nextText);
  await noteInput.fill('');
  await reader.locator('.reader-heading-art').click();
  await reader.locator('[data-material-reader-close]').click();
  await page.evaluate(() => window.__rf.setViewport({ x: 120, y: 120, zoom: 1 }, {duration: 0}));
  await node('note-test').locator('[data-resume-note-draft]').click();
  assert.equal(await noteEditor.locator('textarea').inputValue(), '');
  await noteEditor.locator('textarea').fill('Draft from the canvas');
  await outside();
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('note-test'));
  await noteEdit.click();
  assert.equal(await noteInput.inputValue(), 'Draft from the canvas');
  await reader.locator('[data-reader-note-footer]').getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await noteEdit.innerText(), '编辑便笺');
  assert.equal((await current('note-test')).question, source);
  assert.equal(await page.evaluate(() => window.__testCascadeCount), 0);
  await noteEdit.click();
  await noteInput.fill(nextText);
  await reader.locator('[data-reader-note-footer]').getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await current('note-test')).question, nextText);
  assert.equal(await title.innerText(), 'Reading revisited');
  assert.equal(await page.evaluate(() => window.__testCascadeCount), 1);
  await title.click();
  const menu = reader.locator('[data-reader-material-menu]');
  assert.equal(await menu.locator('[aria-current=true]').innerText(), 'Reading revisited');
  await menu.getByRole('button', { name: 'My own title', exact: true }).click();
  assert.equal(await title.innerText(), 'My own title');
  await noteEdit.click();
  await noteInput.fill('# Replaced heading');
  await noteInput.press('Control+Enter');
  assert.equal((await current('named-note')).question, '# Replaced heading');
  assert.equal(await title.innerText(), 'My own title');
  check('reader note drafts survive Escape, empty edits, closing and switching surfaces; only save advances a workflow and renaming is preserved');

  await page.evaluate(() => window.__ui.getState().setReaderWidth(380));
  const save = reader.locator('[data-reader-note-footer]').getByRole('button', { name: '保存', exact: true });
  for (const viewport of [{ width: 1500, height: 650 }, { width: 390, height: 570 }]) {
    await page.setViewportSize(viewport);
    await noteEdit.click();
    await noteInput.fill('UNSAVED-DRAFT-ONLY\n' + 'Long editable paragraph.\n'.repeat(120));
    await noteInput.evaluate(textarea => { textarea.scrollTop = textarea.scrollHeight; });
    assert.equal(await reader.locator('[data-reader-question-bar]').count(), 0);
    const box = await save.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
    await noteInput.press('Tab');
    assert.equal(await reader.locator('[data-reader-note-footer]').evaluate(el => el.contains(document.activeElement)), true);
    await page.keyboard.press('Escape');
    assert.equal(await noteEdit.innerText(), '继续编辑');
    assert.equal((await current('named-note')).question, '# Replaced heading');
  }
  check('long notes keep their edit actions in view in a narrow dock and a mobile reader; Tab includes the footer');
  await title.click();
  await menu.getByRole('button', { name: 'Reading revisited', exact: true }).click();
  assert.equal(await noteEdit.innerText(), '编辑便笺');
  await title.click();
  await menu.getByRole('button', { name: 'My own title', exact: true }).click();
  await noteEdit.click();
  assert.ok((await noteInput.inputValue()).startsWith('UNSAVED-DRAFT-ONLY'));

  const exportCanvas = () => page.evaluate(async () => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    const state = window.__store.getState();
    return buildCanvasHtml('Note review', state.nodes, state.edges);
  });
  const offline = await context.newPage();
  const offlineReader = offline.locator('[data-material-reader]');
  for (const expected of ['Replaced heading', '这里还没有可读内容。']) {
    if (expected !== 'Replaced heading') {
      await noteInput.fill('');
      await save.click();
      await page.setViewportSize({ width: 1500, height: 650 });
      await noteEdit.click();
      await noteInput.fill('UNSAVED-DRAFT-ONLY');
    }
    const exportHTML = await exportCanvas();
    assert.ok(!exportHTML.includes('UNSAVED-DRAFT-ONLY'));
    await offline.setContent(exportHTML);
    await offlineReader.locator('[data-reader-body]').waitFor();
    assert.ok((await offlineReader.innerText()).includes(expected));
    assert.equal(await offlineReader.locator('.reader-heading-detail').innerText(), '便签');
    assert.equal(await offlineReader.locator('[data-reader-note-edit], [data-reader-note-editor], [data-reader-note-footer]').count(), 0);
  }
  await offline.close();
  check('exporting during an edit includes only the saved note and read-only reader controls');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  console.error(await page.evaluate(() => ({
    drafts: Object.keys(window.__ui.getState().drafts),
    note: document.querySelector('.react-flow__node[data-id="note-test"]')?.innerText,
    reader: document.querySelector('[data-material-reader]')?.innerText,
  })));
  throw error;
} finally {
  await browser.close();
}
