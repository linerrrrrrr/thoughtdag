// Run against Vite in an isolated browser context; all API writes are blocked.
import assert from 'node:assert/strict';
import { readNodeDraft } from './fixtures/node-drafts.mjs';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to a Chromium browser');
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce' });
page.setDefaultTimeout(10000);
const errors = [], writes = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/api/**', async route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().method() + ' ' + route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const node = () => page.locator('.react-flow__node[data-id="dismiss-node"]');
const rename = () => node().locator('[data-node-title-input]');
const metadata = () => node().locator('[data-node-metadata-editor]');
const metadataToggle = () => node().locator('[data-node-metadata-toggle]');
const question = () => node().locator('[data-canvas-question-editor]');
const response = () => node().locator('[data-canvas-response-editor]');
const current = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'dismiss-node').data);
const blank = () => page.mouse.click(900, 840);
const check = name => { checks.push(name); console.log('PASS', name); };
const draft = field => readNodeDraft(page, field, 'dismiss-node');
const focusNode = () => page.evaluate(() => window.__store.getState().setSelectedNodeId('dismiss-node'));
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5189', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__ui && window.__rf);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setPanelOpen(false);
    window.__store.getState().setNodes([{ id: 'dismiss-node', type: 'thought', position: { x: 100, y: 100 }, selected: true,
      data: { displayName: '原名称', question: '原问题', response: '原回答', responses: ['原回答'], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
        tokenCount: 12, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [],
        includedAttachmentIds: [], roleMode: 'inherit'} }]);
    window.__store.getState().setEdges([]);
    window.__store.getState().setSelectedNodeId('dismiss-node');
  });
  await node().waitFor();
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await metadataToggle().click();
  await rename().fill('外点保留的名称草稿');
  await blank();
  await rename().waitFor({ state: 'detached' });
  assert.equal((await current()).displayName, '原名称');
  assert.equal(await draft('node-metadata-title'), '外点保留的名称草稿');
  await metadataToggle().click();
  assert.equal(await rename().inputValue(), '外点保留的名称草稿');
  await metadata().locator('[data-node-metadata-save]').click();
  assert.equal((await current()).displayName, '外点保留的名称草稿');
  assert.equal(await draft('node-metadata-title'), undefined);
  check('metadata outside click keeps the draft; reopening and explicit Save commits it');

  await focusNode();
  await metadataToggle().click();
  await rename().fill('取消这个名称');
  await rename().press('Escape');
  await rename().waitFor({ state: 'detached' });
  assert.equal((await current()).displayName, '外点保留的名称草稿');
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'dismiss-node');
  assert.ok(await metadataToggle().evaluate(el => el === document.activeElement), 'Escape returns focus to the metadata trigger');
  assert.equal(await draft('node-metadata-title'), undefined);
  check('Escape cancels the metadata edit without clearing canvas selection');

  await metadataToggle().click();
  await rename().fill('中文组词');
  await rename().evaluate(el => {
    for (const key of ['Enter', 'Escape']) el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true, keyCode: 229 }));
  });
  assert.equal(await rename().count(), 1);
  assert.equal((await current()).displayName, '外点保留的名称草稿');
  await rename().press('Tab');
  assert.equal(await rename().count(), 1, 'Tab to summary stays inside the complete editor');
  assert.ok(await metadata().locator('[data-node-summary-input]').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.ok(await metadata().locator('[data-node-metadata-cancel]').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  assert.equal((await current()).displayName, '外点保留的名称草稿');
  check('IME does not submit or cancel; internal Tab then Enter activates Cancel');

  await metadataToggle().click();
  await rename().fill('Tab 保留草稿');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  assert.equal(await rename().count(), 1, 'Tab through fields and buttons stays inside the editor');
  await page.keyboard.press('Tab');
  await rename().waitFor({ state: 'detached' });
  assert.equal((await current()).displayName, '外点保留的名称草稿');
  assert.equal(await draft('node-metadata-title'), 'Tab 保留草稿');
  await metadataToggle().click();
  assert.equal(await rename().inputValue(), 'Tab 保留草稿');
  await rename().press('Escape');
  check('Tab leaving the complete metadata editor preserves a draft without submitting');

  await node().locator('[data-edit-question]').click();
  await question().fill('尚未提交的新问题');
  await blank();
  await question().waitFor({ state: 'detached' });
  assert.equal((await current()).question, '原问题');
  assert.equal(await draft('question-edit'), '尚未提交的新问题');
  await node().locator('[data-edit-question]').click();
  assert.equal(await question().inputValue(), '尚未提交的新问题');
  await question().fill('');
  await blank();
  await node().locator('[data-edit-question]').click();
  assert.equal(await question().inputValue(), '', 'Empty draft is distinct from missing draft');
  await question().press('Escape');
  assert.equal(await draft('question-edit'), undefined);
  await node().locator('[data-edit-question]').click();
  assert.equal(await question().inputValue(), '原问题');
  await question().press('End');
  await question().press('Shift+Enter');
  assert.equal(await question().inputValue(), '原问题\n');
  await question().press('Escape');
  check('question outside suspends, empty draft restores, Escape discards, Shift+Enter never generates');

  await node().locator('[data-edit-response]').click();
  await response().fill('修改的回答草稿');
  await blank();
  assert.equal((await current()).response, '原回答');
  await node().locator('[data-edit-response]').click();
  assert.equal(await response().inputValue(), '修改的回答草稿');
  await node().getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await current()).response, '修改的回答草稿');
  assert.equal(await draft('response-edit'), undefined);
  check('response resumes outside draft and saves only explicitly');

  await focusNode();
  await page.evaluate(() => window.__ui.getState().setPanelOpen(true, window.__store.getState().selectedNodeId));
  const panel = page.locator('[data-focus-panel]');
  await panel.waitFor();
  assert.equal(await panel.locator('[data-role-line-set], [data-role-line-edit], [data-role-editor]').count(), 0);
  assert.ok((await panel.locator('[data-node-info]').textContent()).includes('tokens'));
  await panel.locator('[data-edit-question]').click();
  const panelQuestion = panel.locator('[data-conversation-question] textarea');
  await panelQuestion.fill('详情中的临时问题草稿');
  await panel.locator('[data-focus-tab="materials"]').click();
  await panel.locator('[data-node-info]').waitFor();
  await panelQuestion.waitFor({ state: 'detached' });
  assert.equal(await draft('question-edit'), '详情中的临时问题草稿');
  await panel.locator('[data-focus-tab="conversation"]').click();
  await panel.locator('[data-edit-question]').click();
  assert.equal(await panelQuestion.inputValue(), '详情中的临时问题草稿');
  await panelQuestion.press('Escape');
  assert.equal(await draft('question-edit'), undefined);
  assert.equal((await current()).question, '原问题');
  check('the role-free inspection line preserves tokens; panel question drafts suspend and cancel safely');

  const requestConfirm = action => page.evaluate(async action => {
    const { confirmDialog, confirmDeletion } = await import('/src/lib/ui-store.ts');
    const options = { title: '测试确认', message: '焦点决定 Enter 行为' };
    const request = action === 'delete' ? confirmDeletion(options)
      : confirmDialog({ ...options, danger: true, confirmLabel: '重启' });
    window.__confirmRequest = request;
  }, action);
  await requestConfirm('restart');
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '取消');
  await requestConfirm('delete');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '删除');
  await requestConfirm('restart');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '取消');
  await page.keyboard.press('Enter');
  await confirm.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__confirmRequest), false);
  await requestConfirm('delete');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '取消');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '删除');
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__confirmRequest), false);
  check('replacing a confirmation resets focus to Delete or Cancel, Tab stays inside, and Escape cancels');

  assert.deepEqual(writes, [], 'Dismissal must never cause API writes');
  assert.deepEqual(errors, [], 'No page errors');
  await mkdir('local-tests/edit-dismiss', { recursive: true });
  await page.screenshot({ path: 'local-tests/edit-dismiss/verified.png' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await node().locator('[data-edit-question]').click();
  await page.screenshot({ path: 'local-tests/edit-dismiss/dark-editor.png' });
  await question().press('Escape');
  const backup = await page.evaluate(() => JSON.stringify({
    name: 'Duplicate import', nodes: window.__store.getState().nodes, edges: [],
  }));
  const importCopy = () => page.evaluate(async text => {
    const { importProjectFromFile } = await import('/src/lib/export.ts');
    if (!await importProjectFromFile(new File([text], 'copy.thoughtdag.json'))) throw Error('Import failed');
    return window.__projects.getState().activeId;
  }, backup);
  const firstCopy = await importCopy();
  await node().locator('[data-edit-response]').click();
  const savedAnswer = await response().inputValue();
  assert.ok(savedAnswer);
  await response().fill('');
  await blank();
  const secondCopy = await importCopy();
  assert.notEqual(secondCopy, firstCopy);
  await node().locator('[data-edit-response]').click();
  assert.equal(await response().inputValue(), savedAnswer);
  await response().fill('Only on the second canvas');
  await blank();
  await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), firstCopy);
  await node().locator('[data-edit-response]').click();
  assert.equal(await response().inputValue(), '');
  await blank();
  await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), secondCopy);
  await node().locator('[data-edit-response]').click();
  assert.equal(await response().inputValue(), 'Only on the second canvas');
  check('duplicate imports keep independent answer drafts, including an intentionally empty draft');
  const attachImage = () => page.evaluate(() => window.__store.getState().addAttachment('dismiss-node', {
    id: 'sample', name: 'sample.png', type: 'image/png', size: 64,
    content: document.createElement('canvas').toDataURL().split(',')[1], extractedText: 'Original extraction',
  }));
  await attachImage();
  let releaseExtraction;
  const release = new Promise(resolve => { releaseExtraction = resolve; });
  await page.route('**/api/claude', async route => {
    await release;
    await route.fulfill({ json: { text: 'Late extraction' } });
  });
  const requested = page.waitForRequest('**/api/claude');
  await page.evaluate(async () => {
    const { setModelsCache } = await import('/src/lib/use-models.ts');
    setModelsCache({ default: 'vision-test', models: [{ id: 'vision-test', name: 'Vision test', vision: true }] });
    const { extractImage } = await import('/src/lib/content.ts');
    window.__pendingExtraction = extractImage('dismiss-node', 'sample');
  });
  await requested;
  await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), firstCopy);
  await attachImage();
  releaseExtraction();
  await page.evaluate(() => window.__pendingExtraction);
  const extraction = await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'dismiss-node').data.attachments[0]);
  assert.equal(extraction.extractedText, 'Original extraction');
  check('a late image extraction cannot update the same attachment in another imported canvas');
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log(`${checks.length} interaction checks passed; no API writes or page errors.`);
} catch (error) {
  await mkdir('local-tests/edit-dismiss', { recursive: true });
  await page.screenshot({ path: 'local-tests/edit-dismiss/failure.png' });
  throw error;
} finally { await browser.close(); }
