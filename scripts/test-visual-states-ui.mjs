// Exercise the actual product, including CSS inherited through portals and React Flow.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';

const api = 'api-connection:fixture:research';
const catalog = { default: api, models: [
  { id: api, modelId: 'research', sourceId: 'fixture', provider: 'Fixture', sourceLabel: 'Research', name: 'Research' },
  { id: 'codex/local/analysis', provider: '__agent__', name: 'Codex · analysis' },
] };
const output = 'local-tests/visual-states';
const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);

// Resolve colors in the browser. Modern CSS may return color-mix, oklab or
// fractional alpha values. Compare against the live theme, not a second palette.
async function paint(target, scrimColor) {
  return target.evaluate((el, scrimColor) => {
    const css = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = value => {
      if (!CSS.supports('color', value)) throw new Error('Missing or invalid color: ' + value);
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    if (scrimColor) {
      const root = el.parentElement, layer = getComputedStyle(root, '::before');
      return { scope: root.dataset.scrim, content: layer.content, pointer: layer.pointerEvents,
        filter: layer.backdropFilter, background: rgb(layer.backgroundColor), expected: rgb(scrimColor) };
    }
    const roles = Object.fromEntries(['surface', 'card', 'ink', 'ink-muted', 'ink-faint', 'wash', 'accent', 'accent-strong', 'line',
      'panel-head', 'panel-page', 'reading-head', 'reading-meta', 'settings-nav', 'field', 'divider', 'danger', 'danger-wash',
      'success', 'success-wash', 'warning', 'warning-wash', 'approval-action', 'approval-ink', 'action', 'action-strong',
      'danger-action', 'danger-action-strong'].map(key => [key, rgb(css.getPropertyValue('--color-' + key))]));
    return { roles, selection: rgb(css.getPropertyValue('--panel-selection')), hover: rgb(css.getPropertyValue('--panel-hover')),
      background: rgb(css.backgroundColor), ink: rgb(css.color), line: rgb(css.borderTopColor),
      outline: rgb(css.outlineColor), outlineWidth: parseFloat(css.outlineWidth), opacity: Number(css.opacity) };
  }, scrimColor);
}
async function checkScrim(dialog, theme, light) {
  const layer = await paint(dialog, theme === 'dark' ? 'rgb(0 0 0 / 73%)' : light);
  assert.equal(layer.scope, 'viewport');
  assert.notEqual(layer.content, 'none', 'The top dialog paints its scrim');
  assert.equal(layer.pointer, 'none');
  assert.deepEqual(layer.background, layer.expected, theme + ' scrim color');
  assert.equal(layer.filter, theme === 'dark' ? 'blur(2.5px)' : 'none');
}
// A new fill on any intermediate scroll pane can hide the shared conversation surface.
async function messageBackdrop(message) {
  return message.evaluate(el => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      if (css.display === 'contents') continue;
      if (css.backgroundImage !== 'none') return css.backgroundImage;
      if (css.backgroundColor !== 'rgba(0, 0, 0, 0)') return css.backgroundColor;
    }
    return null;
  });
}
function luminance([r, g, b]) {
  const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
}
function contrast({ background, ink }, name) {
  assert.equal(Math.min(background[3], ink[3]), 255, name + ' needs an opaque pair');
  const [lo, hi] = [luminance(background), luminance(ink)].sort((a, b) => a - b);
  const ratio = (hi + 0.05) / (lo + 0.05);
  assert.ok(ratio >= 4.5, name + ' text contrast ' + ratio.toFixed(2));
}
const settle = page => page.evaluate(async () => {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await Promise.allSettled(document.getAnimations().filter(a => a.effect.getComputedTiming().endTime < 1000)
    .map(a => a.finished));
});

