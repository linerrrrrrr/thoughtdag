// Measure the real Settings layout in a disposable browser profile.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { assertSettingsModal, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { assertPropertyDetail, propertyCatalog } from './fixtures/property-detail-contract.mjs';

const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');

const browser = await chromium.launch({ executablePath });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce',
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
  await page.goto(appUrl.href);
  await page.waitForFunction(() => window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
  });
  await openSettingsSection(page, 'general');
  await page.evaluate(() => document.fonts.ready);
  const panel = await assertSettingsModal(page);
  const propertyRoutes = await propertyCatalog(page);
  const { scale, expected } = await panel.evaluate(el => {
    const style = getComputedStyle(el);
    const roles = ['hint', 'heading', 'row', 'section'];
    return {
      scale: Number(style.getPropertyValue('--ui-scale')),
      expected: Object.fromEntries(roles.map(role =>
        [role, parseFloat(style.getPropertyValue('--settings-space-' + role))])),
    };
  });
  assert.ok(0 < expected.hint && expected.hint < expected.heading &&
    expected.heading < expected.row && expected.row < expected.section,
  'Hint, heading, row and section spacing must form a visible hierarchy');

  // Geometry is in viewport pixels. Remove the UI scale and any divider
  // thickness to measure the amount of empty space in layout CSS pixels.
  const gap = async (label, role, before, after, divider) => {
    await Promise.all([
      panel.locator(before).waitFor(), panel.locator(after).waitFor(),
      ...(divider ? [panel.locator(divider).waitFor({ state: 'attached' })] : []),
    ]);
    // Status text can reflow between protocol calls. Read both edges together.
    const { top, bottom, border } = await panel.evaluate((root, { before, after, divider }) => ({
      top: root.querySelector(before)?.getBoundingClientRect().toJSON(),
      bottom: root.querySelector(after)?.getBoundingClientRect().toJSON(),
      border: divider ? parseFloat(getComputedStyle(root.querySelector(divider)).borderTopWidth) : 0,
    }), { before, after, divider });
    assert.ok(top && bottom, label + ' requires both elements to be visible');
    const actual = (bottom.y - top.y - top.height) / scale - border;
    assert.ok(Math.abs(actual - expected[role]) < 0.25,
      label + ': expected ' + expected[role] + ' CSS px, got ' + actual.toFixed(2));
  };
  const shots = 'local-tests/settings-spacing';
  mkdirSync(shots, { recursive: true });
  for (const [width, height, lang, theme] of [
    [1440, 900, 'zh', 'light'], [1440, 900, 'en', 'dark'],
    [390, 700, 'zh', 'dark'], [390, 700, 'en', 'light'],
  ]) {
    await page.setViewportSize({ width, height });
    await openSettingsSection(page, 'general');
    await panel.locator('[data-menu-language]').getByRole('button', { name: lang === 'zh' ? '中文' : 'English' }).click();
    await panel.locator('[data-appearance-lighting] button').filter({ has: page.locator('[data-lighting="' + theme + '"]') }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const appearance = '[data-interface-preferences] section:first-of-type';
    const controls = '[data-interface-preferences] section:nth-of-type(2)';
    assert.equal(await panel.locator(appearance + ' h4').innerText(), lang === 'zh' ? '外观' : 'Appearance');
    await gap('Appearance heading and first row', 'heading', appearance + ' h4', '[data-menu-language]');
    await gap('Language and zoom rows', 'row', '[data-menu-language]', '[data-appearance-zoom]');
    const zoomRow = panel.locator('[data-appearance-zoom]');
    assert.equal(await zoomRow.locator('.settings-field-hint').count(), 0);
    const resetZoom = zoomRow.getByRole('button', { name: lang === 'zh' ? '恢复 100%' : 'Reset to 100%' });
    assert.ok(await resetZoom.evaluate(button => parseFloat(getComputedStyle(button).borderTopWidth) > 0),
      'Reset zoom keeps its border at 100%');
    await gap('Zoom and theme rows', 'row', '[data-appearance-zoom]', '[data-appearance-lighting]');
    await gap('Theme and paper rows', 'row', '[data-appearance-lighting]', '[data-appearance-paper]');
    await gap('Appearance and controls sections', 'section', '[data-appearance-paper]', controls + ' h4', controls);
    await page.screenshot({ path: shots + '/' + width + '-' + lang + '-' + theme + '.png' });

    await openSettingsSection(page, 'providers');
    await gap('Default model label and hint', 'hint',
      '[data-default-model-settings] .settings-field-title', '[data-default-model-settings] .settings-field-hint');
    await gap('Default model and API connections', 'section',
      '[data-default-model-settings]', '.settings-api-heading', '.settings-api');
    await openSettingsSection(page, 'agents');
    await panel.locator('[data-agent-connection-status]:not([data-agent-connection-status="pending"])').waitFor();
    await gap('Current canvas and workspaces', 'row',
      '[data-agent-connection-status]', '[data-agent-connection-settings]');
    await gap('Reasoning group and explanation', 'heading',
      '[data-agent-effort]', '.agent-effort-note');
    await gap('Agent and permission summary', 'hint',
      '[data-agent-permission-chip] .agent-copy > :first-child', '[data-agent-permission-summary]');
    const agentGroups = await panel.locator('[data-agent-connection-settings] > *').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().toJSON()));
    assert.equal(agentGroups.length, 4);
    assert.equal(await panel.locator('[data-agent-rules] [data-open-agent-rules]').count(), 1);
    agentGroups.slice(1).forEach((group, i) => assert.ok(Math.abs((group.y - agentGroups[i].bottom) / scale - expected.section / 2) < 0.25));
    await openSettingsSection(page, 'tools');
    const memory = '[data-picker-caps] + .settings-field-section';
    const memoryGroups = ['Explicit context', 'Recall', 'Long-term memory'];
    await panel.locator(memory).waitFor();
    assert.equal(await panel.locator(memory + ' > .canvas-routing-toggle').count(), memoryGroups.length);
    for (let index = 0; index < memoryGroups.length; index++) {
      const current = memory + ` > .canvas-routing-toggle:nth-child(${index + 1})`;
      const previous = index ? memory + ` > .canvas-routing-toggle:nth-child(${index})` : '[data-picker-caps]';
      await gap(index ? memoryGroups[index - 1] + ' and ' + memoryGroups[index] : 'Tools and memory settings',
        index ? 'row' : 'section', previous, current, index ? undefined : memory);
    }
    await gap('Memory settings and manager', 'row', memory + ' > .canvas-routing-toggle:nth-child(3)',
      memory + ' > [data-picker-memory]');
    await openSettingsSection(page, 'judge');
    const toggle = panel.locator('[data-picker-judge-toggle]');
    if (await toggle.getAttribute('aria-checked') === 'false') await toggle.click();
    await gap('Decision-model toggle and configuration', 'section',
      '[data-picker-judge-row]', '[data-judge-body]', '[data-judge-settings]');
    await openSettingsSection(page, 'nodes');
    // The selected property now intentionally survives section navigation.
    // Return through the real Back control before checking the overview layout.
    if (await panel.locator('[data-rule-back]').isVisible()) await panel.locator('[data-rule-back]').click();
    const inputLayout = '[data-connection-layout-settings]';
    const typeGroup = '[data-canvas-typography-settings]';
    await gap('Detail and input layout controls', 'row', '.settings-node-detail', inputLayout);
    await gap('Input layout and property overview', 'section', inputLayout, typeGroup + ' .property-overview-map__heading', typeGroup);
    const overview = panel.locator('[data-rule-overview]');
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
    await openSettingsSection(page, 'edges');
    const groups = '[data-routing-settings] > section';
    await gap('Curve and obstacle avoidance sections', 'section', groups + ':first-of-type',
      groups + ':nth-of-type(2) .settings-route-controls', groups + ':nth-of-type(2)');
    await gap('Lead length and curvature rows', 'row', '[data-routing-lead-length]', '[data-routing-curvature]');
    // Free endpoint angles are available only when the straight lead is zero.
    const leadLength = panel.locator('[data-routing-lead-length]').getByRole('spinbutton');
    const previousLeadLength = await leadLength.inputValue();
    await leadLength.fill('0');
    await gap('Curve parameter rows', 'row', '[data-routing-curvature]', '[data-routing-endpoint-perpendicularity]');
    await leadLength.fill(previousLeadLength);
    const scroll = panel.locator('.settings-page-scroll');
    assert.ok(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Settings content fits the viewport width');
    await openSettingsSection(page, 'highlights');
    const prompt = '[data-highlight-prompt]';
    await gap('Branch prompt heading', 'heading', prompt + ' h4', prompt + ' > p');
    await gap('Branch prompt input', 'row', prompt + ' > p', prompt + ' textarea');
    await gap('Branch prompt hint', 'hint', prompt + ' textarea', prompt + ' .settings-field-hint');
    await gap('Branch prompt actions', 'row', prompt + ' .settings-field-hint', prompt + ' .editor-actions');
    assert.ok(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Prompt and actions fit the settings column');
    await panel.screenshot({ path: shots + '/highlight-prompt-' + width + '-' + lang + '-' + theme + '.png' });
    console.log('PASS settings spacing', width, height, lang, theme, expected);
  }
  assert.deepEqual(errors, [], 'Settings must render without page errors');
  assert.deepEqual(writes, [], 'Viewing settings must not submit configuration');
} finally {
  await browser.close();
}
