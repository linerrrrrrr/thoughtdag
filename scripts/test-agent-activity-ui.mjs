// Browser regression for the activity timeline. Run against a Vite dev server.
// APP_URL and CHROME_PATH override the local server and browser executable.
// Fixtures exercise rendering and persistence without invoking an LLM or tools.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5175';
const storage = await fetch(new URL('/__thoughtdag_storage', appUrl), { headers: { 'x-thoughtdag-storage': '1' } });
if (storage.headers.get('content-type')?.includes('application/json')) {
  assert.notEqual((await storage.json()).service, 'thoughtdag-local-storage', 'Use a test server with THOUGHTDAG_DISK_STORAGE=0.');
}
const candidates = process.platform === 'win32'
  ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
  : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'];
const executablePath = process.env.CHROME_PATH ?? candidates.find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const outputDir = 'local-tests/agent-activity';
await mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1450, height: 1050 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
const checks = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});

const now = Date.now();
const entries = [
  { id: 'turn-1', kind: 'status', sourceType: 'turn', status: 'running', startedAt: now - 2500 },
  { id: 'comment-1', kind: 'commentary', status: 'completed', text: '我先检查构建日志，再验证相关文件。', startedAt: now - 2000, endedAt: now - 1500 },
  { id: 'reason-1', kind: 'reasoning', status: 'completed', text: '先区分类型检查与打包错误，缩小排查范围。', startedAt: now - 1500, endedAt: now - 1000 },
  { id: 'command-1', kind: 'command', status: 'running', title: '执行命令', command: 'npm run build', cwd: 'D:/workspace/project', output: '> tsc -b\nChecking types…\n', startedAt: now - 1000 },
  { id: 'tool-1', kind: 'tool', status: 'running', title: '读取配置文件', text: '读取 tsconfig.app.json', details: { arguments: { path: 'tsconfig.app.json' } }, startedAt: now - 500 },
];
const node = () => page.locator('.react-flow__node[data-id="agent-ui"]');
const row = (scope, id) => scope.locator(`[data-activity-id="${id}"]`);
const check = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const patch = async (value) => page.evaluate(value => window.__store.setState(state => ({
  nodes: state.nodes.map(n => n.id === 'agent-ui' ? { ...n, data: { ...n.data, ...value } } : n),
})), value);
const screenshot = async (name) => page.screenshot({ path: `${outputDir}/${name}.png` });
const resetViewport = async () => {
  await page.evaluate(() => window.__rf.setViewport({ x: 140, y: 120, zoom: 1 }, { duration: 0 }));
  // The camera moves before the final reading scale is published. Clicking
  // during this interval would freeze the height of the previous zoom level.
  await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-id="agent-ui"] .conversation-node');
    const node = window.__store.getState().nodes.find(n => n.id === 'agent-ui');
    return root?.offsetHeight && !root.closest('[data-reading-zoom-pending]') && root.offsetHeight === node?.measured?.height
      && root.querySelector('[data-conversation-split-answer]')?.clientHeight > 0;
  });
};
const openHistory = async (scope) => {
  const button = scope.locator('[data-activity-history]');
  if (await button.count() && await button.getAttribute('aria-expanded') !== 'true') await button.click();
};
const outputText = async (scope, id) => {
  const item = row(scope, id);
  const heading = item.locator('button[aria-expanded]').first();
  if (await heading.count() && await heading.getAttribute('aria-expanded') !== 'true') await heading.click();
  return item.locator('[data-activity-output]').textContent();
};

