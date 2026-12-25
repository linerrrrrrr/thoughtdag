// Check controls together in the live app, after React Flow and interface scaling.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';

const origin = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173').origin;
const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
const errors = [];
const failures = [];
page.on('pageerror', error => errors.push(error.message));
page.on('response', response => {
  if (response.status() >= 500) console.error(response.status(), response.url());
});
const api = 'api-connection:layout:research';
const localApi = 'api-connection:local-layout:default';
const agent = 'codex/local/reasoning-extended';
const catalog = { default: api, models: [
  { id: api, modelId: 'research', sourceId: 'layout', provider: 'Layout fixture',
    sourceLabel: 'International Research Connection 国际研究连接', name: 'Research review with long context' },
  { id: localApi, modelId: 'default', sourceId: 'local-layout', provider: 'Local fixture', sourceLabel: '本地', name: '默认模型' },
  { id: agent, provider: '__agent__', name: 'Codex · reasoning-extended', supportsFast: true,
    efforts: ['low', 'high'], defaultEffort: 'high' },
] };
await page.addInitScript(initNodePickerFixture);
await page.addInitScript(installNodeAgentCatalog, catalog.models);
await page.addInitScript(() => {
  window.desktopWhy = { dossiers: async () => [], topics: async () => ({ topics: [], labeled: 0, turns: 0 }) };
});
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
  if (url.pathname === '/api/models') return route.fulfill({ json: catalog });
  if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], items: [], topics: [] } });
  return url.origin === origin ? route.continue() : route.abort();
});
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const appearance = (lang, theme) => page.evaluate(async ({ lang, theme }) => {
  (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
  (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
}, { lang, theme });
const picker = ['[data-node-execution-option="api"]', '[data-node-execution-option="codex"]', '[data-model-picker-trigger]'];
const requiredComposer = send => [...picker, 'textarea', '.question-attach-button', send];
const node = page.locator('.react-flow__node[data-id="layout-draft"]');
const bubbleAction = '[data-show-question-bubble]';

async function waitForPanelComposer(panelWidth, revising = null) {
  // Store updates precede the React commit that changes the measured container.
  await page.waitForFunction(({ panelWidth, revising }) => {
    const panel = document.querySelector('[data-focus-panel]');
    const row = panel?.querySelector('.focus-message-editor .question-composer-bar');
    const execution = row?.querySelector('.node-ask-execution');
    return panel?.offsetWidth === panelWidth && row && execution && (revising === null
      || row.hasAttribute('data-revising') === revising && execution.hasAttribute('data-question-revision') === revising);
  }, { panelWidth, revising });
}

async function assertActionRow(row, order) {
  const boxes = await Promise.all(order.map(selector => row.locator(selector).boundingBox()));
  for (const [i, box] of boxes.entries()) {
    assert.ok(box && box.width > 0 && box.height > 0, `${order[i]} has a hit area`);
    if (!i) continue;
    const previous = boxes[i - 1];
    assert.ok(previous.x + previous.width <= box.x + 1, `${order[i]} follows ${order[i - 1]}`);
    assert.ok(Math.abs(previous.y + previous.height / 2 - box.y - box.height / 2) <= 1,
      `${order[i]} and ${order[i - 1]} share one row`);
  }
}
async function checkChineseComposerRow(composer) {
  const row = composer.locator('.node-ask-actions');
  const order = ['.question-attach-button', '[data-web-toggle]', '[data-scholar-toggle]', bubbleAction,
    '[data-recall-toggle]', ...picker, '[data-ask-submit]'];
  await assertActionRow(row, order);
  const toggle = row.locator(bubbleAction);
  assert.equal(await toggle.getAttribute('aria-label'), '显示为聊天气泡');
  assert.equal((await toggle.innerText()).trim(), '', 'Only the bubble icon is painted in the action row');
  for (const [index, caption] of ['API · 本地', 'Agent 执行', '默认模型'].entries()) {
    const label = row.locator(picker[index]).getByText(caption, { exact: true });
    assert.ok(await label.isVisible(), `${caption} is visible`);
    assert.ok(await label.evaluate(element => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const rect = text.getBoundingClientRect(), bounds = element.getBoundingClientRect();
      return text.getClientRects().length === 1 && rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    }), `${caption} fits without an ellipsis`);
  }
  const hint = page.getByRole('tooltip', { name: '显示为聊天气泡', exact: true });
  await toggle.hover();
  await hint.waitFor();
  await page.mouse.move(1, 1);
  await hint.waitFor({ state: 'detached' });
  await row.locator('[data-scholar-toggle]').focus();
  await page.keyboard.press('Tab');
  assert.ok(await toggle.evaluate(button => document.activeElement === button), 'Tab moves directly from academic search to the bubble');
  await hint.waitFor();
  await toggle.click();
  await node.locator('[data-edit-question]').waitFor();
}

async function checkSharedComposerBar(row, submit, revising, reach) {
  const tools = ['[data-web-toggle]', '[data-scholar-toggle]', bubbleAction, '[data-recall-toggle]'];
  const order = [...(revising ? [] : ['.question-attach-button']), ...tools, ...picker,
    ...(revising ? ['[data-edit-cancel]'] : []), submit];
  await assertControlLayout(row, 'Shared composer controls', { required: order, singleRow: 'button' });
  await assertActionRow(row, order);
  const cancel = row.locator('[data-edit-cancel]');
  assert.equal(await cancel.count(), revising ? 1 : 0);
  if (revising) {
    const shape = await cancel.evaluate(button => {
      const send = button.nextElementSibling;
      return [button.textContent.trim(), send.matches('[data-edit-submit]'), button.offsetWidth, button.offsetHeight,
        send.offsetWidth, send.offsetHeight, getComputedStyle(button).borderRadius, button.querySelector('svg').getAttribute('width')];
    });
    assert.deepEqual(shape, ['', true, 32, 32, 32, 32, '50%', '16']);
  }
  assert.equal(await row.locator('[data-recall-toggle]').getAttribute('data-recall-on'), 'on');
  assert.equal(await row.locator('[data-recall-toggle]').getAttribute('data-recall-reach'), reach);
  const captionedButtons = [...picker, '[data-recall-toggle]', ...(revising ? ['[data-edit-cancel]'] : [])];
  const captions = await Promise.all(captionedButtons.map(selector => row.locator(selector).evaluate(button => {
    const label = button.querySelector('span:not([aria-hidden])');
    if (label?.checkVisibility() && label.getBoundingClientRect().width > 0) return label.innerText;
    if (!button.querySelector('svg')?.checkVisibility()) throw new Error('Hidden caption needs a visible icon');
    return '';
  })));
  for (const selector of ['[data-web-toggle]', '[data-scholar-toggle]']) {
    const toggle = row.locator(selector);
    const initial = await toggle.getAttribute('aria-pressed');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), initial === 'true' ? 'false' : 'true');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), initial);
  }
  for (const [trigger, menu] of [
    ['[data-recall-toggle]', '[data-recall-menu]'],
    ...picker.map(selector => [selector, '[data-model-picker-panel]']),
  ]) {
    await row.locator(trigger).click();
    await page.locator(menu).waitFor();
    await page.keyboard.press('Escape');
    await page.locator(menu).waitFor({ state: 'detached' });
  }
  return captions;
}

