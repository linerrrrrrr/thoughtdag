// Measure the real Settings layout in a disposable browser profile.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { assertSettingsModal, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { assertPropertyDetail, propertyCatalog, selectProperty } from './fixtures/property-detail-contract.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

const { roles, measurement } = JSON.parse(readFileSync(new URL('../src/design-system/settings-spacing.json', import.meta.url)));
const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');

// Keep the existing single-line switches as the independent painted baseline.
async function assertCanvasSwitchSpacing(panel, controls, lang, width, options) {
  const heading = panel.locator(controls + ' > h4');
  const markers = ['data-wheel-pans', 'data-show-annotations', 'data-ask-in-toolbar', 'data-ask-on-selection'];
  const selectors = markers.map(marker => controls + ' .canvas-routing-toggle:has([' + marker + '])');
  const rows = selectors.map(selector => panel.locator(selector));
  const [wheel, notes] = rows;
  assertVisualGap('Canvas heading to first switch', await visualGap(heading, wheel, options), 21, 2);
  const first = await visualGap(heading, wheel.locator('label'), options);
  const checkTitles = async () => {
    const second = await visualGap(heading, notes.locator('label'), options);
    // Subtract distances from the same painted heading to compare the tops of both labels.
    assertVisualGap('Canvas switch title spacing', { gap: second.gap - first.gap }, 49, 2);
  };
  await checkTitles();
  for (let i = 1; i < rows.length; i++) {
    const distance = await visualGap(rows[i - 1], rows[i], options);
    assertVisualGap(markers[i - 1] + ' to ' + markers[i], distance, 29, 2);
    assertVisualGap('Registered switch spacing', distance, roles['switch-row'].px, measurement.tolerancePx);
  }
  const tip = panel.page().getByRole('tooltip');
  for (const row of rows) {
    const help = row.locator('[data-tooltip-toggle]');
    const toggle = row.getByRole('switch');
    const description = await toggle.getAttribute('aria-describedby');
    assert.ok(description && description === await help.getAttribute('aria-describedby'));
    assert.equal(await toggle.evaluate(el => document.getElementById(el.getAttribute('aria-describedby'))?.hidden), true);
    assert.equal(await row.locator('p:visible').count(), 0);
    const checked = await toggle.getAttribute('aria-checked');
    await help.click();
    await row.locator('[data-tooltip-toggle][aria-expanded="true"]').waitFor();
    assert.equal(await tip.innerText(), await help.getAttribute('data-tooltip'));
    const box = await tip.boundingBox();
    const hiddenLabels = await panel.locator(controls + ' :is(h4, label, [role="switch"])').evaluateAll((items, tip) =>
      items.filter(item => {
        const rect = item.getBoundingClientRect();
        return rect.left < tip.x + tip.width && rect.right > tip.x &&
          rect.top < tip.y + tip.height && rect.bottom > tip.y;
      }).map(item => item.innerText || item.id), box);
    assert.deepEqual(hiddenLabels, [], 'Help keeps the heading, labels and switches visible');
    await panel.page().keyboard.press('Escape');
    await row.locator('[data-tooltip-toggle][aria-expanded="false"]').waitFor();
    await tip.waitFor({ state: 'hidden' });
    assert.equal(await toggle.getAttribute('aria-checked'), checked);
  }

  if (lang === 'zh' && width === 1440) {
    // Compress the visible interval without changing any spacing token or grid track.
    const compressed = await panel.page().addStyleTag({ content: selectors[1] + ' label { transform: translateY(-12px) !important; }' });
    try {
      await assert.rejects(checkTitles(), /Canvas switch title spacing: painted gap/);
    } finally {
      await compressed.evaluate(el => el.remove());
    }
  }
}

