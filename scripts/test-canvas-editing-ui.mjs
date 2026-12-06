// Canvas editing and resize regression. Uses a fresh browser context and no LLM calls.
// Run against Vite; APP_URL and CHROME_PATH can override the local defaults.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { checkProseEditor, readingColumn } from './fixtures/editor-presentation.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5175';
const candidates = process.platform === 'win32'
  ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
  : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'];
const executablePath = process.env.CHROME_PATH ?? candidates.find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const outputDir = 'local-tests/canvas-editing';
await mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1680, height: 1100 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
const checks = [];
const writes = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
await context.route('**/api/**', async route => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
  writes.push(`${route.request().method()} ${route.request().url()}`);
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});

const originalQuestion = '如何在画布中编辑问题与回答，并独立调整节点的宽度和高度？';
const originalResponse = ['# 画布编辑', ...Array.from({ length: 28 }, (_, i) =>
  `第 ${i + 1} 段。**调整宽度**会改变文字换行，调整高度会改变这一段的可见范围。`), '完整回答末尾标记。'].join('\n\n');
const summary = '摘要用于快速浏览；编辑入口仍应打开完整回答。';
const node = () => page.locator('.react-flow__node[data-id="canvas-edit"]');
const panel = () => page.locator('[data-focus-panel]');
const check = name => { checks.push(name); console.log(`PASS ${name}`); };
const screenshot = name => page.screenshot({ path: `${outputDir}/${name}.png` });
const currentNode = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'canvas-edit'));
async function checkLongQuestion(input) {
  const draft = await input.inputValue();
  await input.fill(Array.from({ length: 60 }, (_, i) => `问题第 ${i + 1} 行。`).join('\n'));
  await input.press('Control+Home');
  await input.press('Control+End');
  await input.pressSequentially('End');
  const geometry = await input.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const field = el.getBoundingClientRect();
    const frame = el.closest('.question-composer');
    const viewport = frame.querySelector('.question-composer-viewport');
    const actions = [frame.querySelector('[data-edit-cancel]'), frame.querySelector('[data-edit-submit]')];
    const reachable = actions.every(button => {
      const r = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) * field.height / el.offsetHeight;
    const lastLine = field.bottom - lineHeight / 2;
    return {
      scrolled: viewport.scrollTop > 0,
      lastLineVisible: document.elementFromPoint(field.left + field.width / 2, lastLine) === el,
      reachable,
      lastLine, viewportTop: viewport.getBoundingClientRect().top, viewportBottom: viewport.getBoundingClientRect().bottom,
    };
  });
  assert.ok(geometry.scrolled && geometry.lastLineVisible && geometry.reachable,
    'Typing at the end of a long question keeps the last line, Cancel and Submit visible: ' + JSON.stringify(geometry));
  await input.fill(draft);
}
const closePanel = () => page.evaluate(() => window.__ui.getState().setPanelOpen(false));
const setViewport = async zoom => {
  await page.evaluate(zoom => window.__rf.setViewport({ x: 100, y: 100, zoom }, { duration: 0 }), zoom);
  await page.waitForFunction(zoom => {
    const viewport = document.querySelector('.react-flow__viewport');
    return viewport && Math.abs(new DOMMatrix(getComputedStyle(viewport).transform).a - zoom) < 0.001;
  }, zoom);
};
const drag = async (edge, dx, dy) => {
  const handle = node().locator(`[data-resize-edge="${edge}"]`);
  await handle.waitFor({ state: 'visible' });
  const box = await handle.boundingBox();
  assert.ok(box, `Missing resize control ${edge}`);
  // Drag the edge away from the connection port at its center.
  const x = box.x + box.width * (edge === 'bottom' ? .75 : .5);
  const y = box.y + box.height * (edge === 'right' ? .65 : .5);
  assert.ok(await handle.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), { x, y }), `${edge} handle receives the drag`);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(100);
};
const closeTo = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 3, `${message}: ${actual} vs ${expected}`);