async function checkOverflow(composer, tools, popupPicker) {
  const more = composer.locator('.question-composer-more');
  await more.focus();
  await page.keyboard.press('Enter');
  const popup = page.locator('[data-question-tools-popup]');
  await popup.waitFor();
  await assertControlLayout(popup, 'Overflow actions share one row', { required: [...tools, ...(popupPicker ? picker : [])], singleRow: 'button' });
  assert.ok(await popup.locator('button:visible').first().evaluate(el => el === document.activeElement));
  const search = popup.locator('[data-web-toggle]');
  const pressed = await search.getAttribute('aria-pressed');
  await search.click();
  assert.notEqual(await search.getAttribute('aria-pressed'), pressed);
  await search.click();
  const menus = [['[data-recall-toggle]', '[data-recall-menu]']];
  if (popupPicker) menus.push(...picker.map(selector => [selector, '[data-model-picker-panel]']));
  for (const [button, panel] of menus) {
    await popup.locator(button).click();
    await page.locator(panel).waitFor();
    await page.keyboard.press('Escape');
    await page.locator(panel).waitFor({ state: 'detached' });
  }
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'detached' });
  assert.ok(await more.evaluate(el => el === document.activeElement), 'Keyboard focus returns to More');
  assert.equal(await composer.locator('textarea').inputValue(), 'Draft');
}

async function matchCanvasBarWidth(row, logicalWidth) {
  // The interface scales independently of the canvas. Match layout widths before both scale transforms.
  for (let attempt = 0; attempt < 3; attempt++) {
    const difference = logicalWidth - await row.evaluate(element => element.clientWidth);
    if (Math.abs(difference) <= 1) return;
    const width = await node.evaluate(element => element.offsetWidth) + difference;
    await page.evaluate(width => window.__store.setState(state => ({ nodes: state.nodes.map(n =>
      n.id === 'layout-draft' ? { ...n, width } : n) })), width);
    await settle();
  }
  assert.ok(Math.abs(await row.evaluate(element => element.clientWidth) - logicalWidth) <= 1,
    'Canvas and panel must be compared at equal available row widths');
}