async function run(page, origin) {
  const errors = [], writes = [];
  const get = selector => page.locator(selector);
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(installNodeAgentCatalog, catalog.models);
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(url.pathname);
    return route.fulfill({ json: url.pathname === '/api/models' ? catalog : { models: [], topics: [], items: [] } });
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId,
    null, { timeout: 45000 });
  await page.evaluate(async catalog => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    ui.setSelectedModel(catalog.default);
    ui.setCanvasDetail('full');
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
  }, catalog);
  const away = async () => { await page.mouse.move(1, 1); await settle(page); };
  const both = async (name, targets, check) => {
    let light;
    await targets[0].waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(async theme => (await window.__importLive('/src/lib/appearance.ts'))
        .useAppearance.getState().setLighting(theme, { persist: false }), theme);
      await away();
      const rects = [];
      for (const target of targets) {
        await target.waitFor();
        rects.push(await target.boundingBox());
      }
      const card = (await paint(targets[0])).roles.card;
      if (light) {
        assert.notDeepEqual(card, light.card, name + ' actually switches theme');
        rects.forEach((rect, i) => {
          for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(rect[key] - light.rects[i][key]) <= 1,
            name + ' ' + targets[i] + ' ' + key + ' changed from ' + light.rects[i][key] + ' to ' + rect[key]);
        });
      } else light = { rects, card };
      await check(theme);
      await page.screenshot({ path: output + '/' + name + '-' + theme + '.png' });
    }
    console.log('PASS', name, 'light/dark appearance, states and stable geometry');
  };
  async function action(target, role) {
    await away();
    for (const state of [role, role + '-strong']) {
      if (state !== role) { await target.hover(); await settle(page); }
      const style = await paint(target);
      assert.deepEqual(style.ink, [255, 255, 255, 255], state + ' white foreground');
      contrast(style, state);
      assert.deepEqual(style.background, style.roles[state], state + ' fill');
    }
  }
  const composer = get('.landing-composer'), field = composer.locator('textarea'), send = composer.locator('.landing-send');
  for (const [lang, width] of [['zh', 390], ['en', 1440]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(async lang => (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang), lang);
    await both('composer-' + lang, [composer, field, send], async () => {
      await field.fill('');
      await field.blur();
      await settle(page);
      const idle = await paint(composer);
      assert.deepEqual(idle.line, idle.roles.line);
      assert.ok(await send.isDisabled());
      const disabled = await paint(send);
      assert.deepEqual(disabled.background, disabled.roles.line);
      await field.fill('How does this work?');
      await settle(page);
      assert.deepEqual((await paint(composer)).line, idle.roles.accent);
      assert.ok(await send.isEnabled());
      await action(send, 'action');
    });
  }
  await field.fill('');
  await page.evaluate(() => {
    const nodes = [{ id: 'sample', type: 'thought', width: 460, height: 360, position: { x: 320, y: 230 },
      data: { question: 'Why do leaves change color?', response: 'Plants break down chlorophyll in autumn.',
        displayName: 'Autumn leaves', displaySummary: 'Chlorophyll breaks down.',
        responses: ['Plants break down chlorophyll in autumn.'], responseIndex: 0, tokenCount: 8,
        isCollapsed: false, isEditing: false, isLoading: false, highlights: [], attachments: [] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  const node = get('.react-flow__node[data-id="sample"] .conversation-node');
  await node.waitFor();
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  for (const level of ['summary', 'compact']) {
    await page.evaluate(value => window.__ui.getState().setCanvasDetail(value), level);
    const shell = get('.react-flow__node[data-id="sample"] > [data-node-detail-level="' + level + '"]');
    const label = shell.locator('[data-node-name]'), header = shell.locator('.thought-node-header');
    await both('reading-' + level, [shell, label], async () => {
      const { background, roles } = await paint(shell);
      assert.deepEqual(background, level === 'compact' ? roles['reading-meta'] : roles.card, level + ' card fill');
      contrast({ background: roles['reading-meta'], ink: (await paint(label)).ink }, level + ' name');
      if (level === 'summary') {
        assert.deepEqual((await paint(shell.locator('.node-summary-heading'))).background, roles['reading-meta']);
        const preview = await paint(shell.locator('[data-node-preview]'));
        assert.equal(preview.background[3], 0, 'the excerpt sits directly on the card');
        contrast({ background, ink: preview.ink }, 'summary text');
        assert.deepEqual((await paint(header)).background, roles['reading-head']);
        contrast({ background: roles['reading-head'], ink: (await paint(header)).ink }, 'summary header');
      } else assert.equal(await header.count(), 0);
    });
  }
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('full'));
  await node.waitFor();
  const entry = get('[data-layout-entry]'), layout = get('[data-canvas-layout-panel]');
  const fixedTools = [get('[data-project-switcher] > .canvas-toolbar'), get('[data-top-toolbar]'),
    get('[data-content-palette]'), get('[data-canvas-controls] .react-flow__controls')];
  await both('toolbar', [entry, entry.locator('svg.lucide-sliders-horizontal'), ...fixedTools], async theme => {
    const idle = await paint(entry);
    const surface = theme === 'dark' ? idle.roles['panel-head'] : idle.roles.card;
    for (const bar of fixedTools) assert.deepEqual((await paint(bar)).background, surface, String(bar));
    assert.deepEqual((await paint(node)).background, idle.roles.card);
    contrast({ background: surface, ink: idle.ink }, 'toolbar label');
    for (const button of [get('[data-model-picker-trigger]'), get('[data-create-mindmap]'),
      get('.react-flow__controls-zoomin'), entry]) {
      await button.hover();
      await settle(page);
      const hover = await paint(button);
      assert.deepEqual(hover.background, theme === 'dark' ? idle.hover : idle.roles.wash, String(button));
      assert.notDeepEqual(hover.background, idle.background);
    }
  });
  await entry.click();
  const active = layout.locator('[data-layout-direction] input:checked + span');
  const inactive = layout.locator('[data-layout-direction] input:not(:checked) + span');
  await both('layout', [entry, layout, active, inactive, get('[data-layout-apply]')], async theme => {
    const open = await paint(entry), panel = await paint(layout), choice = await paint(active);
    assert.equal(await entry.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(open.ink, theme === 'dark' ? open.roles['accent-strong'] : open.roles.accent);
    assert.ok(open.background[3] > 0);
    assert.deepEqual((await paint(entry.locator('svg'))).ink, open.ink);
    assert.deepEqual(panel.background, panel.roles.card);
    assert.deepEqual(panel.line, panel.roles.line);
    assert.deepEqual((await paint(layout.locator('.canvas-layout-header'))).background, panel.roles['panel-head']);
    assert.deepEqual((await paint(layout.locator('[data-layout-direction] [role="radiogroup"]'))).background, panel.roles.field);
    assert.deepEqual(choice.ink, open.roles['accent-strong']);
    contrast(choice, 'selected layout choice');
    assert.notDeepEqual(choice.background, (await paint(inactive)).background);
    await inactive.hover();
    await settle(page);
    const hover = await paint(inactive);
    assert.ok(hover.background[3] > 0);
    assert.notDeepEqual(choice.background, hover.background);
    assert.deepEqual((await paint(active)).background, choice.background);
    const disabled = await paint(layout.locator('[data-layout-scope] input:disabled + span'));
    assert.ok(disabled.opacity < choice.opacity);
    await entry.hover();
    await settle(page);
    assert.deepEqual((await paint(entry)).background, open.background, 'expanded hover keeps the active cue');
    await action(get('[data-layout-apply]'), 'action');
  });
  await entry.click();
  const detailTrigger = get('[data-canvas-detail-trigger]');
  await detailTrigger.click();
  const levels = get('[data-canvas-detail-panel] [role="radiogroup"]');
  const currentLabel = levels.locator('input:checked + span');
  const otherLabel = levels.locator('input:not(:checked) + span').first();
  await both('detail-picker', [levels, currentLabel, otherLabel], async () => {
    const group = await paint(levels), choice = await paint(currentLabel);
    assert.deepEqual(group.background, group.roles.field);
    assert.equal((await paint(otherLabel)).background[3], 0);
    assert.ok(choice.background[3] > 0);
    const alpha = choice.background[3] / 255;
    const background = group.background.map((channel, i) =>
      i === 3 ? 255 : Math.round(channel * (1 - alpha) + choice.background[i] * alpha));
    contrast({ background, ink: choice.ink }, 'selected canvas detail');
    await levels.locator('input:not(:checked)').first().hover();
    await settle(page);
    assert.deepEqual((await paint(otherLabel)).background, group.hover);
    await levels.locator('input:checked').hover();
    await settle(page);
    assert.deepEqual((await paint(currentLabel)).background, choice.background);
  });
  await detailTrigger.click();
  const picker = get('[data-model-picker-trigger]');
  await picker.click();
  const menu = get('[data-model-picker-panel="default"]');
  const selected = menu.locator('[data-default-mode][aria-pressed="true"]');
  await both('model', [picker.locator('svg.lucide-cpu'), menu, selected, selected.locator('svg.lucide-check'),
    menu.locator('[data-default-mode] svg.lucide-cable').first(), menu.locator('[data-default-mode] svg.lucide-square-terminal').first()], async () => {
    const item = await paint(selected);
    assert.deepEqual(item.ink, item.roles['accent-strong']);
    assert.deepEqual((await paint(selected.locator('svg.lucide-check'))).ink, item.ink);
    assert.ok(item.background[3] > 0, 'the active model keeps a separate fill');
  });
  await picker.click();
  await get('[data-settings-entry]').click();
  const settings = get('[data-settings-panel]');
  const current = settings.locator('[data-settings-section][aria-current="page"]');
  const other = settings.locator('[data-settings-section]:not([aria-current])').first();
  const heading = settings.locator('.settings-page-heading');
  const railParts = [settings.locator('.settings-identity'), settings.locator('.settings-navigation')];
  const selectionInk = (roles, theme) => roles[theme === 'light' ? 'action-strong' : 'accent-strong'];
  await both('settings', [settings, ...railParts, heading, current, settings.locator('[data-settings-section="providers"] svg.lucide-cpu'),
    settings.locator('[data-settings-section="agents"] svg.lucide-square-terminal')], async theme => {
    await checkScrim(settings, theme, 'rgb(0 0 0 / 70%)');
    const pageStyle = await paint(settings), activeStyle = await paint(current);
    assert.deepEqual(pageStyle.background, pageStyle.roles.card);
    assert.deepEqual(pageStyle.line, pageStyle.roles.line);
    const title = await paint(heading);
    assert.deepEqual(title.background, pageStyle.roles[theme === 'light' ? 'field' : 'panel-head']);
    contrast(title, 'settings header');
    contrast({ ...title, ink: (await paint(settings.locator('.settings-close'))).ink }, 'settings close affordance');
    for (const fill of ['field', 'panel-head', 'panel-page']) {
      const background = pageStyle.roles[fill];
      assert.notDeepEqual(background, pageStyle.roles.card, fill + ' differs from the card');
      for (const role of ['ink', 'ink-muted', 'ink-faint']) {
        contrast({ background, ink: pageStyle.roles[role] }, role + ' on ' + fill);
      }
    }
    const rail = pageStyle.roles['settings-nav'];
    for (const part of railParts) assert.deepEqual((await paint(part)).background, rail);
    contrast({ background: rail, ink: (await paint(other)).ink }, 'inactive settings page');
    assert.deepEqual(activeStyle.ink, selectionInk(pageStyle.roles, theme));
    assert.deepEqual(activeStyle.background, pageStyle.selection);
    contrast(activeStyle, 'selected settings page');
    if (theme === 'dark') assert.deepEqual(rail, pageStyle.roles.field);
    const layers = theme === 'light'
      ? [activeStyle.background, rail, title.background, pageStyle.background]
      : [rail, pageStyle.background, title.background, activeStyle.background];
    for (let i = 1; i < layers.length; i++) {
      assert.ok(luminance(layers[i - 1]) < luminance(layers[i]), theme + ' settings tonal order');
    }
    await other.hover();
    await settle(page);
    assert.deepEqual((await paint(other)).background, pageStyle.hover);
    assert.deepEqual((await paint(current)).background, activeStyle.background);
  });
  await settings.locator('[data-settings-section="nodes"]').click();
  const scene = settings.locator('.property-overview-map__node');
  const choices = settings.locator('.settings-node-detail .canvas-layout-choices');
  const scopes = settings.locator('.property-overview-map__scopes');
  await both('node-settings', [scene, choices, scopes, current], async theme => {
    const { roles, selection } = await paint(settings);
    for (const group of [choices, scopes]) assert.deepEqual((await paint(group)).background, roles.field);
    for (const selected of [current, choices.locator('input:checked + span'), scopes.locator('[aria-pressed="true"]')]) {
      const active = await paint(selected);
      assert.deepEqual(active.background, selection);
      assert.deepEqual(active.ink, selectionInk(roles, theme));
    }
    const samples = { 'example-head': 'reading-head', 'summary > button': 'reading-head',
      'summary h4': 'reading-meta', summary: 'card', compact: 'reading-meta', 'full-node': 'card' };
    for (const [part, role] of Object.entries(samples)) {
      assert.deepEqual((await paint(scene.locator('.property-overview-map__' + part))).background, roles[role], part);
    }
    for (const paper of ['grid', 'plain']) {
      await page.evaluate(async value => (await window.__importLive('/src/lib/appearance.ts'))
        .useAppearance.getState().setPaper(value), paper);
      await settle(page);
      for (const part of railParts) {
        assert.deepEqual((await paint(part)).background, roles['settings-nav'], 'settings navigation is independent of canvas paper');
      }
      for (const part of [scene, choices, scopes]) {
        assert.deepEqual((await paint(part)).background, roles.field, 'settings fields are independent of canvas paper');
      }
      const rest = choices.locator('input:not(:checked) + span').first();
      assert.equal((await paint(rest)).background[3], 0, 'inactive options expose the common track');
    }
  });
  const checkPreferenceSelection = async (area, theme) => {
    const { selection, roles } = await paint(settings);
    const chosen = await paint(settings.locator('[' + area + '] [aria-pressed="true"]'));
    assert.deepEqual(chosen.background, selection);
    assert.deepEqual(chosen.ink, selectionInk(roles, theme));
    contrast(chosen, area + ' selection');
  };
  await settings.locator('[data-settings-section="general"]').click();
  const stepper = settings.locator('[data-appearance-zoom] div:has(> output)');
  await both('zoom-field', [stepper, stepper.locator('output')], async theme => {
    const group = await paint(stepper);
    assert.deepEqual(group.background, group.roles.field);
    assert.deepEqual(group.line, group.roles.divider);
    await checkPreferenceSelection('data-menu-language', theme);
    const increment = stepper.locator('button').last();
    await increment.hover();
    await settle(page);
    assert.ok((await paint(increment)).background[3] > 0);
  });
  await settings.locator('[data-settings-section="visual"]').click();
  await both('theme-and-paper', [settings.locator('[data-appearance-lighting]'), settings.locator('[data-appearance-paper]')], async theme => {
    await checkPreferenceSelection('data-appearance-lighting', theme);
    await checkPreferenceSelection('data-appearance-paper', theme);
  });
  await settings.locator('[data-settings-section="highlights"]').click();
  const prompt = settings.locator('[data-highlight-prompt] textarea');
  await both('settings-text-field', [prompt], async () => {
    const input = await paint(prompt);
    assert.deepEqual(input.background, input.roles.field);
    await prompt.focus();
    await settle(page);
    assert.deepEqual((await paint(prompt)).line, input.roles.accent);
    await prompt.blur();
  });
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.__store.getState().setSelectedNodeId('sample');
    window.__canvasEditing.getState().requestProperties();
  });
  const widthField = get('[data-node-format-field="width"]');
  const widthGroup = get('[data-editor-frame="field"]').filter({ has: widthField });
  await both('dimensions', [widthGroup, widthField], async () => {
    const group = await paint(widthGroup);
    assert.deepEqual(group.background, group.roles.field);
    assert.deepEqual(group.line, group.roles.divider);
    assert.equal((await paint(widthField)).background[3], 0, 'the stepper owns one fill');
    await widthField.focus();
    await settle(page);
    assert.deepEqual((await paint(widthGroup)).line, group.roles.accent);
    await widthField.blur();
  });
  await get('[data-selection-properties-close]').click();
  await page.evaluate(() => {
    window.__store.getState().setSelectedNodeId('sample');
    window.__ui.getState().setPanelOpen(true, 'sample');
  });
  const reader = get('[data-focus-panel]');
  const questions = [node, reader].map(host => host.locator('[data-conversation-user-message]'));
  const answers = [node, reader].map(host => host.locator('[data-highlight-turn="response"]'));
  const readingHeads = [node.locator('.thought-node-header'), reader.locator('.focus-panel-header'), reader.locator('.focus-panel-tabs')];
  const readingRows = [node, reader].flatMap(host => [host.locator('.node-metadata'), host.locator('.node-highlights')]);
  await both('reading', [node, reader, ...readingHeads, ...readingRows, ...questions, ...answers], async theme => {
    const card = await paint(node);
    assert.ok(card.outlineWidth > 0);
    assert.deepEqual(card.outline, card.roles.accent);
    assert.deepEqual(card.background, card.roles.card);
    assert.deepEqual((await paint(reader)).background, card.background);
    const pageFill = (await paint(reader.locator('.focus-panel-content'))).background;
    assert.deepEqual(pageFill, card.background, 'the conversation tab shares the canvas node surface');
    const backdrop = await node.evaluate(el => getComputedStyle(el).backgroundColor);
    const head = card.roles['reading-head'], meta = card.roles['reading-meta'];
    for (const section of readingHeads) assert.deepEqual((await paint(section)).background, head);
    for (const row of readingRows) {
      assert.deepEqual((await paint(row)).background, meta, 'both disclosures share one fill in both views');
      contrast({ background: meta, ink: (await paint(row.locator('.node-metadata-toggle'))).ink }, 'reading disclosure');
    }
    const group = reader.locator('.focus-panel-prelude');
    assert.deepEqual((await paint(group)).background, meta, 'the gutter belongs to the group');
    const tabs = await readingHeads[2].boundingBox();
    assert.ok(Math.abs(tabs.y + tabs.height - (await group.boundingBox()).y) < 1, 'no body strip below the tabs');
    const levels = [head, meta, pageFill].map(luminance);
    if (theme === 'dark') levels.reverse();
    assert.ok(levels[0] < levels[1] && levels[1] < levels[2], 'metadata is the intermediate reading tone');
    contrast({ background: head, ink: (await paint(node.locator('.node-token-usage'))).ink }, 'node header');
    const question = await paint(questions[0]);
    assert.notDeepEqual(question.background, card.background);
    contrast(question, 'question bubble');
    for (let i = 0; i < 2; i++) {
      assert.equal(await messageBackdrop(questions[i]), backdrop, 'the space around the bubble matches the node');
      assert.equal(await messageBackdrop(answers[i]), backdrop, 'the answer sits on the same conversation surface');
      assert.deepEqual((await paint(questions[i])).background, question.background);
      assert.deepEqual((await paint(questions[i])).ink, question.ink);
      const answer = await paint(answers[i]);
      assert.equal(answer.background[3], 0, 'answer has no second surface');
      assert.deepEqual(answer.ink, card.roles.ink);
      contrast({ ...answer, background: card.background }, 'answer');
    }
  });
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setReaderMode('dock');
    ui.setReaderNodeId('sample', { conversationTurn: 'response' });
  });
  const leftHeading = get('[data-reader-heading]'), leftPage = get('[data-reader-body][data-reader-kind="response"]');
  const activeTab = reader.locator('[data-focus-tab][aria-selected="true"]');
  await both('dual-reading', [leftHeading, leftPage, get('.react-flow'), reader, activeTab], async () => {
    const heading = await paint(leftHeading), tab = await paint(activeTab);
    assert.deepEqual(heading.background, heading.roles['reading-head']);
    assert.deepEqual((await paint(leftPage)).background, (await paint(node)).background);
    assert.deepEqual(tab.background, tab.roles.card);
    contrast(tab, 'active detail tab');
  });
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('sample', { conversationTurn: 'question' }));
  const leftQuestion = get('[data-reader-body][data-reader-kind="question"] .reader-prose');
  await both('question-reading', [leftQuestion, ...questions], async () => {
    const backdrop = await node.evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(await messageBackdrop(leftQuestion), backdrop);
    assert.deepEqual((await paint(leftQuestion)).background, (await paint(questions[0])).background);
  });
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await leftHeading.waitFor({ state: 'detached' });
  await page.evaluate(() => window.__store.setState(({ nodes }) => ({
    nodes: nodes.map(n => ({ ...n, data: { ...n.data, generationFailed: true } })),
  })));
  const failed = [node, reader].map(host => host.locator('div:has(> svg.lucide-triangle-alert)'));
  await both('error', failed, async () => {
    for (const message of failed) {
      const style = await paint(message);
      assert.deepEqual(style.ink, style.roles.danger);
      assert.deepEqual(style.background, style.roles['danger-wash']);
      contrast(style, 'generation failure');
    }
  });
  // A pending approval has its own warning palette. No answer leaves the browser.
  await page.evaluate(() => window.__store.setState(({ nodes }) => ({
    nodes: nodes.map(n => ({ ...n, height: 560, data: { ...n.data, isLoading: true, generationFailed: false,
      pendingApprovals: [{ id: 'review', name: 'Read file', query: 'notes.md', toolName: 'read' }] } })),
  })));
  const approval = reader.locator('[data-approval-card="review"]');
  const allow = approval.locator('[data-approval-allow]');
  await both('approval', [approval, allow, approval.locator('svg.lucide-shield-alert')], async () => {
    const panel = await paint(approval), heading = await paint(approval.locator('svg.lucide-shield-alert'));
    assert.deepEqual(panel.background, panel.roles['warning-wash']);
    assert.deepEqual(heading.ink, panel.roles.warning);
    contrast({ background: panel.background, ink: heading.ink }, 'approval warning');
    const action = await paint(allow);
    assert.deepEqual(action.background, panel.roles['approval-action']);
    assert.deepEqual(action.ink, panel.roles['approval-ink']);
    contrast(action, 'allow once');
    await allow.hover();
    await settle(page);
    const hover = await paint(allow);
    assert.notDeepEqual(hover.background, action.background);
    contrast(hover, 'allow once hover');
  });
  await page.evaluate(async () => {
    window.__store.setState(({ nodes }) => ({
      nodes: nodes.map(n => ({ ...n, height: 360, data: { ...n.data, isLoading: false, pendingApprovals: [] } })),
    }));
    const { toast } = await window.__importLive('/src/lib/ui-store.ts');
    toast('success', 'Note saved', 0);
    toast('error', 'File unavailable', 0);
    toast('info', 'No additional results', 0);
  });
  const notices = [
    ['circle-check', 'success', 'success-wash'],
    ['circle-alert', 'danger', 'danger-wash'],
    ['info', 'ink-muted', 'card'],
  ].map(([icon, ink, fill]) => ({ item: get('[data-toaster] > div:has(> svg.lucide-' + icon + ')'), ink, fill }));
  await both('feedback', notices.map(n => n.item), async () => {
    for (const { item, ink, fill } of notices) {
      const style = await paint(item);
      assert.deepEqual(style.ink, style.roles[ink]);
      assert.deepEqual(style.background, style.roles[fill]);
      contrast(style, ink + ' notification');
    }
  });
  for (const { item } of notices) await item.getByRole('button').click();
  const dialog = get('[role="alertdialog"]'), primary = dialog.getByRole('button').last();
  const ask = danger => page.evaluate(async danger => {
    const { confirmDialog } = await window.__importLive('/src/lib/ui-store.ts');
    return confirmDialog({ title: 'Review changes', message: 'Continue with this action?', danger,
      confirmLabel: danger ? 'Discard' : 'Apply' });
  }, danger);
  for (const danger of [false, true]) {
    const result = ask(danger);
    await both(danger ? 'danger' : 'confirm', [dialog, primary], async () => {
      const style = await paint(dialog);
      assert.deepEqual(style.background, style.roles.card);
      await action(primary, danger ? 'danger-action' : 'action');
    });
    await page.keyboard.press('Escape');
    assert.equal(await result, false);
  }
  const memory = get('[data-memory-manager] > [role="dialog"]');
  const memoryLight = 'rgb(32 38 50 / 30%)';
  await page.evaluate(() => window.__ui.setState({ memoryManagerOpen: true }));
  await both('memory', [memory], async theme => {
    await checkScrim(memory, theme, memoryLight);
    const result = ask(false);
    await dialog.waitFor();
    await settle(page);
    await checkScrim(dialog, theme, 'rgb(0 0 0 / 25%)');
    if (theme === 'dark') {
      assert.equal(await memory.evaluate(el => getComputedStyle(el.parentElement, '::before').content), 'none',
        'Stacked portals darken the viewport only once');
    }
    await page.keyboard.press('Escape');
    assert.equal(await result, false);
    await dialog.waitFor({ state: 'detached' });
    await settle(page);
    await checkScrim(memory, theme, memoryLight);
  });
  await page.emulateMedia({ forcedColors: 'active' });
  await settle(page);
  assert.equal(await memory.evaluate(el => getComputedStyle(el.parentElement, '::before').backdropFilter), 'none');
  await page.emulateMedia({ forcedColors: 'none' });
  await page.keyboard.press('Escape');
  await memory.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
}

if (!process.env.APP_URL) {
  const { runBrowserChecks } = await import('./fixtures/browser-checks.mjs');
  await runBrowserChecks([['visual-states', fileURLToPath(import.meta.url)]]);
} else {
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
    await run(page, new URL(process.env.APP_URL).origin);
  } finally {
    await browser.close();
  }
}
