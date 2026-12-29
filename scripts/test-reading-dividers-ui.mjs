import assert from 'node:assert/strict';
import { runBrowserChecks } from './fixtures/browser-checks.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { inspectReadingDividers } from './fixtures/reading-dividers.mjs';

const failures = [];
let checked = 0;

async function seed(page) {
  await page.evaluate(async () => {
    const layout = await window.__importLive('/src/lib/connection-layout-preferences.ts');
    layout.useConnectionLayoutPreferences.getState().setSettings({ enabled: false });
    const response = '从旧船坞沿河步行，经过树池和集市。';
    const nodes = ['start', 'next'].map((id, i) => ({
      id, type: 'thought', dragHandle: '.drag-handle', width: 452, position: { x: i * 524, y: 0 },
      data: { question: '下一处试点选在哪里？', response, responses: [response], responseIndex: 0,
        displayName: '下一个试点', displaySummary: '在树池旁摆放两把座椅。', detailLevel: 'full',
        isCollapsed: false, isLoading: false, isEditing: false, isEditingResponse: false,
        highlights: [{ id: 'h' + i, text: '旧船坞', createdAt: '2026-12-20T08:10:00Z' }],
        highlightMode: 'tag', fitContentHeight: true, attachments: [], roleMode: 'inherit' },
    }));
    const edges = [{ id: 'relation', source: 'start', target: 'next', data: {} }];
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [],
      history: [{ nodes, edges }], historyIndex: 0 });
    window.__ui.getState().setCanvasDetail('auto');
    window.__ui.getState().setPanelWidth(552);
    window.__ui.getState().setPanelOpen(true, 'next');
  });
  await page.locator('[data-focus-panel] [data-node-highlights]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await waitForInitialCamera(page);
}

async function show(page, detail, zoom) {
  await page.evaluate(async ({ detail, zoom }) => {
    window.__ui.getState().setPanelOpen(true, detail === 'summary' ? 'start' : 'next');
    window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, data: { ...n.data,
      detailLevel: detail === 'collapsed' ? undefined : detail, isCollapsed: detail === 'collapsed' } })) }));
    await window.__rf.setViewport({ x: 56, y: 134, zoom }, { duration: 0 });
  }, { detail, zoom });
  await page.waitForFunction(({ detail, zoom }) => {
    const flow = document.querySelector('.react-flow');
    const cards = document.querySelectorAll('.react-flow__node > [data-node-detail-level]');
    return cards.length === 2 && [...cards].every(card => card.dataset.nodeDetailLevel === detail) &&
      !flow.hasAttribute('data-reading-zoom-pending') && Math.abs(+flow.style.getPropertyValue('--tdag-zoom') - zoom) < .001;
  }, { detail: detail === 'collapsed' ? 'summary' : detail, zoom });
}

// Derive the joins from the reading sections, independently of their paint.
// Summary has a heading and preview. A compact card contains only its name.
function measure() {
  const lines = [];
  for (const surface of ['start', 'next', 'panel']) {
    const panel = surface === 'panel';
    const card = document.querySelector(panel ? '[data-focus-panel]' :
      '.react-flow__node[data-id="' + surface + '"] > [data-node-detail-level]');
    const rect = selector => card.querySelector(selector).getBoundingClientRect();
    if (!panel && (card.classList.contains('root-node') || card.dataset.nodeOverviewKind === 'start') !== (surface === 'start')) {
      throw new Error('Expected one start and one continuation');
    }
    if (card.dataset.nodeDetailLevel === 'compact') {
      if (!rect('[data-node-name]').width) throw new Error('Missing compact name');
      continue;
    }
    const summary = card.dataset.nodeDetailLevel === 'summary';
    const scale = !panel && !summary ? card.querySelector('.conversation-node-content').currentCSSZoom : 1;
    const header = rect(panel ? '.focus-panel-tabs' : '.thought-node-header');
    const section = rect(summary ? '.node-summary-heading' : '[data-node-metadata]');
    const body = rect(panel ? '.focus-panel-conversation' : summary ? '.node-summary-body' : '[data-thought-body]');
    const ports = [...card.querySelectorAll('[data-connection-side]')].map(port => port.getBoundingClientRect());
    function add(role, y, { left, right }) {
      // A visible port may straddle a join when the editor changes card height.
      for (const port of ports) {
        if (port.top > y + 2 || port.bottom < y - 2) continue;
        if (port.left <= left) left = Math.max(left, port.right);
        if (port.right >= right) right = Math.min(right, port.left);
      }
      lines.push({ surface, role, y, left, right, scale });
    }
    add('header', header.bottom, header);
    if (!summary) add('rows', rect('[data-node-highlights]').top, section);
    add('body', body.top, body);
  }
  return lines;
}