async function checkIconHint(row, selector, previous) {
  const button = row.locator(selector);
  assert.equal((await button.innerText()).trim(), '', 'The compact control shows only its icon');
  const name = await button.getAttribute('aria-label');
  assert.ok(name);
  const hint = page.getByRole('tooltip', { name: await button.getAttribute('data-tooltip') || name, exact: true });
  await button.hover();
  await hint.waitFor();
  await page.mouse.move(1, 1);
  await hint.waitFor({ state: 'detached' });
  await row.locator(previous).focus();
  await page.keyboard.press('Tab');
  assert.ok(await button.evaluate(el => el === document.activeElement));
  await hint.waitFor();
}
async function check(surface, scenario, options, verify) {
  try {
    await assertControlLayout(surface, scenario, options);
    await verify?.();
    console.log('PASS', scenario);
  } catch (error) {
    console.error('FAIL', scenario, error);
    const geometry = await surface.evaluate(root => {
      const inspect = element => {
        if (!element) return null;
        const box = element.getBoundingClientRect(), style = getComputedStyle(element);
        return { x: box.x, y: box.y, width: box.width, height: box.height,
          offsetWidth: element.offsetWidth, clientWidth: element.clientWidth,
          cssWidth: style.width, display: style.display, fontSize: style.fontSize, zoom: style.zoom,
          containerType: style.containerType, gap: style.gap };
      };
      const row = root.matches('.question-composer-bar') ? root : root.querySelector('.question-composer-bar');
      const execution = row?.querySelector('.node-ask-execution');
      return { requestedPanelWidth: window.__ui?.getState().panelWidth,
        panel: inspect(root.closest('[data-focus-panel]')), row: inspect(row), execution: inspect(execution),
        revising: row?.hasAttribute('data-revising'), revisionPicker: execution?.hasAttribute('data-question-revision'),
        controls: [...(row?.querySelectorAll('button') ?? [])].map(button => ({
          label: button.getAttribute('aria-label') || button.textContent.trim(), ...inspect(button),
          captions: [...button.querySelectorAll('span:not([aria-hidden])')].map(caption => ({
            text: caption.textContent.trim(), ...inspect(caption),
          })),
        })) };
    }).catch(diagnosticError => ({ error: diagnosticError.message }));
    console.error('LAYOUT_DIAGNOSTIC', scenario, JSON.stringify(geometry));
    await mkdir('local-tests/layout-visibility', { recursive: true });
    const filename = scenario.replace(/[^a-z0-9.-]+/gi, '-');
    await page.screenshot({ path: `local-tests/layout-visibility/${filename}.png` });
    failures.push(error.message);
  }
}