try {
  await page.goto(appUrl, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await page.evaluate(async activity => {
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    useUiStore.getState().setTutorialOpen(false);
    useUiStore.getState().setReleaseNotesOpen(false);
    window.__store.getState().setNodes([{ id: 'agent-ui', type: 'thought', position: { x: 0, y: 0 }, data: {
      question: '检查构建失败的原因，并验证修复。', response: '', responses: [], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: true,
      tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit', agentActivity: activity,
    } }]);
    window.__store.getState().setEdges([]);
  }, entries);
  await node().waitFor();
  await page.waitForTimeout(400);
  await resetViewport();
  await row(node(), 'comment-1').waitFor({ state: 'visible' });
  assert.match(await row(node(), 'comment-1').textContent(), /我先检查构建日志/);
  await row(node(), 'reason-1').waitFor({ state: 'visible' });
  assert.equal(await node().locator('[data-activity-kind="command"]').count(), 1);
  assert.equal(await node().locator('[data-activity-kind="tool"]').count(), 1);
  check('commentary, reasoning summary, and concurrent tools appear before answer text');
  assert.match(await outputText(node(), 'command-1'), /Checking types/);
  await screenshot('live-before-answer');

  const streamed = entries.map(e => e.id === 'command-1' ? { ...e, output: `${e.output}Types passed.\nBundling assets…\n` } : e);
  await patch({ agentActivity: streamed });
  await page.waitForFunction(() => document.querySelector('[data-activity-id="command-1"] [data-activity-output]')?.textContent.includes('Bundling assets'));
  assert.match(await outputText(node(), 'command-1'), /Checking types[\s\S]*Types passed[\s\S]*Bundling assets/);
  check('command output increments in order without losing earlier output');

  const withAnswer = [...streamed, { id: 'answer-1', kind: 'message', phase: 'partial_answer', status: 'running', text: '已定位问题，正在核对修复结果。', startedAt: now + 100 }];
  await patch({ agentActivity: withAnswer, response: '已定位问题，正在核对修复结果。', pendingApprovals: [{ id: 'approval-1', name: '执行命令', toolName: 'shell', query: 'npm run build', reason: '需要验证项目构建。' }] });
  await node().locator('[data-approval-card="approval-1"]').waitFor({ state: 'visible' });
  await row(node(), 'command-1').waitFor({ state: 'visible' });
  assert.match(await node().textContent(), /已定位问题/);
  check('activity, answer text, and an approval remain visible together');
  await patch({ pendingApprovals: [] });

  await page.evaluate(async () => {
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    window.__store.getState().setSelectedNodeId('agent-ui');
    useUiStore.getState().setPanelOpen(true, 'agent-ui');
  });
  const panel = page.locator('[data-focus-panel]');
  await row(panel, 'comment-1').waitFor({ state: 'visible' });
  await row(panel, 'command-1').waitFor({ state: 'visible' });
  assert.match(await panel.textContent(), /已定位问题/);
  assert.match(await outputText(panel, 'command-1'), /Checking types[\s\S]*Types passed[\s\S]*Bundling assets/);
  for (const id of ['reason-1', 'command-1', 'tool-1']) {
    const activity = row(node(), id);
    assert.equal(await activity.locator('.activity-status').count(), 0);
    assert.equal(await activity.locator('.activity-marker svg').count(), 1);
    assert.equal(await activity.locator('.activity-item-heading [data-disclosure-indicator]').count(), 1);
    assert.equal(await activity.locator('.activity-item-title .sr-only').evaluate(el =>
      el.offsetWidth <= 1 && el.offsetHeight <= 1), true);
    assert.ok(await row(panel, id).locator('.activity-status').isVisible());
  }
  check('canvas activity retains the original markers and disclosures without a trailing status column');
  await screenshot('live-focus-panel');
  check('focus panel shows the same activity alongside the answer');

  for (const surface of [node(), panel]) {
    await surface.locator('[data-activity-history]').click();
    assert.equal(await surface.locator('[data-activity-history]').getAttribute('aria-expanded'), 'false');
  }
  const liveText = '已定位问题，正在核对修复结果。增量确认边界用例。';
  await patch({ response: liveText, agentActivity: withAnswer.map(entry => entry.kind === 'message' ? { ...entry, text: liveText } : entry) });
  for (const surface of [node(), panel]) {
    await surface.locator('[data-live-agent-answer]').getByText(liveText, { exact: true }).waitFor();
    await openHistory(surface);
    assert.equal(await surface.locator('[data-live-agent-answer]').count(), 0);
  }
  check('answer deltas remain visible on both surfaces with activity collapsed');

  // The work panel intentionally closes when the entire viewport is too
  // narrow to coexist with the canvas. Exercise its supported minimum width.
  await page.evaluate(async () => {
    (await import('/src/lib/ui-store.ts')).useUiStore.getState().setPanelWidth(380);
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await row(panel, 'command-1').waitFor({ state: 'visible' });
  await screenshot('live-focus-panel-narrow-dark');
  const overflow = await panel.evaluate(el => {
    const activity = el.querySelector('[data-agent-activity]');
    return { width: el.getBoundingClientRect().width, scrollWidth: activity.scrollWidth, clientWidth: activity.clientWidth, viewport: innerWidth };
  });
  assert.ok(overflow.width <= overflow.viewport, JSON.stringify(overflow));
  assert.ok(overflow.scrollWidth <= overflow.clientWidth + 1, JSON.stringify(overflow));
  check('narrow dark focus panel contains the timeline without horizontal overflow');

  // Let a running card size to its contents, so the outer height limit cannot
  // conceal a follow button that adds an extra row below a full timeline.
  const progress = Array.from({ length: 28 }, (_, i) => ({
    ...entries[1], id: `progress-${i}`, text: `正在验证第 ${i + 1} 项。`,
  }));
  // Append to one stream across all surfaces. Replaying the earlier, shorter
  // answer would restore the preview height held by the history toggle until
  // the next delta. That would compare two different reading sizes.
  let transcript = liveText;
  for (const [surface, fitContentHeight, step] of [[node(), true, 1], [node(), undefined, 2], [panel, undefined, 3]]) {
    const streamAnswer = text => patch({ fitContentHeight, response: text,
      agentActivity: [...progress, { ...withAnswer.at(-1), text }] });
    const timeline = surface.locator('.activity-scroll');
    const follow = surface.locator('.activity-follow');
    const heights = () => timeline.evaluate(async el => {
      // Allow the split's ResizeObserver to publish the new natural height.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        activity: el.closest('[data-agent-activity]').offsetHeight,
        card: el.closest('.conversation-node')?.offsetHeight,
      };
    });
    const atBottom = () => timeline.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2);
    const start = `开始第 ${step} 轮验证。`;
    transcript += `\n\n${start}`;
    await streamAnswer(transcript);
    await row(surface, 'progress-27').waitFor();
    await timeline.getByText(start, { exact: true }).waitFor();
    const before = await heights();
    if (before.card !== undefined) {
      assert.equal(await timeline.evaluate(el => el.closest('.conversation-node').style.height), '',
        'Each canvas sample starts at its natural height without a held preview');
    }
    assert.ok(await atBottom());
    await timeline.hover();
    await page.mouse.wheel(0, -200);
    await follow.waitFor({ state: 'visible' });
    assert.deepEqual(await heights(), before, 'Pausing follow keeps the timeline and card height');
    assert.ok(await follow.evaluate(button => {
      const pane = button.closest('[data-conversation-split-answer]').getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return rect.top >= pane.top - 1 && rect.bottom <= pane.bottom + 1;
    }), 'The whole follow button fits in the visible answer pane');
    const paused = await timeline.evaluate(el => el.scrollTop);
    const next = `继续验证第 ${step} 轮的下一项。`;
    transcript += `\n\n${next}`;
    await streamAnswer(transcript);
    await timeline.getByText(next, { exact: true }).waitFor();
    assert.deepEqual(await heights(), before, 'Streaming while paused preserves the timeline and card height');
    assert.equal(await timeline.evaluate(el => el.scrollTop), paused, 'New activity preserves the reading position');
    await follow.click();
    await follow.waitFor({ state: 'hidden' });
    assert.deepEqual(await heights(), before, 'Resuming follow keeps the timeline and card height');
    assert.ok(await atBottom(), 'Follow returns to the latest activity');
    assert.ok(await timeline.evaluate(el => el.getBoundingClientRect().bottom <=
      el.closest('[data-conversation-split-answer]').getBoundingClientRect().bottom + 1), 'The end of the timeline is visible');
    const done = `第 ${step} 轮验证通过。`;
    transcript += `\n\n${done}`;
    await streamAnswer(transcript);
    await timeline.getByText(done, { exact: true }).waitFor();
    assert.deepEqual(await heights(), before, 'Streaming preserves the timeline and card height');
    assert.ok(await atBottom(), 'Following includes the next paragraph and its spacing');
  }
  check('pausing and resuming a live timeline preserves the card and panel layout');

  await page.setViewportSize({ width: 1450, height: 1050 });
  await page.evaluate(async () => {
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    (await import('/src/lib/ui-store.ts')).useUiStore.getState().setPanelWidth(620);
    (await import('/src/lib/ui-store.ts')).useUiStore.getState().setPanelOpen(false);
  });

  // Measure the visible pane, not just the scroll position inside the list.
  // A pinned last row can otherwise still be clipped by a shorter outer pane.
  const resizeLiveNode = height => page.evaluate(height => window.__store.setState(state => ({
    nodes: state.nodes.map(n => n.id === 'agent-ui' ? { ...n, height } : n),
  })), height);
  const liveList = node().locator('[data-conversation-split="node"] .activity-scroll');
  const liveSize = async height => {
    await resizeLiveNode(height);
    await page.waitForFunction(({ list, height }) => {
      const pane = list.closest('[data-conversation-split-answer]');
      const tail = list.getBoundingClientRect().bottom;
      return list.closest('.conversation-node').offsetHeight === height
        && Math.abs(tail - pane.getBoundingClientRect().bottom) <= 1
        && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 1;
    }, { list: await liveList.elementHandle(), height });
    return liveList.evaluate(list => list.clientHeight);
  };
  const tall = await liveSize(820);
  assert.ok(tall > 340, 'A running node uses space beyond the compact history limit');
  const short = await liveSize(540);
  assert.ok(short > 0 && short < 340, 'A shorter answer pane still shows the tail');
  assert.equal(await liveSize(820), tall, 'The timeline can grow back after shrinking');
  await liveSize(240);
  await resizeLiveNode(undefined);
  check('live canvas activity follows the available answer height and keeps the latest row visible');

  const completed = withAnswer.map(e => ({ ...e, status: 'completed', endedAt: now + 1000, ...(e.id === 'command-1' ? { exitCode: 0, durationMs: 2000, output: `${e.output}Build passed.\n` } : {}) }));
  await patch({ isLoading: false, agentActivity: null, agentActivities: [completed], response: '构建已通过，修复完成。', responses: ['构建已通过，修复完成。'], responseIndex: 0 });
  const history = node().locator('[data-activity-history]');
  await history.waitFor({ state: 'visible' });
  assert.equal(await node().locator('[data-answer-duration]').textContent(), '用时 3秒');
  assert.equal(await history.getAttribute('aria-expanded'), 'false');
  await openHistory(node());
  assert.match(await outputText(node(), 'command-1'), /Build passed/);
  await screenshot('completed-expanded');
  check('completed activity is collapsed by default and can reveal the retained output');

  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await resetViewport();
  await openHistory(node());
  assert.match(await outputText(node(), 'command-1'), /Build passed/);
  check('completed activity survives IndexedDB persistence and reload');

  const previous = [{ id: 'previous-comment', kind: 'commentary', status: 'completed', text: '上一版本独有的活动记录。', startedAt: now - 5000, endedAt: now - 4000 }];
  await patch({ response: '第二版回答', responses: ['第一版回答', '第二版回答'], responseIndex: 1, agentActivities: [previous, completed], responseDurationsMs: [1368000, 800] });
  await page.evaluate(() => window.__store.getState().navigateVersion('agent-ui', 'prev'));
  assert.equal(await node().locator('[data-answer-duration]').textContent(), '用时 22分钟 48秒');
  await openHistory(node());
  await row(node(), 'previous-comment').waitFor({ state: 'visible' });
  assert.equal(await row(node(), 'command-1').count(), 0);
  await page.evaluate(() => window.__store.getState().navigateVersion('agent-ui', 'next'));
  assert.equal(await node().locator('[data-answer-duration]').textContent(), '用时 不到1秒');
  await openHistory(node());
  await row(node(), 'command-1').waitFor({ state: 'visible' });
  assert.equal(await row(node(), 'previous-comment').count(), 0);
  check('changing answer versions changes the associated activity history');
  await page.evaluate(() => window.__store.getState().deleteVersion('agent-ui', 0));
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes[0].data.responseDurationsMs), [800]);
  await patch({ responseDurationsMs: undefined });

  const structured = [
    { id: 'plan-1', kind: 'plan', status: 'running', sourceType: 'turn/plan/updated', startedAt: now, details: { plan: [
      { step: '检查构建日志', status: 'completed' },
      { step: '修复类型定义', status: 'in_progress' },
      { step: '运行验证', status: 'pending' },
    ] } },
    { id: 'file-1', kind: 'file', status: 'running', sourceType: 'fileChange', startedAt: now + 100, details: { changes: [
      { path: 'src/example.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const count = "1";\n+const count = 1;\n' },
    ] } },
  ];
  await patch({ isLoading: true, generationFailed: false, response: '', agentActivity: structured });
  await openHistory(node());
  await row(node(), 'plan-1').locator('.activity-plan').waitFor({ state: 'visible' });
  const steps = await row(node(), 'plan-1').locator('.activity-plan li').allTextContents();
  assert.deepEqual(steps, ['检查构建日志已完成', '修复类型定义进行中', '运行验证待执行']);
  assert.equal(await row(node(), 'plan-1').locator('.activity-plan li').evaluateAll(items => items.every(item =>
    item.firstElementChild.getBoundingClientRect().width > 0 && item.lastElementChild.offsetWidth <= 1)), true);
  check('plan steps render their completed, running, and pending states');
  await row(node(), 'file-1').locator('.activity-files summary').press('Enter');
  assert.match(await row(node(), 'file-1').locator('.activity-diff-remove').textContent(), /const count = "1"/);
  assert.match(await row(node(), 'file-1').locator('.activity-diff-add').textContent(), /const count = 1/);
  check('file changes reveal a readable diff with separate added and removed lines');
  await page.evaluate(async () => {
    window.__store.getState().setSelectedNodeId('agent-ui');
    (await import('/src/lib/ui-store.ts')).useUiStore.getState().setPanelOpen(true, 'agent-ui');
  });
  await row(panel, 'file-1').locator('.activity-files summary').press('Enter');
  assert.match(await row(panel, 'file-1').locator('.activity-diff-add').textContent(), /const count = 1/);
  await screenshot('structured-plan-file');
  await page.evaluate(async () => (await import('/src/lib/ui-store.ts')).useUiStore.getState().setPanelOpen(false));

  await patch({ isLoading: false, generationFailed: true, agentActivity: [
    { id: 'completed-turn', kind: 'status', sourceType: 'turn', status: 'completed', startedAt: now, endedAt: now + 500 },
    { id: 'run-error', kind: 'status', status: 'failed', text: 'Run failed after turn completion.', startedAt: now + 600, endedAt: now + 600 },
  ] });
  await openHistory(node());
  await row(node(), 'completed-turn').waitFor({ state: 'visible' });
  assert.match(await node().locator('[data-activity-history]').textContent(), /执行失败/);
  check('a failed run remains labeled failed even when its turn item says completed');

  const failed = [{ id: 'failed-command', kind: 'command', status: 'failed', title: '执行命令', command: 'npm run build', output: 'Type check failed.\n', exitCode: 1, startedAt: now, endedAt: now + 200 }];
  await patch({ generationFailed: true, response: '', responses: [], responseIndex: 0, agentActivity: failed, agentActivities: [] });
  await openHistory(node());
  await row(node(), 'failed-command').waitFor({ state: 'visible' });
  assert.match(await row(node(), 'failed-command').locator('.activity-item-title').innerText(), /执行失败/);
  assert.match(await outputText(node(), 'failed-command'), /Type check failed/);
  await screenshot('failed-activity');
  check('failed runs retain command output even without a final answer');

  await patch({ generationFailed: false, isLoading: true, agentActivity: [{ ...failed[0], id: 'interrupted-command', status: 'running', output: 'Partial output before interruption.\n', endedAt: null, exitCode: null }] });
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await resetViewport();
  const restored = await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'agent-ui').data);
  assert.equal(restored.isLoading, false);
  assert.equal(restored.agentActivities[restored.responseIndex][0].status, 'interrupted');
  await openHistory(node());
  assert.match(await outputText(node(), 'interrupted-command'), /Partial output before interruption/);
  await screenshot('interrupted-activity');
  check('refresh during a run settles running activity as interrupted and retains partial output');

  const oldAnswer = '上一版的完整答案保持不变。';
  const oldActivity = [{ id: 'old-answer-activity', kind: 'commentary', status: 'completed', text: '上一版活动记录。', startedAt: now - 5000, endedAt: now - 4000 }];
  const rerunActivity = [
    { id: 'rerun-comment', kind: 'commentary', status: 'completed', text: '正在重新检查，尚未生成新回答。', startedAt: now, endedAt: now + 100 },
    { id: 'rerun-command', kind: 'command', status: 'running', command: 'npm run build', output: 'Rerun partial output.\n', startedAt: now + 200 },
  ];
  await patch({ response: oldAnswer, responses: [oldAnswer], responseIndex: 0, agentActivities: [oldActivity], agentActivity: rerunActivity, restreaming: true, isLoading: true, generationFailed: false });
  await row(node(), 'rerun-comment').waitFor({ state: 'visible' });
  assert.doesNotMatch(await node().textContent(), /上一版的完整答案保持不变/);
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await resetViewport();
  const rerunRestored = await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'agent-ui').data);
  assert.equal(rerunRestored.responseIndex, 1);
  assert.equal(rerunRestored.responses.length, 2);
  assert.equal(rerunRestored.responses[0], oldAnswer);
  assert.notEqual(rerunRestored.response, oldAnswer);
  assert.deepEqual(rerunRestored.agentActivities[0], oldActivity);
  assert.equal(rerunRestored.agentActivities[1][1].status, 'interrupted');
  await openHistory(node());
  assert.match(await outputText(node(), 'rerun-command'), /Rerun partial output/);
  await page.evaluate(() => window.__store.getState().navigateVersion('agent-ui', 'prev'));
  await openHistory(node());
  await row(node(), 'old-answer-activity').waitFor({ state: 'visible' });
  assert.equal(await row(node(), 'rerun-command').count(), 0);
  assert.match(await node().textContent(), /上一版的完整答案保持不变/);
  await page.evaluate(() => window.__store.getState().navigateVersion('agent-ui', 'next'));
  await openHistory(node());
  await row(node(), 'rerun-command').waitFor({ state: 'visible' });
  assert.equal(await row(node(), 'old-answer-activity').count(), 0);
  await screenshot('rerun-interrupted-version');
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated());
  const versionCount = await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'agent-ui').data.responses.length);
  assert.equal(versionCount, 2);
  check('refresh before rerun answer text archives a separate interrupted version without mixing or duplicating old history');
  const imported = [
    { id: 'import-comment', kind: 'commentary', status: 'completed', text: '**正在检查** [parser.ts](src/parser.ts:42)\n\n- 保留原有接口\n- 修复边界条件', startedAt: now, endedAt: now + 100 },
    { id: 'import-user', kind: 'user', sourceType: 'userMessage', status: 'completed', text: '请保持 **兼容性**。', startedAt: now + 200 },
    { id: 'recovered-command', kind: 'command', status: 'failed', command: 'npm test', output: 'First attempt failed', exitCode: 1, startedAt: now + 300 },
    { id: 'import-final', kind: 'message', phase: 'final_answer', status: 'completed', text: '修复完成。', startedAt: now + 600, endedAt: now + 900 },
  ];
  await patch({ isLoading: false, generationFailed: false, agentActivity: undefined, agentActivities: [imported], response: '修复完成。', responses: ['修复完成。'], responseIndex: 0, importSource: { runner: 'codex', sessionId: 'fixture', itemIds: ['turn'], cwd: 'D:/work' } });
  await openHistory(node());
  assert.equal(await row(node(), 'import-comment').locator('strong').textContent(), '正在检查');
  assert.equal(await row(node(), 'import-comment').locator('li').count(), 2);
  assert.match(await row(node(), 'import-comment').locator('a').getAttribute('data-local-path'), /parser\.ts/);
  assert.equal(await row(node(), 'import-user').locator('.activity-user-message strong').textContent(), '兼容性');
  assert.doesNotMatch(await node().locator('[data-activity-history]').textContent(), /执行失败/);
  await screenshot('imported-commentary-and-steering');
  check('imported commentary renders original Markdown and file links; steering appears in order and recovered command failure does not mislabel the turn');
  await node().locator('[data-activity-history]').click();
  await node().locator('[data-activity-user-summary]').waitFor();
  assert.equal(await row(node(), 'import-user').count(), 1);
  assert.equal(await row(node(), 'import-comment').count(), 0);
  assert.equal(await row(node(), 'import-user').locator('.activity-user-message strong').textContent(), '兼容性');
  await screenshot('completed-steering-collapsed');
  await openHistory(node());
  assert.equal(await node().locator('[data-activity-user-summary]').count(), 0);
  assert.equal(await row(node(), 'import-user').count(), 1);
  check('folding completed work keeps supplementary user input visible without duplicating it on expansion');

  const secondInstruction = { ...imported[1], id: 'import-user-2', text: '再验证窄栏。' };
  await patch({ agentActivities: [[imported[0], imported[1], secondInstruction, ...imported.slice(2)]],
    interruptedResponses: [false], responseDurationsMs: [93000] });
  await resetViewport();
  await page.evaluate(async () => {
    const ui = (await import('/src/lib/ui-store.ts')).useUiStore.getState();
    ui.setPanelWidth(380);
    ui.setPanelOpen(true, 'agent-ui');
  });
  for (const surface of [node(), panel]) {
    const button = surface.locator('[data-activity-history]');
    await row(surface, secondInstruction.id).waitFor();
    for (const expanded of [false, true]) {
      if (await button.getAttribute('aria-expanded') !== String(expanded)) await button.click();
      const layout = await surface.evaluate(root => {
        const question = root.querySelector('[data-conversation-user-message]');
        const [first, last] = root.querySelectorAll('.activity-user-message');
        const style = el => {
          const { padding, borderRadius, maxWidth, fontSize, lineHeight, backgroundColor } = getComputedStyle(el);
          return { padding, borderRadius, maxWidth, fontSize, lineHeight, backgroundColor };
        };
        const rect = el => el.getBoundingClientRect();
        const scroll = last.closest('.activity-scroll, [data-conversation-split-answer]');
        const scale = rect(scroll).width / scroll.offsetWidth;
        const gap = (a, b) => Math.round((rect(b).top - rect(a).bottom) / scale);
        const before = first.closest('li').previousElementSibling?.lastElementChild ?? root.querySelector('[data-activity-history]');
        const after = last.closest('li').nextElementSibling?.lastElementChild ?? root.querySelector('[data-highlight-turn="response"]');
        const clearance = scroll.clientWidth - (rect(last).right - rect(scroll).left) / scale;
        const token = name => parseFloat(getComputedStyle(first).getPropertyValue(name));
        const outside = token('--spacing-surface-inset'), inside = token('--spacing-related');
        return { question: style(question), instruction: style(first), clearance, inside,
          gaps: [gap(before, first), gap(first, last), gap(last, after)], expected: [outside, inside, outside] };
      });
      assert.deepEqual(layout.instruction, layout.question);
      assert.deepEqual(layout.gaps, layout.expected);
      assert.ok(layout.clearance >= layout.inside - 1, 'The scrollbar stays clear of the instruction');
    }
  }
  check('stacked instructions match the question and keep their spacing in both history states on the canvas and narrow panel');
  await page.evaluate(async () => {
    const ui = (await import('/src/lib/ui-store.ts')).useUiStore.getState();
    ui.setPanelOpen(false);
    ui.setPanelWidth(620);
  });
  const longCommand = 'inspect ' + 'a'.repeat(99000);
  await patch({ agentActivities: [[{ ...failed[0], id: 'long-command', status: 'completed', command: longCommand }]] });
  await openHistory(node());
  const longRow = row(node(), 'long-command');
  assert.ok((await longRow.locator('.activity-command-preview').textContent()).length < 1000);
  await longRow.locator('button[aria-expanded]').click();
  assert.equal(await longRow.locator('.activity-command-text').textContent(), longCommand);
  check('folded commands lay out only a preview and expand to the full original command');
  await patch({ response: '有计时的普通回答。', responses: ['有计时的普通回答。'], responseIndex: 0, agentActivity: null,
    agentActivities: [], reasonings: [], responseDurationsMs: [1368000], generationFailed: false });
  await page.evaluate(async () => (await import('/src/lib/ui-store.ts')).useUiStore.getState().setPanelOpen(true, 'agent-ui'));
  for (const surface of [node(), panel]) {
    const time = surface.locator('[data-answer-duration]');
    await time.waitFor();
    assert.equal(await time.textContent(), '用时 22分钟 48秒');
    assert.equal(await time.evaluate(el => {
      const pane = el.closest('[data-conversation-split-answer]');
      const answer = pane?.querySelector('[data-highlight-turn="response"]');
      return !el.closest('button') && pane?.previousElementSibling?.hasAttribute('data-conversation-divider')
        && !!(answer && (el.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING));
    }), true);
  }
  await patch({ reasonings: ['这条回答有已保存的思考摘要。'] });
  await panel.getByRole('button', { name: '用时 22分钟 48秒' }).press('Enter');
  assert.equal(await panel.locator('[data-reasoning-body]').textContent(), '这条回答有已保存的思考摘要。');
  await patch({ responseDurationsMs: undefined, reasonings: [] });
  assert.equal(await panel.locator('[data-answer-duration]').count(), 0);
  check('duration follows the divider on both surfaces, expands recorded details, and skips unknown clocks');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ appUrl, checks, errors }, null, 2));
  console.log(`ACTIVITY UI PASS (${checks.length} checks)`);
} catch (error) {
  await screenshot('failure').catch(() => {});
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ appUrl, checks, errors, failure: String(error) }, null, 2));
  throw error;
} finally {
  await browser.close();
}