async function inspect(page, label, theme, zoom) {
  const lines = await page.evaluate(measure);
  const result = await inspectReadingDividers(page, lines, label, theme, zoom);
  failures.push(...result.failures);
  checked += lines.length;
  return result.mean;
}

async function checkDisclosures(page, settle, theme) {
  const card = page.locator('.react-flow__node[data-id="start"]');
  const panel = page.locator('[data-focus-panel]');
  const click = async (root, selector) => {
    await root.locator(selector).click();
    await page.mouse.move(2, 2);
    await settle();
  };
  for (const root of [card, panel]) {
    await click(root, '[data-highlight-disclosure]');
    await root.locator('[data-highlight-list]').waitFor();
  }
  await inspect(page, theme + '-expanded', theme, 1);
  await click(card, '[data-node-metadata-toggle]');
  await card.locator('[data-node-metadata-editor]').waitFor();
  await inspect(page, theme + '-editing', theme, 1);
  await click(card, '[data-node-metadata-cancel]');
  // Move the middle rule with the rows while the two outer rules stay put.
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 700 });
  await click(panel, '[data-node-metadata-toggle]');
  await panel.locator('[data-node-summary-input]').fill('A line of summary text.\n'.repeat(8));
  await settle();
  const scrolled = await panel.locator('.focus-panel-prelude').evaluate(group => {
    group.scrollTop = group.scrollHeight;
    return group.scrollTop;
  });
  assert.ok(scrolled > 0, 'Exercise a scrolling metadata region');
  await settle();
  await inspect(page, theme + '-scrolled', theme, 1);
  await click(panel, '[data-node-metadata-cancel]');
  await page.setViewportSize(viewport);
  for (const root of [card, panel]) await click(root, '[data-highlight-disclosure]');
  // Deselect the card so its property panel cannot obscure the next capture.
  await page.mouse.click(1450, 860);
  await page.mouse.move(2, 2);
}

async function check(page, settle) {
  await seed(page);
  await page.mouse.move(2, 2);
  for (const [theme, lang] of [['light', 'zh'], ['dark', 'en']]) {
    await page.evaluate(async ({ theme, lang }) => {
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
    }, { theme, lang });
    for (const [detail, zooms] of [['full', [.11, .25, .5, .67, .75, 1.5, 2, 1]], ['summary', [.11, .25, .5, .67, 1]],
      ['compact', [.25, 1]], ['collapsed', [1]]]) {
      const means = new Map();
      for (const zoom of zooms) {
        await show(page, detail, zoom);
        await settle();
        means.set(zoom, await inspect(page, [theme, detail, zoom].join('-'), theme, zoom));
        if (detail === 'full' && zoom === 1) await checkDisclosures(page, settle, theme);
      }
      if (detail === 'full' && means.get(2) - means.get(.5) < .08) {
        failures.push(theme + ' canvas dividers must gain weight from 50% to 200% zoom');
      }
    }
  }
}

if (!process.env.APP_URL) {
  await runBrowserChecks([['reading dividers', 'scripts/test-reading-dividers-ui.mjs']]);
} else {
  for (const deviceScaleFactor of [1, 1.25, 1.5, 2]) {
    await withInteractionApp(check, undefined, { deviceScaleFactor, viewport: { width: 2490, height: 1060 } });
  }
  assert.deepEqual(failures, [], 'Expected thin, uninterrupted dividers at every visible join');
  console.log('PASS', checked, 'reading dividers on start and continuation nodes and the details panel');
}
