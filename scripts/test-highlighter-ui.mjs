// The highlighter is an explicit, persistent tool. All data and API calls here are isolated fixtures.
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { expectPenCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { clickSettingsBackdrop, openSettingsSection } from './fixtures/canvas-model-picker.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1050 }, locale: 'zh-CN', reducedMotion: 'reduce' });
page.setDefaultTimeout(12000);
const errors = [], writes = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404 }));
await page.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(initNodePickerFixture);
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
});
const output = 'local-tests/highlighter';
await mkdir(output, { recursive: true });
const check = name => { checks.push(name); console.log('PASS', name); };
const card = page.locator('.react-flow__node[data-id="highlight-answer"]');
const panel = page.locator('[data-focus-panel]');
const reader = page.locator('[data-material-reader]');
const toggle = surface => surface.locator('[data-highlighter-toggle]');
const highlightSection = surface => surface.locator('[data-node-highlights]');
const disclosure = surface => highlightSection(surface).locator('[data-highlight-disclosure]');
const marks = id => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data.highlights, id);
const count = async id => (await marks(id)).length;
const visibleMarks = surface => surface.locator('mark.highlight-mark').allTextContents();
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const clearSelection = () => page.evaluate(() => window.getSelection()?.removeAllRanges());
// Select rendered text across any nested inline markup, then release within its owning surface.
async function selectText(surface, text) {
  await surface.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes = []; let node;
    while ((node = walker.nextNode())) nodes.push(node);
    const whole = nodes.map(node => node.textContent).join('');
    const start = whole.indexOf(text);
    if (start < 0) throw new Error(`Missing selection text: ${text}`);
    const locate = (offset, startPoint = false) => {
      for (const node of nodes) {
        if (offset < node.textContent.length || (!startPoint && offset === node.textContent.length)) return [node, offset];
        offset -= node.textContent.length;
      }
      throw new Error('Selection endpoint is outside fixture');
    };
    const range = document.createRange();
    range.setStart(...locate(start, true)); range.setEnd(...locate(start + text.length));
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    const target = range.endContainer.parentElement;
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
  }, text);
  await settle();
}

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5173', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated(),
    undefined, { timeout: 60000 });
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    const response = 'Alpha evidence matters. 第一段用于连续划选。\n\nBeta finding stays visible. 第二段保留阅读节奏。\n\n```js\nconst codeOnly = 42;\n```';
    const instruction = { id: 'followup', kind: 'user', sourceType: 'userMessage', status: 'completed',
      text: '请补充 **回归验证**。', startedAt: 1 };
    const base = { responses: [response, `${response}\n\nVersion two.`], response, responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      tokenCount: 45, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [],
      includedAttachmentIds: [], roleMode: 'inherit', detailLevel: 'full' };
    const nodes = [
      { id: 'highlight-answer', type: 'thought', position: { x: 100, y: 135 }, width: 560,
        data: { ...base, displayName: '荧光笔交互验收', question: '如何保留阅读中的重点？请核对 **Version two**。\n\n' + instruction.text,
          agentActivities: [[instruction], [instruction]] } },
      { id: 'highlight-material', type: 'thought', position: { x: 950, y: 150 },
        data: { ...base, response: '', responses: [], stepKind: 'markdown',
          question: '| 编号 | 内容 |\n| --- | --- |\n| B1 | Material **passage** one. |\n| B2 | Material passage two. |' } },
      { id: 'highlight-rail', type: 'thought', position: { x: 950, y: 600 },
        data: { ...base, response: 'Rail answer to mark.', responses: ['Rail answer to mark.'], question: 'A reading question'} },
    ];
    const edges = [{ id: 'material-rail', source: 'highlight-material', target: 'highlight-rail' }];
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
  });
  await card.waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const answer = card.locator('[data-conversation-answer]');
  await toggle(card).waitFor();
  assert.equal(await highlightSection(card).count(), 1);
  assert.equal(await highlightSection(card).locator('[data-highlighter-toggle]').count(), 1);
  assert.equal(await card.locator('.conversation-actions [data-highlighter-toggle]').count(), 0);
  assert.equal(await disclosure(card).getAttribute('aria-expanded'), 'false');
  assert.equal(await toggle(card).evaluate(element => element.closest('[data-highlight-disclosure]') === null), true,
    'The highlighter is an independent action, not nested inside the disclosure button');
  const beforeEmptyDisclosure = await page.evaluate(() => ({
    highlights: window.__store.getState().nodes.find(node => node.id === 'highlight-answer').data.highlights,
    historyIndex: window.__store.getState().historyIndex,
  }));
  await disclosure(card).click();
  assert.equal(await disclosure(card).getAttribute('aria-expanded'), 'true');
  assert.equal(await highlightSection(card).locator('[data-highlight-list]').isVisible(), true);
  assert.deepEqual(await highlightSection(card).locator('.node-highlight-modes button').allTextContents(),
    ['仅供阅读', '标注重点', '仅传高亮']);
  assert.equal(await highlightSection(card).locator('p').count(), 0, 'The empty teaching prompt is removed');
  const promptEntry = highlightSection(card).locator('[data-highlight-prompt-settings]');
  const preferences = page.locator('[data-highlight-prompt]');
  const field = preferences.getByRole('textbox', { name: '分支提示词' });
  const save = preferences.locator('[data-editor-action="save"]');
  const storedPrompt = () => page.evaluate(() => localStorage.getItem('thoughtdag.highlightBranchPrompt'));
  await promptEntry.click();
  const defaultPrompt = await field.inputValue();
  assert.match(defaultPrompt, /^Apply the following user request to the selected passage/);
  assert.equal(await save.isDisabled(), true);
  await field.fill('第一行');
  await field.press('End');
  await field.press('Enter');
  await field.pressSequentially('second line');
  const custom = '第一行\nsecond line';
  assert.equal(await field.inputValue(), custom);
  await clickSettingsBackdrop(page);
  assert.equal(await storedPrompt(), null);
  await openSettingsSection(page, 'highlights');
  assert.equal(await field.inputValue(), custom);
  await save.click();
  assert.equal(await storedPrompt(), custom);
  await field.fill('');
  await openSettingsSection(page, 'nodes');
  await openSettingsSection(page, 'highlights');
  assert.equal(await field.inputValue(), '');
  assert.equal(await storedPrompt(), custom);
  await field.focus();
  await field.press('Escape');
  assert.equal(await field.inputValue(), custom);
  await preferences.locator('[data-highlight-prompt-reset]').click();
  assert.equal(await field.inputValue(), defaultPrompt);
  assert.equal(await storedPrompt(), custom);
  await preferences.getByRole('button', { name: '取消' }).click();
  assert.equal(await field.inputValue(), custom);
  await field.fill('  \n ');
  await save.click();
  assert.equal(await field.inputValue(), defaultPrompt);
  assert.equal(await storedPrompt(), null);
  await page.keyboard.press('Escape');
  await preferences.waitFor({ state: 'detached' });
  check('highlight prompts preserve multiline and empty drafts, require Save, and restore the built-in default');
  await disclosure(card).click();
  assert.equal(await highlightSection(card).locator('[data-highlight-list]').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => ({
    highlights: window.__store.getState().nodes.find(node => node.id === 'highlight-answer').data.highlights,
    historyIndex: window.__store.getState().historyIndex,
  })), beforeEmptyDisclosure);
  check('a dedicated collapsed highlights section owns the pen even when empty and disclosure never writes data');
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'false');
  await selectText(answer, 'Alpha evidence matters.');
  assert.equal(await count('highlight-answer'), 0);
  assert.equal(await answer.getByRole('button', { name: '高亮', exact: true }).count(), 0);
  assert.equal(await card.getByRole('button', { name: '探索', exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), 'Alpha evidence matters.');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 3);
  check('ordinary selection stays available for copying without exploration actions or new nodes');

  // Selection opens its inspector after a delay; let that outer layer mount
  // before activating the pen whose Escape behavior this fixture exercises.
  await page.locator('[data-selection-properties]').waitFor();
  await toggle(card).click();
  assert.deepEqual(await visibleMarks(answer), ['Alpha evidence matters.'], 'Clicking the pen marks the existing selection immediately');
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'true');
  const tip = await expectPenCursor(answer.locator('mark.highlight-mark').first());
  await expectPenCursor(card.locator('[data-highlight-turn="question"]').first());
  assert.equal(await page.evaluate(() => window.getSelection().isCollapsed), true);
  await toggle(card).click();
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  assert.equal(await count('highlight-answer'), 0);
  check('clicking the pen applies the selection once and a single undo removes it');

  await disclosure(card).click();
  await highlightSection(card).getByRole('button', { name: '仅供阅读', exact: true }).click();
  await disclosure(card).click();
  await toggle(card).click();
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'true');
  assert.equal(await card.getByRole('button', { name: '探索', exact: true }).count(), 0);
  const drag = await answer.evaluate(element => {
    const text = element.querySelector('p').firstChild;
    const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 'Alpha evidence matters.'.length);
    const rect = range.getBoundingClientRect();
    return { x1: rect.left, x2: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(drag.x1 + 0.2, drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.x2, drag.y, { steps: 12 });
  await page.mouse.up();
  await settle();
  assert.deepEqual((await marks('highlight-answer')).map(h => h.text), ['Alpha evidence matters.']);
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'true');
  await selectText(answer, 'Beta finding stays visible.');
  assert.equal(await count('highlight-answer'), 2);
  assert.equal(await answer.locator('mark.highlight-mark').count(), 2);
  const code = answer.locator('pre code');
  const codeText = 'const codeOnly = 42;';
  const original = await code.textContent();
  const proseMarks = await marks('highlight-answer');
  await selectText(code, codeText);
  const codeMarks = await marks('highlight-answer');
  assert.equal(codeMarks.length, 3);
  assert.equal(codeMarks.at(-1).text, codeText);
  assert.equal((await visibleMarks(code)).join(''), codeText);
  assert.ok(await code.locator('span mark.highlight-mark').count() >= 2, 'Ink crosses syntax tokens');
  assert.equal(await code.textContent(), original);
  await selectText(code, codeText);
  assert.deepEqual(await marks('highlight-answer'), proseMarks);
  assert.deepEqual(await visibleMarks(code), []);
  assert.equal(await code.textContent(), original);
  check('the active pen marks and unmarks a whole syntax-highlighted line without changing the code');

  await selectText(answer, 'Alpha evidence matters.');
  assert.deepEqual((await marks('highlight-answer')).map(mark => mark.text), ['Beta finding stays visible.']);
  await selectText(answer, 'Alpha evidence matters.');
  assert.equal(await count('highlight-answer'), 2);
  check('the active pen removes an exact repeat selection and can mark it again');

  const beforeFold = await marks('highlight-answer');
  await disclosure(card).click();
  assert.equal(await disclosure(card).getAttribute('aria-expanded'), 'true');
  for (const mark of beforeFold) {
    assert.equal(await highlightSection(card).locator('[data-highlight-list]').getByText(mark.text, { exact: true }).count(), 1);
    assert.equal(await card.getByText(mark.text, { exact: true }).count(), 2,
      'The passage appears once in the highlight list and once in the answer, without a duplicate chip');
  }
  for (const [label, mode] of [['标注重点', 'tag'], ['仅传高亮', 'filter'], ['仅供阅读', 'off']]) {
    const button = highlightSection(card).getByRole('button', { name: label, exact: true });
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await highlightSection(card).locator('.node-highlight-modes [aria-pressed="true"]').count(), 1);
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'highlight-answer').data.highlightMode), mode);
    assert.deepEqual(await marks('highlight-answer'), beforeFold);
    assert.equal(await answer.locator('mark.highlight-mark').count(), 2);
  }
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  assert.equal(await highlightSection(card).getByRole('button', { name: '仅传高亮', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => window.__store.getState().redo());
  await settle();
  assert.equal(await highlightSection(card).getByRole('button', { name: '仅供阅读', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.screenshot({ path: `${output}/reading-only-node-light-zh.png` });
  check('all three modes preserve visible marks, reading-only is selectable before marking, and mode changes are undoable');
  await disclosure(card).click();
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await marks('highlight-answer'), beforeFold);
  assert.equal(await highlightSection(card).locator('[data-highlight-list]').isVisible(), false);
  check('collapsing saved highlights preserves the active pen and stored passages without duplicate chips');

  const selectAcrossTurns = () => card.evaluate(element => {
    const start = element.querySelector('.conversation-user-message strong');
    const end = element.querySelector('[data-conversation-answer] p').firstChild;
    const range = document.createRange();
    range.setStart(start, 0); range.setEnd(end, 1);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    end.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await selectAcrossTurns();
  await settle();
  assert.equal(await count('highlight-answer'), 2);
  await clearSelection();
  await page.screenshot({ path: `${output}/node-light-zh.png` });
  await page.keyboard.press('Escape');
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'false');
  // Undo the mode choices before the last saved passage.
  for (let step = 0; step < 3; step++) await page.evaluate(() => window.__store.getState().undo());
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await count('highlight-answer'), 1);
  check('cross-boundary selections do not write; Escape exits the tool and highlights remain undoable');

  const validMarks = await marks('highlight-answer');
  await selectAcrossTurns();
  await toggle(card).click();
  assert.deepEqual(await marks('highlight-answer'), validMarks);
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'true');
  await toggle(card).click();
  const otherAnswer = page.locator('.react-flow__node[data-id="highlight-rail"] [data-conversation-answer]');
  await selectText(otherAnswer, 'Rail answer to mark.');
  await toggle(card).click();
  assert.deepEqual(await marks('highlight-answer'), validMarks);
  assert.equal(await count('highlight-rail'), 0);
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'true');
  check('clicking the pen ignores existing selections across turns or on a different node');

  await card.locator('[data-edit-response]').click();
  await card.locator('[data-canvas-response-editor]').waitFor();
  await page.keyboard.press('Escape');
  await toggle(card).waitFor();
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'false');
  await toggle(card).click();
  await page.evaluate(() => window.__store.getState().navigateVersion('highlight-answer', 'next'));
  await settle();
  assert.equal(await toggle(card).getAttribute('aria-pressed'), 'false');
  check('editing and switching answer versions exit the highlighter');

  const question = card.locator('.conversation-user-message');
  const sharedText = 'Version two';
  const countBeforeQuestion = await count('highlight-answer');
  const questionDrag = await question.locator('strong').evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return { start: rect.left + 0.2, end: rect.right - 0.2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(questionDrag.start, questionDrag.y);
  await page.mouse.down();
  await page.mouse.move(questionDrag.end, questionDrag.y, { steps: 12 });
  await page.mouse.up();
  await settle();
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), sharedText);
  assert.equal(await count('highlight-answer'), countBeforeQuestion);
  await toggle(card).click();
  assert.deepEqual(await visibleMarks(question), [sharedText], 'The pen marks the formatted question selected with the mouse');
  assert.equal((await marks('highlight-answer')).at(-1).source, 'question');
  assert.ok(!(await visibleMarks(answer)).includes(sharedText));
  await selectText(question, sharedText);
  assert.equal(await count('highlight-answer'), countBeforeQuestion);
  await selectText(question, sharedText);
  assert.equal(await count('highlight-answer'), countBeforeQuestion + 1);
  const activity = card.locator('[data-agent-activity]');
  const supplementary = activity.locator('.activity-user-message');
  await activity.locator('[data-activity-user-summary]').waitFor();
  await toggle(card).click();
  await selectText(supplementary, '回归验证');
  await toggle(card).click();
  assert.equal((await marks('highlight-answer')).at(-1).source, 'question');
  await activity.locator('[data-activity-history]').click();
  assert.deepEqual(await visibleMarks(supplementary), ['回归验证']);
  await selectText(supplementary, '请补充');
  await activity.locator('[data-activity-history]').click();
  assert.deepEqual(await visibleMarks(supplementary), ['请补充', '回归验证']);
  assert.equal(await count('highlight-answer'), countBeforeQuestion + 3);
  await toggle(card).click();
  check('canvas marks the user question with a mouse and preserves supplementary instruction marks across history disclosure');

  await clickNodeAction(card, '[data-node-details]');
  await panel.waitFor();
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    window.__ui.setState({ panelWidth: 380 });
  });
  const panelAnswer = panel.locator('.focus-assistant-message');
  assert.equal(await highlightSection(panel).count(), 1);
  assert.equal(await highlightSection(panel).locator('[data-highlighter-toggle]').count(), 1);
  assert.equal(await panel.locator('.focus-response-actions [data-highlighter-toggle], .conversation-actions [data-highlighter-toggle]').count(), 0);
  assert.equal(await disclosure(panel).getAttribute('aria-expanded'), 'false');
  await selectText(panelAnswer, '第二段保留阅读节奏。');
  assert.equal(await panel.getByRole('button', { name: 'Explore', exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '第二段保留阅读节奏。');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 3);
  await toggle(panel).click();
  assert.ok((await visibleMarks(panelAnswer)).includes('第二段保留阅读节奏。'));
  assert.deepEqual(await visibleMarks(answer), await visibleMarks(panelAnswer));
  assert.equal(await toggle(panel).getAttribute('aria-pressed'), 'true');
  const panelQuestion = panel.locator('[data-conversation-user-message]');
  assert.equal(await expectPenCursor(panelQuestion.first()), tip);
  assert.equal(await expectPenCursor(panelAnswer.locator('p').first()), tip);
  assert.deepEqual(await visibleMarks(panelQuestion), [sharedText]);
  assert.deepEqual(await visibleMarks(panel.locator('.activity-user-message')), ['请补充', '回归验证']);
  await selectText(panelQuestion, '阅读中的重点');
  await selectText(panelAnswer, sharedText);
  await selectText(panelAnswer, sharedText);
  assert.ok(!(await visibleMarks(answer)).includes(sharedText));
  assert.ok((await visibleMarks(question)).includes(sharedText));
  await selectText(panelAnswer, sharedText);
  assert.deepEqual(await visibleMarks(question), ['阅读中的重点', sharedText]);
  assert.ok((await visibleMarks(answer)).includes(sharedText));
  assert.equal(await count('highlight-answer'), countBeforeQuestion + 6);
  check('panel question marks sync to the card and identical question and answer passages are marked independently');
  const panelMarks = await marks('highlight-answer');
  await disclosure(panel).click();
  assert.equal(await highlightSection(panel).locator('[data-highlight-list]').isVisible(), true);
  assert.deepEqual(await highlightSection(panel).locator('.node-highlight-modes button').allTextContents(),
    ['Reading only', 'Tag important', 'Highlights only']);
  const copies = highlightSection(panel).locator('.node-highlight-item').filter({ hasText: sharedText });
  assert.equal(await copies.count(), 2);
  await copies.last().hover();
  for (const surface of [panelAnswer, answer]) {
    assert.deepEqual(await surface.locator('mark[data-highlight-paired]').allTextContents(), [sharedText]);
  }
  for (const surface of [panelQuestion, question]) {
    assert.equal(await surface.locator('mark[data-highlight-paired]').count(), 0);
    const ink = await surface.locator('strong mark').evaluate(mark => {
      const style = getComputedStyle(mark), parent = getComputedStyle(mark.parentElement);
      return [style.color === parent.color, style.fontWeight === parent.fontWeight, style.paddingInline, style.backgroundImage];
    });
    assert.deepEqual(ink.slice(0, 3), [true, true, '0px']);
    assert.match(ink[3], /linear-gradient/);
  }
  await panelQuestion.locator('strong mark').hover();
  assert.equal(await copies.first().getAttribute('data-highlight-paired'), '');
  assert.equal(await copies.last().getAttribute('data-highlight-paired'), null);
  await page.mouse.move(5, 5);
  assert.equal(await page.locator('[data-highlight-paired]').count(), 0);
  check('identical question and answer marks pair with their own excerpts and keep the surrounding typography');
  await highlightSection(panel).getByRole('button', { name: 'Branch prompt' }).click();
  assert.equal(await preferences.getByRole('textbox', { name: 'Branch prompt' }).inputValue(), defaultPrompt);
  await clickSettingsBackdrop(page);
  assert.equal(await highlightSection(panel).getByRole('button', { name: 'Reading only', exact: true }).getAttribute('aria-pressed'), 'true');
  await highlightSection(panel).getByRole('button', { name: 'Tag important', exact: true }).click();
  await highlightSection(panel).getByRole('button', { name: 'Reading only', exact: true }).click();
  assert.deepEqual(await marks('highlight-answer'), panelMarks);
  assert.deepEqual(await visibleMarks(panelAnswer), await visibleMarks(answer));
  assert.equal(await highlightSection(panel).evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
  await page.screenshot({ path: `${output}/reading-only-panel-dark-en.png` });
  await disclosure(panel).click();
  assert.equal(await toggle(panel).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await marks('highlight-answer'), panelMarks);
  await page.screenshot({ path: `${output}/panel-dark-en.png` });
  await page.keyboard.press('Escape');
  assert.equal(await toggle(panel).getAttribute('aria-pressed'), 'false');
  assert.equal(await panel.count(), 1, 'Escape exits the tool before closing the reading panel');
  assert.equal(await panel.evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
  check('narrow dark English details share the tool and Escape preserves the panel');

  const instruction = panelMarks.find(mark => mark.source === 'question' && mark.text === '回归验证');
  await card.locator(`[data-overview-ruler-mark="ruler/text//${instruction.id}/0"]`).press('Enter');
  assert.equal(await panel.locator('.activity-user-message').evaluate(element => {
    const highlight = CSS.highlights.get('ruler-destination');
    return highlight && [...highlight].some(range => element.contains(range.startContainer));
  }), true, 'The ruler jumps to the supplementary instruction in the open panel');
  await page.evaluate(() => window.__store.getState().navigateVersion('highlight-answer', 'prev'));
  await settle();
  assert.ok((await visibleMarks(panelQuestion)).includes(sharedText));
  assert.ok(!(await marks('highlight-answer')).some(mark => !mark.source && mark.text === sharedText));
  check('the ruler locates the instruction, and switching answer versions preserves matching question marks');

  await page.evaluate(async () => {
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setReaderMode('full');
    window.__ui.getState().setReaderNodeId('highlight-material', { threadId: 'highlight-rail' });
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
  });
  await reader.waitFor();
  const materialToggle = toggle(reader).first();
  const material = reader.locator('[data-reader-highlight-surface]');
  const cell = material.locator('td').filter({ hasText: 'Material passage one.' });
  const dragCell = async () => {
    const points = await cell.evaluate(element => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode();
      let last = first;
      while (walker.nextNode()) last = walker.currentNode;
      const range = document.createRange();
      range.setStart(first, 0); range.collapse(true);
      const start = range.getBoundingClientRect();
      range.setStart(last, last.length); range.collapse(true);
      const end = range.getBoundingClientRect();
      return [start.left + 0.2, end.right - 0.2, start.y + start.height / 2];
    });
    await page.mouse.move(points[0], points[2]);
    await page.mouse.down();
    await page.mouse.move(points[1], points[2], { steps: 16 });
    await page.mouse.up();
    await settle();
  };
  await dragCell();
  assert.equal(await count('highlight-material'), 0);
  await materialToggle.click();
  assert.equal(await materialToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await expectPenCursor(cell), tip);
  assert.equal(await count('highlight-material'), 1);
  assert.equal((await visibleMarks(material)).join(''), 'Material passage one.');
  await materialToggle.click();
  assert.equal(await materialToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await count('highlight-material'), 1);
  await materialToggle.click();
  await dragCell();
  assert.equal(await count('highlight-material'), 0);
  assert.deepEqual(await visibleMarks(material), []);
  assert.equal(await reader.locator('[data-reader-markdown-editor]').count(), 0);
  await selectText(material, 'Material passage one.');
  const rail = reader.locator('[data-turn-answer="highlight-rail"]');
  await rail.waitFor();
  const railToggle = toggle(reader.locator('[data-reader-rail]'));
  await selectText(rail, 'Rail answer to mark.');
  assert.equal(await count('highlight-rail'), 0);
  await railToggle.click();
  assert.equal(await materialToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await railToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await count('highlight-rail'), 1);
  const railQuestion = reader.locator('[data-turn-question="highlight-rail"]');
  assert.equal(await expectPenCursor(railQuestion), tip);
  assert.equal(await expectPenCursor(rail), tip);
  assert.notEqual(await cell.evaluate(el => getComputedStyle(el).cursor), tip);
  await selectText(railQuestion, 'reading question');
  assert.deepEqual(await visibleMarks(railQuestion), ['reading question']);
  assert.deepEqual(await visibleMarks(rail), ['Rail answer to mark.']);
  assert.equal(await count('highlight-rail'), 2);
  assert.equal(await count('highlight-material'), 1);
  assert.equal(await page.locator('[data-reader-clip-markdown]').count(), 0);
  assert.equal(await reader.locator('[data-reader-highlight]').count(), 0);
  await page.screenshot({ path: `${output}/material-light-zh.png` });
  await page.keyboard.press('Escape');
  assert.equal(await railToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await reader.count(), 1);
  check('material and rail highlights write to their own nodes; Escape leaves the reader open');

  const bodyList = reader.locator('[data-reader-heading] [data-reader-highlight-menu-toggle]');
  const railList = reader.locator('[data-reader-rail] [data-reader-highlight-menu-toggle]');
  const menu = page.locator('[data-reader-highlight-menu]');
  await materialToggle.click();
  await selectText(material, 'Material passage two.');
  await bodyList.click();
  assert.equal(await menu.getByRole('button').count(), 2);
  await page.keyboard.press('Escape');
  assert.equal(await menu.count(), 0);
  assert.equal(await materialToggle.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await materialToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await reader.count(), 1);
  await page.evaluate(async () => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await page.setViewportSize({ width: 820, height: 720 });
  await bodyList.press('Enter');
  const menuBox = await menu.boundingBox();
  assert.ok(menuBox.x >= 0 && menuBox.y >= 0 && menuBox.x + menuBox.width <= 820 && menuBox.y + menuBox.height <= 720);
  await page.screenshot({ path: `${output}/markdown-highlight-removal-dark-zh.png` });
  await menu.getByRole('button', { name: '删除「Material passage one.」', exact: true }).press('Enter');
  assert.equal(await menu.getByRole('button').count(), 1);
  assert.deepEqual(await visibleMarks(material), ['Material passage two.']);
  assert.equal(await material.locator('td strong').textContent(), 'passage');
  await page.keyboard.press('Escape');
  const remaining = await marks('highlight-material');
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await count('highlight-material'), 2);
  await page.evaluate(() => window.__store.getState().redo());
  assert.deepEqual(await marks('highlight-material'), remaining);
  check('in a Markdown node table, keyboard deletion preserves Markdown formatting and is a single undoable edit');

  await railList.click();
  await menu.getByRole('button', { name: /Rail answer to mark/ }).click();
  assert.deepEqual(await visibleMarks(rail), []);
  assert.deepEqual(await visibleMarks(railQuestion), ['reading question']);
  await menu.getByRole('button').click();
  assert.equal(await menu.count(), 0);
  assert.equal(await railList.count(), 0);
  assert.deepEqual(await marks('highlight-material'), remaining);
  await page.evaluate(async () => { await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('highlight-material', { threadId: 'highlight-rail' }));
  await material.waitFor();
  assert.deepEqual(await visibleMarks(material), ['Material passage two.']);
  assert.deepEqual(await marks('highlight-material'), remaining);
  assert.equal(await count('highlight-rail'), 0);
  check('removing the last rail highlight closes the list and deleted passages stay deleted after a reload');

  await page.evaluate(() => {
    const base = window.__store.getState().nodes.find(n => n.id === 'highlight-material');
    const attachments = ['alpha', 'beta'].map(id => ({ id, name: id + '.txt', type: 'text/plain', size: 40,
      content: 'Shared passage. ' + id + ' legacy.' }));
    window.__store.setState(state => ({ nodes: [...state.nodes, { ...base, id: 'highlight-files', data: {
      ...base.data, stepKind: 'file', attachments, question: '', highlights: [{ id: 'legacy', text: 'alpha legacy.' }],
    } }] }));
    window.__ui.getState().setReaderNodeId('highlight-files', { attachmentId: 'alpha' });
  });
  const file = id => reader.locator(`[data-reader-highlight-content][data-reading-attachment="${id}"]`);
  await selectText(file('alpha'), 'Shared passage.');
  await materialToggle.click();
  const alphaMarks = await marks('highlight-files');
  assert.equal(alphaMarks.find(mark => mark.text === 'Shared passage.')?.attachmentId, 'alpha');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('highlight-files', { attachmentId: 'beta' }));
  await file('beta').waitFor();
  assert.equal(await bodyList.count(), 0, 'A different attachment has its own list, including for legacy marks');
  await materialToggle.click();
  await selectText(file('beta'), 'Shared passage.');
  await bodyList.click();
  assert.equal(await menu.getByRole('button').count(), 1);
  await menu.getByRole('button').click();
  assert.deepEqual(await marks('highlight-files'), alphaMarks);
  assert.equal(await materialToggle.evaluate(el => document.activeElement === el), true);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('highlight-files', { attachmentId: 'alpha' }));
  await materialToggle.click();
  await selectText(file('alpha'), 'alpha legacy.');
  assert.deepEqual(await visibleMarks(file('alpha')), ['Shared passage.']);
  check('identical text in separate attachments is removed by its owner, including marks from older canvases');

  const viewerLink = await page.evaluate(async () => {
    const { nodes } = window.__store.getState();
    return (await window.__importLive('/src/lib/viewer.ts')).buildViewerLink(nodes.filter(n => n.id === 'highlight-material'), []);
  });
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.evaluate(async () => {
    window.__ui.getState().setReaderNodeId(null);
    (await window.__importLive('/src/lib/highlight-prompt.ts')).saveHighlightPrompt('全局指令');
    const node = (id, x, y, response = '') => ({
      id, position: { x, y }, type: 'thought', width: 480, height: 300,
      data: { question: '执行设计', response, responses: response ? [response] : [], responseIndex: response ? 0 : -1,
        isEditing: false, isLoading: false, detailLevel: 'full', isCollapsed: false, tokenCount: 0, attachments: [],
        highlights: response ? [{ id: 'topic', text: '斜率' }] : [], highlightMode: 'tag' },
    });
    const nodes = [node('from', 60, 260, '斜率分类。\n\n斜率回归。'), node('one', 590, 40, '已完成。'), node('two', 590, 440, '已完成。')];
    nodes[1].height = 380;
    nodes[2].height = 390;
    const wire = (id, target, index) => ({ id, source: 'from', target, type: 'smoothstep',
      sourceHandle: 'ruler/text//topic/' + index, targetHandle: 'top', data: {} });
    const edges = [wire('first', 'one', 0), wire('second', 'two', 0), wire('third', 'two', 1)];
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges }], historyIndex: 0 });
  });
  await page.waitForTimeout(550);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const bubble = id => page.locator('.react-flow__node [data-highlight-branch-for="' + id + '"]');
  const bubbleEditor = id => page.locator('[data-branch-prompt-editor="' + id + '"]');
  const localPrompt = id => bubbleEditor(id).locator('textarea');
  const saveBranch = id => bubbleEditor(id).locator('[data-editor-action="save"]').click();
  const prompts = () => page.evaluate(() => window.__store.getState().edges.map(edge => edge.data?.highlightPrompt ?? null));
  await bubble('third').waitFor();
  assert.match(await bubble('third').innerText(), /第 2 处/);
  assert.equal(await page.locator('.react-flow__edge [data-highlight-branch-for]').count(), 0);
  const firstCard = page.locator('.react-flow__node[data-id="one"]');
  const secondCard = page.locator('.react-flow__node[data-id="two"]');
  const firstQuestion = firstCard.locator('[data-canvas-question-editor]');
  const presentation = el => {
    const style = getComputedStyle(el);
    return [style.borderRadius, style.padding, style.fontSize, style.lineHeight, Math.round(el.getBoundingClientRect().right)];
  };
  assert.deepEqual(await bubble('first').evaluate(presentation), await firstCard.locator('[data-conversation-user-message]').evaluate(presentation));
  assert.equal(await bubble('first').evaluate(el => getComputedStyle(el).backgroundColor),
    await page.locator('[data-overview-ruler-mark="ruler/text//topic/0"]').evaluate(tick => getComputedStyle(tick).backgroundColor));
  assert.equal(await firstCard.locator('[data-edit-question]').count(), 1);
  assert.equal(await firstCard.getByRole('button', { name: '复制问题', exact: true }).count(), 1,
    'Only the user question has a copy button');
  assert.equal(await page.locator('[data-edit-branch-prompt], .branch-messages button:has(.lucide-pencil)').count(), 0);
  await firstCard.locator('[data-edit-question]').click();
  assert.equal(await firstQuestion.inputValue(), '执行设计');
  assert.equal(await bubbleEditor('first').count(), 0);
  await firstQuestion.fill('同时保留问题草稿');
  await bubble('first').click();
  const promptField = localPrompt('first');
  assert.equal(await promptField.inputValue(), '斜率\n全局指令');
  assert.equal(await promptField.evaluate(el => el === document.activeElement), true);
  assert.match(await bubbleEditor('first').locator('label').innerText(), /斜率.*第 1 处/);
  assert.equal(await bubbleEditor('first').locator('button').count(), 2);
  const selectPrompt = (start, end = start) => promptField.evaluate((el, [a, b]) => el.setSelectionRange(a, b), [start, end]);
  await selectPrompt(0);
  await promptField.press('Delete');
  await selectPrompt(2);
  await promptField.press('Backspace');
  assert.equal(await promptField.inputValue(), '斜率\n全局指令');
  await promptField.press('Control+a');
  await promptField.press('Backspace');
  assert.equal(await promptField.inputValue(), '斜率');
  await promptField.press('Control+a');
  await page.keyboard.insertText('斜率与斜率的对比');
  assert.equal(await promptField.inputValue(), '斜率与斜率的对比');
  await selectPrompt(0, 3);
  await promptField.press('Delete');
  assert.equal(await promptField.inputValue(), '斜率斜率的对比');
  await selectPrompt(2, 4);
  await promptField.press('Backspace');
  assert.equal(await promptField.inputValue(), '斜率的对比', 'the duplicate remains editable');
  await promptField.fill('针对斜率做设计');
  await selectPrompt(1, 5);
  await promptField.press('Control+x');
  assert.equal(await promptField.inputValue(), '针斜率设计');
  await promptField.press('Control+a');
  await promptField.press('Control+v');
  assert.equal(await promptField.inputValue(), '对斜率做');
  await promptField.press('Control+a');
  await promptField.press('Delete');
  await promptField.press('Control+Home');
  await page.keyboard.insertText('只执行');
  await promptField.press('Shift+Enter');
  await promptField.press('Control+End');
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'fen', selectionStart: 3, selectionEnd: 3 });
  await ime.send('Input.imeSetComposition', { text: 'fen lei', selectionStart: 7, selectionEnd: 7 });
  await promptField.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await promptField.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await ime.send('Input.insertText', { text: '分类' });
  await ime.detach();
  assert.equal(await promptField.inputValue(), '只执行\n斜率分类');
  assert.equal(await firstQuestion.inputValue(), '同时保留问题草稿');
  await page.mouse.click(435, 130);
  await bubbleEditor('first').waitFor({ state: 'detached' });
  assert.deepEqual(await prompts(), [null, null, null]);
  assert.match(await bubble('first').innerText(), /修改尚未保存/);
  await bubble('first').click();
  assert.equal(await promptField.inputValue(), '只执行\n斜率分类');
  await saveBranch('first');
  await bubble('first').waitFor();
  const firstEdit = { before: '只执行\n', after: '分类' };
  assert.deepEqual(await prompts(), [firstEdit, null, null]);
  if (!await firstQuestion.count()) await firstCard.locator('[data-edit-question]').click();
  assert.equal(await firstQuestion.inputValue(), '同时保留问题草稿');
  await firstCard.locator('[data-edit-cancel]').click();
  // Deselect the previous card before testing a control on a different card.
  await page.mouse.click(435, 130);
  await bubble('second').click();
  assert.equal(await secondCard.locator('[data-branch-prompt-editor]').count(), 1);
  assert.equal(await secondCard.locator('[data-canvas-question-editor]').count(), 0);
  assert.equal(await localPrompt('second').inputValue(), '斜率\n全局指令');
  await localPrompt('second').fill('临时修改');
  assert.match(await localPrompt('second').inputValue(), /斜率/);
  await bubble('third').click();
  assert.equal(await localPrompt('third').inputValue(), '斜率\n全局指令');
  await bubble('second').click();
  assert.match(await localPrompt('second').inputValue(), /临时修改/);
  await localPrompt('second').press('Escape');
  await bubbleEditor('second').waitFor({ state: 'detached' });
  assert.doesNotMatch(await bubble('second').innerText(), /临时修改/);
  await bubble('third').click();
  assert.equal(await localPrompt('third').inputValue(), '斜率\n全局指令');
  await localPrompt('third').fill('执行斜率回归');
  await localPrompt('third').press('Enter');
  await bubble('third').waitFor();
  const thirdEdit = { before: '执行', after: '回归' };
  assert.deepEqual(await prompts(), [firstEdit, null, thirdEdit]);
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual(await prompts(), [firstEdit, null, null]);
  await page.evaluate(() => window.__store.getState().redo());
  await page.evaluate(async () => { await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  assert.deepEqual(await prompts(), [firstEdit, null, thirdEdit]);
  await page.waitForTimeout(550);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await bubble('third').click();
  await bubbleEditor('third').locator('[data-branch-prompt-inherit]').click();
  assert.equal(await localPrompt('third').inputValue(), '斜率\n全局指令');
  await page.mouse.click(435, 130);
  assert.deepEqual(await prompts(), [firstEdit, null, thirdEdit]);
  await bubble('third').click();
  assert.equal(await localPrompt('third').inputValue(), '斜率\n全局指令');
  await saveBranch('third');
  assert.deepEqual(await prompts(), [firstEdit, null, null]);
  await page.mouse.click(435, 130);
  await clickNodeAction(firstCard, '[data-node-details]');
  const branchSection = page.locator('.focus-question-section');
  const panelBranch = branchSection.locator('[data-highlight-branch-for="first"]');
  assert.match(await panelBranch.innerText(), /只执行\n斜率分类/);
  assert.deepEqual(await panelBranch.evaluate(presentation), await branchSection.locator('[data-conversation-user-message]').evaluate(presentation));
  assert.equal(await branchSection.locator('button:has(.lucide-pencil)').count(), 1);
  await panelBranch.click();
  const panelInput = branchSection.locator('.focus-message-editor textarea');
  assert.equal(await panelInput.count(), 0);
  await promptField.fill('从对话栏修改斜率');
  await saveBranch('first');
  assert.match(await bubble('first').innerText(), /从对话栏修改斜率/);
  await branchSection.locator('[data-edit-question]').click();
  assert.equal(await bubbleEditor('first').count(), 0);
  await panelInput.fill('对话栏问题草稿');
  await panelBranch.click();
  await promptField.press('Escape');
  assert.equal(await panelInput.inputValue(), '对话栏问题草稿');
  await panelInput.press('Escape');
  assert.equal(await branchSection.locator('[data-conversation-user-message]').innerText(), '执行设计');
  check('single-click branch edits protect the exact passage, keep drafts and reset independently on the canvas and panel');
  await page.evaluate(async () => (await window.__importLive('/src/lib/highlight-prompt.ts')).saveHighlightPrompt('更新全局指令'));
  assert.match(await bubble('second').innerText(), /更新全局指令/);
  assert.match(await panelBranch.innerText(), /从对话栏修改/);
  await page.evaluate(() => {
    window.__branchSends = [];
    window.__store.setState({ editQuestion: (id, question) => {
      const state = window.__store.getState();
      window.__branchSends.push([id, question, ...state.edges.filter(edge => edge.target === id).map(edge => edge.data?.highlightPrompt)]);
      state.setEditing(id, false);
    } });
  });
  await panelBranch.click();
  await promptField.fill('只修改提示词斜率');
  await saveBranch('first');
  assert.deepEqual(await page.evaluate(() => window.__branchSends), []);
  await branchSection.locator('[data-edit-question]').click();
  await branchSection.locator('[data-edit-submit]').click();
  const revised = { before: '只修改提示词', after: '' };
  assert.deepEqual(await page.evaluate(() => window.__branchSends), [['one', '执行设计', revised]]);
  await branchSection.locator('[data-edit-question]').click();
  await branchSection.locator('[data-edit-submit]').click();
  assert.deepEqual(await page.evaluate(() => window.__branchSends), Array(2).fill(['one', '执行设计', revised]));
  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await bubble('second').click();
  await localPrompt('second').fill('处理斜率分类');
  await page.mouse.click(435, 130);
  await bubble('third').click();
  await localPrompt('third').fill('处理斜率回归');
  await page.mouse.click(435, 130);
  await secondCard.locator('[data-edit-question]').click();
  await secondCard.locator('[data-canvas-question-editor]').fill('对照两项');
  await secondCard.locator('[data-edit-submit]').click();
  assert.deepEqual(await page.evaluate(() => window.__branchSends.slice(2)), [
    ['two', '对照两项', { before: '处理', after: '分类' }, { before: '处理', after: '回归' }],
  ]);
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual(await prompts(), [revised, null, null], 'one undo restores both prompt fields');
  check('sending commits each current branch prompt before dispatch, including revisions with an unchanged question');
  await page.evaluate(async () => {
    window.__ui.getState().setPanelOpen(false);
    (await window.__importLive('/src/lib/highlight-prompt.ts')).saveHighlightPrompt('分支提示词'.repeat(90));
    const answer = '长期观察。\n\n'.repeat(50);
    window.__store.setState(state => ({ nodes: state.nodes.map(n => n.id === 'two'
      ? { ...n, position: { x: 70, y: 420 }, height: 300, data: { ...n.data, question: '', response: '', responses: [], responseIndex: -1, isEditing: true } }
      : n.id === 'one' ? { ...n, height: 565, data: { ...n.data, response: answer, responses: [answer] } } : n) }));
  });
  await page.waitForTimeout(350);
  const smallCard = page.locator('.react-flow__node[data-id="two"]');
  const visibleBranches = await smallCard.locator('.branch-messages').boundingBox();
  await page.mouse.click(visibleBranches.x + visibleBranches.width / 2, visibleBranches.y + 12);
  await localPrompt('second').waitFor();
  await page.waitForTimeout(180);
  assert.ok(await bubbleEditor('second').evaluate(editor => {
    const bounds = editor.closest('.branch-messages').getBoundingClientRect();
    const top = editor.querySelector('label').getBoundingClientRect().top;
    const bottom = editor.querySelector('[data-editor-action="save"]').getBoundingClientRect().bottom;
    return top >= bounds.top - 1 && bottom <= bounds.bottom + 1;
  }), 'a short card shows the passage, prompt field and confirm button together');
  assert.ok(await smallCard.locator('[data-canvas-question-editor]').evaluate(el => {
    const rect = el.getBoundingClientRect();
    const content = el.closest('.question-composer-content').getBoundingClientRect();
    const bar = el.closest('.question-composer').querySelector('.question-composer-bar').getBoundingClientRect();
    return content.height >= parseFloat(getComputedStyle(el).lineHeight) && rect.top < bar.top &&
      bar.bottom <= el.closest('.react-flow__node').getBoundingClientRect().bottom;
  }), 'a short card leaves at least one line of input and keeps the send bar visible');
  await localPrompt('second').press('Escape');
  assert.ok(await firstCard.locator('[data-conversation-user-message]').evaluate(el =>
    el.getBoundingClientRect().bottom <= el.closest('[data-conversation-split-question]').getBoundingClientRect().bottom + 1),
  'a long answer leaves room for the branch message and the user question');
  await page.evaluate(() => window.__store.getState().setHighlightMode('from', 'off'));
  await page.locator('[data-highlight-branch-for]').first().waitFor({ state: 'detached' });
  check('short cards preserve the input and inactive highlights leave no message');

  await page.goto(viewerLink, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__store?.getState().nodes.some(n => n.id === 'highlight-material'));
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('highlight-material'));
  await material.waitFor();
  assert.deepEqual(await visibleMarks(material), ['Material passage two.']);
  assert.equal(await reader.locator('[data-highlighter-toggle], [data-reader-highlight-menu-toggle]').count(), 0);
  check('a read-only Markdown node displays the saved highlight and has no editing controls');

  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  await writeFile(`${output}/report.json`, JSON.stringify({ checks, errors, writes }, null, 2));
  console.log(`PASS ${checks.length} highlighter checks; screenshots in ${output}`);
} catch (error) {
  if (errors.length) console.error('Browser errors:', errors);
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