try {
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
  await page.evaluate(async ({ api, catalog }) => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    ui.setSelectedModel(api);
    ui.setCanvasDetail('full');
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
  }, { api, catalog });
  for (const [width, lang, theme] of [[1440, 'en', 'light'], [390, 'zh', 'dark']]) {
    await page.setViewportSize({ width, height: 1000 });
    await appearance(lang, theme);
    const composer = page.locator('.landing-composer');
    await composer.locator('textarea').blur();
    await composer.click({ position: { x: 6, y: 12 } });
    assert.ok(await composer.locator('textarea:focus').count(), 'Landing composer padding accepts a click');
    await composer.locator('textarea').fill('Draft');
    await settle();
    await check(composer, `Landing composer / ${width} / ${theme} / ${lang}`,
      { required: requiredComposer('.landing-send') });
    await page.evaluate(() => window.__ui.getState().setMemoryManagerOpen(true));
    const search = page.locator('[data-memory-manager] [data-editor-frame="field"]');
    for (const [part, target, position] of [['padding', search, { x: 2, y: 10 }], ['icon', search.locator('svg')]]) {
      await search.locator('input').blur();
      await target.click({ position });
      assert.equal(await search.locator('input:focus').count(), 1, `${theme} memory search ${part}`);
    }
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const cases = [
    [360, 1, 'zh', 'dark', api], [400, 1, 'zh', 'dark', api], [460, .875, 'zh', 'dark', api],
    [520, .5, 'en', 'light', api], [648, 1, 'zh', 'light', localApi], [720, 1, 'en', 'light', api],
    [360, 1, 'en', 'light', agent], [460, 1.5, 'zh', 'dark', agent],
    [360, .75, 'en', 'dark', api, 24], [360, .75, 'zh', 'dark', api, 24, 0],
  ];
  for (const [width, zoom, lang, theme, model, bodySize = 16, bodyExponent = 1] of cases) {
    await appearance(lang, theme);
    const tall = zoom === 1.5;
    await page.evaluate(async ({ width, model, agent, bodySize, bodyExponent, tall }) => {
      const { useCanvasTypographyPreferences } = await window.__importLive('/src/lib/canvas-typography-preferences.ts');
      useCanvasTypographyPreferences.getState().setSettings({ bodySize, bodyExponent, summaryExponent: 0 });
      window.__store.getState().setNodes([{ id: 'layout-draft', type: 'thought', width, height: tall ? 480 : undefined,
        position: { x: 0, y: 0 }, data: { model, executionKind: model === agent ? 'codex' : 'api',
          agentOptions: model === agent ? { effort: 'high', fast: true } : undefined,
          question: '', response: '', responses: [], responseIndex: -1, isLoading: false, isEditing: true,
          questionEditor: 'canvas', detailLevel: 'full', isCollapsed: false, highlights: [], attachments: [] } }]);
    }, { width, model, agent, bodySize, bodyExponent, tall });
    const composer = node.locator('.node-question-composer');
    await composer.waitFor();
    await settle();
    // The initial React Flow fit runs when the first node's DOM is measured.
    await page.evaluate(zoom => window.__rf.setViewport({ x: 80, y: 140, zoom }, { duration: 1 }), zoom);
    // Reading typography commits after the canvas zoom gesture settles.
    await page.waitForFunction(() => !document.querySelector('.react-flow')?.hasAttribute('data-reading-zoom-pending'));
    const tools = ['.question-attach-button', '[data-recall-toggle]', bubbleAction];
    if (model !== agent) tools.push('[data-web-toggle]', '[data-scholar-toggle]');
    const compact = bodySize === 24;
    const popupPicker = compact && bodyExponent === 0;
    const required = ['textarea', '[data-ask-submit]', ...(popupPicker ? [] : picker), ...(compact ? ['.question-composer-more'] : tools)];
    const singleRow = '.question-composer-bar button';
    if (tall) {
      const area = await composer.locator('.question-composer-content').boundingBox();
      const input = await composer.locator('textarea').boundingBox();
      assert.ok(area.height > 400 && Math.abs(area.height - input.height) < 1, 'A tall card uses its full writing area');
    }
    if (width === 400) {
      await composer.locator('textarea').fill('');
      await settle();
      assert.equal(await composer.locator('[data-ask-submit]').isDisabled(), true);
      await check(composer, 'Empty canvas composer / 400 / zh / dark', { required, singleRow });
    }
    await composer.locator('textarea').fill('Draft');
    await settle();
    const cardWidth = (await node.boundingBox()).width;
    assert.ok(Math.abs(cardWidth - width * zoom) <= 1, `Expected ${width} at ${zoom}×, rendered ${cardWidth}px`);
    const active = composer.locator(`[data-node-execution-option="${model === agent ? 'codex' : 'api'}"]`);
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    await check(composer, `Canvas composer / ${width} / ${zoom} / ${bodySize}px / ${lang} / ${model}`, { required, singleRow }, async () => {
      assert.equal(await composer.locator('.question-composer-more').isVisible(), compact);
      if (compact) await checkOverflow(composer, tools, popupPicker);
      else {
        assert.equal(await node.locator(bubbleAction).count(), 1, 'One bubble command per question editor');
        assert.ok(await composer.locator(`[data-ask-toggles] ${bubbleAction}`).isVisible(), 'Bubble belongs to the auxiliary tools');
      }
      if (width === 648) await checkChineseComposerRow(composer);
    });
  }
  await page.evaluate(async () => {
    const { useCanvasTypographyPreferences } = await window.__importLive('/src/lib/canvas-typography-preferences.ts');
    useCanvasTypographyPreferences.getState().setSettings({ bodySize: 24, bodyExponent: 1, summaryExponent: 0 });
    window.__store.setState(({ nodes }) => ({ nodes: nodes.map(n => ({ ...n, data: { ...n.data, question: '原问题',
      response: '已有回答', responses: ['已有回答'], responseIndex: 0, isEditing: true, questionEditor: 'canvas' } })) }));
  });
  const revision = node.locator('.node-question-composer');
  await revision.locator('textarea').fill('Draft');
  await settle();
  await check(revision, 'Large type revision / cancel and submit stay in the bar', {
    required: ['textarea', '.question-composer-more', '[data-edit-cancel]', '[data-edit-submit]'], singleRow: '.question-composer-bar button',
  }, () => checkOverflow(revision, ['[data-web-toggle]', '[data-scholar-toggle]', bubbleAction, '[data-recall-toggle]'], true));

  await appearance('zh', 'dark');
  await page.evaluate(async () => {
    const { useCanvasTypographyPreferences } = await window.__importLive('/src/lib/canvas-typography-preferences.ts');
    useCanvasTypographyPreferences.getState().reset();
    const attachments = [
      { id: 'layout-image', type: 'image/png', name: '截图.png', size: 68,
        content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=' },
      { id: 'layout-pdf', type: 'application/pdf', name: '研究记录.pdf', size: 128, numPages: 1, content: '已提取的材料' },
    ];
    window.__store.setState(({ nodes }) => ({ nodes: nodes.map(node => ({ ...node,
      width: 360, height: 240, style: { width: 360, height: 240 },
      data: { ...node.data, question: '', response: '', responses: [], responseIndex: -1, attachments } })) }));
    await window.__rf.setViewport({ x: 80, y: 140, zoom: 1 }, { duration: 1 });
  });
  const fixed = node.locator('[data-thought-resized] .node-question-composer');
  const field = fixed.locator('textarea');
  await field.fill('请结合附件回答');
  await page.mouse.move(1, 1);
  await settle();
  await check(fixed, 'Fixed 360x240 canvas composer / attachments and recall', {
    singleRow: '.question-composer-bar button',
    required: [...requiredComposer('[data-ask-submit]'), '[data-recall-toggle]', '[data-web-toggle]', '[data-scholar-toggle]',
      '[data-question-attachment="layout-image"] [data-attachment-open]', '[data-question-attachment="layout-pdf"] [data-attachment-open]'],
  }, async () => {
    const bounds = await node.boundingBox();
    assert.ok(Math.abs(bounds.width - 360) < 1 && Math.abs(bounds.height - 240) < 1, 'The card retains its saved size');
    assert.equal(await fixed.locator('[data-ask-submit]').isEnabled(), true);
    assert.ok(await field.evaluate(input => {
      const box = input.getBoundingClientRect(), style = getComputedStyle(input);
      const scale = box.height / input.offsetHeight, line = parseFloat(style.lineHeight) * scale;
      const start = box.top + parseFloat(style.paddingTop) * scale;
      const end = start + line;
      const x = box.left + box.width / 2;
      return end <= box.bottom - parseFloat(style.paddingBottom) * scale + 1
        && [start + 1, end - 1].every(y => document.elementFromPoint(x, y) === input);
    }), 'One complete input line is visible and receives pointer hits');
  });
  const pdf = fixed.locator('[data-question-attachment="layout-pdf"]');
  const openFile = pdf.locator('[data-attachment-open]');
  await openFile.click();
  const attachmentDialog = page.locator('[data-attachment-details]');
  await attachmentDialog.waitFor();
  assert.equal(await attachmentDialog.locator('[data-attachment-name]').inputValue(), '研究记录');
  await page.keyboard.press('Escape');
  await attachmentDialog.waitFor({ state: 'detached' });
  await pdf.hover();
  await check(pdf, 'Fixed 360x240 canvas composer / open and remove attachment', {
    required: ['[data-attachment-open]', '[data-attachment-remove]'],
  }, async () => {
    await pdf.locator('[data-attachment-remove]').click();
    await pdf.waitFor({ state: 'detached' });
    assert.equal(await fixed.locator('[data-question-attachment="layout-image"] [data-attachment-open]').isVisible(), true);
    assert.equal(await field.inputValue(), '请结合附件回答');
  });
  await page.evaluate(() => window.__store.setState(({ nodes }) => ({ nodes: nodes.map(node => ({
    ...node, height: undefined, style: undefined, data: { ...node.data, attachments: [] },
  })) })));
  for (const [width, panelWidth, lang, theme] of [[1440, 520, 'zh', 'dark'], [1024, 380, 'en', 'light']]) {
    await page.setViewportSize({ width, height: 1000 });
    await appearance(lang, theme);
    await page.evaluate(panelWidth => {
      const store = window.__store;
      store.setState(({ nodes }) => ({ nodes: nodes.map(node => ({ ...node, data: { ...node.data, questionEditor: 'panel', isEditing: true } })) }));
      window.__ui.getState().setPanelOpen(true, 'layout-draft');
      window.__ui.getState().setPanelWidth(panelWidth);
    }, panelWidth);
    await waitForPanelComposer(panelWidth);
    const composer = page.locator('[data-focus-panel] .focus-message-editor');
    await composer.locator('textarea').fill('Panel draft');
    await settle();
    await check(composer, `Reading panel composer / ${panelWidth} / ${lang}`,
      { required: [...requiredComposer('[data-question-send]'), bubbleAction], singleRow: '.question-composer-bar button' }, async () => {
        assert.equal(await composer.locator(bubbleAction).count(), 1);
        assert.ok(await composer.locator(`[data-ask-toggles] ${bubbleAction}`).isVisible());
      });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const [panelWidth, lang, reach, targetBarWidth] of [
    // Font rounding at different CSS zooms puts the default ~447px bar on
    // opposite sides of the inner 192px query. Use a clear shared-width case.
    [520, 'zh', 'full', 460], [380, 'zh', 'full'], [480, 'en', 'light', 407], [570, 'en', 'full', 500],
  ]) {
    await appearance(lang, 'light');
    for (const revising of [false, true]) {
      if (targetBarWidth === 500 && !revising) continue;
      await page.evaluate(({ panelWidth, revising, model, reach }) => {
        const ui = window.__ui.getState();
        ui.setPanelWidth(panelWidth);
        ui.setPanelOpen(true, 'layout-draft');
        ui.setRecallEnabled(true);
        ui.setRecallReach(reach);
        window.__layoutSubmits = [];
        window.__store.setState(state => ({
          editQuestion: (id, text) => window.__layoutSubmits.push([id, text]),
          nodes: state.nodes.map(n => n.id !== 'layout-draft' ? n : { ...n,
          width: 580, data: { ...n.data, isEditing: true, questionEditor: 'panel', questionBubbleVersion: undefined,
            model, executionKind: 'api', recall: true, recallReach: reach, question: revising ? '已有问题' : '',
            response: revising ? '已有回答' : '', responses: revising ? ['已有回答'] : [], responseIndex: revising ? 0 : -1 },
        }) }));
      }, { panelWidth, revising, model: localApi, reach });
      await waitForPanelComposer(panelWidth, revising);
      const panel = page.locator('[data-focus-panel]');
      const composer = panel.locator('.focus-message-editor');
      const panelRow = composer.locator('.question-composer-bar');
      await composer.locator('textarea').fill('保留这份问题草稿');
      await settle();
      if (targetBarWidth) {
        const difference = targetBarWidth - await panelRow.evaluate(el => el.clientWidth);
        await page.evaluate(width => window.__ui.getState().setPanelWidth(width), panelWidth + difference);
        await waitForPanelComposer(panelWidth + difference, revising);
        await settle();
      }
      const size = targetBarWidth ? `${targetBarWidth}px bar` : `${panelWidth}px panel`;
      await check(composer, `Node and panel share one action row / ${size} / ${revising ? 'revision' : 'first ask'} / ${lang} / ${reach} recall`,
        { required: ['textarea', bubbleAction] }, async () => {
          const logicalWidth = await panelRow.evaluate(el => el.clientWidth);
          if (targetBarWidth) assert.equal(logicalWidth, targetBarWidth, 'Exercise the specified shared action-row width');
          else assert.equal(await panel.evaluate(el => el.offsetWidth), panelWidth);
          const panelSubmit = revising ? '[data-edit-submit]' : '[data-question-send]';
          const canvasSubmit = revising ? '[data-edit-submit]' : '[data-ask-submit]';
          const panelCaptions = await checkSharedComposerBar(panelRow, panelSubmit, revising, reach);
          if (panelWidth === 380 && revising) {
            await checkIconHint(panelRow, '[data-recall-toggle]', bubbleAction);
            await checkIconHint(panelRow, '[data-edit-cancel]', '[data-model-picker-trigger]');
          }
          await page.evaluate(() => window.__store.getState().setEditing('layout-draft', true, 'canvas'));
          const canvas = node.locator('.node-question-composer');
          const canvasRow = canvas.locator('.question-composer-bar');
          await canvas.locator('textarea').waitFor();
          await matchCanvasBarWidth(canvasRow, logicalWidth);
          // Opening or resizing the reader keeps the camera center, which can
          // move this fixture off screen before its hit areas are compared.
          await page.evaluate(() => {
            const flow = window.__rf, { zoom } = flow.getViewport();
            const bounds = flow.getNodesBounds(['layout-draft']);
            return flow.setViewport({ x: 80 - bounds.x * zoom, y: 140 - bounds.y * zoom, zoom }, { duration: 1 });
          });
          await page.waitForFunction(() => {
            const card = document.querySelector('.react-flow__node[data-id="layout-draft"]');
            const bounds = card?.getBoundingClientRect(), viewport = card?.closest('.react-flow')?.getBoundingClientRect();
            return bounds && viewport && Math.abs(bounds.left - viewport.left - 80) < 1
              && Math.abs(bounds.top - viewport.top - 140) < 1;
          });
          assert.equal(await canvas.locator('textarea').inputValue(), '保留这份问题草稿');
          const canvasCaptions = await checkSharedComposerBar(canvasRow, canvasSubmit, revising, reach);
          assert.deepEqual(canvasCaptions, panelCaptions, 'The same buttons retain their captions at equal widths');
          if (panelWidth === 380 && !revising) assert.deepEqual(panelCaptions.slice(0, 2), ['', ''], 'Minimum width uses source icons');
          await canvasRow.locator(canvasSubmit).click();
          if (revising) {
            await page.evaluate(() => window.__store.getState().setEditing('layout-draft', false));
            await panel.locator('[data-edit-question]').click();
          }
          await composer.locator('textarea').fill('从详情发送');
          await panelRow.locator(panelSubmit).click();
          assert.deepEqual(await page.evaluate(() => window.__layoutSubmits), [
            ['layout-draft', '保留这份问题草稿'], ['layout-draft', '从详情发送'],
          ], 'Each submit click dispatches its own draft exactly once');
        });
    }
  }
  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await settle();
    await check(page.locator('[data-canvas-header]'), `Canvas toolbar / ${width}`,
      { selector: 'button', required: ['[data-settings-entry]', '[data-toolbar-more]'] });
  }
  for (const [width, lang, theme] of [[320, 'en', 'light'], [390, 'zh', 'dark']]) {
    await page.setViewportSize({ width, height: 850 });
    await appearance(lang, theme);
    await page.evaluate(async lang => {
      const { buildExampleGraph } = await window.__importLive('/src/lib/example-graph.ts');
      const { nodes, edges } = buildExampleGraph(lang);
      const marked = nodes.find(n => n.data.highlights?.length);
      marked.data.highlights = [...marked.data.highlights, { id: 'layout-long-excerpt', at: '2099-01-01T12:00:00Z',
        text: lang === 'zh' ? '比较两种方法时，应先核对样本来源，再确认结论的适用条件。'
          : 'Compare both methods by checking where their samples came from and which conditions their conclusions apply to.' }];
      window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [] });
    }, lang);
    for (const [name, action] of [['highlights', 'setHighlightsOverviewOpen'], ['materials', 'setMaterialsOverviewOpen'], ['timeline', 'setTimelineOverviewOpen']]) {
      await page.evaluate(action => window.__ui.getState()[action](true), action);
      const dialog = page.locator(`[data-${name}-overview-dialog]`).getByRole('dialog');
      await dialog.getByRole('listitem').first().waitFor();
      const heading = dialog.locator('.overview-dialog-heading');
      const required = name === 'timeline' ? ['.overview-dialog-heading > button', 'input[type="range"]']
        : ['.overview-dialog-heading > button', 'button[aria-pressed="true"]', 'button[aria-pressed="false"]'];
      const singleRow = '.overview-dialog-title span, button, input, label, output';
      await check(heading, `${name} overview heading / ${width} / ${lang}`, { selector: 'button, input', required, singleRow }, async () => {
        const title = heading.locator('.overview-dialog-title .text-section');
        assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'The dialog title fits');
        if (name === 'timeline') {
          const slider = heading.getByRole('slider');
          const value = await slider.inputValue();
          await slider.focus();
          await page.keyboard.press(value === '0' ? 'End' : 'Home');
          assert.notEqual(await slider.inputValue(), value);
        } else {
          const sort = heading.locator('.overview-dialog-sort');
          await sort.nth(1).click();
          assert.equal(await sort.nth(1).getAttribute('aria-pressed'), 'true');
          await sort.first().click();
        }
        const inside = await dialog.evaluate(element => {
          const backdrop = element.parentElement;
          const bounds = backdrop.getBoundingClientRect(), panel = element.getBoundingClientRect();
          const scale = bounds.width / backdrop.offsetWidth;
          const padding = getComputedStyle(backdrop);
          return panel.left >= bounds.left + parseFloat(padding.paddingLeft) * scale - 1
            && panel.right <= bounds.right - parseFloat(padding.paddingRight) * scale + 1;
        });
        assert.ok(inside, name + ' overview respects its backdrop insets');
      });
      if (name === 'highlights') {
        const entry = dialog.getByRole('listitem').first();
        await check(entry, `Highlight row / ${width} / ${lang}`,
          { selector: 'input, button', required: ['input[type="checkbox"]', 'button'], singleRow: '.overview-highlight-excerpt' }, async () => {
            const excerpt = entry.locator('.overview-highlight-excerpt');
            // Keyboard hints need keyboard input after the preceding pointer clicks.
            await entry.getByRole('checkbox').focus();
            await page.keyboard.press('Tab');
            assert.ok(await excerpt.evaluate(el => el === document.activeElement), 'Tab moves from the checkbox to the excerpt');
            assert.ok(await excerpt.evaluate(el => el.scrollWidth > el.clientWidth), 'Fixture exercises a clipped excerpt');
            await page.getByRole('tooltip', { name: (await excerpt.textContent()).trim(), exact: true }).waitFor();
            await page.keyboard.press('ArrowRight');
            await page.waitForFunction(el => el.scrollLeft > 0, await excerpt.elementHandle(), { timeout: 3000 });
          });
        await entry.getByRole('checkbox').check();
        const field = dialog.locator('input[type="text"]');
        await check(field.locator('..'), `Selected highlight actions / ${width} / ${lang}`,
          { selector: 'input, button', required: ['input[type="text"]', 'button'] });
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
  }
  // Keep the consequences and both choices visible while a long excerpt scrolls.
  await page.setViewportSize({ width: 1280, height: 720 });
  await appearance('zh', 'light');
  const deletion = page.evaluate(async () => {
    const { confirmDeletion } = await window.__importLive('/src/lib/ui-store.ts');
    return confirmDeletion({
      title: '删除摘录',
      excerpt: Array.from({ length: 32 }, (_, i) => `第 ${i + 1} 行`).join('\n'),
      message: '删除后无法恢复此摘录。',
    });
  });
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  const choices = ['button:first-of-type', 'button:last-of-type'];
  for (const [width, height] of [[1280, 720], [320, 360]]) {
    await page.setViewportSize({ width, height });
    await settle();
    await check(confirm, `Delete excerpt / ${width}×${height}`, {
      selector: 'h3, p:last-of-type, button', required: ['h3', 'p:last-of-type', ...choices],
    }, async () => {
      const warning = confirm.locator('p').last();
      const excerpt = confirm.locator('p').first();
      assert.ok(await confirm.getByRole('button', { name: '删除', exact: true }).evaluate(el => el === document.activeElement));
      assert.equal(await warning.innerText(), '删除后无法恢复此摘录。');
      assert.ok(await warning.evaluate(el => el.scrollHeight <= el.clientHeight));
      assert.ok(await excerpt.evaluate(el => el.clientHeight > 0 && el.scrollHeight > el.clientHeight));
    });
  }
  await page.keyboard.press('Tab');
  await page.keyboard.press('End');
  await page.waitForFunction(() => {
    const el = document.activeElement;
    return el.matches('[role="alertdialog"] p') && el.scrollTop > 0;
  });
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  assert.equal(await deletion, false, 'Escape cancels deletion');

  await appearance('en', 'dark');
  await page.evaluate(async () => {
    document.documentElement.style.setProperty('--app-zoom', '1.5');
    const { confirmDialog } = await window.__importLive('/src/lib/ui-store.ts');
    void confirmDialog({ title: 'file'.repeat(60) + '.docx', message: 'Long message\n'.repeat(80),
      danger: true, confirmLabel: 'Discard and restart' });
  });
  await confirm.waitFor();
  await settle();
  await check(confirm, 'Long filename and message / 320×360 / 150%', { selector: 'button', required: choices }, async () => {
    assert.ok(await confirm.getByRole('button').first().evaluate(el => el === document.activeElement));
    for (const selector of ['h3', 'p']) {
      assert.ok(await confirm.locator(selector).evaluate(el => el.clientHeight > 0 && el.scrollHeight > el.clientHeight
        && el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().top >= 0));
    }
  });
  await page.setViewportSize({ width: 320, height: 240 });
  await settle();
  await check(confirm, 'Focused actions after a window resize / 320×240 / 150%', { selector: 'button', required: choices });
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  assert.deepEqual(errors, [], 'Browser errors');
  assert.equal(failures.length, 0, failures.join('\n\n'));
} finally {
  await browser.close();
}
