// Real wheel routing and content-bounded focus-panel layout; no LLM calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { assertVisibleFocus } from './fixtures/control-layout.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5175');
const output = 'local-tests/focus-panel-scroll';
const fixedPointerOnly = process.argv.includes('--fixed-pointer-only');
const traceLabel = (process.env.SCROLL_TRACE_LABEL ?? 'current').replace(/[^a-z0-9_-]/gi, '-');
const resultsPath = fixedPointerOnly ? `${output}/fixed-pointer-results-${traceLabel}.json` : `${output}/results.json`;
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1550, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const checks = [], errors = [], writes = [], measurements = [];
const id = 'panel-scroll-fixture';
const shortQuestion = '这是一条简短问题。';
const shortAnswer = '这是一段简短回答。';
const longQuestion = Array.from({ length: 28 }, (_, i) => `问题 ${i + 1}：说明指标的定义、计算方式与适用条件，保留全部正文用于检查独立阅读和滚轮衔接。`).join('\n\n');
const longAnswer = Array.from({ length: 42 }, (_, i) => `回答 ${i + 1}：问题与回答各自在区域内部滚动。到达顶部或底部后停止，详情外层始终固定。`).join('\n\n');
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.pathname.startsWith('/api/') || url.origin !== appUrl.origin) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push({ method: request.method(), url: url.href });
    return route.abort('blockedbyclient');
  }
  return route.continue();
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  if (!localStorage.getItem('thoughtdag.lang')) localStorage.setItem('thoughtdag.lang', 'zh');
});