const browser = await chromium.launch({ executablePath });
try {
  const page = await browser.newPage({
    deviceScaleFactor: 2, viewport: { width: 1440, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(12000);
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
    if (url.pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(url.pathname);
      return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    }
    return url.origin === appUrl.origin ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = {
      canvasWorkspace: async () => 'D:/Fixture',
      models: async runtime => ({ installed: runtime === 'codex', models: runtime === 'codex'
        ? [{ id: 'fixture', name: 'Fixture', provider: 'test', efforts: ['low', 'high'] }] : [] }),
    };
  });
  await page.goto(appUrl.href, { timeout: 60000 });
  await page.waitForFunction(() => window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
  });
  await openSettingsSection(page, 'general');
  await page.evaluate(() => document.fonts.ready);
  const panel = await assertSettingsModal(page);
  const propertyRoutes = await propertyCatalog(page);
  // A simultaneous change to the registry and generated CSS must not rewrite
  // the browser's reference for the approved settings density.
  const expected = {
    hint: 4, heading: 8, row: 16, section: 40,
    'field-hint': 8, 'text-hint': 12, 'switch-hint': 13,
    'field-heading': 12, 'text-heading': 16, 'switch-heading': 21,
    'mixed-row': 20, 'text-row': 24, 'switch-control': 22, 'status-row': 28,
    'switch-row': 29, 'section-heading': 24, 'slider-row': 24,
  };
  const { scale, computed } = await panel.evaluate((el, names) => {
    const style = getComputedStyle(el);
    return {
      scale: el.currentCSSZoom,
      computed: Object.fromEntries(names.map(role =>
        [role, parseFloat(style.getPropertyValue('--settings-space-' + role))])),
    };
  }, Object.keys(roles));
  assert.deepEqual(computed, expected, 'Settings spacing baseline in logical pixels');
  assert.ok(0 < computed.hint && computed.hint < computed.heading &&
    computed.heading < computed.row && computed.row < computed['slider-row'] && computed['slider-row'] < computed.section,
  'Consecutive sliders need more space than ordinary fields and less than separate sections');

  for (const [name, px] of Object.entries(expected)) assert.equal(px, roles[name].px);
  const scroll = panel.locator('.settings-page-scroll');
  const gap = async (label, role, before, after, divider, options = {}) => {
    const result = await visualGap(panel.locator(before), panel.locator(after), {
      scale, scroll, divider: divider && panel.locator(divider), ...options,
    });
    assertVisualGap(label, result, typeof role === 'string' ? expected[role] : role, measurement.tolerancePx);
    return result.gap;
  };
  const shots = 'local-tests/settings-spacing';
  mkdirSync(shots, { recursive: true });
  for (const [width, height, lang, theme] of [
    [1440, 900, 'zh', 'light'], [1440, 900, 'en', 'dark'],
    [390, 700, 'zh', 'dark'], [390, 700, 'en', 'light'],
  ]) {
    await page.setViewportSize({ width, height });
    await openSettingsSection(page, 'visual');
    await panel.locator('[data-appearance-lighting] button').filter({ has: page.locator('[data-lighting="' + theme + '"]') }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    await openSettingsSection(page, 'general');
    await panel.locator('[data-menu-language]').getByRole('button', { name: lang === 'zh' ? '中文' : 'English' }).click();
    const interfaceHeading = '[data-interface-preferences] > section:first-of-type > h4';
    const controls = '[data-interface-preferences] > section:nth-of-type(2)';
    assert.equal(await panel.locator(interfaceHeading).innerText(), lang === 'zh' ? '界面' : 'Interface');
    const stackedFields = width === 390;
    const controlRow = stackedFields ? 'mixed-row' : 'row';
    const headingToControl = stackedFields ? 'text-heading' : 'field-heading';
    await gap('Interface heading and first row', headingToControl, interfaceHeading, '[data-menu-language]');
    const fieldGap = await gap('Language and zoom rows', controlRow, '[data-menu-language]', '[data-appearance-zoom]');
    assertVisualGap('Framed controls and stacked labels', { gap: fieldGap }, stackedFields ? 20 : 16, 2);
    const zoomRow = panel.locator('[data-appearance-zoom]');
    assert.equal(await zoomRow.locator('.settings-field-hint').count(), 0);
    const resetZoom = zoomRow.getByRole('button', { name: lang === 'zh' ? '恢复 100%' : 'Reset to 100%' });
    assert.ok(await resetZoom.evaluate(button => parseFloat(getComputedStyle(button).borderTopWidth) > 0),
      'Reset zoom keeps its border at 100%');
    const headingDivider = { beforeLine: expected.section / 2, afterLine: expected['section-heading'] };
    await gap('Interface and controls sections', headingDivider, '[data-appearance-zoom]', controls + ' h4', controls);
    if (width === 1440 && lang === 'zh') {
      const transparent = await page.addStyleTag({ content: controls + ' { border-top-color: transparent !important; }' });
      try {
        await assert.rejects(gap('Invisible divider', headingDivider, '[data-appearance-zoom]', controls + ' h4', controls),
          /No visible pixels/);
      } finally {
        await transparent.evaluate(el => el.remove());
      }
    }
    await page.screenshot({ path: shots + '/' + width + '-' + lang + '-' + theme + '.png' });

    await assertCanvasSwitchSpacing(panel, controls, lang, width, { scale, scroll, glyphOverhang: true });

    await openSettingsSection(page, 'providers');
    const modeToHeading = await visualGap(panel.locator('.connection-mode'), panel.locator('[data-pref="chat"] h4'), { scale, scroll });
    assertVisualGap('Answer mode divider and first default', modeToHeading, expected['section-heading'], measurement.tolerancePx);
    await gap('First default and model group', 'field-heading', '[data-pref="chat"] h4', '[data-pref="chat"] .connection-sheet');
    await openSettingsSection(page, 'accounts');
    await gap('Subscription title and sign-in status', 'field-heading',
      '[data-source-group="thought"] .connection-heading', '[data-source-group="thought"] .connection-empty');
    await openSettingsSection(page, 'apis');
    const services = panel.locator('[data-api-preset]');
    const columns = await panel.locator('.api-services').evaluate(el => {
      const top = el.firstElementChild.getBoundingClientRect().top;
      return [...el.children].filter(item => Math.abs(item.getBoundingClientRect().top - top) < 1).length;
    });
    const serviceGap = await visualGap(services.first(), services.nth(columns), { scale, scroll });
    assertVisualGap('API service rows', serviceGap, expected.heading, measurement.tolerancePx);
    await openSettingsSection(page, 'office');
    await gap('Office mode heading and scope', 8, '.office-settings-title', '.office-settings-title + p');
    await openSettingsSection(page, 'code');
    const python = '[data-code-settings]';
    const hint = python + ' .settings-field-hint', actions = python + ' .editor-actions';
    await gap('Python heading to path', 12, python + ' h4', '[data-default-python]');
    await gap('Python path to hint', 8, '[data-default-python]', hint);
    await gap('Python hint to actions', 20, hint, actions);
    await gap('Python actions to scope', 20, actions, python + ' > p:last-child');
    await openSettingsSection(page, 'agents');
    await panel.locator('[data-agent-connection-status]:not([data-agent-connection-status="pending"])').waitFor();
    await gap('Tool tabs and first tool', 'row', '[data-agent-connection-status]', '[data-agent-default-settings]');
    // Exercise both visible boundaries without requesting a real permission.
    const notifications = '[data-agent-notifications]';
    await panel.locator(notifications).waitFor();
    const permission = await panel.locator(notifications).getAttribute('data-agent-notifications');
    await gap('Notification control and explanation', permission === 'default' ? 8 : 12,
      notifications + ' .settings-field-row', notifications + ' p');
    const other = permission === 'default' ? 'denied' : 'default';
    const descriptor = await page.evaluateHandle(() => Object.getOwnPropertyDescriptor(Notification, 'permission'));
    try {
      await page.evaluate(value => {
        Object.defineProperty(Notification, 'permission', { value, configurable: true });
        window.dispatchEvent(new Event('focus'));
      }, other);
      await panel.locator('[data-agent-notifications="' + other + '"]').waitFor();
      await gap('Alternate notification state and explanation', other === 'default' ? 8 : 12,
        notifications + ' .settings-field-row', notifications + ' p');
    } finally {
      await page.evaluate(original => {
        Object.defineProperty(Notification, 'permission', original);
        window.dispatchEvent(new Event('focus'));
      }, descriptor);
      await descriptor.dispose();
    }
    await panel.locator('[data-agent-scope="canvas"]').click();
    await gap('Current canvas and workspaces', 'row',
      '[data-agent-connection-status]', '[data-agent-connection-settings]');
    await gap('Agent and permission summary', 'text-hint',
      '[data-agent-permission-chip] .agent-copy > :first-child', '[data-agent-permission-summary]');
    const agentGroups = panel.locator('[data-agent-connection-settings] > *');
    assert.equal(await agentGroups.count(), 3);
    assert.equal(await panel.locator('[data-agent-rules] [data-open-agent-rules]').count(), 1);
    for (let i = 1; i < 3; i++) {
      const result = await visualGap(agentGroups.nth(i - 1), agentGroups.nth(i), { scroll, scale });
      assertVisualGap('Agent cards ' + i, result, expected.section / 2, measurement.tolerancePx);
    }
    const rule = '[data-agent-rules] .agent-copy';
    await gap('File icon and rules description', 12, rule + ' > :first-child', rule + ' > :last-child');
    const permissionChip = panel.locator('[data-agent-permission-chip]').first();
    await permissionChip.click();
    const options = panel.locator('.agent-permission-option .agent-copy');
    const first = options.first(), second = options.nth(1);
    const optionGap = (a, b) => visualGap(a, b, { scale, scroll, glyphOverhang: true });
    assertVisualGap('Permission name to explanation',
      await optionGap(first.locator('> :first-child'), first.locator('> :last-child')), lang === 'zh' ? 12 : 11, 2);
    assertVisualGap('Explanation to next permission',
      await optionGap(first.locator('> :last-child'), second.locator('> :first-child')), stackedFields ? 26 : 16, 2);
    await permissionChip.click();
    await openSettingsSection(page, 'tools');
    const memory = '[data-picker-caps] + .settings-field-section';
    const memoryGroups = ['Explicit context', 'Recall', 'Long-term memory'];
    await panel.locator(memory).waitFor();
    const statuses = '[data-picker-caps] > .settings-field-row:has(.settings-field-status)';
    // Two read-only text rows retain the minimum control height in the desktop grid.
    await gap('Search and vision status rows', stackedFields ? 'status-row' : 34,
      statuses + ':first-child', statuses + ':last-child');
    const statusDivider = { beforeLine: stackedFields ? 24 : 30, afterLine: expected['section-heading'] };
    assert.equal(await panel.locator(memory + ' > .canvas-routing-toggle').count(), memoryGroups.length);
    const explicit = memory + ' > .canvas-routing-toggle:has([data-explicit-context-only])';
    await gap('Explicit context label to inline hint', 'switch-hint', explicit + ' label', explicit + ' p', undefined, { glyphOverhang: true });
    for (let index = 0; index < memoryGroups.length; index++) {
      const current = memory + ` > .canvas-routing-toggle:nth-child(${index + 1})`;
      const previous = index ? memory + ` > .canvas-routing-toggle:nth-child(${index})` : '[data-picker-caps]';
      await gap(index ? memoryGroups[index - 1] + ' and ' + memoryGroups[index] : 'Tools and memory settings',
        index ? 'switch-row' : statusDivider, previous, current, index ? undefined : memory);
    }
    await gap('Memory settings and manager', 29, memory + ' > .canvas-routing-toggle:nth-child(3)',
      memory + ' [data-picker-memory]');
    await openSettingsSection(page, 'judge');
    const toggle = panel.locator('[data-picker-judge-toggle]');
    if (await toggle.getAttribute('aria-checked') === 'false') await toggle.click();
    await gap('Decision-model toggle and configuration', 'section',
      '[data-picker-judge-row]', '[data-judge-body]', '[data-judge-settings]');
    await openSettingsSection(page, 'visual');
    const themeActions = '[data-visual-theme-actions]';
    const effects = '[data-visual-effects]';
    const shadows = '[data-node-shadow-options]';
    const selectionShadows = '[data-selection-shadow-options]';
    await gap('Theme heading and first row', headingToControl, '[data-visual-theme] > h4', '[data-appearance-lighting]');
    await gap('Theme and paper rows', controlRow, '[data-appearance-lighting]', '[data-appearance-paper]');
    await gap('Paper and theme preview', 'row', '[data-appearance-paper]', themeActions);
    await gap('Theme and effects sections', headingDivider, themeActions, effects + ' > h4', effects);
    await gap('Effects heading and node shadows', headingToControl, effects + ' > h4', shadows);
    await gap('Node shadows and selection effect', controlRow, shadows, selectionShadows);
    await gap('Selection effect and save scope', 'mixed-row', selectionShadows, '[data-visual-scope]');
    await gap('Save scope and comparison action', 'mixed-row', '[data-visual-scope]', '[data-visual-actions]');
    await openSettingsSection(page, 'demoCanvas');
    await panel.locator('[data-overview-upload]:enabled').waitFor();
    await gap('Overview sample heading and upload target', 'row', '[data-group="overview"] .overview-group-head', '.overview-upload');
    await gap('Overview library heading and first card', 'row', '[data-group="library"] .overview-group-head',
      '[data-group="library"] .overview-slot:first-child .overview-card');
    await openSettingsSection(page, 'nodes');
    // The selected property now intentionally survives section navigation.
    // Return through the real Back control before checking the overview layout.
    if (await panel.locator('[data-rule-back]').isVisible()) await panel.locator('[data-rule-back]').click();
    const inputLayout = '[data-connection-layout-settings]';
    const typeGroup = '[data-canvas-typography-settings]';
    await gap('Detail and input layout controls', 'switch-control', '.settings-node-detail', inputLayout);
    const rulerOptions = '[data-ruler-appearance]';
    await gap('Input layout and ruler choices', 'switch-control', inputLayout, rulerOptions);
    await gap('Ruler choices and property overview', 'section', rulerOptions, typeGroup + ' .property-overview-map__heading', typeGroup);
    if (stackedFields) {
      await gap('Stacked detail legend', 13, '.settings-node-detail legend', '.settings-node-detail [role=radiogroup]');
      await gap('Stacked property map heading', 16, '.property-overview-map__heading h3', '.property-overview-map__scopes');
    }
    const chooseRuler = style => panel.locator(`${rulerOptions} [data-ruler-sample="${style}"]`).click();
    await chooseRuler('dual-track');
    await gap('Ruler choices and width', controlRow, rulerOptions, '[data-ruler-width]');
    const overview = panel.locator('[data-rule-overview]');
    await overview.locator('[data-rule-scene="canvas"]').click();
    const diagram = overview.locator('[data-rule-hot="ruler"] [data-ruler-sample]');
    assert.equal(await diagram.getAttribute('data-ruler-sample'), 'dual-track');
    const dualSample = panel.locator(`${rulerOptions} [data-ruler-sample="dual-track"]`);
    for (const size of ['4', '6', '9']) {
      await panel.locator('[data-ruler-width] select').selectOption(size);
      assert.deepEqual(await diagram.locator('g > rect[y="8"]').evaluateAll(rails => rails.map(r => r.getAttribute('width'))), [size, size]);
      assert.deepEqual(await dualSample.locator('g > rect[y="3"]').evaluateAll(rails => rails.map(r => r.getAttribute('width'))),
        ['6', '6'], 'Changing the active width must not redraw the built-in preset');
    }
    await chooseRuler('dual-track');
    assert.equal(await panel.locator('[data-ruler-width] select').inputValue(), '6');
    for (const style of ['number', 'number-line']) {
      await chooseRuler(style);
      assert.equal(await diagram.getAttribute('data-ruler-sample'), style);
      assert.equal(await panel.locator('[data-ruler-width]').count(), 0);
    }
    for (const scene of ['node', 'canvas', 'interface']) {
      await overview.locator(`[data-rule-scene="${scene}"]`).click();
      assert.equal(await overview.getAttribute('data-rule-overview'), scene);
      assert.equal(await overview.locator('[data-rule-family]').count(), 6);
      assert.equal(await panel.locator('.canvas-type-workspace').count(), 0);
      assert.ok(await overview.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'The diagram fits the settings column');
      await overview.screenshot({ path: shots + '/map-' + scene + '-' + width + '-' + lang + '-' + theme + '.png' });
    }
    await overview.locator('[data-rule-scene="node"]').click();
    await overview.locator('[data-rule-family=reading]').click();
    assert.ok(await panel.locator('[data-rule-detail="reading"]').evaluate(el => el === document.activeElement));
    await panel.locator('[data-rule-back]').click();
    const callout = overview.locator('[data-rule-family="reading"]');
    assert.ok(await callout.evaluate(el => el === document.activeElement), 'Back returns focus to the same part of the map');
    await callout.press('Enter');
    const selectedProperty = await panel.locator('[data-property-detail]').getAttribute('data-property-detail');
    const selectedRoute = propertyRoutes.find(route => route.id === selectedProperty);
    await assertPropertyDetail(page, selectedRoute);
    const editor = panel.locator('[data-function-curve-editor]');
    const text = editor.locator('textarea');
    if (!await text.isVisible()) await editor.locator('[aria-controls][aria-expanded]').click();
    const reset = editor.getByRole('button', { name: lang === 'zh' ? '恢复默认函数' : 'Restore default function' });
    const plot = editor.locator('.function-curve-editor__plot');
    for (const size of [320, 520, 780]) {
      // Size the content column independently of dialog chrome and UI density.
      await panel.locator('.settings-page-scroll').evaluate((el, width) => {
        el.style.width = width + 'px';
        el.style.maxWidth = '100%';
      }, size);
      for (const expression of ['1+z^2', 'pow(z,', Array(22).fill('z').join('+'), 'pw(z,.04,.8,.12,1,.25,3,.5,4,1,7,1.5,8,2,9)']) {
        await text.fill(expression);
        const overflow = await editor.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          return [...el.querySelectorAll('*')].filter(child => {
            const box = child.getBoundingClientRect();
            return box.width > 1 && box.right > bounds.right + 1 && !child.closest('svg');
          }).map(child => child.className || child.tagName);
        });
        assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          [size, lang, theme, expression, ...overflow].join(' '));
        assert.ok(await plot.isVisible() && await reset.isVisible());
        assert.equal(await text.getAttribute('aria-invalid'), String(expression === 'pow(z,'));
        await assertPropertyDetail(page, selectedRoute, { expanded: true });
      }
      await reset.click();
      await editor.screenshot({ path: shots + '/function-' + size + '-' + width + '-' + lang + '-' + theme + '.png' });
    }
    await panel.locator('.settings-page-scroll').evaluate(el => { el.style.width = ''; el.style.maxWidth = ''; });
    await panel.locator('[data-rule-back]').click();
    await overview.locator('[data-rule-scene="canvas"]').click();
    await overview.locator('[data-rule-family="edges"]').click();
    const property = panel.locator('[data-rule-property]');
    assert.equal(await property.locator('option').count(), 4);
    await property.selectOption('edgeLabel');
    assert.ok(await panel.locator('[data-rule-sample=edgeLabel]').isVisible());
    await assertPropertyDetail(page, propertyRoutes.find(route => route.id === 'edgeLabel'));
    await panel.screenshot({ path: shots + '/edge-parts-' + width + '-' + lang + '-' + theme + '.png' });
    // The sample column uses bare text. Its measurement marker must span the
    // same visual distance as the text-only setting, including preview scaling.
    for (const [sample, px] of [['hint', 12], ['heading', 16], ['row', 24], ['section', 40]]) {
      const id = 'settings-' + sample;
      const detail = await selectProperty(page, id, propertyRoutes);
      const example = detail.locator('[data-rule-sample="' + id + '"]');
      await example.scrollIntoViewIfNeeded();
      const fit = Number(await detail.locator('[data-property-preview]').getAttribute('data-preview-fit'));
      const painted = await visualGap(example.locator('> :first-child > :last-child'),
        example.locator('> :last-child > :first-child'), { scale: scale * fit, glyphOverhang: true });
      assertVisualGap('Settings preview ' + sample, painted, px, 2);
    }
    await openSettingsSection(page, 'edges');
    const groups = '[data-routing-settings] > section';
    await gap('Curve and obstacle avoidance sections', 'section', groups + ':first-of-type',
      groups + ':nth-of-type(2) .settings-route-controls', groups + ':nth-of-type(2)');
    const parameters = ['curvature', 'endpoint-perpendicularity', 'lead-length', 'clearance'];
    const label = name => '[data-routing-' + name + '] label[for]';
    const slider = name => '[data-routing-' + name + '] input[type="range"]';
    const readings = [];
    await gap('Mode legend and choices', 'field-heading', '[data-routing-mode] legend', '[data-routing-mode] [role=radiogroup]');
    await gap('Mode intro and legend', 20, '.routing-intro', '[data-routing-mode] legend');
    if (stackedFields) await gap('Stacked routing reset', 12, '.routing-intro p', '.routing-intro button');
    const stacked = await panel.locator('[data-routing-preview]').evaluate(el =>
      el.getBoundingClientRect().bottom <= el.parentElement.querySelector('.routing-parameters').getBoundingClientRect().top);
    await gap('First parameter', 'row', stacked ? '[data-routing-preview]' : '[data-routing-mode] [role=radiogroup]',
      label('curvature'));
    for (const [i, name] of parameters.entries()) {
      readings.push(await gap(name + ' label and rail', 'heading', label(name), slider(name), undefined, { secondTrack: true }));
      const thumb = await visualGap(panel.locator(label(name)), panel.locator(slider(name)), { scale, scroll });
      assert.ok(thumb.gap > 0, name + ' thumb must clear the title');
      if (i === 1 || i === 2) {
        readings.push(await gap(name + ' after previous rail', 'slider-row', slider(parameters[i - 1]), label(name),
          undefined, { firstTrack: true }));
      }
    }
    await gap('Avoidance switch and clearance', 'row', '[data-routing-avoid]', '[data-routing-clearance]');
    if (stacked) {
      await gap('Clearance rail and diagram', 'row', slider('clearance'), groups + ':last-of-type figure',
        undefined, { firstTrack: true });
    }
    console.log('Routing gaps (logical px)', width, lang, readings.map(px => px.toFixed(1)));
    const parametersPanel = panel.locator('.routing-parameters');
    await parametersPanel.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const area = await parametersPanel.boundingBox();
    const pad = 12 * scale;
    await page.screenshot({
      path: shots + '/routing-' + width + '-' + lang + '-' + theme + '.png',
      clip: { x: area.x - pad, y: area.y - pad, width: area.width + 2 * pad, height: area.height + 2 * pad },
    });
    // Layout and hit testing are separate contracts. Check the usable slider,
    // including the top and bottom strips, after scrolling each row into view.
    const fields = panel.locator('[data-routing-settings] .canvas-routing-value');
    assert.equal(await fields.count(), parameters.length);
    const column = await fields.first().locator('.canvas-routing-number').boundingBox();
    for (const row of await fields.all()) {
      await row.scrollIntoViewIfNeeded();
      const result = await row.evaluate((el, scale) => {
        const rect = selector => el.querySelector(selector).getBoundingClientRect();
        const number = rect('.canvas-routing-number'), help = rect('button');
        const slider = el.querySelector('input[type="range"]'), track = slider.getBoundingClientRect();
        const label = el.querySelector('label[for]'), title = label.getBoundingClientRect();
        const size = parseFloat(getComputedStyle(el).getPropertyValue('--spacing-control-size')) * scale;
        const hit = (x, y) => document.elementFromPoint(x, y);
        const center = track.left + track.width / 2;
        return {
          left: number.left, right: number.right,
          aligned: Math.abs(number.top - help.top) < 1 && Math.abs(number.bottom - help.bottom) < 1,
          controls: Math.min(help.width, help.height, number.height) >= size - 1 && track.right <= help.left &&
            help.right <= number.left && hit(help.left + 2, help.top + 2)?.closest('button') === el.querySelector('button'),
          draggable: [1, size / 2, size - 1].every(d => hit(center, track.bottom - d) === slider),
          title: hit(title.left + 2, title.bottom - 1) === label,
        };
      }, scale);
      assert.ok(Math.abs(result.left - column.x) < 1 && Math.abs(result.right - column.x - column.width) < 1,
        'Percent and pixel fields occupy the same column');
      assert.ok(result.aligned && result.controls && result.draggable && result.title, JSON.stringify(result));
    }
    const bend = panel.locator('[data-routing-curvature]');
    if (width === 1440 && lang === 'zh') {
      // Reproduce excess leading without changing the label or range rectangles.
      const title = panel.locator(label('curvature'));
      const track = bend.getByRole('slider');
      const before = [await title.boundingBox(), await track.boundingBox()];
      await title.evaluate(el => {
        const span = document.createElement('span');
        span.style.cssText = 'position: relative; top: -6px';
        span.append(...el.childNodes);
        el.append(span);
      });
      try {
        assert.deepEqual([await title.boundingBox(), await track.boundingBox()], before);
        await assert.rejects(gap('Excess leading', 'heading', label('curvature'), slider('curvature'), undefined,
          { secondTrack: true }), /painted gap/);
      } finally {
        await title.evaluate(el => el.firstElementChild.replaceWith(...el.firstElementChild.childNodes));
      }
    }
    assert.equal(await bend.locator('.settings-field-hint:visible').count(), 0);
    const bendInput = bend.getByRole('spinbutton');
    await bend.locator('label[for]').click();
    assert.ok(await bendInput.evaluate(el => el === document.activeElement), 'Label clicks focus the number');
    const originalBend = await bendInput.inputValue();
    await bendInput.fill('101');
    await gap('Routing number and error', 'hint', '[data-routing-curvature] .canvas-routing-number', '[data-routing-curvature] .settings-field-hint[data-invalid]');
    await gap('Routing error and next title', 'slider-row', '[data-routing-curvature] [data-invalid]',
      label('endpoint-perpendicularity'));
    await bend.locator('[data-invalid]').click({ position: { x: 4, y: 4 } });
    assert.equal(await bendInput.inputValue(), '101', 'Reading the error cannot move the slider');
    await bendInput.fill(originalBend);
    const mode = panel.locator('[data-routing-mode]');
    await mode.locator('label:has(input[value="orthogonal"])').click();
    await gap('Corner radius rail and straight length', 'slider-row', slider('corner-radius'), label('lead-length'),
      undefined, { firstTrack: true });
    await mode.locator('label:has(input[value="curve"])').click();
    assert.ok(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Settings content fits the viewport width');
    await openSettingsSection(page, 'highlights');
    const prompt = '[data-highlight-prompt]';
    await gap('Branch prompt heading', 'text-heading', prompt + ' h4', prompt + ' > p');
    await gap('Branch prompt input', 'mixed-row', prompt + ' > p', prompt + ' textarea');
    await gap('Branch prompt hint', 'field-hint', prompt + ' textarea', prompt + ' .settings-field-hint');
    await gap('Branch prompt actions', 'mixed-row', prompt + ' .settings-field-hint', prompt + ' .editor-actions');
    assert.ok(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Prompt and actions fit the settings column');
    await panel.screenshot({ path: shots + '/highlight-prompt-' + width + '-' + lang + '-' + theme + '.png' });
    console.log('PASS settings spacing', width, height, lang, theme, expected);
  }
  assert.deepEqual(errors, [], 'Settings must render without page errors');
  assert.deepEqual(writes, [], 'Viewing settings must not submit configuration');
} finally {
  await browser.close();
}
