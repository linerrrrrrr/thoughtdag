// Exercise the actual product, including CSS inherited through portals and React Flow.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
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
async function paint(target) {
  return target.evaluate(el => {
    const css = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = value => {
      if (!CSS.supports('color', value)) throw new Error('Missing or invalid color: ' + value);
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const roles = Object.fromEntries(['card', 'ink', 'ink-muted', 'wash', 'accent', 'line', 'danger', 'danger-wash',
      'success', 'success-wash', 'warning', 'warning-wash', 'approval-action', 'approval-ink', 'action', 'action-strong',
      'danger-action', 'danger-action-strong'].map(key => [key, rgb(css.getPropertyValue('--color-' + key))]));
    return { roles, background: rgb(css.backgroundColor), ink: rgb(css.color), line: rgb(css.borderTopColor),
      outline: rgb(css.outlineColor), outlineWidth: parseFloat(css.outlineWidth), opacity: Number(css.opacity) };
  });
}
function contrast({ background, ink }, name) {
  const luminance = ([r, g, b]) => {
    const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
  };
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
        responses: ['Plants break down chlorophyll in autumn.'], responseIndex: 0, tokenCount: 8,
        isCollapsed: false, isEditing: false, isLoading: false, highlights: [], attachments: [] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  const node = get('.react-flow__node[data-id="sample"] .conversation-node');
  await node.waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const entry = get('[data-layout-entry]'), layout = get('[data-canvas-layout-panel]');
  await both('toolbar', [entry, entry.locator('svg.lucide-sliders-horizontal')], async () => {
    const idle = await paint(entry);
    await entry.hover();
    await settle(page);
    const hover = await paint(entry);
    assert.deepEqual(hover.background, idle.roles.wash);
    assert.notDeepEqual(hover.background, idle.background);
  });
  await entry.click();
  const active = layout.locator('[data-layout-direction] input:checked + span');
  const inactive = layout.locator('[data-layout-direction] input:not(:checked) + span');
  await both('layout', [entry, layout, active, inactive, get('[data-layout-apply]')], async () => {
    const open = await paint(entry), panel = await paint(layout), choice = await paint(active);
    assert.equal(await entry.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(open.ink, open.roles.accent);
    assert.ok(open.background[3] > 0);
    assert.deepEqual((await paint(entry.locator('svg'))).ink, open.ink);
    assert.deepEqual(panel.background, panel.roles.card);
    assert.deepEqual(panel.line, panel.roles.line);
    assert.deepEqual(choice.ink, open.roles.accent);
    assert.notDeepEqual(choice.background, (await paint(inactive)).background);
    const disabled = await paint(layout.locator('[data-layout-scope] input:disabled + span'));
    assert.ok(disabled.opacity < choice.opacity);
    await entry.hover();
    await settle(page);
    assert.deepEqual((await paint(entry)).background, open.background, 'expanded hover keeps the active cue');
    await action(get('[data-layout-apply]'), 'action');
  });
  await entry.click();
  const picker = get('[data-model-picker-trigger]');
  await picker.click();
  const menu = get('[data-model-picker-panel="default"]');
  const selected = menu.locator('[data-model-option][aria-pressed="true"]');
  await both('model', [picker.locator('svg.lucide-cpu'), menu, selected, selected.locator('svg.lucide-check'),
    menu.locator('[data-model-source] > svg.lucide-cable').first(), menu.locator('[data-model-source] > svg.lucide-square-terminal').first()], async () => {
    const item = await paint(selected);
    assert.deepEqual(item.ink, item.roles.accent);
    assert.deepEqual((await paint(selected.locator('svg.lucide-check'))).ink, item.ink);
    assert.ok(item.background[3] > 0, 'the active model keeps a separate fill');
  });
  await picker.click();
  await get('[data-settings-entry]').click();
  const settings = get('[data-settings-panel]');
  const current = settings.locator('[data-settings-section][aria-current="page"]');
  const other = settings.locator('[data-settings-section]:not([aria-current])').first();
  await both('settings', [settings, current, settings.locator('[data-settings-section="providers"] svg.lucide-cpu'),
    settings.locator('[data-settings-section="agents"] svg.lucide-square-terminal')], async () => {
    const pageStyle = await paint(settings), activeStyle = await paint(current);
    assert.deepEqual(pageStyle.background, pageStyle.roles.card);
    assert.deepEqual(pageStyle.line, pageStyle.roles.line);
    assert.deepEqual(activeStyle.ink, pageStyle.roles.accent);
    assert.ok(activeStyle.background[3] > 0);
    await other.hover();
    await settle(page);
    assert.deepEqual((await paint(other)).background, pageStyle.roles.wash);
    assert.deepEqual((await paint(current)).background, activeStyle.background);
  });
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.__store.getState().setSelectedNodeId('sample');
    window.__ui.getState().setPanelOpen(true, 'sample');
  });
  const reader = get('[data-focus-panel]');
  const questions = [node, reader].map(host => host.locator('[data-conversation-user-message]'));
  const answers = [node, reader].map(host => host.locator('[data-highlight-turn="response"]'));
  await both('reading', [node, reader, ...questions, ...answers], async () => {
    const card = await paint(node);
    assert.ok(card.outlineWidth > 0);
    assert.deepEqual(card.outline, card.roles.accent);
    assert.deepEqual(card.background, card.roles.card);
    assert.deepEqual((await paint(reader)).background, card.background);
    const question = await paint(questions[0]);
    assert.notDeepEqual(question.background, card.background);
    contrast(question, 'question bubble');
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await paint(questions[i])).background, question.background);
      assert.deepEqual((await paint(questions[i])).ink, question.ink);
      const answer = await paint(answers[i]);
      assert.equal(answer.background[3], 0, 'answer has no second surface');
      assert.deepEqual(answer.ink, card.roles.ink);
      contrast({ ...answer, background: card.background }, 'answer');
    }
  });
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
  for (const danger of [false, true]) {
    const result = page.evaluate(async danger => {
      const { confirmDialog } = await window.__importLive('/src/lib/ui-store.ts');
      return confirmDialog({ title: 'Review changes', message: 'Continue with this action?', danger,
        confirmLabel: danger ? 'Discard' : 'Apply' });
    }, danger);
    await both(danger ? 'danger' : 'confirm', [dialog, primary], async () => {
      const style = await paint(dialog);
      assert.deepEqual(style.background, style.roles.card);
      await action(primary, danger ? 'danger-action' : 'action');
    });
    await page.keyboard.press('Escape');
    assert.equal(await result, false);
  }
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