const check = label => { checks.push(label); console.log('PASS', label); };
const near = (a, b, label, tolerance = 1) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} versus ${b}`);
const panel = () => page.locator(`[data-focus-panel][data-focus-node-id="${id}"]`);
const tab = name => panel().locator(`[data-focus-tab="${name}"]`);
const outer = () => panel().locator('[data-conversation-scroll-page]');
const split = () => panel().locator('[data-conversation-split="panel"]');
const question = () => split().locator('[data-conversation-split-question]');
const answer = () => split().locator('[data-conversation-split-answer]');
const divider = () => split().locator('[data-conversation-divider]');
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const state = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, id);
const patch = data => page.evaluate(({ id, data }) => window.__store.setState(state => ({ nodes: state.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...data } } : n) })), { id, data });
const viewport = () => page.evaluate(() => window.__rf.getViewport());
const scrolls = () => panel().evaluate(el => {
  const page = el.querySelector('[data-conversation-scroll-page]');
  const q = el.querySelector('[data-conversation-split-question]');
  const a = el.querySelector('[data-conversation-split-answer]');
  const read = item => ({ top: item.scrollTop, client: item.clientHeight, height: item.scrollHeight, max: item.scrollHeight - item.clientHeight });
  return { page: read(page), question: read(q), answer: read(a) };
});
const setScrolls = async ({ page: pageTop, question: questionTop, answer: answerTop }) => {
  await panel().evaluate((el, tops) => {
    for (const [selector, top] of [['[data-conversation-scroll-page]', tops.pageTop], ['[data-conversation-split-question]', tops.questionTop], ['[data-conversation-split-answer]', tops.answerTop]]) {
      if (top === undefined) continue;
      const target = el.querySelector(selector);
      target.scrollTop = top === 'end' ? target.scrollHeight - target.clientHeight : top;
    }
  }, { pageTop, questionTop, answerTop });
  await settle();
};
const wheel = async (target, deltaY) => {
  const hit = await target.evaluate(el => {
    const box = el.getBoundingClientRect();
    let top = Math.max(box.top + 2, 2), bottom = Math.min(box.bottom - 2, innerHeight - 2);
    let left = Math.max(box.left + 2, 2), right = Math.min(box.right - 2, innerWidth - 2);
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent), clip = parent.getBoundingClientRect();
      if (css.overflowY !== 'visible') { top = Math.max(top, clip.top + 2); bottom = Math.min(bottom, clip.bottom - 2); }
      if (css.overflowX !== 'visible') { left = Math.max(left, clip.left + 2); right = Math.min(right, clip.right - 2); }
    }
    if (bottom <= top || right <= left) throw new Error(`No visible wheel target: ${JSON.stringify({ box: box.toJSON(), top, bottom, left, right })}`);
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  });
  await page.mouse.move(hit.x, hit.y);
  await page.mouse.wheel(0, deltaY);
  // Native scrolling runs on the compositor and can finish after RAF handlers.
  await page.waitForTimeout(180);
  await settle();
  const frame = await panel().evaluate(el => ({
    top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom,
    scrollTop: el.scrollTop, headerTop: el.querySelector('.focus-panel-header').getBoundingClientRect().top,
    viewportHeight: innerHeight,
  }));
  near(frame.top, 0, 'Wheel input keeps the frame at the top edge');
  near(frame.bottom, frame.viewportHeight, 'Wheel input keeps the frame at the bottom edge');
  near(frame.scrollTop, 0, 'Wheel input cannot scroll the shell');
  near(frame.headerTop, 0, 'Wheel input cannot shift the header');
};
const layout = () => panel().evaluate(el => {
  const area = el.querySelector('[data-conversation-split="panel"]');
  const q = area.querySelector('[data-conversation-split-question]');
  const a = area.querySelector('[data-conversation-split-answer]');
  const line = area.querySelector('[data-conversation-divider]');
  return { panelHeight: el.getBoundingClientRect().height, panelWidth: el.getBoundingClientRect().width,
    panelTop: el.getBoundingClientRect().top, panelBottom: el.getBoundingClientRect().bottom, viewportHeight: innerHeight,
    splitHeight: area.offsetHeight, ratio: Number(q.style.flexGrow) / (Number(q.style.flexGrow) + Number(a.style.flexGrow)), dividerHeight: line.offsetHeight,
    q: { content: q.querySelector('.conversation-split-content').offsetHeight, client: q.clientHeight, scroll: q.scrollHeight },
    a: { content: a.querySelector('.conversation-split-content').offsetHeight, client: a.clientHeight, scroll: a.scrollHeight } };
});
const waitLayout = async () => { await settle(); await page.waitForTimeout(120); await settle(); };
const checkTabLayout = async label => {
  const bounds = await panel().evaluate(el => {
    const content = el.querySelector('.focus-panel-content');
    const prelude = el.querySelector('.focus-panel-prelude').getBoundingClientRect();
    const conversation = el.querySelector('.focus-panel-conversation').getBoundingClientRect();
    const inspect = el.querySelector('.focus-panel-inspect').getBoundingClientRect();
    const split = el.querySelector('[data-conversation-split="panel"]')?.getBoundingClientRect();
    return { tabsBottom: el.querySelector('[role="tablist"]').getBoundingClientRect().bottom, panelBottom: el.getBoundingClientRect().bottom,
      preludeBottom: prelude.bottom, conversationTop: conversation.top, conversationBottom: conversation.bottom,
      inspectTop: inspect.top, inspectBottom: inspect.bottom, splitBottom: split?.bottom,
      bodyBottom: content.getBoundingClientRect().bottom - parseFloat(getComputedStyle(content).paddingBottom) * content.currentCSSZoom };
  });
  near(bounds.inspectTop, bounds.tabsBottom, `${label}: materials start below the tabs`);
  near(bounds.inspectBottom, bounds.panelBottom, `${label}: materials fill the page`);
  near(bounds.conversationTop, bounds.preludeBottom, `${label}: conversation starts below metadata`);
  near(bounds.conversationBottom, bounds.bodyBottom, `${label}: conversation fills the space below metadata`);
  if (bounds.splitBottom !== undefined) assert.ok(bounds.splitBottom <= bounds.bodyBottom + 1, `${label}: the split fits its page`);
  measurements.push({ label, ...bounds });
  check(`${label}: both pages fit below the fixed tabs`);
};
const seed = async (questionText, responseText, ratio = .35) => {
  await page.evaluate(({ id, questionText, responseText, ratio }) => {
    const nodes = [{ id, type: 'thought', dragHandle: '.drag-handle', position: { x: 0, y: 0 }, width: 600, height: 600, data: {
      question: questionText, response: responseText, responses: [responseText], responseIndex: 0, questionHeightRatio: ratio,
      detailLevel: 'full', isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      tokenCount: 0, roleMode: 'inherit'} }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setPanelWidth(580);
    window.__ui.getState().setPanelOpen(true, id);
    window.__ui.getState().setCanvasDetail('full');
  }, { id, questionText, responseText, ratio });
  await divider().waitFor();
  await waitLayout();
  await setScrolls({ page: 0, question: 0, answer: 0 });
};

// Keep the pointer at exactly one screen coordinate across repeated boundary
// wheels and reversals; the panel's outer frame must never move.
const fixedPointerRegression = async () => {
  const traces = [], failures = [];
  const moderateAnswer = Array.from({ length: 7 }, (_, i) => `回答 ${i + 1}：固定鼠标位置下，回答区滚到顶部就停止，反向滚动立即响应。`).join('\n\n');
  const sample = point => panel().evaluate((el, point) => {
    const paneName = item => item?.closest('[data-conversation-split-answer]') ? 'answer'
      : item?.closest('[data-conversation-split-question]') ? 'question'
      : item?.closest('[data-conversation-scroll-page]') ? 'outer' : 'outside';
    const hit = document.elementFromPoint(point.x, point.y);
    const read = selector => {
      const item = el.querySelector(selector), rect = item.getBoundingClientRect();
      return { top: item.scrollTop, max: item.scrollHeight - item.clientHeight, screenTop: rect.top, screenBottom: rect.bottom };
    };
    return { time: performance.now(), pointer: point, hit: paneName(hit), hitTag: hit?.tagName,
      page: read('[data-conversation-scroll-page]'), question: read('[data-conversation-split-question]'), answer: read('[data-conversation-split-answer]'),
      viewport: window.__rf.getViewport(), events: window.__fixedWheelEvents.splice(0) };
  }, point);
  const prepare = async (ratio, answerTop) => {
    await seed(longQuestion, moderateAnswer, ratio);
    await page.waitForTimeout(400);
    assert.ok((await scrolls()).page.max <= 1, 'The fixed-pointer fixture has no outer scroll range');
    await setScrolls({ page: 0, question: 0, answer: answerTop });
    const box = await answer().boundingBox();
    const point = { x: box.x + Math.min(220, box.width / 2), y: box.y + 18 };
    await page.mouse.move(point.x, point.y);
    await page.evaluate(() => { window.__fixedWheelEvents.length = 0; });
    return point;
  };
  await page.evaluate(() => {
    window.__fixedWheelEvents = [];
    if (window.__fixedWheelListener) return;
    window.__fixedWheelListener = true;
    document.addEventListener('wheel', event => {
      const paneName = item => item?.closest?.('[data-conversation-split-answer]') ? 'answer'
        : item?.closest?.('[data-conversation-split-question]') ? 'question'
        : item?.closest?.('[data-conversation-scroll-page]') ? 'outer' : 'outside';
      window.__fixedWheelEvents.push({ time: performance.now(), deltaY: event.deltaY, defaultPrevented: event.defaultPrevented,
        target: paneName(event.target), hit: paneName(document.elementFromPoint(event.clientX, event.clientY)) });
    });
  });
  const sequence = async (name, ratio, start, deltas, delay) => {
    const point = await prepare(ratio, start);
    const steps = [{ delta: 0, ...(await sample(point)) }];
    for (const delta of deltas) {
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(delay);
      steps.push({ delta, ...(await sample(point)) });
    }
    await page.waitForTimeout(160);
    steps.push({ delta: 0, settled: true, ...(await sample(point)) });
    traces.push({ name, ratio, pointerMoves: 1, steps });
    return steps;
  };

  for (const ratio of [.82, .85]) {
    const steps = await sequence(`top-residual-${ratio}`, ratio, 2, [-140], 40);
    const before = steps[0], after = steps.at(-1);
    if (Math.abs(after.answer.top) > 1 || after.page.top !== 0) {
      failures.push(`ratio ${ratio}: upward overflow must stop at the pane edge; outer ${before.page.top} -> ${after.page.top}, answer ${before.answer.top} -> ${after.answer.top}`);
    }
    assert.deepEqual(after.viewport, before.viewport, 'Fixed-pointer wheel cannot move the canvas');
  }
  const continuous = await sequence('continuous-small-up', .85, 45, Array(14).fill(-18), 28);
  if (continuous.some(step => step.page.top !== 0) || continuous.at(-1).answer.top > 1) failures.push(`continuous small upward wheels escaped the pane: ${JSON.stringify(continuous.at(-1))}`);
  const reversal = await sequence('down-then-up-without-retargeting', .85, 20, [22, 22, 22, ...Array(18).fill(-18)], 24);
  if (reversal.some(step => step.page.top !== 0) || reversal.at(-1).answer.top > 1) failures.push(`a downward/upward direction reversal remained latched: ${JSON.stringify(reversal.at(-1))}`);
  const boundaryReverse = await sequence('top-boundary-then-first-down', .85, 0, [-60, -60, -60, 60], 40);
  if (!(boundaryReverse.at(-1).answer.top > 20) || boundaryReverse.some(step => step.page.top !== 0)) failures.push('The first reverse wheel must respond without moving the outer container');

  await seed(longQuestion, moderateAnswer, .85);
  await patch({ isLoading: true, response: moderateAnswer });
  await waitLayout();
  await setScrolls({ page: 0, question: 0 });
  const liveBox = await answer().boundingBox();
  const livePoint = { x: liveBox.x + Math.min(220, liveBox.width / 2), y: liveBox.y + 18 };
  await page.mouse.move(livePoint.x, livePoint.y);
  await page.evaluate(() => { window.__fixedWheelEvents.length = 0; });
  const liveBefore = await sample(livePoint);
  await page.mouse.wheel(0, -18);
  await page.waitForTimeout(40);
  const liveScrolled = await sample(livePoint);
  await patch({ response: `${moderateAnswer}\n\n新收到的一小段内容。` });
  await waitLayout();
  const liveChunk = await sample(livePoint);
  traces.push({ name: 'live-small-up-before-next-chunk', ratio: .85, pointerMoves: 1,
    steps: [{ delta: 0, ...liveBefore }, { delta: -18, ...liveScrolled }, { delta: 0, chunk: true, ...liveChunk }] });
  if (!(liveScrolled.answer.top < liveBefore.answer.top - 5) || liveChunk.answer.top > liveScrolled.answer.top + 1) {
    failures.push(`an 18px manual upward scroll during generation was pulled back by the next chunk: answer ${liveBefore.answer.top} -> ${liveScrolled.answer.top} -> ${liveChunk.answer.top}`);
  }

  await writeFile(`${output}/fixed-pointer-trace-${traceLabel}.json`, JSON.stringify({ traces, failures }, null, 2));
  await page.screenshot({ path: `${output}/fixed-pointer-${traceLabel}.png` });
  measurements.push({ label: `fixed-pointer-${traceLabel}`, traceFile: `fixed-pointer-trace-${traceLabel}.json`, failures });
  assert.deepEqual(failures, [], `Fixed-pointer wheel routing regressions:\n${failures.join('\n')}`);
  check('A fixed pointer consumes the last two pixels and stops at the pane boundary');
  check('Repeated boundary wheels stay inside the pane and the first reverse wheel responds');
  check('A small manual upward wheel during generation suspends following before the next chunk');
};

const handoffRegression = async () => {
  await seed(shortQuestion, shortAnswer);
  const record = question().locator('[data-handoff-line]');
  const tools = record.locator('[data-handoff-toggle]');
  const thinking = record.locator('[data-handoff-think-toggle]');
  const tip = page.locator('.tdag-tooltip');
  const hint = '后续提问不会带入工具记录，也不会附加其中的文件名或路径。';
  const steps = ['first', 'second'].map(id => ({ id, name: 'tool: Read', type: 'text/plain', content: 'result' }));
  assert.equal(await record.count(), 0);
  await patch({ attachments: steps, excludedAttachmentIds: ['first', 'second'], reasonings: ['First', 'Second'],
    responses: [shortAnswer, 'Second version'] });
  await waitLayout();
  assert.ok(!(await record.innerText()).includes(hint));
  const scale = await record.evaluate(el => el.currentCSSZoom);
  const row = record.locator('.handoff-row').first();
  const buttons = await visualGap(tools, thinking, { scale });
  const label = await visualGap(row.locator('svg'), row.locator('.handoff-label span').first(), { axis: 'x', scale });
  assertVisualGap('Space between the two handoff buttons', buttons, 4, 2);
  assertVisualGap('Tool icon to label', label, 10, 2);
  const resting = await tools.boundingBox();
  assert.ok(resting.height / scale >= 31);
  await tools.hover();
  await tip.waitFor();
  assert.equal(await tip.innerText(), hint);
  const box = await tip.boundingBox();
  assert.ok(box.y + box.height <= resting.y, 'The tool hint leaves the thinking control visible');
  await thinking.hover();
  await page.getByRole('tooltip').filter({ hasText: '不会带入当前回答版本的思考内容' }).waitFor();
  await page.mouse.move(10, 10);
  await tip.waitFor({ state: 'hidden' });
  await thinking.focus();
  await page.keyboard.press('Shift+Tab');
  await tip.waitFor();
  assert.equal(await tip.innerText(), hint);
  assert.equal(await tools.evaluate(el => el.matches(':focus-visible')), true);
  await page.keyboard.press('Tab');
  await page.getByRole('tooltip').filter({ hasText: '思考内容' }).waitFor();
  await page.keyboard.press('Space');
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await thinking.getAttribute('aria-pressed'), 'true');
  assert.equal(await tools.getAttribute('aria-pressed'), 'false');
  await tools.click();
  assert.equal(await tools.getAttribute('aria-pressed'), 'true');
  near((await tools.boundingBox()).width, resting.width, 'Toggle labels keep the same hit area');
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await tools.getAttribute('aria-pressed'), 'false');
  assert.equal(await thinking.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await thinking.getAttribute('aria-pressed'), 'false');
  await page.evaluate(() => window.__store.getState().redo());
  await page.evaluate(id => window.__store.getState().navigateVersion(id, 'next'), id);
  assert.equal(await thinking.getAttribute('aria-pressed'), 'false');
  await thinking.click();
  await page.evaluate(id => window.__store.getState().deleteVersion(id, 0), id);
  assert.deepEqual((await state()).reasoningForwarded, [true]);
  await page.evaluate(() => window.__ui.getState().setExplicitContextOnly(true));
  assert.ok(await tools.isDisabled() && await thinking.isDisabled());
  assert.equal(await thinking.getAttribute('aria-pressed'), 'false');
  await page.evaluate(() => window.__ui.getState().setExplicitContextOnly(false));
  assert.equal(await thinking.getAttribute('aria-pressed'), 'true');
  await patch({ excludedAttachmentIds: ['first'] });
  assert.equal(await tools.getAttribute('aria-pressed'), 'mixed');
  await tools.click();
  assert.equal(await tools.getAttribute('aria-pressed'), 'true');
  await patch({ attachments: [], reasonings: undefined, reasoningTokens: [1324] });
  assert.equal(await tools.count(), 0);
  assert.ok(await thinking.isDisabled());
  const disabledBox = await thinking.boundingBox();
  near(disabledBox.width, resting.width, 'The dashed border keeps the same button width');
  assert.equal(await thinking.evaluate(el => getComputedStyle(el).borderTopStyle), 'dashed');
  await thinking.hover();
  await page.getByRole('tooltip').filter({ hasText: '没有可传递的文字' }).waitFor();
  assert.ok(!(await record.innerText()).includes('没有可传递的文字'));
  await page.mouse.move(10, 10);
  await tip.waitFor({ state: 'hidden' });
  await patch({ agentActivities: [[{ id: 'summary', kind: 'reasoning', text: 'Public summary', status: 'completed', startedAt: 0 }]] });
  assert.ok(await thinking.isEnabled());
  assert.notEqual(await thinking.evaluate(el => getComputedStyle(el).borderTopStyle), 'dashed');
  assert.match(await record.innerText(), /思考摘要/);
  check('Handoff hints, independent toggles, undo, versions and count-only imports');
};

const sessionScrollRegression = async () => {
  await seed(longQuestion, longAnswer);
  await patch({
    agentSession: { runtime: 'codex', cwd: 'E:/project' },
    attachments: [{ id: 'tool', name: 'tool: Read', type: 'text/plain', content: 'Result' }],
    excludedAttachmentIds: ['tool'], reasoningTokens: [1318],
  });
  await waitLayout();
  await setScrolls({ question: 0, answer: 0 });
  const session = question().locator('[data-agent-session-line]');
  const record = question().locator('[data-handoff-line]');
  const bubble = question().locator('.focus-user-turn');
  const pane = await question().boundingBox();
  near((await session.boundingBox()).y, pane.y, 'The question scrollbar starts at the session row');
  near(pane.y + pane.height, (await divider().boundingBox()).y, 'The question scrollbar ends at the divider');
  const recordTop = (await record.boundingBox()).y;
  const bubbleTop = (await bubble.boundingBox()).y;
  const metadataTop = (await panel().locator('.focus-panel-prelude').boundingBox()).y;
  await wheel(session, 80);
  const moved = recordTop - (await record.boundingBox()).y;
  assert.ok(moved > 30, 'Wheeling on the working directory scrolls the tool record');
  near(bubbleTop - (await bubble.boundingBox()).y, moved, 'The question moves with the tool record');
  near((await panel().locator('.focus-panel-prelude').boundingBox()).y, metadataTop, 'Metadata stays above the question');
  near((await scrolls()).answer.top, 0, 'Scrolling the session leaves the answer in place');
  check('The session, tool record and message share the full question scrollport');
};

const nestedEditorRegression = async () => {
  await seed(longQuestion, longAnswer, .35);
  await question().evaluate(el => { el.scrollTop = el.scrollHeight; });
  await panel().locator('[data-edit-question]').click();
  const editor = panel().locator('.focus-question-section textarea');
  const draft = '这是一段需要在文本框内部滚动的未提交问题草稿。\n'.repeat(100);
  await editor.fill(draft);
  await waitLayout();
  const scrollport = panel().locator('.question-composer-viewport');
  assert.ok(await scrollport.evaluate(el => el.scrollHeight > el.clientHeight + 100));
  await setScrolls({ page: 0, question: 0, answer: 0 });
  await scrollport.evaluate(el => { el.scrollTop = 100; });
  await wheel(scrollport, 80);
  assert.ok(await scrollport.evaluate(el => el.scrollTop > 150), 'The composer scrolls its text before the question pane');
  near((await scrolls()).question.top, 0, 'The toolbar and question pane stay still while editing');
  await scrollport.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 2; });
  await wheel(scrollport, 140);
  await wheel(scrollport, 140);
  const nested = await scrolls();
  assert.ok(await scrollport.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2));
  near(nested.page.top, 0, 'Scrolling at the end of the draft leaves the outer page fixed');
  near(nested.answer.top, 0, 'Draft scrolling does not enter the sibling answer');
  assert.equal(await editor.inputValue(), draft);
  await panel().locator('[data-edit-cancel]').click();
  check('Nested textarea scrolling stays within the question pane and preserves its draft');
};

try {
  await page.goto(appUrl.href, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await page.evaluate(async () => {
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse().find(entry => new URL(entry.name).pathname === path)?.name ?? path);
    window.__ui = (await window.__importLive('/src/lib/ui-store.ts')).useUiStore;
  });
  if (fixedPointerOnly) {
    await fixedPointerRegression();
    await nestedEditorRegression();
    assert.deepEqual(writes, [], 'Fixed-pointer reading never sends mutating API requests');
    assert.deepEqual(errors, [], 'No browser runtime errors');
    await writeFile(resultsPath, JSON.stringify({ checks, measurements, errors, writes }, null, 2));
    console.log(`${checks.length} fixed-pointer scroll checks passed.`);
  } else {
  await handoffRegression();
  await seed(shortQuestion, shortAnswer);
  const compact = await layout();
  near(compact.panelTop, 0, 'The short-details frame touches the canvas top edge');
  near(compact.panelBottom, compact.viewportHeight, 'The short-details frame touches the canvas bottom edge');
  assert.ok(compact.q.scroll <= compact.q.client + 1 && compact.a.scroll <= compact.a.client + 1, JSON.stringify(compact));
  const needed = compact.q.content + compact.a.content + compact.dividerHeight;
  assert.ok(compact.splitHeight <= needed + 4, JSON.stringify({ compact, needed }));
  assert.equal(await panel().locator('.focus-panel-inspect').evaluate(el => !!el.closest('[data-conversation-split-answer]')), false);
  measurements.push({ label: 'short', ...compact });
  check('The details frame extends to the viewport bottom while short panes fit their content');
  await checkTabLayout('Short content');

  const pen = panel().locator('[data-highlighter-toggle]');
  await pen.click();
  assert.equal(await pen.getAttribute('aria-pressed'), 'true');
  await tab('conversation').press('ArrowRight');
  const materials = panel().getByRole('tabpanel', { name: '资料' });
  await materials.waitFor();
  assert.equal(await panel().getByRole('tabpanel').count(), 1);
  assert.equal(await tab('materials').evaluate(el => el === document.activeElement && el.tabIndex === 0), true);
  assert.equal(await tab('conversation').evaluate(el => el.tabIndex), -1);
  assert.equal(await materials.locator('input[type="file"]').count(), 0);
  await materials.getByText('暂无附件。', { exact: true }).waitFor();
  await tab('materials').press('Home');
  await pen.waitFor();
  assert.equal(await pen.getAttribute('aria-pressed'), 'false');
  await panel().locator('[data-edit-question]').click();
  const questionDraft = panel().locator('.focus-question-section textarea');
  await questionDraft.fill('');
  await tab('materials').click();
  await materials.waitFor();
  await tab('materials').press('ArrowLeft');
  await panel().locator('[data-edit-question]').click();
  assert.equal(await questionDraft.inputValue(), '');
  assert.equal((await state()).question, shortQuestion);
  await panel().locator('[data-edit-cancel]').click();
  check('Keyboard tab changes expose just the selected page, put the pen away and preserve an empty draft');

  await page.evaluate(id => window.__store.getState().setQuestionHeightRatio(id, .85), id);
  await waitLayout();
  const changedRatio = await layout();
  near(changedRatio.splitHeight, compact.splitHeight, 'Changing the ratio cannot create whitespace in short panes', 2);
  assert.ok(changedRatio.q.client <= changedRatio.q.content + 1 && changedRatio.a.client <= changedRatio.a.content + 1, JSON.stringify(changedRatio));
  near(changedRatio.panelHeight, changedRatio.viewportHeight, 'Ratio changes preserve the full-height frame');
  await patch({ question: longQuestion, response: longAnswer, responses: [longAnswer] });
  await waitLayout();
  const bounded = await layout();
  near(bounded.panelHeight, bounded.viewportHeight, 'Long content preserves the full-height frame');
  assert.ok((await split().boundingBox()).height < bounded.viewportHeight);
  assert.ok((await scrolls()).page.max <= 1, JSON.stringify(await scrolls()));
  await checkTabLayout('Long content');
  check('Ratio and content changes fit the fixed panel without creating an outer scroll range');

  await seed(longQuestion, longAnswer);
  await page.waitForTimeout(450);
  const camera = await viewport();
  await setScrolls({ page: 0, question: 160, answer: 0 });
  const middleBefore = await scrolls();
  await wheel(question(), 110);
  const middleAfter = await scrolls();
  assert.ok(middleAfter.question.top > middleBefore.question.top + 30, JSON.stringify({ middleBefore, middleAfter }));
  near(middleAfter.page.top, middleBefore.page.top, 'The page stays still while the question can scroll');
  near(middleAfter.answer.top, middleBefore.answer.top, 'Question scrolling does not scroll the answer');
  assert.deepEqual(await viewport(), camera);
  check('A wheel in the question interior scrolls only that pane');

  await setScrolls({ page: 0, question: 'end', answer: 0 });
  const downBefore = await scrolls();
  await wheel(question(), 140);
  const downAfter = await scrolls();
  near(downAfter.page.top, 0, 'Question overflow never scrolls the outer container');
  near(downAfter.question.top, downBefore.question.top, 'The question remains at its lower edge');
  near(downAfter.answer.top, 0, 'Boundary scrolling does not jump into the other pane');
  check('Continuing downward at a question boundary stops inside that pane');

  await setScrolls({ page: 0, answer: 0 });
  await question().evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 2; });
  await wheel(question(), 300);
  const almostEnd = await scrolls();
  near(almostEnd.question.top, almostEnd.question.max, 'A large wheel finishes the last two pixels of the pane');
  await wheel(question(), 130);
  const continued = await scrolls();
  near(continued.page.top, 0, 'Repeated lower-boundary input leaves the outer container fixed');
  near(continued.answer.top, 0, 'Near-boundary overscroll does not enter the other pane');
  assert.deepEqual(await viewport(), camera);
  check('A large near-boundary wheel reaches the pane end and subsequent input remains contained');

  await setScrolls({ page: 0, question: 0, answer: 0 });
  await wheel(question(), -100);
  const upAfter = await scrolls();
  near(upAfter.page.top, 0, 'Upward overflow never scrolls the outer container');
  near(upAfter.question.top, 0, 'The question remains at its upper edge');
  near(upAfter.answer.top, 0, 'Upward boundary scrolling leaves the answer alone');
  check('Continuing upward at a question boundary stays inside that pane');

  await setScrolls({ page: 0, question: 0, answer: 180 });
  const answerBefore = await scrolls();
  await wheel(answer(), 100);
  const answerAfter = await scrolls();
  assert.ok(answerAfter.answer.top > answerBefore.answer.top + 25);
  near(answerAfter.page.top, 0, 'The page stays still while the answer can scroll');
  near(answerAfter.question.top, 0, 'Answer scrolling leaves the question alone');
  await setScrolls({ page: 0, question: 0, answer: 'end' });
  await wheel(answer(), 140);
  near((await scrolls()).page.top, 0, 'Answer overflow leaves the outer container fixed');
  check('The answer uses the same interior and boundary wheel behavior');

  await setScrolls({ page: 0, question: 0, answer: 0 });
  await wheel(question(), -240);
  near((await scrolls()).page.top, 0, 'The outer page stops at its upper boundary');
  await setScrolls({ page: 'end', question: 0, answer: 'end' });
  await wheel(answer(), 240);
  near((await scrolls()).page.top, 0, 'The outer container remains fixed at the answer lower boundary');
  assert.deepEqual(await viewport(), camera, 'Outer boundary wheels cannot pan or zoom the canvas');
  check('Both pane boundaries stop wheel input without moving the outer container or canvas');

  await patch({ question: shortQuestion });
  await waitLayout();
  await setScrolls({ page: 0, question: 0, answer: 120 });
  const shortPaneBefore = await scrolls();
  assert.ok(shortPaneBefore.question.max <= 1, JSON.stringify(shortPaneBefore));
  await wheel(question(), 120);
  const shortPaneAfter = await scrolls();
  near(shortPaneAfter.page.top, 0, 'A short question never redirects the wheel to the outer container');
  near(shortPaneAfter.answer.top, shortPaneBefore.answer.top, 'A non-scrollable question does not scroll the answer');
  check('A pane with no internal overflow leaves the outer container and sibling pane still');

  const tallViewport = page.viewportSize();
  // At the application density the metadata fits in a tall window. Exercise its scroll boundary in a shorter one.
  await page.setViewportSize({ width: tallViewport.width, height: 600 });
  await seed(shortQuestion, shortAnswer);
  const metadataBefore = await panel().locator('.focus-panel-prelude').evaluate(el => el.offsetHeight);
  await panel().locator('[data-node-metadata-toggle]').click();
  const title = panel().locator('[data-node-title-input]');
  const summary = panel().locator('[data-node-summary-input]');
  await title.fill('保留右侧名称草稿');
  await summary.fill('这是一段未提交摘要草稿，用于确认展开内容仅在元信息内部滚动。\n'.repeat(8));
  await waitLayout();
  const metadataAfter = await panel().locator('.focus-panel-prelude').evaluate(el => ({ height: el.offsetHeight, scroll: el.scrollHeight, client: el.clientHeight }));
  assert.ok(metadataAfter.height > metadataBefore + 100, JSON.stringify({ metadataBefore, metadataAfter }));
  assert.ok(metadataAfter.scroll > metadataAfter.client + 1, JSON.stringify(metadataAfter));
  await panel().locator('.focus-panel-prelude').evaluate(el => { el.scrollTop = 0; });
  const metadataBox = await panel().locator('.focus-panel-prelude').boundingBox();
  // Hit the inset between the left resize handle and the summary textarea.
  await page.mouse.move(metadataBox.x + 12, metadataBox.y + metadataBox.height / 2);
  await page.mouse.wheel(0, 180);
  await page.waitForTimeout(180);
  assert.ok(await panel().locator('.focus-panel-prelude').evaluate(el => el.scrollTop > 0));
  near((await scrolls()).page.top, 0, 'Expanded metadata never scrolls the outer container');
  await panel().locator('[data-node-metadata-toggle]').click();
  await panel().locator('[data-node-metadata-toggle]').click();
  assert.equal(await title.inputValue(), '保留右侧名称草稿');
  assert.match(await summary.inputValue(), /未提交摘要草稿/);
  await panel().locator('[data-node-metadata-cancel]').click();
  assert.equal((await state()).displayName, undefined);
  check('Expanded metadata scrolls within its bounded region and retains unsaved drafts');
  await page.setViewportSize(tallViewport);

  await seed(longQuestion, longAnswer);
  await question().evaluate(el => { el.scrollTop = el.scrollHeight; });
  await panel().locator('[data-edit-question]').click();
  const editor = panel().locator('.focus-question-section textarea');
  await editor.fill('保留问题草稿。\nScrolling must not submit or discard it.');
  await wheel(question(), 120);
  assert.equal(await editor.inputValue(), '保留问题草稿。\nScrolling must not submit or discard it.');
  assert.equal((await state()).question, longQuestion);
  await panel().locator('[data-edit-cancel]').click();
  await setScrolls({ page: 0, question: 0, answer: 0 });
  await divider().click();
  const quiet = await divider().evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow, line: getComputedStyle(el, '::before').height }));
  assert.deepEqual(quiet, { outline: 'none', shadow: 'none', line: '1px' });
  assert.equal(await divider().locator('*').count(), 0);
  check('Wheel input preserves the question draft and the separator remains a quiet line');

  const codeAnswer = `\`\`\`text\n${'horizontal-code-content-'.repeat(90)}\n\`\`\`\n\n${longAnswer}`;
  await patch({ question: longQuestion, response: codeAnswer, responses: [codeAnswer] });
  await waitLayout();
  await setScrolls({ page: 0, question: 0, answer: 0 });
  const pre = panel().locator('.focus-response-section pre').first();
  // Syntax highlighting may make <code>, rather than <pre>, the local scrollport.
  const code = await pre.evaluate(el => el.scrollWidth > el.clientWidth + 100) ? pre : pre.locator('code');
  assert.ok(await code.evaluate(el => el.scrollWidth > el.clientWidth + 100));
  const codeBox = await code.boundingBox();
  const answerBox = await answer().boundingBox();
  const codeY = Math.max(codeBox.y + 4, answerBox.y + 4);
  await page.mouse.move(codeBox.x + Math.min(codeBox.width / 2, 180), codeY);
  const codeBefore = await scrolls();
  const codeCamera = await viewport();
  await page.mouse.wheel(220, 0);
  await page.waitForTimeout(180);
  assert.ok(await code.evaluate(el => el.scrollLeft > 0), 'Horizontal wheel scrolls the code block');
  const codeAfter = await scrolls();
  near(codeAfter.page.top, codeBefore.page.top, 'Code horizontal scrolling does not scroll the page vertically');
  near(codeAfter.answer.top, codeBefore.answer.top, 'Code horizontal scrolling does not scroll the answer vertically');
  near(codeAfter.question.top, codeBefore.question.top, 'Code horizontal scrolling leaves the question alone');
  assert.deepEqual(await viewport(), codeCamera, 'Code horizontal scrolling cannot pan the canvas');
  check('Nested code keeps horizontal wheel scrolling local without moving the page or canvas');

  await patch({ isLoading: true, response: longAnswer });
  await waitLayout();
  const streamBefore = (await scrolls()).answer.top;
  assert.ok(streamBefore > 0);
  await tab('materials').click();
  await materials.waitFor();
  await patch({ response: `${longAnswer}\n\n${longAnswer}` });
  await waitLayout();
  assert.ok((await scrolls()).answer.top > streamBefore + 100);
  await tab('conversation').click();
  await answer().waitFor();
  await setScrolls({ answer: 0 });
  await tab('materials').click();
  await patch({ response: `${longAnswer}\n\n${longAnswer}\n\n${longAnswer}` });
  await waitLayout();
  await tab('conversation').click();
  await answer().waitFor();
  near((await scrolls()).answer.top, 0, 'Manual scrollback suspends live following');
  await setScrolls({ answer: 'end' });
  const resumedBefore = (await scrolls()).answer.top;
  await patch({ response: `${longAnswer}\n\n${longAnswer}\n\n${longAnswer}\n\n${longAnswer}` });
  await waitLayout();
  assert.ok((await scrolls()).answer.top > resumedBefore + 100);
  check('Streaming across tabs follows the live tail, respects scrollback, and resumes at the bottom');

  await patch({ isLoading: false, question: '请说明这组指标的数据来源、计算方法和适用条件。'.repeat(3), response: shortAnswer, responses: [shortAnswer] });
  await page.evaluate(() => window.__ui.getState().setPanelWidth(650));
  await waitLayout();
  const wide = await layout();
  await page.evaluate(() => window.__ui.getState().setPanelWidth(380));
  await waitLayout();
  const narrow = await layout();
  assert.ok(narrow.q.content > wide.q.content, JSON.stringify({ wide, narrow }));
  near(narrow.panelHeight, narrow.viewportHeight, 'A narrow panel preserves the full-height frame');
  await checkTabLayout('Narrow panel');
  const excerpt = '提前约40分钟，已核对 2 次。';
  const entry = { id: 'source', kind: 'turn', runner: 'fixture-tool', text: excerpt, tokens: 21 };
  const recallEnabled = await page.evaluate(() => window.__ui.getState().recallEnabled);
  await page.evaluate(() => window.__ui.setState({ recallEnabled: true }));
  await patch({ recallItems: [{ ...entry, at: '2026-12-10T23:30:00-08:00' }, { ...entry, id: 'undated' }] });
  await tab('materials').click();
  const tags = panel().locator('[data-recall-section] [data-recall-source-tag]');
  await tags.first().waitFor();
  assert.deepEqual(await tags.allTextContents(), ['fixture-tool · 2026 年 12 月 10 日', 'fixture-tool']);
  assert.equal(await tags.first().locator('time').getAttribute('datetime'), '2026-12-10');
  assert.equal(await materials.getByText(excerpt, { exact: true }).first().textContent(), excerpt);
  assert.ok(await materials.locator('[data-recall-source]').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1)));
  await tab('conversation').click();
  await page.evaluate(async () => {
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await setScrolls({ page: 0, question: 0, answer: 0 });
  await page.mouse.move(800, 1050);
  await page.screenshot({ path: `${output}/narrow-dark-panel.png` });
  await panel().getByRole('tab', { name: 'Materials' }).click();
  await panel().getByRole('tabpanel', { name: 'Materials' }).getByText('No attachments.', { exact: true }).waitFor();
  assert.equal(await tags.first().textContent(), 'fixture-tool · Dec 10, 2026');
  await patch({ recallItems: undefined });
  await page.evaluate(recallEnabled => window.__ui.setState({ recallEnabled }), recallEnabled);
  check('Narrow materials preserve mixed source text, localize recorded days and omit missing dates');
  await panel().getByRole('tab', { name: 'Conversation' }).click();
  check('Changing panel width refreshes wrapped-content height without exceeding the viewport');

  await page.setViewportSize({ width: 1200, height: 420 });
  await seed(longQuestion, longAnswer);
  await panel().locator('[data-node-metadata-toggle]').click();
  await panel().locator('[data-node-summary-input]').fill('低窗口内保存的摘要草稿。\n'.repeat(10));
  // The footer follows the fields at every width. Tab must reveal it inside the prelude.
  await panel().locator('[data-node-summary-input]').evaluate(el => el.scrollIntoView({ block: 'end' }));
  await waitLayout();
  const summaryEnd = await panel().locator('.focus-panel-prelude').evaluate(el => {
    const rect = el.getBoundingClientRect(), field = el.querySelector('[data-node-summary-input]').getBoundingClientRect();
    return { scroll: el.scrollTop, bottom: rect.bottom, fieldBottom: field.bottom };
  });
  assert.ok(summaryEnd.scroll > 0 && summaryEnd.fieldBottom <= summaryEnd.bottom + 1, JSON.stringify(summaryEnd));
  near((await scrolls()).page.top, 0, 'Revealing the last line of the summary scrolls only the metadata');
  const footer = panel().locator('[data-node-metadata] [data-action-group="inline"]');
  const actions = footer.locator('button:enabled');
  const enabled = await actions.count();
  assert.ok(enabled >= 2);
  for (let i = 0; i < enabled; i++) {
    await page.keyboard.press('Tab');
    await waitLayout();
    await assertVisibleFocus(actions.nth(i), 'Low panel metadata action ' + i, { paintedOutline: true });
  }
  assert.ok(await panel().locator('[data-node-metadata-save]').evaluate(el => document.activeElement === el));
  const smallMetadata = await panel().locator('.focus-panel-prelude').evaluate(el => {
    const rect = el.getBoundingClientRect(), save = el.querySelector('[data-node-metadata-save]').getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, saveTop: save.top, saveBottom: save.bottom, scroll: el.scrollTop };
  });
  assert.ok(smallMetadata.scroll > summaryEnd.scroll && smallMetadata.saveTop >= smallMetadata.top - 1
    && smallMetadata.saveBottom <= smallMetadata.bottom + 1, JSON.stringify(smallMetadata));
  near((await scrolls()).page.top, 0, 'Revealing metadata Save cannot scroll the fixed outer container');
  await checkTabLayout('Expanded metadata in a low viewport');
  await setScrolls({ question: 17, answer: 36 });
  // Track actual glyphs in both scrollports independently of the app's bookmark.
  const verifyResize = async heights => {
    const saved = await scrolls();
    assert.ok(saved.question.top > 0 && saved.answer.top > 0);
    const lines = await panel().evaluateHandle(el => ['question', 'answer'].map(which => {
      const view = el.querySelector('[data-conversation-split-' + which + ']');
      const text = view.querySelector(which === 'question' ? '[data-conversation-user-message]' : '.focus-assistant-message');
      const box = view.getBoundingClientRect(), body = text.getBoundingClientRect();
      const caret = document.caretPositionFromPoint(Math.max(box.left, body.left) + 12, Math.max(box.top, body.top) + 12);
      const node = caret?.offsetNode;
      if (!(node instanceof Text) || !text.contains(node) || !node.length) throw new Error('Missing text in ' + which);
      const range = document.createRange(), start = Math.min(caret.offset, node.length - 1);
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const rect = range.getBoundingClientRect();
      return { which, view, range, ratio: (rect.top + rect.height / 2 - box.top) / box.height };
    }));
    for (const height of heights) {
      await page.setViewportSize({ width: 1200, height });
      await waitLayout();
      const save = panel().locator('[data-node-metadata-save]');
      await assertVisibleFocus(save, 'Panel action after resizing to ' + height, { paintedOutline: true });
      assert.ok(await save.evaluate(control => {
        const viewport = control.closest('[data-disclosure-viewport]').getBoundingClientRect();
        const button = control.getBoundingClientRect();
        return document.activeElement === control && button.top >= viewport.top - 1 && button.bottom <= viewport.bottom + 1;
      }), 'Keep a previously focused Save visible through height changes');
      const current = await scrolls();
      near(current.page.top, 0, 'Resizing must only scroll the prelude');
      const offsets = await lines.evaluate(entries => entries.map(({ which, view, range, ratio }) => {
        const rect = range.getBoundingClientRect(), box = view.getBoundingClientRect();
        return { which, height: rect.height, delta: rect.top + rect.height / 2 - box.top - ratio * box.height };
      }));
      for (const line of offsets) {
        assert.ok(line.height > 0);
        near(line.delta, 0, line.which + ' must keep the same line at ' + height, 1.5);
        if (height === 420) near(current[line.which].top, saved[line.which].top, line.which + ' must not drift after a round trip');
      }
    }
    await lines.dispose();
  };
  await verifyResize([310, 660, 286, 420, 310, 660, 286, 420]);
  await wheel(question(), 236);
  await wheel(answer(), 375);
  const moved = await scrolls();
  assert.ok(moved.question.top > 100 && moved.answer.top > 200, 'A new wheel gesture takes precedence over previous lines');
  await verifyResize([660, 286, 420]);
  check('Resizing preserves both reading lines and an already focused action, including after new wheel gestures');
  await panel().locator('[data-node-metadata-cancel]').click();
  const inspectAttachments = Array.from({ length: 8 }, (_, i) => ({
    id: `inspect-${i}`, name: `inspection-${i}.txt`, type: 'text/plain', size: 12, content: `Evidence ${i}`,
  }));
  await patch({ attachments: inspectAttachments });
  await page.evaluate(id => {
    const store = window.__store.getState();
    const source = store.nodes.find(node => node.id === id);
    const attachment = { id: 'upstream-file', name: 'upstream.txt', type: 'text/plain', size: 10, content: 'Upstream' };
    const parent = { ...source, id: 'upstream', position: { x: -800, y: 0 },
      data: { ...source.data, question: 'Source', attachments: [attachment] } };
    window.__store.setState({ nodes: [...store.nodes, parent], edges: [{ id: 'upstream-edge', source: parent.id, target: id }] });
  }, id);
  await tab('materials').click();
  assert.equal(await panel().locator('.focus-panel-inspect input[type=file]').count(), 0);
  const lastAttachment = panel().locator('.focus-panel-inspect').getByText('inspection-7.txt', { exact: true });
  await lastAttachment.scrollIntoViewIfNeeded();
  const smallInspect = await lastAttachment.evaluate(el => {
    const region = el.closest('.focus-panel-inspect'), rect = region.getBoundingClientRect(), item = el.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, itemTop: item.top, itemBottom: item.bottom, scroll: region.scrollTop };
  });
  const flash = await panel().evaluate(async el => {
    const materials = el.querySelector('.focus-panel-inspect');
    const row = materials.querySelector('details button[aria-pressed]').parentElement;
    await new Promise(resolve => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(materials, { attributes: true, attributeFilter: ['inert'] });
      el.querySelector('[data-focus-tab="conversation"]').click();
    });
    await new Promise(requestAnimationFrame);
    return getComputedStyle(materials).opacity !== '0' && getComputedStyle(row).visibility === 'visible';
  });
  assert.equal(flash, false, 'An inherited attachment must disappear on the first conversation frame');
  await tab('materials').click();
  near(await panel().locator('.focus-panel-inspect').evaluate(el => el.scrollTop), smallInspect.scroll, 'Materials keeps its reading position');
  await panel().screenshot({ path: `${output}/materials-english-dark.png` });
  assert.ok(smallInspect.scroll > 0 && smallInspect.itemTop >= smallInspect.top - 1 && smallInspect.itemBottom <= smallInspect.bottom + 1, JSON.stringify(smallInspect));
  near((await scrolls()).page.top, 0, 'Revealing the last attachment only scrolls the inspection region');
  assert.deepEqual((await state()).attachments, inspectAttachments, 'Scrolling cannot change the inspected attachments');
  const include = panel().locator('.focus-panel-inspect details button[aria-pressed]');
  await include.click();
  assert.deepEqual((await state()).excludedAttachmentIds, ['upstream-file']);
  await include.click();
  assert.deepEqual((await state()).excludedAttachmentIds, []);
  check('The materials page uses the existing upstream attachment inclusion state');
  await waitLayout();
  await checkTabLayout('Expanded attachments in a low viewport');
  await panel().locator('.focus-panel-inspect summary').first().click();
  await waitLayout();
  await checkTabLayout('Collapsed attachments in a low viewport');
  await tab('conversation').click();
  const smallFrame = await layout();
  near(smallFrame.panelTop, 0, 'Low viewport keeps the frame at the top edge');
  near(smallFrame.panelBottom, 420, 'Low viewport keeps the frame at the bottom edge');
  near(await panel().evaluate(el => el.scrollTop), 0, 'Revealing metadata and attachments cannot scroll the shell');
  near(await split().evaluate(el => el.scrollTop), 0, 'Revealing metadata and attachments cannot scroll the conversation frame');
  near(await panel().locator('.focus-panel-header').evaluate(el => el.getBoundingClientRect().top), 0,
    'Revealing metadata and attachments cannot shift the header');
  await page.screenshot({ path: `${output}/short-viewport.png` });
  check('Low viewports keep both outer edges fixed while metadata Save and inspection content remain reachable');

  await patch({ response: '', responses: [''], attachments: [] });
  const unsplit = panel().locator('.focus-panel-conversation--unsplit');
  await unsplit.waitFor();
  await waitLayout();
  assert.ok(await unsplit.evaluate(el => el.scrollHeight > el.clientHeight + 100));
  await wheel(unsplit, 180);
  assert.ok(await unsplit.evaluate(el => el.scrollTop > 100));
  near(await outer().evaluate(el => el.scrollTop), 0, 'A question without an answer scrolls only its own reading region');
  await checkTabLayout('Long unanswered question');
  check('A long unanswered question remains readable inside the fixed panel');
  await patch({ question: shortQuestion });
  await waitLayout();
  await checkTabLayout('Short unanswered question');
  await page.setViewportSize({ width: 1550, height: 1100 });

  await seed(shortQuestion, shortAnswer);
  await page.mouse.move(800, 1050);
  await page.screenshot({ path: `${output}/short-panel.png` });
  await seed(longQuestion, longAnswer);
  await setScrolls({ page: 'end', answer: 'end' });
  await page.mouse.move(800, 1050);
  await page.screenshot({ path: `${output}/fixed-panel-inspection.png` });
  await sessionScrollRegression();
  await fixedPointerRegression();
  await nestedEditorRegression();
  assert.deepEqual(writes, [], 'Reading and scrolling never send mutating API requests');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  check('All layout and wheel interactions finish without API side effects or runtime errors');
  await writeFile(resultsPath, JSON.stringify({ checks, measurements, errors, writes }, null, 2));
  console.log(`${checks.length} focus-panel scroll checks passed.`);
  }
} catch (error) {
  await page.screenshot({ path: `${output}/failure${fixedPointerOnly ? `-${traceLabel}` : ''}.png` }).catch(() => {});
  await writeFile(resultsPath, JSON.stringify({ checks, measurements, errors, writes, failure: error.stack }, null, 2));
  throw error;
} finally {
  await browser.close();
}
