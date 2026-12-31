// Inline field boundaries: no production data and no LLM calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1680, height: 1100 } });
const page = await context.newPage();
const errors = [];
const writes = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
await context.route('**/api/**', route => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
  writes.push(route.request().url());
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const fixture = (id, type, question, extra = {}) => ({
  id, type: 'thought', position: { x: 0, y: 0 }, selected: true,
  // Leave room for the waiting child without covering its parent.
  ...(type === 'frame' ? { width: 640, height: 420 } : { width: 520 }),
  data: { question, response: '', responses: [], responseIndex: 0, summaries: [], isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit', ...(type === 'frame' ? { stepKind: 'frame' } : {}), ...extra },
});
const install = async (nodes, edges = []) => {
  await page.evaluate(({ nodes, edges }) => {
    window.__store.getState().setNodes(nodes);
    window.__store.getState().setEdges(edges);
    window.__store.getState().setSelectedNodeId(nodes[0].id);
    window.__ui.getState().setPanelOpen(false);
  }, { nodes, edges });
  await setInitialCamera(page, { x: 120, y: 120, zoom: 1 });
};
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const current = id => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, id);
const outside = () => page.mouse.click(1450, 900);
const check = name => console.log(`PASS ${name}`);

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5189', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(() => { window.__ui.getState().setTutorialOpen(false); window.__ui.getState().setReleaseNotesOpen(false); });

  await install([fixture('frame-test', 'frame', 'Original frame')]);
  const frameName = name => node('frame-test').getByText(name, { exact: true }).filter({ visible: true });
  await frameName('Original frame').dblclick();
  let input = node('frame-test').locator('[data-frame-title-editor]');
  await input.fill('Cancelled frame');
  assert.equal(await input.and(page.getByLabel('分区名称', { exact: true })).count(), 1);
  await input.press('Escape');
  assert.equal((await current('frame-test')).question, 'Original frame');
  await frameName('Original frame').dblclick();
  await input.fill('Saved frame');
  await outside();
  assert.equal((await current('frame-test')).question, 'Saved frame');
  await frameName('Saved frame').dblclick();
  await input.fill('Composing frame');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal((await current('frame-test')).question, 'Saved frame');
  assert.equal(await input.count(), 1);
  await input.press('Enter');
  assert.equal((await current('frame-test')).question, 'Composing frame');
  check('frame outside commits; Escape cancels; composition Enter does not submit');

  const child = fixture('child', 'thought', 'Next question', {});
  child.position = { x: 650, y: 0 };
  await install([fixture('note-test', 'content', 'Original note', { stepKind: 'markdown' }), child], [{ id: 'note-edge', source: 'note-test', target: 'child' }]);
  await page.evaluate(() => {
    window.__testRerun = window.__store.getState().rerunNode;
    window.__testRerunCount = 0;
    window.__store.setState({ rerunNode: async () => { window.__testRerunCount += 1; } });
  });
  const markdownEditor = node('note-test').locator('[data-markdown-editor]');
  const markdownSurface = node('note-test').locator('[data-markdown-edit-surface]');
  // The card's center can land on its header. Reopen from the actual text.
  const markdownBody = markdownSurface.locator('.markdown-body');
  const readingHeight = await markdownSurface.evaluate(el => el.offsetHeight);
  await markdownBody.dblclick();
  await markdownEditor.locator('textarea').fill('Kept note draft');
  await outside();
  assert.equal((await current('note-test')).question, 'Original note');
  assert.equal(await page.evaluate(() => window.__testRerunCount), 0);
  const status = markdownSurface.getByText('草稿未保存', { exact: true });
  await status.waitFor({ state: 'visible' });
  assert.ok(await status.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(await markdownSurface.evaluate(el => el.offsetHeight), readingHeight);
  assert.ok(await markdownBody.evaluate(el => el.clientHeight > 0 && el.parentElement.clientHeight >= el.clientHeight - 1),
    'A one-line reading surface must stay visible next to the retained draft notice');
  await markdownBody.dblclick();
  assert.equal(await markdownEditor.locator('textarea').inputValue(), 'Kept note draft');
  await markdownEditor.locator('textarea').fill('');
  await outside();
  await markdownBody.dblclick();
  assert.equal(await markdownEditor.locator('textarea').inputValue(), '');
  await markdownEditor.locator('textarea').press('Escape');
  assert.equal(await markdownSurface.getAttribute('aria-label'), '编辑 Markdown 节点');
  assert.equal((await current('note-test')).question, 'Original note');
  await markdownBody.dblclick();
  await markdownEditor.locator('textarea').fill('Saved note');
  await markdownEditor.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await current('note-test')).question, 'Saved note');
  assert.equal(await page.evaluate(() => window.__testRerunCount), 0);
  await page.evaluate(() => { window.__store.setState({ rerunNode: window.__testRerun }); });
  check('Markdown drafts persist outside, Escape discards and saving never sends a downstream question');

  await install([fixture('file-test', 'content', '', { stepKind: 'file', attachments: [{
    id: 'image-test', name: 'sample.png', type: 'image/png', size: 68,
    content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMRsAAAAASUVORK5CYII=',
    extractedText: 'Original extraction', extractedBy: 'manual',
  }] })]);
  const toggle = node('file-test').locator('[data-extract-toggle]');
  await toggle.click();
  let extraction = node('file-test').locator('[data-extraction-editor]');
  const replaceExtraction = extraction.getByRole('button', { name: '重新提取并替换文本', exact: true });
  assert.equal(await replaceExtraction.isVisible(), true);
  assert.equal(await replaceExtraction.getAttribute('aria-describedby'), null);
  await extraction.locator('textarea').fill('Kept extraction');
  assert.equal(await extraction.getByLabel('提取内容', { exact: true }).inputValue(), 'Kept extraction');
  const replaceWarning = extraction.getByText('重新提取会放弃未保存的修改。', { exact: true });
  assert.equal(await replaceWarning.isVisible(), true);
  assert.equal(await replaceExtraction.getAttribute('aria-describedby'), await replaceWarning.getAttribute('id'));
  await outside();
  assert.equal((await current('file-test')).attachments[0].extractedText, 'Original extraction');
  await toggle.click();
  assert.equal(await extraction.locator('textarea').inputValue(), 'Kept extraction');
  await extraction.locator('textarea').press('Escape');
  await toggle.click();
  assert.equal(await extraction.locator('textarea').inputValue(), 'Original extraction');
  await extraction.locator('textarea').fill('');
  assert.equal(await extraction.getByLabel('提取内容', { exact: true }).inputValue(), '');
  await extraction.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await current('file-test')).attachments[0].extractedText, '');
  assert.equal(await toggle.count(), 1);
  check('image extraction keeps drafts, cancels safely, and can save an empty correction');

  const switcher = page.locator('[data-project-switcher]');
  await switcher.locator('.canvas-project-button').click();
  await switcher.getByRole('button', { name: '重命名', exact: true }).first().click();
  const projectInput = switcher.locator('[data-project-name-editor]');
  await projectInput.fill('Outside saved project');
  assert.equal(await projectInput.and(switcher.getByLabel('画布名称', { exact: true })).count(), 1);
  await outside();
  assert.equal(await projectInput.count(), 0);
  await switcher.locator('.canvas-project-button').getByText('Outside saved project', { exact: true }).waitFor();
  if (await switcher.getByRole('button', { name: '重命名', exact: true }).count() === 0) await switcher.locator('.canvas-project-button').click();
  await switcher.getByRole('button', { name: '重命名', exact: true }).first().click();
  await projectInput.fill('Cancelled project');
  await projectInput.press('Escape');
  await switcher.getByRole('button', { name: '重命名', exact: true }).first().waitFor({ state: 'attached' });
  assert.ok((await switcher.textContent()).includes('Outside saved project'));
  assert.equal(await projectInput.count(), 0);
  assert.ok(await switcher.getByRole('button', { name: '重命名', exact: true }).count() > 0);
  await page.keyboard.press('Escape');
  assert.equal(await switcher.getByRole('button', { name: '重命名', exact: true }).count(), 0);
  check('project outside saves; first Escape cancels rename; second Escape closes the menu');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  check('no browser errors or API writes');
} catch (error) {
  console.error(errors);
  console.error(await page.evaluate(() => ({
    nodes: window.__store?.getState().nodes.map(node => ({ id: node.id, kind: node.data.stepKind, question: node.data.question })),
    viewport: window.__rf?.getViewport(),
    project: document.querySelector('[data-project-switcher]')?.innerHTML.slice(0, 7000),
    body: document.body.innerText.slice(0, 3000),
  })));
  throw error;
} finally {
  await browser.close();
}
