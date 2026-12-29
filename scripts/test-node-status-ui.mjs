// Local fixtures verify turn estimates, their details card and header drag behavior.
// Run against Vite with THOUGHTDAG_DISK_STORAGE=0. Fixtures only use this browser context.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { inspectReadingDividers } from './fixtures/reading-dividers.mjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';

const output = 'local-tests/node-status';
await mkdir(output, { recursive: true });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const checks = [], errors = [], writes = [], narrowGeometry = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404 }));
await page.route('**/api/**', route => {
  const request = route.request(), url = new URL(request.url());
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push({ method: request.method(), path: url.pathname });
  if (url.pathname === '/api/models') return route.fulfill({ json: {
    models: [
      { id: 'test/status', name: 'Local fixture', provider: 'test', vision: false },
      { id: 'api-connection:review:provider%2Fmodel-pro', modelId: 'provider/model-pro', name: 'model-pro',
        provider: 'Example', sourceId: 'review', connectionName: 'Review lab', vision: false },
    ], default: 'test/status',
  } });
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [], hits: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lighting', 'light');
  localStorage.setItem('thoughtdag.lang', 'zh');
});

// Fixed ASCII lengths have an unambiguous estimate: 10 + 20 + 80 + 40 = 150.
// The unrelated attachment and stale tokenCount must not inflate this total.
const fixture = {
  nodeNumber: 7, displayName: '交付前核查', displaySummary: '核对需求、验证交互，再检查清晰度与边界情况。',
  question: 'What should we inspect before shipping?'.padEnd(40),
  response: 'Check the scope, verify the interaction, and inspect every supported viewport.'.padEnd(80),
  reasonings: ['Inspect the behavior before judging its appearance.'.padEnd(160)],
  tokenCount: 9999,
  generatedBy: ['test/long-model-name-for-header-overflow-checks'],
  attachments: [
    { id: 'read', name: 'tool: Read', type: 'text/plain', size: 120, content: 'Read the interaction contract.'.padEnd(120) },
    { id: 'shell', name: 'tool: Bash', type: 'text/plain', size: 200, content: 'The build and UI checks passed.'.padEnd(200) },
    { id: 'ordinary', name: 'notes.txt', type: 'text/plain', size: 4000, content: 'Ordinary attachment outside the turn estimate.'.padEnd(4000) },
  ],
  excludedAttachmentIds: ['shell'],
};
const node = () => page.locator('.react-flow__node[data-id="status-a"]');
const usage = () => node().locator('[data-node-token-usage]');
const bar = () => usage().locator('[data-comp-bar]');
const tokenDetails = () => page.locator('[data-node-token-details]');
const tip = () => page.getByRole('tooltip');
const check = label => { checks.push(label); console.log('PASS', label); };
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const patch = async values => {
  await page.evaluate(values => window.__store.setState(state => ({
    nodes: state.nodes.map(item => item.id === 'status-a'
      ? { ...item, ...values.node, data: { ...item.data, ...values.data } } : item),
  })), values);
  await settle();
};
const snapshotData = () => page.evaluate(() => JSON.stringify(window.__store.getState().nodes[0].data));
const screenshot = async name => { await settle(); await page.screenshot({ path: `${output}/${name}.png` }); };
const lighting = value => page.evaluate(async value => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting(value), value);
const language = async value => {
  // Drive the actual UI store; a bare dynamic import can create a second
  // module instance when Vite has timestamped the live i18n module for HMR.
  await openSettingsSection(page, 'general');
  await page.locator('[data-menu-language]').getByRole('button', { name: value === 'en' ? 'English' : '中文', exact: true }).click();
  await page.keyboard.press('Escape');
  await settle();
};
const reset = async () => {
  await page.mouse.move(1300, 850);
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.__store.setState(state => ({
      nodes: state.nodes.map(item => ({ ...item, selected: false, position: { x: 0, y: 0 } })),
      selectedNodeId: null, selectedNodeIds: [],
    }));
    window.__rf.setViewport({ x: 120, y: 160, zoom: 1 }, { duration: 0 });
  });
  await settle();
};
const center = async locator => {
  const rect = await locator.boundingBox();
  assert.ok(rect, 'Drag target must be visible');
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
};
const drag = async (label, point) => {
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(400);
  assert.equal(await tip().count(), 0, `${label} has no hover window`);
  await page.mouse.down();
  await tip().waitFor({ state: 'detached' });
  await page.mouse.move(point.x + 72, point.y + 36, { steps: 12 });
  await page.mouse.up();
  await settle();
  assert.equal(await tokenDetails().count(), 0, `${label} drag must not activate the details card`);
  const position = await page.evaluate(() => window.__store.getState().nodes[0].position);
  // React Flow starts after its drag threshold; the first sampled movement
  // can be consumed before the node receives the remaining displacement.
  assert.ok(position.x >= 64 && position.x <= 74 && position.y >= 31 && position.y <= 38,
    `${label} should drag by 72,36; received ${JSON.stringify(position)}`);
  check(`${label} starts header drag without opening token details`);
};
const within = async (child, parent, label) => {
  const c = await child.boundingBox(), p = await parent.boundingBox();
  assert.ok(c && p && c.x >= p.x - 1 && c.x + c.width <= p.x + p.width + 1,
    `${label} extends outside its parent: ${JSON.stringify({ child: c, parent: p })}`);
};
const resize = async width => {
  await page.evaluate(width => window.__store.getState().setSelectionGeometry(['status-a'], { width }), width);
  await settle();
};
const assertNarrow = async label => {
  const dimensions = await node().locator('.thought-node').evaluate(element => {
    const item = window.__store.getState().nodes.find(item => item.id === 'status-a');
    const rect = element.getBoundingClientRect();
    return { storedWidth: item.width, measuredWidth: item.measured?.width, screenWidth: rect.width,
      zoom: window.__rf.getZoom(), inlineWidth: element.style.width, computedWidth: getComputedStyle(element).width };
  });
  assert.equal(dimensions.storedWidth, 360, `${label}: ${JSON.stringify(dimensions)}`);
  assert.ok(Math.abs(dimensions.zoom - 1) < .001, `${label}: ${JSON.stringify(dimensions)}`);
  assert.ok(Math.abs(dimensions.screenWidth - 360) <= 3, `${label}: ${JSON.stringify(dimensions)}`);
  narrowGeometry.push({ label, ...dimensions });
};
const assertStatusLayout = async () => {
  const total = await usage().locator('[data-node-token-total]').boundingBox();
  const tools = await usage().locator('[data-tool-marks]').boundingBox();
  const composition = await bar().boundingBox();
  assert.ok(total && tools && composition);
  assert.ok(Math.abs(total.y + total.height / 2 - tools.y - tools.height / 2) <= 2, 'Tokens and tool count share one row');
  assert.ok(tools.x >= total.x + total.width && tools.x - total.x - total.width <= 16, 'Tool count directly follows tokens');
  assert.ok(composition.y >= Math.max(total.y + total.height, tools.y + tools.height), 'Composition bar sits below both labels');
  assert.ok(composition.x <= total.x + 1 && composition.x + composition.width >= tools.x + tools.width - 1, 'Composition bar spans the label group');
};
const assertGradient = async (label, boundaries, dividers = boundaries.slice(1, -1)) => {
  const [image, overlay] = await bar().evaluate(element => [
    getComputedStyle(element).backgroundImage,
    getComputedStyle(element, '::after').backgroundImage,
  ]);
  assert.match(image, /^linear-gradient\(/, `${label}: the composition uses one valid painted background`);
  assert.equal(await bar().locator(':scope > *').count(), 0, `${label}: no independently painted segments`);
  // Browsers may serialize each two-position color stop as one entry or as
  // two repeated colors. Normalize both forms before checking hard edges.
  const stops = [...image.matchAll(/(rgba?\([^)]*\))\s+([\d.]+)%(?:\s+([\d.]+)%)?/g)]
    .flatMap(match => [match[2], match[3]].filter(value => value !== undefined)
      .map(value => ({ color: match[1], position: Number(value) })));
  const expected = boundaries.slice(0, -1).flatMap((start, index) => [start, boundaries[index + 1]]);
  assert.equal(stops.length, expected.length, `${label}: ${image}`);
  for (let index = 0; index < stops.length; index++) {
    assert.ok(Math.abs(stops[index].position - expected[index]) < .002,
      `${label}: stop ${index} must use the shared cumulative denominator: ${image}`);
    if (index % 2 === 1) assert.equal(stops[index].color, stops[index - 1].color, `${label}: each part is solid, without blending`);
  }
  assert.equal(new Set(stops.map(stop => stop.color)).size, boundaries.length - 1, `${label}: only nonzero parts receive colors`);
  const positions = [...new Set(Array.from(overlay.matchAll(/calc\(([\d.]+)%/g), match => Number(match[1])))];
  if (!dividers.length) assert.equal(overlay, 'none', label);
  assert.equal(positions.length, dividers.length, label + ' divider count: ' + overlay);
  dividers.forEach((value, index) => {
    assert.ok(Math.abs(positions[index] - value) < .002, label + ' divider alignment: ' + overlay);
  });
};

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5201', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(fixture => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    const nodes = [{ id: 'status-a', type: 'thought', dragHandle: '.drag-handle', width: 650, height: 650,
      position: { x: 0, y: 0 }, data: {
        ...fixture, responses: [fixture.response], responseIndex: 0, detailLevel: 'full', isCollapsed: false,
        isEditing: false, isEditingResponse: false, isLoading: false, highlights: [], highlightMode: 'tag',
        includedAttachmentIds: [], roleMode: 'inherit'} }];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, fixture);
  await usage().waitFor();
  await page.waitForTimeout(400);
  const startupWrites = [...writes];
  await reset();
  await node().locator('.thought-node-header').screenshot({ path: `${output}/light-status-header.png` });
  assert.match(await usage().innerText(), /150\s+tokens/);
  await assertStatusLayout();
  await assertGradient('Four-part turn', [0, 10 / 150 * 100, 30 / 150 * 100, 110 / 150 * 100, 100]);
  assert.doesNotMatch(await node().locator('.thought-node-header').innerText(), /\btok\b/);
  const beforeInspection = await snapshotData();
  await usage().hover();
  await page.waitForTimeout(450);
  assert.equal(await tokenDetails().count(), 0, 'Hovering alone does not open token details');
  assert.equal((await usage().locator('[data-tool-marks]').innerText()).trim(), '2');
  await usage().locator('[data-node-token-total]').click();
  await tokenDetails().waitFor();
  assert.equal(await usage().getAttribute('aria-expanded'), 'true');
  const detailsText = await tokenDetails().innerText();
  assert.match(detailsText, /本轮内容估算/);
  assert.match(detailsText, /150\s+tokens/);
  for (const [part, value, share] of [
    ['question', 10, '6.7%'], ['answer', 20, '13.3%'], ['tool', 80, '53.3%'], ['think', 40, '26.7%'],
  ]) {
    const row = await tokenDetails().locator(`[data-token-part="${part}"]`).innerText();
    assert.match(row, new RegExp(`\\b${value}\\b`), `${part} amount`);
    assert.ok(row.includes(share), `${part} share: ${row}`);
  }
  assert.match(detailsText, /Read\s*×\s*1/);
  assert.match(detailsText, /Bash\s*×\s*1/);
  assert.match(detailsText, /1\s*\/\s*2\s*步/);
  const cardCenter = await center(tokenDetails());
  await page.mouse.move(cardCenter.x, cardCenter.y, { steps: 10 });
  await tokenDetails().locator('[data-token-part="question"]').hover();
  await tokenDetails().locator('[data-token-part="think"]').hover();
  await page.waitForTimeout(450);
  assert.equal(await tokenDetails().isVisible(), true, 'Moving from the trigger into its card keeps details visible');
  await screenshot('light-token-details');
  await page.mouse.move(1300, 850);
  await tokenDetails().waitFor({ state: 'detached' });
  await bar().click();
  await tokenDetails().waitFor();
  await page.mouse.click(1300, 850);
  await tokenDetails().waitFor({ state: 'detached' });
  assert.equal(await usage().getAttribute('aria-expanded'), 'false');
  assert.equal(await snapshotData(), beforeInspection, 'Inspection must not mutate node data');
  assert.deepEqual(writes, startupWrites, 'Inspection must not issue writes');
  check('A click on the total or composition opens one readable breakdown; leaving or clicking elsewhere closes it');

  await reset();
  const emptyPoint = await node().locator('.thought-node-header').evaluate(header => {
    const rect = header.getBoundingClientRect();
    for (let x = rect.right - 90; x > rect.left + 40; x -= 4) {
      const y = rect.top + rect.height / 2, hit = document.elementFromPoint(x, y);
      if (hit === header || hit?.matches('.node-header-main, .node-header-author')) return { x, y };
    }
    return null;
  });
  assert.ok(emptyPoint, 'The status header retains blank drag space');
  await drag('Header blank space', emptyPoint);
  await reset();
  await drag('Token total', await center(usage().locator('[data-node-token-total]')));
  await reset();
  await drag('Token composition bar', await center(bar()));
  await reset();
  await drag('Tool-call label', await center(node().locator('[data-tool-marks]')));

  await reset();
  await node().locator('.thought-node-header button').first().focus();
  await page.keyboard.press('Tab');
  assert.equal(await usage().evaluate(element => document.activeElement === element), true);
  assert.equal(await tokenDetails().count(), 0, 'Keyboard focus alone does not activate details');
  for (const key of ['Enter', 'Space']) {
    await page.keyboard.press(key);
    await tokenDetails().waitFor();
    assert.equal(await tokenDetails().evaluate(element => document.activeElement === element), true);
    await page.keyboard.press('Escape');
    await tokenDetails().waitFor({ state: 'detached' });
    assert.equal(await usage().evaluate(element => document.activeElement === element), true);
  }
  check('Tab reaches token usage; Enter and Space activate it, and Escape returns focus to the trigger');

  await reset();
  await node().locator('[data-node-metadata-toggle]').click();
  const metadata = node().locator('[data-node-metadata]');
  await metadata.locator('.node-metadata-fields').waitFor();
  const geometry = await metadata.evaluate(element => {
    const fields = getComputedStyle(element.querySelector('.node-metadata-fields'));
    const section = element.getBoundingClientRect(), card = element.parentElement.getBoundingClientRect();
    return {
      theme: document.documentElement.dataset.theme, zoom: window.__rf.getZoom(),
      line: { surface: element.closest('.root-node') ? 'start' : 'next',
        role: 'rows', left: section.left, right: section.right, y: section.bottom, scale: element.currentCSSZoom },
      gapLeft: section.left - card.left, gapRight: card.right - section.right,
      innerBorder: fields.borderTopWidth, innerRadius: fields.borderTopLeftRadius, innerBackground: fields.backgroundColor,
    };
  });
  assert.ok(Math.abs(geometry.gapLeft) <= 4 && Math.abs(geometry.gapRight) <= 4, JSON.stringify(geometry));
  // The next row can paint this join. A transparent border is not evidence of a line.
  const divider = await inspectReadingDividers(page, [geometry.line], 'metadata', geometry.theme, geometry.zoom);
  assert.deepEqual(divider.failures, []);
  assert.equal(geometry.innerBorder, '0px');
  assert.equal(geometry.innerRadius, '0px');
  assert.equal(geometry.innerBackground, 'rgba(0, 0, 0, 0)');
  await screenshot('light-metadata-section');
  await node().locator('[data-node-metadata-cancel]').click();
  check('Metadata occupies a full-width divided section without a nested card');

  for (const lang of ['zh', 'en']) {
    await language(lang);
    for (const theme of ['light', 'dark']) {
      await lighting(theme);
      await resize(360);
      await assertNarrow(`${lang}/${theme}`);
      const header = node().locator('.thought-node-header');
      assert.equal(await header.evaluate(element => element.scrollWidth > element.clientWidth + 1), false, `${lang}/${theme} narrow header overflow`);
      assert.equal(await usage().isVisible(), false);
      assert.equal(await bar().isVisible(), false);
      assert.equal(await header.locator('[data-tool-marks]').isVisible(), false);
      const model = header.getByText('long-model-name-for-header-overflow-checks', { exact: true });
      const fields = [header.locator('.node-header-identity button'), header.locator('[data-node-execution-kind]'), model, header.locator('[data-node-header-menu]')];
      let previous;
      for (const field of fields) {
        await within(field, header, 'Node identity, source, model and menu stay inside the header');
        const box = await field.boundingBox();
        assert.ok(box.width > 0 && (!previous || box.x >= previous.x + previous.width - 1));
        if (previous) assert.ok(Math.abs(box.y + box.height / 2 - previous.y - previous.height / 2) < 2, 'Narrow fields share one row');
        previous = box;
      }
      assert.ok((await header.boundingBox()).height <= 54, 'Hiding usage leaves no reserved row');
      await screenshot(`${theme}-${lang}-narrow`);
    }
  }
  check('Chinese/English and light/dark narrow cards hide the whole usage group while identity, model and actions share one row');

  await language('zh');
  await lighting('light');
  const header = node().locator('.thought-node-header');
  await patch({ data: { isLoading: true } });
  assert.equal(await usage().isVisible(), false);
  await header.getByRole('button', { name: '停止', exact: true }).click({ trial: true });
  const remove = header.getByRole('button', { name: '删除节点', exact: true });
  if (await remove.isVisible()) {
    await remove.click({ trial: true });
  } else {
    await header.locator('[data-node-header-menu]').click();
    await page.locator('[data-selection-menu]').getByRole('button', { name: '删除', exact: true }).click({ trial: true });
    await page.keyboard.press('Escape');
  }
  assert.equal(await header.locator('.node-header-status').isVisible(), false);
  await patch({ data: { isLoading: false } });
  for (const width of [520, 360, 520]) {
    await resize(width);
    assert.equal(await usage().isVisible(), width === 520, `Usage at ${width}px working width`);
  }
  await assertStatusLayout();
  assert.match(await usage().innerText(), /150\s+tokens/);
  assert.equal((await node().locator('[data-tool-marks]').innerText()).trim(), '2');
  const details = header.locator('[data-node-header-menu]');
  const source = header.locator('[data-node-execution-kind]');
  const model = header.getByText('long-model-name-for-header-overflow-checks', { exact: true });
  const [sourceBox, modelBox, usageBox, detailsBox] = await Promise.all([source, model, usage(), details].map(field => field.boundingBox()));
  assert.ok(sourceBox.x + sourceBox.width <= modelBox.x + 1 && modelBox.x + modelBox.width <= usageBox.x + 1
    && usageBox.x + usageBox.width <= detailsBox.x + 1, 'Wide fields follow A1 order');
  await header.screenshot({ path: `${output}/light-header-520.png` });
  check('Narrow and wide working cards restore usage with its data and keep conditional actions accessible');
  const shortModel = 'codex/codex/gpt-5.4';
  await page.mouse.move(1300, 850);
  await patch({ data: { generatedBy: [shortModel], generatedEfforts: ['high'] } });
  await resize(440);
  await assertStatusLayout();
  assert.ok(await header.locator('[data-node-header-model] .truncate').evaluate(el => el.scrollWidth <= el.clientWidth + 1),
    'A short model fits alongside a three-digit estimate and tool count');
  const estimate = await usage().evaluate(el => {
    const style = selector => getComputedStyle(el.querySelector(selector));
    const amount = style('.node-token-amount'), unit = style('.node-token-total'), tools = style('.node-tool-marks');
    return [amount.fontSize, amount.fontWeight, unit.fontSize, unit.fontWeight, tools.fontWeight,
      amount.color !== unit.color, style('.node-tool-marks svg').strokeWidth];
  });
  assert.deepEqual(estimate, ['13px', '600', '12px', '500', '600', true, '2px']);
  await resize(620);
  for (const zoom of [1, .75, .67, .5, .4, .33, .25, 1.25, 1.5, 2]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 120, y: 160, zoom }, { duration: 0 }), zoom);
    await page.waitForFunction(z => Math.abs(window.__rf.getZoom() - z) < .001, zoom);
    const expectedHeight = 6 * Math.min(1, zoom);
    await page.waitForFunction(h => {
      const bar = document.querySelector('.react-flow__node[data-id="status-a"] [data-comp-bar]');
      return bar && Math.abs(bar.getBoundingClientRect().height - h) < .1;
    }, expectedHeight);
    const height = (await bar().boundingBox()).height;
    assert.ok(Math.abs(height - expectedHeight) < .1, `Bar at ${zoom}× was ${height}px`);
    await assertGradient('Scaled estimate', [0, 10 / 150 * 100, 30 / 150 * 100, 110 / 150 * 100, 100]);
  }
  await reset();
  await resize(520);
  await patch({ data: { generatedBy: fixture.generatedBy, generatedEfforts: undefined } });
  check('Token digits, tool count, narrow model and segment boundaries stay legible at working zooms');
  await patch({ data: { attachments: [], excludedAttachmentIds: [], reasonings: undefined, reasoningTokens: undefined } });
  assert.match(await usage().innerText(), /30\s+tokens/);
  assert.equal(await node().locator('[data-tool-marks]').count(), 0);
  await assertGradient('Ordinary question and answer', [0, 10 / 30 * 100, 100]);
  await usage().click();
  await tokenDetails().waitFor();
  const unrecorded = await tokenDetails().locator('[data-token-part="think"]').innerText();
  assert.match(unrecorded, /未记录/);
  assert.doesNotMatch(unrecorded, /0%/);
  assert.doesNotMatch(await tokenDetails().innerText(), /步往下传/);
  await page.keyboard.press('Escape');
  await tokenDetails().waitFor({ state: 'detached' });
  await screenshot('ordinary-turn-no-tools');
  check('Ordinary turns retain the question/answer composition without inventing a thinking segment');

  await patch({ data: { reasoningTokens: [370] } });
  await assertGradient('Question at 2.5%', [0, 2.5, 7.5, 100]);
  await patch({ data: { reasoningTokens: [470] } });
  await assertGradient('Short question', [0, 2, 6, 100], [6]);
  await patch({ data: { reasoningTokens: undefined } });
  check('A share below 2.5% keeps its exact width and suppresses only adjacent dividers');

  await page.mouse.move(1300, 850);
  await patch({ data: { response: '', responses: [''], tokenCount: 10 } });
  assert.match(await usage().innerText(), /10\s+tokens/);
  await assertGradient('Question-only turn', [0, 100]);
  await usage().hover();
  await page.waitForTimeout(400);
  assert.equal(await tip().count(), 0);
  await screenshot('single-part-turn');
  check('A single nonzero part remains a valid solid gradient spanning 0 to 100 percent');

  await page.mouse.move(1300, 850);
  await patch({ data: { question: '', response: '', responses: [''], tokenCount: 0 } });
  assert.match(await usage().innerText(), /0\s+tokens/);
  await usage().hover();
  await page.waitForTimeout(400);
  assert.equal(await tip().count(), 0);
  assert.equal(await bar().evaluate(element => getComputedStyle(element).backgroundImage), 'none', 'Empty content must not invent occupied color segments');
  assert.equal(await bar().evaluate(element => getComputedStyle(element, '::after').backgroundImage), 'none');
  assert.equal(await bar().locator(':scope > *').count(), 0);
  await screenshot('empty-turn');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, startupWrites, 'The inspected interactions do not issue write requests');
  check('Empty content has a zero total with no invented segments, runtime errors, or write requests');

  const api = 'api-connection:review:provider%2Fmodel-pro';
  const agent = 'codex/codex/model-agent';
  const author = header.locator('.node-header-author');
  const identifier = author.locator('[data-node-header-model]');
  const modelText = identifier.locator('.truncate');
  const effort = author.locator('[data-node-header-effort]');
  const privateRouting = /api-connection:|%2F|codex-chat\/|thoughtdag_api_|(?:plan|copilot)_\d+_/i;
  const assertAuthor = async (badge, name, level, connection) => {
    assert.equal(await source.textContent(), badge);
    assert.equal(await modelText.textContent(), name);
    if (level) assert.equal(await effort.textContent(), '· ' + level);
    else assert.equal(await effort.count(), 0, 'A missing level must stay absent');
    assert.doesNotMatch(await author.innerText(), /ChatGPT #|GitHub Copilot #|Review lab|API 连接/);
    const hint = await author.getAttribute('data-tooltip');
    assert.doesNotMatch(hint, privateRouting);
    assert.match(hint, connection);
    return hint;
  };
  await patch({ data: {
    question: fixture.question, response: fixture.response, responses: [fixture.response, 'Second answer'],
    responseIndex: 0, model: agent, generatedBy: [api, agent], generatedEfforts: [null, 'high'],
    agentOptions: { effort: 'low' },
  } });
  assert.equal(await source.getAttribute('data-node-execution-kind'), 'api');
  const apiHint = await assertAuthor('Chat', 'model-pro', null, /Review lab.*API/);
  assert.doesNotMatch(apiHint, / · high| · low/i);
  assert.match(apiHint, /provider\/model-pro.*\n.*model-agent/);
  const versions = node().locator('[data-response-versions] [role="group"] button');
  await versions.last().click();
  await effort.waitFor();
  assert.equal(await source.getAttribute('data-node-execution-kind'), 'codex');
  await assertAuthor('Codex Agent', 'model-agent', 'High', /Codex Agent · model-agent · High/);
  for (const theme of ['light', 'dark']) {
    await lighting(theme);
    for (const detailLevel of ['full', 'summary']) {
      await patch({ data: { detailLevel } });
      const roles = await author.evaluate(el => ['[data-node-execution-kind]', '[data-node-header-model] .truncate', '[data-node-header-effort]']
        .map(selector => {
          const style = getComputedStyle(el.querySelector(selector));
          return [style.fontWeight, style.color, style.fontSize];
        }));
      assert.deepEqual(roles.map(([weight]) => weight), ['700', '500', '500']);
      assert.deepEqual(roles.map(role => role[2]), ['14px', '13px', '12px']);
      assert.equal(roles[0][1], roles[1][1]);
      assert.notEqual(roles[1][1], roles[2][1]);
      assert.equal(await header.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    }
  }
  await patch({ data: { detailLevel: 'full' } });
  await versions.first().click();
  await effort.waitFor({ state: 'detached' });
  await assertAuthor('Chat', 'model-pro', null, /Review lab/);
  await patch({ data: { generatedBy: [agent], generatedEfforts: [null] } });
  const noLevel = await assertAuthor('Codex Agent', 'model-agent', null, /Codex/);
  assert.doesNotMatch(noLevel, / · Low/, 'Next-run effort is not evidence about a saved answer');
  const plan = 'plan_1_00000000-0000-4000-a000-000000000001';
  const github = 'copilot_2_00000000-0000-4000-a000-000000000002';
  const account = 'codex/' + plan + '/gpt-5.4';
  const copilot = 'copilot/' + github + '/model-agent';
  const piApi = 'pi/thoughtdag_api_review/provider/model-pro';
  await resize(650);
  // The same model can travel through several connections. Only the hint identifies the connection.
  for (const [model, badge, name, connection] of [
    [api, 'Chat', 'model-pro', /Review lab.*API/],
    ['codex-chat/model-agent', 'Chat', 'model-agent', /Codex/],
    ['api-connection:' + plan + ':gpt-5.4', 'Chat', 'gpt-5.4', /ChatGPT #1/],
    ['api-connection:' + github + ':model-agent', 'Chat', 'model-agent', /GitHub Copilot #2/],
    [agent, 'Codex Agent', 'model-agent', /Codex 配置/],
    [account, 'Codex Agent', 'gpt-5.4', /ChatGPT #1/],
    ['codex/thoughtdag_api_review/provider/model-pro', 'Codex Agent', 'model-pro', /Review lab.*API/],
    [copilot, 'Copilot Agent', 'model-agent', /GitHub Copilot #2/],
    ['pi/provider/model-pro', 'Pi Agent', 'model-pro', /provider.*Pi 配置/],
    [piApi, 'Pi Agent', 'model-pro', /Review lab.*API/],
    ['claude/claude-code/opus', 'Claude Code Agent', 'opus', /Claude Code 配置/],
  ]) {
    await patch({ data: { model, generatedBy: [model], generatedEfforts: ['high'] } });
    await assertAuthor(badge, name, 'High', connection);
  }
  check('Four Chat and seven Agent routes keep recorded levels on the card and connection identities in the hint');
  await patch({ data: { model: piApi, generatedBy: [account], generatedEfforts: ['xhigh'] } });
  const pinHint = await assertAuthor('Codex Agent', 'gpt-5.4', 'XHigh', /ChatGPT #1/);
  assert.match(pinHint, /ChatGPT #1.*\n.*model-pro/, 'The next Pi API model stays separate from the current answer');
  check('A different next-run Pi API pin never exposes the internal provider identifier');
  const checkHint = async expected => {
    await identifier.hover();
    await tip().waitFor();
    assert.match(await tip().innerText(), expected);
    await page.mouse.move(1300, 850);
    await tip().waitFor({ state: 'detached' });
  };
  const fits = element => element.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1);
  await patch({ data: { model: account, generatedBy: [account], generatedEfforts: ['high'] } });
  for (const width of [360, 650]) {
    await resize(width);
    await assertAuthor('Codex Agent', 'gpt-5.4', 'High', /ChatGPT #1/);
    assert.ok(await fits(modelText), 'A short model fits alongside its recorded level');
    assert.ok(await fits(effort));
    await checkHint(/Codex Agent · gpt-5\.4 · High.*ChatGPT #1/);
  }
  await patch({ data: { model: agent, generatedBy: [agent], generatedEfforts: ['persistent'] } });
  for (const width of [360, 440]) {
    await resize(width);
    assert.equal(await usage().isVisible(), width === 440);
    assert.ok(await fits(effort), 'Reserve the full effort label when the model is clipped');
    await within(effort, identifier, 'Recorded level');
    if (width === 360) assert.ok(await fits(modelText), 'The model fits when usage is hidden');
    await checkHint(/Codex Agent · model-agent · Persistent/);
  }
  // Force clipping through the identifier length, independent of the system font's exact advance.
  const longModel = 'codex/codex/long-model-name-for-header-overflow-checks';
  await patch({ data: { model: longModel, generatedBy: [longModel] } });
  assert.ok(await modelText.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1));
  assert.ok(await fits(effort));
  await within(effort, author, 'Level beside a clipped model');
  await checkHint(/long-model-name-for-header-overflow-checks · Persistent/);
  check('Narrow headers preserve the level and expose the full model and connection on hover');
  await patch({ data: { generatedBy: [null] } });
  assert.equal(await identifier.count(), 0, 'Unknown authors never inherit a pin');
  assert.equal(await source.count(), 0, 'An unsourced answer has no execution badge');
  assert.ok(await author.isHidden(), 'The empty author slot and its divider disappear together');
  assert.ok(await header.locator('[data-node-header-fold]').isVisible());
  assert.ok(await header.locator('[data-node-header-menu]').isVisible());
  await patch({ data: { source: { question: fixture.question, response: fixture.response },
    importSource: { runner: 'pi', sessionId: 'fixture', itemIds: ['turn'] } } });
  assert.equal(await source.textContent(), 'Pi Agent');
  assert.equal(await identifier.count(), 0, 'An imported runner alone cannot identify the original model');
  await patch({ data: { source: undefined, importSource: undefined, model: agent,
    generatedBy: [agent], generatedEfforts: ['high'], insertedAnswers: [{ origin: 'assistant' }] } });
  assert.equal(await source.getAttribute('data-node-execution-kind'), 'assistant');
  assert.equal(await identifier.count(), 0);
  await patch({ data: { insertedAnswers: [], isLoading: true } });
  assert.equal(await effort.count(), 0, 'An in-flight answer never borrows an earlier effort');
  await resize(650);
  await patch({ data: { model: api, executionKind: 'api', liveGeneration: { model: copilot, effort: 'medium' } } });
  await assertAuthor('Copilot Agent', 'model-agent', 'Medium', /GitHub Copilot #2/);
  await patch({ data: { model: agent, executionKind: 'codex', liveGeneration: { model: api, effort: 'low' } } });
  await assertAuthor('Chat', 'model-pro', 'Low', /Review lab.*API/);
  await patch({ data: { isLoading: false, liveGeneration: undefined } });
  await assertAuthor('Codex Agent', 'model-agent', 'High', /Codex/);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, startupWrites);
  check('Header source, model and recorded effort follow the displayed answer across versions, themes and detail levels');

} catch (error) {
  await screenshot('failure');
  throw error;
} finally {
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes, narrowGeometry }, null, 2));
  await context.close();
  await browser.close();
}