try {
  await page.goto(appUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(({ question, response, summary }) => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__store.getState().setNodes([{ id: 'canvas-edit', type: 'thought', position: { x: 0, y: 0 }, selected: true, data: {
      question, response, responses: [response], responseIndex: 0, summaries: [summary],
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      tokenCount: 420, highlights: [], highlightMode: 'tag', attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit'} }]);
    window.__store.getState().setEdges([]);
    window.__store.getState().setSelectedNodeId('canvas-edit');
    window.__ui.getState().setPanelOpen(true, 'canvas-edit');
  }, { question: originalQuestion, response: originalResponse, summary });
  await node().waitFor({ state: 'visible' });
  await setViewport(1);
  await panel().waitFor({ state: 'visible' });

  const toolbarStyle = await page.locator('[data-top-toolbar]').evaluate(el => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, opacity: s.opacity };
  });
  assert.equal(toolbarStyle.opacity, '1');
  assert.match(toolbarStyle.background, /^rgb\(/, 'Toolbar background has no transparency');
  assert.equal(await panel().locator('[data-response-expand]').count(), 0);
  await node().locator('.thought-node-header').click({ button: 'right' });
  assert.equal(await page.getByText('阅读视图', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.__store.getState().setSelectedNodeId('canvas-edit');
    window.__ui.getState().setPanelOpen(true, 'canvas-edit');
  });
  await panel().waitFor({ state: 'visible' });
  check('toolbar is opaque and both redundant reading-view entries are absent');

  assert.equal(await node().locator('[data-toggle-full-response]').count(), 0);
  assert.equal(await node().locator('[data-node-name]').count(), 0);
  assert.equal(await node().locator('[data-node-metadata-editor]').count(), 0);
  assert.match(await node().textContent(), /完整回答末尾标记/);
  assert.equal((await currentNode()).data.response, originalResponse);
  check('full cards show the complete response while title and summary stay collapsed');

  const canvasColumn = await readingColumn(node().locator('[data-conversation-answer]'));
  const panelColumn = await readingColumn(panel().locator('.focus-assistant-message'));
  await node().locator('[data-edit-response]').click();
  const canvasResponse = node().locator('[data-canvas-response-editor]');
  await canvasResponse.waitFor({ state: 'visible' });
  assert.equal(await node().getByRole('button', { name: '保存', exact: true }).evaluate(
    el => !!el.closest('[data-conversation-split-answer]')), false, 'Save stays outside the answer scroller');
  assert.equal(await canvasResponse.inputValue(), originalResponse);
  await page.waitForTimeout(180);
  assert.ok(await canvasResponse.evaluate(el => el === document.activeElement));
  const canvasPresentation = await checkProseEditor(canvasResponse, canvasColumn);
  assert.equal(await panel().locator('textarea[rows="10"]').count(), 0);
  const editedResponse = `${originalResponse}\n\n画布保存后的回答。`;
  await canvasResponse.fill(editedResponse);
  await panel().locator('[data-edit-response]').click();
  const movedResponse = panel().locator('textarea[rows="10"]');
  await movedResponse.waitFor({ state: 'visible' });
  assert.deepEqual(await checkProseEditor(movedResponse, panelColumn), canvasPresentation);
  check('answer editors retain reading type and indentation with the same focus treatment on both surfaces');
  assert.equal(await movedResponse.inputValue(), editedResponse);
  assert.equal(await canvasResponse.count(), 0);
  await node().locator('[data-edit-response]').click();
  await canvasResponse.waitFor({ state: 'visible' });
  assert.equal(await canvasResponse.inputValue(), editedResponse);
  assert.equal(await movedResponse.count(), 0);
  check('unsaved response draft survives switching from canvas to panel and back');
  await screenshot('canvas-response-edit');
  await node().getByRole('button', { name: '保存', exact: true }).click();
  await canvasResponse.waitFor({ state: 'detached' });
  assert.equal((await currentNode()).data.response, editedResponse);
  assert.match(await panel().textContent(), /画布保存后的回答/);
  check('canvas answer editor keeps focus while the panel is open and saves the full answer to both surfaces');

  await node().locator('[data-edit-response]').click();
  await canvasResponse.fill('');
  await panel().locator('[data-edit-response]').click();
  await movedResponse.waitFor({ state: 'visible' });
  assert.equal(await movedResponse.inputValue(), '', 'An intentionally emptied draft stays empty in the panel');
  await node().locator('[data-edit-response]').click();
  await canvasResponse.waitFor({ state: 'visible' });
  assert.equal(await canvasResponse.inputValue(), '', 'An empty draft stays empty when returning to the canvas');
  await node().getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await currentNode()).data.response, editedResponse);
  check('empty response drafts survive both editor handoffs and cancelling retains the saved answer');

  await node().locator('[data-edit-question]').click();
  const canvasQuestion = node().locator('[data-canvas-question-editor]');
  await canvasQuestion.waitFor({ state: 'visible' });
  await checkLongQuestion(canvasQuestion);
  await page.waitForTimeout(180);
  assert.ok(await canvasQuestion.evaluate(el => el === document.activeElement));
  await canvasQuestion.evaluate(input => input.setSelectionRange(input.value.length, input.value.length));
  await canvasQuestion.press('Shift+Enter');
  await canvasQuestion.pressSequentially('Additional line');
  assert.match(await canvasQuestion.inputValue(), /\nAdditional line$/);
  assert.equal((await currentNode()).data.question, originalQuestion);
  assert.equal((await currentNode()).data.isLoading, false);
  assert.equal(await panel().locator('[data-edit-submit]').count(), 0);
  const revisedQuestion = await canvasQuestion.inputValue();
  await panel().locator('.question-md').dblclick();
  await panel().locator('[data-edit-cancel]').waitFor({ state: 'visible' });
  assert.equal(await panel().locator('textarea').first().inputValue(), revisedQuestion);
  assert.equal(await canvasQuestion.count(), 0);
  await node().locator('[data-edit-question]').click();
  await canvasQuestion.waitFor({ state: 'visible' });
  assert.equal(await canvasQuestion.inputValue(), revisedQuestion);
  assert.equal(await panel().locator('[data-edit-submit]').count(), 0);
  check('unsaved question draft survives switching between canvas and panel');
  await node().locator('[data-edit-cancel]').click();
  assert.equal((await currentNode()).data.question, originalQuestion);
  check('Shift+Enter adds a line to the focused question and Cancel restores the saved text');

  await panel().locator('[data-edit-response]').click();
  const panelResponse = panel().locator('textarea[rows="10"]');
  await panelResponse.waitFor({ state: 'visible' });
  assert.equal(await panelResponse.inputValue(), editedResponse);
  assert.equal(await canvasResponse.count(), 0);
  const panelEditedResponse = `${editedResponse}\n\n侧栏保存后的回答。`;
  await panelResponse.fill(panelEditedResponse);
  await panel().getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await currentNode()).data.response, panelEditedResponse);
  await panel().locator('.question-md').dblclick();
  const panelQuestion = panel().locator('textarea').filter({ hasNot: page.locator('[data-canvas-question-editor]') }).first();
  await panel().locator('[data-edit-cancel]').waitFor({ state: 'visible' });
  assert.equal(await canvasQuestion.count(), 0);
  assert.equal(await panelQuestion.inputValue(), originalQuestion);
  await checkLongQuestion(panelQuestion);
  await panel().locator('[data-edit-cancel]').click();
  check('panel answer and question editors remain independent and never create duplicate canvas editors');

  await node().locator('[data-node-metadata-toggle]').click();
  const rename = node().locator('[data-node-title-input]');
  await rename.fill('可编辑画布节点');
  await node().locator('[data-node-metadata-save]').click();
  assert.equal((await currentNode()).data.displayName, '可编辑画布节点');
  assert.equal(await node().locator('[data-node-title-input]').count(), 0);
  await node().locator('[data-node-metadata-toggle]').click();
  assert.equal(await rename.inputValue(), '可编辑画布节点');
  await node().locator('[data-node-metadata-cancel]').click();
  check('canvas metadata title saves explicitly and restores when reopened');

  await closePanel();
  // Restore the automatic summary fixture used by the overview after resizing.
  await page.evaluate(summary => window.__store.setState(s => ({ nodes: s.nodes.map(n => n.id === 'canvas-edit' ? { ...n, data: { ...n.data, summaries: [summary] } } : n) })), summary);
  await setViewport(1);
  await node().locator('[data-thought-body]').waitFor({ state: 'visible' });
  const initialBox = await node().boundingBox();
  await drag('right', 100, 0);
  const horizontal = await currentNode();
  closeTo(horizontal.width, initialBox.width + 100, 'Side grip changes width');
  assert.equal(horizontal.height, undefined, 'Side grip preserves automatic height until explicitly resized');
  const horizontalBox = await node().boundingBox();
  await drag('bottom', 0, 120);
  const bottomResized = await currentNode();
  closeTo(bottomResized.width, horizontal.width, 'Bottom grip preserves width');
  closeTo(bottomResized.height, horizontalBox.height + 120, 'Bottom grip changes height');
  await drag('right', -30, 0);
  const vertical = await currentNode();
  closeTo(vertical.width, bottomResized.width - 30, 'Side grip can also narrow a node');
  closeTo(vertical.height, bottomResized.height, 'Side grip preserves an explicitly resized height');
  await drag('bottom-right', 70, 80);
  const diagonal = await currentNode();
  closeTo(diagonal.width, vertical.width + 70, 'Corner grip changes width');
  closeTo(diagonal.height, vertical.height + 80, 'Corner grip changes height independently');
  await screenshot('resized-canvas');
  check('side, bottom, and corner grips resize independent dimensions without locking the aspect ratio');

  await page.evaluate(() => window.__store.getState().undo());
  const undone = await currentNode();
  closeTo(undone.width, vertical.width, 'Undo restores previous width');
  closeTo(undone.height, vertical.height, 'Undo restores previous height');
  await page.evaluate(() => window.__store.getState().redo());
  const redone = await currentNode();
  closeTo(redone.width, diagonal.width, 'Redo restores width');
  closeTo(redone.height, diagonal.height, 'Redo restores height');
  check('one undo and redo restore exactly one resize gesture');

  await setViewport(0.6);
  await node().locator('[data-thought-natural-height]').waitFor({ state: 'visible' });
  const compactBox = await node().boundingBox();
  assert.ok(compactBox.height / 0.6 < diagonal.height - 100, 'Compact view does not reserve the expanded height');
  closeTo((await currentNode()).height, diagonal.height, 'Compact view retains the saved height');
  await screenshot('compact-canvas');
  await setViewport(1);
  await node().locator('[data-thought-resized]').waitFor({ state: 'visible' });
  closeTo((await node().boundingBox()).height, diagonal.height, 'Zooming in restores the saved height');
  await page.evaluate(() => window.__store.getState().toggleCollapse('canvas-edit'));
  await node().locator('[data-thought-natural-height]').waitFor({ state: 'visible' });
  assert.ok((await node().boundingBox()).height < diagonal.height - 100, 'Collapsed view shrinks naturally');
  await page.evaluate(() => window.__store.getState().toggleCollapse('canvas-edit'));
  await node().locator('[data-thought-resized]').waitFor({ state: 'visible' });
  closeTo((await node().boundingBox()).height, diagonal.height, 'Expanding restores the saved height');
  check('semantic zoom and collapse use natural height while preserving the expanded dimensions');

  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await setViewport(1);
  const restored = await currentNode();
  closeTo(restored.width, diagonal.width, 'Reload preserves width');
  closeTo(restored.height, diagonal.height, 'Reload preserves height');
  assert.equal(restored.data.response, panelEditedResponse);
  assert.equal(restored.data.question, originalQuestion);
  assert.equal(restored.data.displayName, '可编辑画布节点');
  await screenshot('restored-canvas');
  check('dimensions, edited answer, and custom title survive IndexedDB persistence and reload');

  await page.evaluate(() => window.__store.getState().setSelectedNodeId('canvas-edit'));
  await drag('right', 360 - restored.width, 0);
  await drag('bottom', 240 - restored.height, 0);
  // The bottom grip moves vertically; the horizontal attempt must leave the height alone.
  closeTo((await currentNode()).height, restored.height, 'Bottom grip ignores horizontal movement');
  await drag('bottom', 0, 240 - restored.height);
  const minimalBox = await node().boundingBox();
  closeTo(minimalBox.width, 360, 'Minimum width is respected');
  closeTo(minimalBox.height, 240, 'Minimum height is respected');
  await node().locator('[data-edit-response]').click();
  await canvasResponse.waitFor({ state: 'visible' });
  const answerOverflow = await node().locator('[data-conversation-split-answer]').evaluate(el => ({ height: el.clientHeight, scrollHeight: el.scrollHeight, overflowY: getComputedStyle(el).overflowY }));
  assert.equal(answerOverflow.overflowY, 'auto');
  assert.ok(answerOverflow.scrollHeight > answerOverflow.height, 'A small node scrolls its answer pane');
  await canvasResponse.fill(`${panelEditedResponse}\n\n紧凑节点内保存。`);
  await node().getByRole('button', { name: '保存', exact: true }).scrollIntoViewIfNeeded();
  await screenshot('minimum-size-edit');
  await node().getByRole('button', { name: '保存', exact: true }).click();
  assert.match((await currentNode()).data.response, /紧凑节点内保存/);
  closeTo((await node().boundingBox()).height, 240, 'Saving leaves the chosen height intact');
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await screenshot('minimum-size-dark');
  check('360 by 240 nodes scroll full answers and editors, keep Save reachable, and retain their dimensions');

  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['canvas-edit'], { width: 700, height: 953 }));
  const pane = node().locator('[data-conversation-split-answer]');
  const save = node().getByRole('button', { name: '保存', exact: true });
  await page.waitForFunction(() => document.querySelector('.conversation-node')?.offsetHeight === 953);
  const readingHeight = await pane.evaluate(el => {
    const para = [...el.querySelectorAll('p')].find(p => p.textContent.startsWith('第 12 段。'));
    el.scrollTop += para.getBoundingClientRect().top - el.getBoundingClientRect().top - 5;
    return el.clientHeight;
  });
  assert.ok(readingHeight > 500, 'The tall fixture has room for a full page of text');
  const passageAtTop = () => pane.evaluate(el => {
    const box = el.getBoundingClientRect();
    for (let inset = 10; inset <= 55; inset += 3) {
      const hit = document.caretPositionFromPoint(box.left + 16, box.top + inset);
      if (!hit) continue;
      const text = hit.offsetNode instanceof HTMLTextAreaElement
        ? hit.offsetNode.value.slice(0, hit.offset).split('\n').at(-1) + hit.offsetNode.value.slice(hit.offset).split('\n')[0]
        : hit.offsetNode.parentElement?.closest('p')?.textContent;
      const number = text?.match(/第 \d+ 段。/);
      if (number) return { text: number[0], inset };
    }
    throw new Error('Expected a numbered passage at the reading inset');
  });
  const reference = await passageAtTop();
  await node().locator('[data-edit-response]').click();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-canvas-response-editor'));
  const sourceLine = await passageAtTop();
  assert.equal(sourceLine.text, reference.text, 'Switching to source retains the visible paragraph');
  assert.ok(Math.abs(sourceLine.inset - reference.inset) < 20);
  assert.ok(Math.abs(await pane.evaluate(el => el.clientHeight) - readingHeight) < 12, 'Editing uses the reading viewport');
  assert.ok(await canvasResponse.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.selectionStart > 0), 'The source has a visible caret and no second scrollbar');
  const saveBefore = await save.boundingBox();
  const initialTop = await pane.evaluate(el => el.scrollTop);
  await pane.hover();
  await page.mouse.wheel(0, 250);
  await page.waitForFunction(top => document.querySelector('.conversation-node [data-conversation-split-answer]').scrollTop > top + 10, initialTop);
  closeTo((await save.boundingBox()).y, saveBefore.y, 'Scrolling the source leaves Save in place');
  const paneBox = await pane.boundingBox();
  await page.mouse.click(paneBox.x + paneBox.width - 2, paneBox.y + paneBox.height * .75);
  assert.ok(await canvasResponse.isVisible(), 'Using the answer scrollbar stays inside the edit session');
  // A scrollbar can also land at the lower clamp. Return to a named source
  // line with room on both sides so its visual inset is physically reachable.
  await canvasResponse.evaluate(el => {
    const pane = el.closest('[data-conversation-split-answer]');
    const offset = el.value.indexOf('第 16 段。');
    const box = pane.getBoundingClientRect();
    // The fixture's short source paragraphs each fit one line at this width.
    const height = parseFloat(getComputedStyle(el).lineHeight);
    pane.scrollTop += el.getBoundingClientRect().top - box.top + parseFloat(getComputedStyle(el).paddingTop)
      + height * (el.value.slice(0, offset).split('\n').length - 1) - 5;
  });
  const editedPosition = await passageAtTop();
  await page.keyboard.press('Escape');
  await canvasResponse.waitFor({ state: 'detached' });
  const readingPosition = await passageAtTop();
  assert.equal(readingPosition.text, editedPosition.text, 'Returning to reading preserves the source paragraph');
  assert.ok(await node().locator('[data-edit-response]').evaluate(el => el === document.activeElement), 'Escape returns focus to Edit answer');
  await node().locator('[data-edit-response]').press('Enter');
  await canvasResponse.fill('');
  assert.ok((await canvasResponse.boundingBox()).height >= readingHeight - 12, 'Clearing a draft keeps the writing area available');
  await screenshot('tall-empty-draft');
  await canvasResponse.press('Escape');
  assert.equal((await passageAtTop()).text, readingPosition.text, 'Cancelling an empty draft returns to the original passage');
  closeTo((await node().boundingBox()).height, 953, 'Editing preserves the tall card footprint');
  check('Long Markdown shares the reading viewport and scroll position, including keyboard entry and an empty draft');

  await page.evaluate(question => window.__store.setState(state => ({
    nodes: state.nodes.map(n => ({ ...n, data: { ...n.data, question, response: '一行回答。', responses: ['一行回答。'], responseIndex: 0 } })),
  })), originalResponse);
  await page.waitForFunction(() => document.querySelector('[data-conversation-split-answer]')?.clientHeight < 100);
  const shortHeight = await pane.evaluate(el => el.clientHeight);
  await node().locator('[data-edit-response]').click();
  await canvasResponse.waitFor();
  assert.ok(Math.abs(await pane.evaluate(el => el.clientHeight) - shortHeight) < 12, 'Editing a short answer keeps a long question visible');
  await canvasResponse.press('Escape');
  check('Short answers keep their share of a tall card when editing starts');
  assert.deepEqual(writes, [], 'No LLM or other API writes are triggered');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ appUrl, checks, errors, writes }, null, 2));
  console.log(`CANVAS EDITING UI PASS (${checks.length} checks)`);
} catch (error) {
  await screenshot('failure').catch(() => {});
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ appUrl, checks, errors, writes, failure: String(error) }, null, 2));
  throw error;
} finally {
  await browser.close();
}
