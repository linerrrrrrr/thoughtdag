// Verify source inspection against the real canvas in isolated storage.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

const outputDir = 'local-tests/context-sources';
const captureOnly = process.env.CONTEXT_SOURCES_CAPTURE_ONLY === '1';
await mkdir(outputDir, { recursive: true });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 1050 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await newIsolatedCanvasPage(context);
page.setDefaultTimeout(12000);
const checks = [], errors = [], blockedWrites = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  blockedWrites.push(route.request().url());
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const check = name => { checks.push(name); console.log(`PASS ${name}`); };
const trigger = () => page.locator('[data-context-sources-trigger="target"]');
const selectTarget = () => page.evaluate(() => window.__store.getState().setSelectedNodeId('target'));
const popover = () => page.locator('[data-context-sources-popover="target"]');
const row = id => popover().locator(`[data-context-source-edge="${id}"]`);
const snapshot = () => page.evaluate(() => {
  const state = window.__store.getState();
  return {
    nodes: state.nodes.map(({ id, position, data }) => ({ id, position, question: data.question, response: data.response })),
    edges: state.edges.map(({ id, source, target, data }) => ({ id, source, target, data })),
    selected: state.selectedNodeIds, selectedNodeId: state.selectedNodeId,
    historyIndex: state.historyIndex, historyLength: state.history.length,
  };
});
const seed = async ({ direction = 'vertical', reference = false, shared = false, lighting = 'dark', lang = 'zh', zoom = 0.85 } = {}) => {
  await page.evaluate(({ direction, reference, shared, zoom }) => {
    window.__contextInspection?.getState().close();
    window.__canvasEditing.getState().reset();
    const make = (id, x, y, name) => ({ id, type: 'thought', position: { x, y }, width: 420, height: 260,
      measured: { width: 420, height: 260 }, dragHandle: '.drag-handle', data: {
        displayName: name, question: name, response: id === 'target' ? '综合两路上下文，给出本轮讨论总结。' : '这一路内容将沿单向箭头进入下游问题。',
        responses: ['这一路内容将沿单向箭头进入下游问题。'], responseIndex: 0, summaries: [],
        generatedBy: ['test/context'],
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 100,
        highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
        roleMode: 'inherit', detailLevel: 'full', layoutDirection: direction,
      } });
    const nodes = direction === 'horizontal'
      ? [make('source-a', 40, 130, '上游 A：今晚吃什么'), make('source-b', 40, 560, '上游 B：整理研究讨论'), make('target', 770, 290, '同一问题：总结我们聊了什么')]
      : [make('source-a', 80, 100, '上游 A：今晚吃什么'), make('source-b', 790, 100, '上游 B：整理研究讨论'), make('target', 80, 480, '同一问题：总结我们聊了什么')];
    if (shared) {
      nodes[1].position = { x: 560, y: -80 };
      nodes[1].width = 280; nodes[1].height = 440; nodes[1].measured = { width: 280, height: 440 };
      // Span both parents so the shortest unobstructed routes share the top
      // port. A target under A alone can legitimately receive B on its right.
      nodes[2].position = { x: 40, y: 450 };
      nodes[2].width = nodes[2].measured.width = 880;
    }
    if (reference) nodes.push(make('reference', 790, 640, '参考材料：只带这一轮问答'));
    const edges = nodes.filter(node => node.id !== 'target').map((node, i) => ({
      id: `edge-${node.id}`, source: node.id, target: 'target', type: 'smoothstep',
      data: node.id === 'reference' ? { isCrossLink: true } : { contextOrder: i },
      style: { stroke: i === 1 ? '#E08A3C' : '#6B5CE7', strokeWidth: 2, ...(node.id === 'reference' ? { strokeDasharray: '8 4' } : {}) },
      markerEnd: { type: 'arrowclosed', color: i === 1 ? '#E08A3C' : '#6B5CE7', width: 18, height: 18 },
    }));
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [], staleIds: [], staleFps: {}, staleVerdicts: {},
      history: [{ nodes, edges }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); window.__rf.setViewport({ x: 30, y: shared ? 140 : 40, zoom }, { duration: 0 });
  }, { direction, reference, shared, zoom });
  // Use the visible settings entry so Vite HMR cannot leave a second imported store.
  await openSettingsSection(page, 'general');
  await page.locator('[data-menu-language]').getByRole('button', { name: lang === 'en' ? 'English' : '中文', exact: true }).click();
  await openSettingsSection(page, 'visual');
  await page.locator('[data-appearance-lighting] button').nth(lighting === 'light' ? 0 : 1).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(650);
  await page.evaluate(({ zoom, shared }) => window.__rf.setViewport({ x: 30, y: shared ? 140 : 40, zoom }, { duration: 0 }), { zoom, shared });
  await page.waitForTimeout(180);
  assert.equal(await trigger().count(), 0, 'unselected nodes have no source label');
  await selectTarget();
  await trigger().waitFor();
};
const paths = () => page.evaluate(() => [...document.querySelectorAll('.react-flow__edge')].map(edge => ({
  id: edge.dataset.id, path: edge.querySelector('.react-flow__edge-path')?.getAttribute('d'),
})));
const assertDecorations = async () => {
  const geometry = await page.evaluate(() => [...document.querySelectorAll('.react-flow__edge')].map(edge => {
    const id = edge.dataset.id;
    const path = edge.querySelector('.react-flow__edge-path');
    const matrix = path.getScreenCTM(), length = path.getTotalLength();
    const points = Array.from({ length: 501 }, (_, i) => {
      const point = path.getPointAtLength(length * i / 500);
      return new DOMPoint(point.x, point.y).matrixTransform(matrix);
    });
    const boundsCenter = element => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const arrows = [...edge.querySelectorAll('[data-edge-direction]')];
    const badge = document.querySelector(`[data-context-edge-id="${id}"][data-merge-order]`);
    const center = badge ? boundsCenter(badge) : null;
    return { id, arrowCount: arrows.length,
      arrowDistanceFromPort: arrows.length ? distance(boundsCenter(arrows[0]), points.at(-1)) : null,
      badge: center, badgeDistanceFromLine: center ? Math.min(...points.map(point => distance(point, center))) : null };
  }));
  for (const edge of geometry) {
    assert.equal(edge.arrowCount, 1, `${edge.id} must have one forward arrow`);
    assert.ok(edge.arrowDistanceFromPort > 6, `${edge.id} arrow must be distinguishable from the port`);
    if (edge.badge) assert.ok(edge.badgeDistanceFromLine < 30, `${edge.id} number must stay attached to its own route`);
  }
  const numbered = geometry.filter(edge => edge.badge);
  if (numbered.length === 2) assert.ok(Math.hypot(numbered[0].badge.x - numbered[1].badge.x,
    numbered[0].badge.y - numbered[1].badge.y) > 25, 'order numbers must not stack at the shared port');
};
const assertFits = async () => {
  const bounds = await popover().boundingBox();
  const viewport = page.viewportSize();
  assert.ok(bounds && bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= viewport.width + 1
    && bounds.y + bounds.height <= viewport.height + 1, `popover must fit viewport: ${JSON.stringify(bounds)}`);
};
const capture = async name => {
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${outputDir}/${name}.png` });
};

const targetCard = page.locator('.react-flow__node[data-id="target"] > [data-node-detail-level]');
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const readingLayout = () => targetCard.evaluate(card => {
  const frame = card.getBoundingClientRect();
  const rect = box => [box.x - frame.x, box.y - frame.y, box.width, box.height].map(n => Math.round(n * 100) / 100);
  const pane = selector => {
    const el = card.querySelector(selector);
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('p') ?? el.querySelector('.conversation-split-content'));
    return { box: rect(el.getBoundingClientRect()), top: el.scrollTop, height: el.scrollHeight,
      lines: [...range.getClientRects()].map(rect) };
  };
  return { card: rect(frame), body: rect(card.querySelector('[data-thought-body]').getBoundingClientRect()),
    question: pane('[data-conversation-split-question]'), answer: pane('[data-conversation-split-answer]') };
});
async function checkReadingLayout() {
  await seed({ lighting: 'light', zoom: 1 });
  await page.evaluate(async () => {
    const { upstreamFingerprint } = await import('/src/store/context-builder.ts');
    const state = window.__store.getState();
    const target = state.nodes.find(n => n.id === 'target');
    const question = '我收藏了很多文章。每次点下收藏，都觉得自己已经学到了一点东西。但等我下次打开收藏夹，往往又想不起当初为什么要读。'
      + '这种「收藏了就等于读了」的错觉，有正式的名字吗？怎样把收藏的内容变成下一次阅读的起点？'
      + '如果每天只有十分钟，能不能给一个不需要额外工具的办法？';
    const response = [
      '你可以先试着把收藏夹里的一篇文章读完，再决定要不要整理剩下的内容。',
      '第一次打开时，留意那个让你想按收藏键的瞬间。是哪句话让你觉得以后还会用到它？',
      '如果只是标题有意思，先读第一段。读完依然好奇，再记下一个具体的问题。',
      '例如，看到一篇介绍阅读习惯的文章，可以问自己，为什么早上看过的内容晚上就想不起来了？',
      '把这个问题留在文章旁边。下次打开收藏夹，你就知道当时想找什么了。',
      '每天只有十分钟，可以把时间分成三段。',
      '**第一分钟**，从最近的收藏里挑一篇，先回忆自己想从中知道什么。',
      '**接下来的七分钟**，带着这个问题去读。遇到能回答它的段落就停一下，用自己的话说一遍。',
      '**最后两分钟**，关掉文章，写下你记住的一句话和一个还没弄懂的地方。',
      '第二天先看昨天留下的问题，再决定是接着读，还是换一篇。',
      '一周后回看这些记录，选一条能用在眼前工作里的想法，找个小场景试试。',
    ].join('\n\n');
    const nodes = state.nodes.map(n => n === target ? { ...n, selected: false, position: { x: 440, y: 320 },
      width: 451, height: 510, measured: { width: 451, height: 510 },
      data: { ...n.data, question, response, responses: [response] } }
      : { ...n, position: n.id === 'source-a' ? { x: 440, y: -45 } : { x: 1100, y: 450 } });
    // Begin with one input. The second wire on the right is initially visual only.
    const edges = state.edges.map(e => e.id === 'edge-source-b'
      ? { ...e, data: { isAssociation: true } } : e);
    nodes.find(n => n.id === 'target').data.lastContextHash = upstreamFingerprint('target', nodes, edges);
    window.__reruns = [];
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges }], historyIndex: 0,
      rerunNode: async id => window.__reruns.push(id) });
  });
  await trigger().waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('[data-conversation-node-id="target"]')?.clientHeight > 250);
  await targetCard.evaluate(card => {
    card.querySelector('[data-conversation-split-question]').scrollTop = 56;
    card.querySelector('[data-conversation-split-answer]').scrollTop = 413;
  });
  await settle();
  const original = await readingLayout();
  assert.ok(original.question.top > 0 && original.answer.top > 0 && original.answer.lines.length > 1);
  const regenerate = targetCard.getByRole('button', { name: '重新生成', exact: true });
  const actionState = () => targetCard.locator('[data-node-response-footer] > button').evaluateAll(buttons =>
    buttons.map(button => ({ label: button.getAttribute('aria-label'), color: getComputedStyle(button).color,
      box: [button.offsetLeft, button.offsetTop, button.offsetWidth, button.offsetHeight] })));
  const originalActions = await actionState();
  assert.equal(originalActions[0].label, '重新生成');
  const unchanged = async action => {
    await settle();
    assert.deepEqual(await readingLayout(), original, action);
  };
  const point = await page.locator('[data-graph-edge="edge-source-b"] .react-flow__edge-path').evaluate(path => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return { x, y };
  });
  await page.mouse.click(point.x, point.y);
  await page.locator('[data-edge-inspector]').waitFor();
  const choices = await page.locator('[data-edge-inspector] [data-edge-relation]').evaluateAll(items =>
    items.filter(item => !item.disabled).map(item => item.dataset.edgeRelation));
  for (const purpose of ['continue', 'association', 'reference']) assert.ok(choices.includes(purpose));
  for (const relation of [...choices.filter(value => value !== 'association'), 'association', 'reference']) {
    await page.locator(`[data-edge-inspector] [data-edge-relation="${relation}"]`).check();
    await page.locator(`[data-graph-edge="edge-source-b"][data-edge-purpose="${relation}"]`).waitFor({ state: 'attached' });
    await unchanged(relation);
    assert.equal(await trigger().count(), 0, 'selecting only a wire must not expose source labels');
  }
  const contextHint = targetCard.locator('[data-node-response-footer] button[data-tooltip*="之前的上下文"]');
  const status = regenerate.locator('[data-context-changed]');
  const oldIndicators = targetCard.locator('[data-stale-dot], [data-stale-badge]');
  await contextHint.waitFor();
  await status.waitFor();
  assert.equal(await status.innerText(), '上游已变');
  assert.equal(await oldIndicators.count(), 0);
  await unchanged('delayed staleness');
  await page.keyboard.press('Escape');
  await targetCard.locator('.thought-node-header').click();
  await trigger().waitFor();
  assert.equal(await oldIndicators.count(), 0);
  const reference = targetCard.locator('.node-border-labels > .node-reference-label');
  assert.equal(await reference.count(), 1, 'the reference and source count share one outline');
  const number = reference.locator('[data-node-number="target"]');
  const expectedCode = await page.evaluate(() => '#' + window.__store.getState().nodes.find(n => n.id === 'target').data.nodeNumber);
  assert.equal(await number.innerText(), expectedCode);
  await unchanged('selected with the source label');
  const bounds = await targetCard.boundingBox();
  const box = await trigger().boundingBox();
  const outlineCenter = await targetCard.evaluate(card => {
    const rect = card.getBoundingClientRect();
    const style = getComputedStyle(card);
    const scale = rect.width / card.offsetWidth;
    return rect.top - (parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth) / 2) * scale;
  });
  const paintedLabel = await targetCard.locator('.node-border-labels').boundingBox();
  assert.ok(Math.abs(paintedLabel.y + paintedLabel.height * 0.618 - outlineCenter) < 1,
    'the node outline crosses the painted label at 61.8% of its height');
  const tag = await reference.boundingBox();
  const ring = (paintedLabel.height - tag.height) / 2;
  const fold = await targetCard.locator('[data-node-header-fold]').boundingBox();
  const headerText = await targetCard.locator('.node-header-author > :first-child').boundingBox();
  const divider = (fold.x + fold.width + headerText.x) / 2;
  const leftEdge = bounds.x - (bounds.y - outlineCenter);
  const portCenter = bounds.x + bounds.width / 2;
  const proportionalLeft = leftEdge + (portCenter - leftEdge - tag.width - 2 * ring) * 0.382;
  assert.ok(Math.abs(tag.x - ring - Math.min(proportionalLeft, divider)) < 1,
    'the combined label aligns at 38.2% unless its left stroke would pass the header divider');
  const codeBox = await number.boundingBox();
  assert.ok(codeBox.x >= bounds.x && codeBox.x + codeBox.width <= box.x + 1);
  assert.ok(box.x + box.width < bounds.x + bounds.width / 2, 'both actions stay left of the central port');
  await page.mouse.move(60, 920);
  await settle();
  const changedActions = await actionState();
  assert.notEqual(changedActions[0].color, originalActions[0].color);
  const icon = regenerate.locator('svg');
  const labelBox = await status.boundingBox(), iconBox = await icon.boundingBox(), regenerateBox = await regenerate.boundingBox();
  const gap = iconBox.x - labelBox.x - labelBox.width;
  assert.ok(gap > 0 && gap < 6, 'the text is immediately left of the icon');
  for (const part of [labelBox, iconBox]) {
    assert.ok(part.x > regenerateBox.x && part.x + part.width < regenerateBox.x + regenerateBox.width);
    assert.ok(Math.abs(part.y + part.height / 2 - regenerateBox.y - regenerateBox.height / 2) < 1);
  }
  const shift = changedActions[0].box[2] - originalActions[0].box[2];
  changedActions.forEach(({ box, label, color }, i) => {
    const original = originalActions[i];
    const expected = [...original.box];
    expected[i === 0 ? 2 : 0] += shift;
    assert.deepEqual(box, expected);
    assert.equal(label, original.label);
    if (i) assert.equal(color, original.color);
  });
  const clip = { x: bounds.x - 40, y: bounds.y - 62, width: bounds.width + 130, height: bounds.height + 100 };
  await page.screenshot({ path: `${outputDir}/selected-sources.png`, clip });
  await trigger().click();
  await popover().waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.click(1000, 930);
  await trigger().waitFor({ state: 'detached' });
  assert.equal(await targetCard.locator('.node-border-labels').count(), 0);
  assert.ok(await status.isVisible());
  await unchanged('inspect and deselect');
  await page.screenshot({ path: `${outputDir}/unselected-sources.png`, clip });
  await status.hover();
  const tip = page.getByRole('tooltip').filter({ hasText: '之前的上下文' });
  await tip.waitFor();
  assert.match(await tip.textContent(), /重新生成/);
  const background = () => regenerate.evaluate(button => getComputedStyle(button).backgroundColor);
  const hoverFill = await background();
  assert.notEqual(hoverFill, 'rgba(0, 0, 0, 0)');
  await icon.hover();
  assert.equal(await background(), hoverFill, 'the label and icon share one hover background');
  await unchanged('hover the existing regenerate action');
  await page.screenshot({ path: `${outputDir}/regenerate-action.png`, clip: {
    x: regenerateBox.x - 32, y: regenerateBox.y - 14, width: regenerateBox.width + 128, height: regenerateBox.height + 18,
  } });
  await page.screenshot({ path: `${outputDir}/regenerate-hint.png`, clip: { ...clip, x: clip.x - 100, width: clip.width + 100, height: clip.height + 60 } });
  await page.mouse.move(60, 920);
  await tip.waitFor({ state: 'detached' });
  await targetCard.getByRole('button', { name: '复制回答', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await tip.waitFor();
  assert.equal(await regenerate.getAttribute('aria-describedby'), await tip.getAttribute('id'));
  assert.equal(await background(), hoverFill, 'keyboard focus highlights the entire button');
  await unchanged('keyboard focus on the existing regenerate action');
  await page.keyboard.press('Tab');
  await tip.waitFor({ state: 'detached' });
  await selectTarget();
  const change = (edge, relation) => page.evaluate(([id, relation]) =>
    window.__store.getState().updateSelectedEdges([id], { relation }), [edge, relation]);
  await change('edge-source-b', 'association');
  await trigger().waitFor({ state: 'detached' });
  await contextHint.waitFor({ state: 'detached' });
  await status.waitFor({ state: 'detached' });
  await unchanged('original context restored');
  assert.deepEqual(await actionState(), originalActions, 'restoring the inputs clears the regenerate hint and color');
  await page.screenshot({ path: `${outputDir}/original-inputs.png`, clip });
  await change('edge-source-a', 'association');
  await page.locator('.react-flow__node[data-id="target"] .root-node').waitFor();
  await contextHint.waitFor();
  assert.equal(await oldIndicators.count(), 0);
  await unchanged('the last incoming wire becomes an association');
  assert.deepEqual(await page.evaluate(() => window.__reruns), [], 'selection and connection edits never submit');
  await status.click();
  assert.deepEqual(await page.evaluate(() => window.__reruns), ['target']);
  await page.evaluate(() => window.__store.setState({ rerunNode: window.__store.getInitialState().rerunNode }));
  await change('edge-source-a', 'continue');
  await contextHint.waitFor({ state: 'detached' });
  await unchanged('the conversation start becomes a regular turn');
  check(`switching ${choices.join('/')}, staleness, inspection and selection preserve the ${original.card[3]}px card, both panes, line boxes and scroll positions ${original.question.top}/${original.answer.top}`);

  await page.mouse.move(60, 920);
  // Compact cards free space for the label by hiding the timestamp. Keep a
  // second case with the timestamp and a two-digit version count to force pressure.
  const versions = targetCard.getByRole('group', { name: '回答版本' });
  const timestamp = targetCard.locator('[data-generated-at]');
  for (const [width, count, compact] of [[420, 2, true], [434, 12, false]]) {
    await page.evaluate(({ width, count }) => {
      window.__store.setState(s => ({ nodes: s.nodes.map(n => n.id === 'target' ? { ...n, width,
        data: { ...n.data, responses: [n.data.response, ...Array(count - 1).fill('备用版本')],
          generatedAts: ['2026-12-24T10:00:00Z'] } } : n) }));
    }, { width, count });
    await versions.waitFor();
    await settle();
    assert.equal(await timestamp.isVisible(), !compact);
    const withVersions = await readingLayout();
    const versionsBox = await versions.boundingBox();
    await change('edge-source-a', 'association');
    await contextHint.waitFor();
    await settle();
    assert.equal(await status.isVisible(), compact, 'only spare space reveals the context label at ' + width);
    assert.deepEqual(await readingLayout(), withVersions);
    assert.equal((await versions.boundingBox()).y, versionsBox.y);
    await change('edge-source-a', 'continue');
    await contextHint.waitFor({ state: 'detached' });
  }
  check('version controls and timestamp keep their rows when the context changes');
}

async function checkSourceWheelZoom() {
  await seed({ lighting: 'light', zoom: 1 });
  await waitForInitialCamera(page);
  // Center this ordinary two-input card so both actions remain on screen at 156%.
  await page.evaluate(() => window.__rf.setViewport({ x: 510, y: -80, zoom: 1 }, { duration: 0 }));
  await settle();
  const measure = await targetCard.evaluateHandle(card => () => {
    const box = card.getBoundingClientRect();
    const label = card.querySelector('.node-reference-label').getBoundingClientRect();
    const code = card.querySelector('[data-node-number]');
    const sources = card.querySelector('[data-context-sources-trigger]');
    const number = code.getBoundingClientRect(), trigger = sources.getBoundingClientRect();
    const port = card.querySelector('[data-connection-role="target"][data-connection-side="top"]:not([data-fixed-input])');
    const hitWidth = parseFloat(getComputedStyle(port, '::after').width) * box.width / card.offsetWidth;
    const top = port.getBoundingClientRect();
    const hitLeft = top.left + (top.width - hitWidth) / 2;
    return { zoom: window.__rf.getZoom(), pending: !!card.closest('[data-reading-zoom-pending]'),
      detail: card.dataset.nodeDetailLevel, code: code.innerText, sources: sources.innerText,
      width: label.width, height: label.height, numberWidth: number.width, triggerWidth: trigger.width,
      inside: number.left >= box.left && number.right <= trigger.left + 0.5 && trigger.right <= label.right,
      clearance: hitLeft - label.right };
  });
  // Read the first changed frame in the page. A second trip through the
  // driver can outlast the pending zoom interval on a busy machine.
  const sample = async (previous = 0) => {
    const frame = await page.waitForFunction(([read, zoom]) => window.__rf.getZoom() > zoom && read(), [measure, previous]);
    try { return await frame.jsonValue(); } finally { await frame.dispose(); }
  };
  const first = await sample();
  const frames = [];
  await page.mouse.move(420, 400);
  await page.keyboard.down('Control');
  try {
    for (let step = 0; step < 4; step++) {
      const [frame] = await Promise.all([sample(frames.at(-1)?.zoom ?? first.zoom), page.mouse.wheel(0, -80)]);
      frames.push(frame);
    }
  } finally { await page.keyboard.up('Control'); }
  const moving = frames.at(-1);
  assert.ok(moving.zoom > 1.4 && moving.zoom < 1.75 && moving.pending,
    'sample the last Ctrl+wheel step before the full card reflows');
  await page.waitForFunction(() => !document.querySelector('.react-flow[data-reading-zoom-pending]'));
  await settle();
  const stopped = await sample();
  await measure.dispose();
  assert.equal(stopped.zoom, moving.zoom);
  assert.match(first.code, /^#\d+$/);
  for (const frame of [first, ...frames, stopped]) {
    assert.equal(frame.detail, 'full');
    assert.equal(frame.code, first.code);
    assert.match(frame.sources, /2/);
    assert.ok(frame.numberWidth > 0 && frame.triggerWidth > 0 && frame.inside && frame.clearance > 0,
      'both actions stay separate and clear of the top port hit area at ' + frame.zoom);
  }
  for (const field of ['width', 'height', 'numberWidth', 'triggerWidth']) {
    assert.ok(Math.abs(moving[field] - stopped[field]) < 0.5,
      `source label ${field} changed after Ctrl+wheel stopped: ${moving[field]} to ${stopped[field]}`);
  }
  check('node number and context source actions keep their size after Ctrl+wheel and clear the automatic top port');
}

async function checkNaturalHeight() {
  await seed({ lighting: 'light', zoom: 1 });
  await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    // A tall list of sources must scroll inside a short, naturally sized card.
    const extra = Array.from({ length: 4 }, (_, i) =>
      ({ ...nodes[0], id: `extra-${i}`, position: { x: -1000, y: 300 * i } }));
    window.__store.setState({
      nodes: nodes.map(n => n.id === 'target' ? { ...n, height: undefined, measured: undefined, width: 468,
        data: { ...n.data, fitContentHeight: true } } : n).concat(extra),
      edges: edges.concat(extra.map(n => ({ ...edges[0], id: `edge-${n.id}`, source: n.id }))),
    });
  });
  // Let the camera finish fitting the additional nodes before measuring in screen coordinates.
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 30, y: 40, zoom: 1 }, { duration: 0 }));
  await page.waitForFunction(() => !document.querySelector('.react-flow[data-reading-zoom-pending]'));
  const changeAll = relation => page.evaluate(relation => {
    const state = window.__store.getState();
    state.updateSelectedEdges(state.edges.map(e => e.id), { relation });
  }, relation);
  for (const layout of [null, 'sidebar', 'top', 'dock']) {
    if (layout) {
      await page.evaluate(async layout => {
        const { useConnectionLayoutPreferences } = await import('/src/lib/connection-layout-preferences.ts');
        useConnectionLayoutPreferences.getState().setSettings({ enabled: true, layout });
      }, layout);
      await page.locator(`.react-flow__node[data-id="target"] [data-connection-layout="${layout}"]`).waitFor();
    }
    await settle();
    const before = await readingLayout();
    assert.match(await trigger().getAttribute('aria-label'), /6/);
    if (layout === 'dock') {
      assert.ok(await trigger().locator('.node-context-count').isVisible(), 'narrow dock uses a compact count');
    }
    await changeAll('association');
    await trigger().waitFor({ state: 'detached' });
    await settle();
    assert.deepEqual(await readingLayout(), before, `remove inputs with ${layout ?? 'automatic'} layout`);
    await changeAll('continue');
    await trigger().waitFor();
    await settle();
    assert.deepEqual(await readingLayout(), before, `restore inputs with ${layout ?? 'automatic'} layout`);
  }
  check('natural card height and wrapping remain stable with zero or six inputs in all four layouts');
}

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5187', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated() && window.__canvasEditing && window.__contextInspection, undefined, { timeout: 60000 });
  if (captureOnly) {
    await seed({ shared: true });
    await trigger().click();
    await row('edge-source-b').hover();
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${outputDir}/shared-port-detail.png`, clip: { x: 80, y: 60, width: 690, height: 720 } });
  } else {
  await checkSourceWheelZoom();
  await seed();
  assert.match(await trigger().innerText(), /2/);
  assert.equal(await page.locator('[data-merge-order]').count(), 0);
  await capture('dark-default');
  check('default canvas keeps both single-direction connections without loose order numbers');

  const beforeInspect = await snapshot();
  const beforePaths = await paths();
  await trigger().click();
  await popover().waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-merge-order]').length === 2);
  assert.deepEqual(await snapshot(), beforeInspect, 'opening inspection must not mutate selection, graph or history');
  assert.deepEqual(await paths(), beforePaths, 'inspection must not change edge routing');
  await assertFits();
  await assertDecorations();
  await row('edge-source-b').hover();
  await page.waitForFunction(() => window.__contextInspection.getState().activeEdgeId === 'edge-source-b');
  assert.equal(await page.locator('[data-context-edge-active]').count(), 1);
  assert.equal(await page.locator('.react-flow__node[data-id="source-b"].context-source-active').count(), 1);
  assert.equal(await page.locator('.react-flow__node[data-id="target"].context-target-active').count(), 1);
  await capture('dark-inspecting');
  check('inspection reveals two path-specific numbers and pointer source tracing without graph changes');

  await row('edge-source-a').focus();
  await page.waitForFunction(() => window.__contextInspection.getState().activeEdgeId === 'edge-source-a');
  await page.keyboard.press('Escape');
  await popover().waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-merge-order]').count(), 0);
  assert.deepEqual(await snapshot(), beforeInspect);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-context-sources-trigger')), 'target');
  check('keyboard source tracing and Escape restore trigger focus without submitting or changing selection');

  await trigger().click();
  await row('edge-source-b').locator('[data-ctx-up]').click();
  assert.deepEqual(await popover().locator('[data-context-order-item]').evaluateAll(items => items.map(item => item.dataset.contextOrderItem)), ['source-b', 'source-a']);
  const afterReorder = await snapshot();
  assert.equal(afterReorder.historyIndex, beforeInspect.historyIndex + 1, 'one explicit reorder creates one undo step');
  await page.evaluate(() => window.__store.getState().undo());
  await page.waitForTimeout(150);
  assert.deepEqual((await snapshot()).edges, beforeInspect.edges, 'one undo must restore original context order');
  check('explicit source reorder is a single reversible history step');

  await page.mouse.click(1000, 930);
  await popover().waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-merge-order]').count(), 0);
  assert.deepEqual((await snapshot()).edges, beforeInspect.edges);
  check('outside click only dismisses inspection and retains context order');

  await page.evaluate(() => window.__store.getState().setSelectedNodeId('source-a'));
  await trigger().waitFor({ state: 'detached' });
  await selectTarget();
  const withSelection = await snapshot();
  await trigger().press('Enter');
  await row('edge-source-b').hover();
  assert.deepEqual((await snapshot()).selected, withSelection.selected);
  assert.equal((await snapshot()).selectedNodeId, withSelection.selectedNodeId);
  assert.equal(await page.locator('.react-flow__node[data-id="source-b"]').evaluate(node => getComputedStyle(node).opacity), '1');
  assert.equal(await page.locator('.react-flow__node[data-id="target"]').evaluate(node => getComputedStyle(node).opacity), '1');
  await page.evaluate(() => window.__store.getState().setSelectedNodeIds([]));
  await trigger().waitFor({ state: 'detached' });
  await popover().waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-merge-order]').count(), 0);
  check('only selected nodes expose a source label and deselection clears inspection');

  await page.evaluate(() => {
    window.__store.getState().updateSelectedEdges(['edge-source-b'], { relation: 'reference' });
  });
  await page.waitForFunction(() => window.__rf.getEdges().find(edge => edge.id === 'edge-source-b')?.data?.isCrossLink);
  await selectTarget();
  await trigger().click();
  await popover().waitFor();
  assert.equal(await popover().locator('[data-context-order-item]').count(), 1);
  assert.equal(await popover().locator('[data-context-reference-item]').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__rf.getEdges().find(edge => edge.id === 'edge-source-b')?.data?.isCrossLink);
  assert.equal(await page.evaluate(() => window.__store.getState().edges.find(edge => edge.id === 'edge-source-b').data.isCrossLink), true);
  check('inspection and dismissal both use the immediately saved connection purpose');

  await seed({ reference: true });
  assert.match(await trigger().innerText(), /3/);
  await trigger().click();
  assert.equal(await popover().locator('[data-context-order-item]').count(), 2);
  assert.equal(await popover().locator('[data-context-reference-item]').count(), 1);
  assert.equal(await row('edge-reference').locator('[data-ctx-up], [data-ctx-down]').count(), 0);
  assert.equal(await page.locator('[data-merge-order]').count(), 2);
  await row('edge-reference').hover();
  await page.waitForFunction(() => window.__contextInspection.getState().activeEdgeId === 'edge-reference');
  await capture('reference-source');
  check('reference source is counted and traceable but excluded from structural ordering');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__store.getState().updateSelectedEdges(['edge-reference'], { relation: 'association' }));
  assert.match(await trigger().innerText(), /2/);
  await trigger().click();
  assert.equal(await row('edge-reference').count(), 0);
  assert.equal(await page.locator('[data-edge-direction="edge-reference"]').count(), 0);
  assert.equal(await popover().locator('[data-context-order-item]').count(), 2);
  await page.evaluate(() => window.__store.getState().updateSelectedEdges(['edge-source-b'], { relation: 'association' }));
  await trigger().waitFor({ state: 'detached' });
  await popover().waitFor({ state: 'detached' });
  check('associations stay out of source counts and ordering, even while the source panel is open');
  await seed({ direction: 'horizontal', lighting: 'light', lang: 'en', zoom: 0.9 });
  await trigger().click();
  await assertFits();
  assert.match(await trigger().innerText(), /Context/i);
  assert.equal(await page.locator('[data-merge-order]').count(), 2);
  await assertDecorations();
  await capture('light-horizontal-en');
  check('light English horizontal canvas keeps source inspection readable');

  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const { edges } = window.__store.getState();
    window.__store.setState({ edges: edges.map(edge => edge.id === 'edge-source-b' ? {
      ...edge, source: 'target', target: 'source-b',
      data: { isBidirectional: true, contextOrder: 6, reverseContextOrder: 1 },
    } : edge) });
  });
  await page.waitForFunction(() => window.__rf.getEdges().find(e => e.id === 'edge-source-b')?.source === 'target');
  const reversePurpose = await page.locator('[data-graph-edge="edge-source-b"]').getAttribute('data-edge-purpose');
  if (reversePurpose === 'association') {
    await trigger().waitFor({ state: 'detached' });
    check('a legacy reverse wire classified as visual only adds no context source');
  } else {
    assert.equal(reversePurpose, 'bidirectional');
    await trigger().click();
    await row('edge-source-b').hover();
    await page.locator('.react-flow__node[data-id="source-b"].context-source-active').waitFor();
    assert.equal(await row('edge-source-b').getAttribute('data-context-order-item'), 'source-b');
    assert.equal(await page.locator('[data-edge-direction="edge-source-b"]').count(), 0);
    await row('edge-source-b').locator('[data-ctx-up]').click();
    assert.deepEqual((await snapshot()).edges.find(e => e.id === 'edge-source-b').data,
      { isBidirectional: true, contextOrder: 6, reverseContextOrder: 0 });
    await page.keyboard.press('Escape');
    check('a reverse input traces the peer and reorders only the inspected end');
  }

  await seed({ shared: true });
  assert.deepEqual(await page.evaluate(() => window.__rf.getEdges().map(edge => edge.targetHandle)), ['in-top', 'in-top']);
  await capture('shared-port-default');
  await trigger().click();
  await assertDecorations();
  await row('edge-source-b').hover();
  await capture('shared-port-inspecting');
  await page.screenshot({ path: `${outputDir}/shared-port-detail.png`, clip: { x: 80, y: 60, width: 690, height: 720 } });
  check('two incoming lines retain distinct arrows and route-owned numbers at a shared top port with a 90px gap');

  await page.keyboard.press('Escape');
  await checkReadingLayout();
  await page.setViewportSize({ width: 760, height: 720 });
  await seed({ zoom: 0.65 });
  await trigger().click();
  await assertFits();
  await row('edge-source-b').focus();
  await capture('narrow-zoom');
  await page.keyboard.press('Escape');
  await popover().waitFor({ state: 'detached' });
  check('narrow viewport at 65% zoom keeps popover within screen and keyboard dismissal working');

  await page.setViewportSize({ width: 1600, height: 1050 });
  await checkNaturalHeight();
  await seed();
  await trigger().click();
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.filter(node => node.id !== 'target'), edges: [] })));
  await popover().waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__contextInspection.getState().targetId), null);
  check('removing the inspected node clears transient source inspection');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(blockedWrites, []);
} catch (error) {
  await page.screenshot({ path: `${outputDir}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await writeFile(`${outputDir}/${captureOnly ? 'capture-results' : 'results'}.json`, JSON.stringify({ checks, errors, blockedWrites }, null, 2));
  await browser.close();
}
