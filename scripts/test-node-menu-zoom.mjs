// Exercise actual wheel input. setViewport is only used to park the fixture.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { installNodeAgentCatalog } from './fixtures/node-picker.mjs';

process.env.APP_URL ??= 'http://127.0.0.1:5187';
const catalog = { default: 'api-test', models: [
  { id: 'api-test', name: 'Test API', provider: 'Test API', vision: false },
  ...Array.from({ length: 24 }, (_, i) => ({
    id: 'codex/codex/test-' + i, name: 'test-' + i, provider: '__agent__', vision: false,
    efforts: ['low', 'high'], defaultEffort: 'low',
  })),
] };

await withInteractionApp(async (page, settle) => {
  await page.evaluate(installNodeAgentCatalog, catalog.models);
  await page.evaluate(async data => {
    const { setModelsCache, recheckAgents } = await window.__importLive('/src/lib/use-models.ts');
    setModelsCache(data);
    await recheckAgents();
    window.__ui.getState().setWheelPans(false);
    window.__ui.getState().setCanvasDetail('auto');
    const store = window.__store.getState();
    store.setNodes([{ id: 'menu-zoom', type: 'thought', width: 740, height: 300, position: { x: 0, y: 0 }, data: {
      executionKind: 'codex', model: data.models[1].id, question: '', response: '', responses: [], responseIndex: -1,
      isCollapsed: false, isEditing: true, questionEditor: 'canvas', isEditingResponse: false, isLoading: false,
      tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
    } }]);
    store.setEdges([]);
  }, catalog);
  const card = page.locator('.react-flow__node[data-id="menu-zoom"]');
  const draft = card.locator('[data-canvas-question-editor]');
  const trigger = card.locator('[data-model-picker-trigger]');
  const panel = page.locator('[data-node-model-picker="menu-zoom"]');
  const list = panel.locator('[data-agent-model-list]');
  const park = async (y, bodyExponent) => {
    await page.evaluate(async settings => {
      const { useCanvasTypographyPreferences } = await window.__importLive('/src/lib/canvas-typography-preferences.ts');
      useCanvasTypographyPreferences.getState().setSettings({ bodySize: 16, bodyExponent: settings.bodyExponent, summaryExponent: 0 });
      await window.__rf.setViewport({ x: 420, y: settings.y, zoom: 1 }, { duration: 0 });
    }, { y, bodyExponent });
    await settle();
  };
  await draft.fill('Unsent draft');
  await park(80, .5);
  await trigger.click();
  await list.waitFor();
  const viewport = () => page.evaluate(() => window.__rf.getViewport());
  const start = await viewport();
  await list.hover();
  await page.mouse.wheel(0, 280);
  await page.waitForFunction(() => document.querySelector('[data-agent-model-list]')?.scrollTop > 0);
  assert.deepEqual(await viewport(), start, 'An ordinary wheel event inside the menu scrolls only its catalog.');

  const sweep = async (delta, exponent, modified = false) => {
    if (modified) {
      await list.hover();
      await page.keyboard.down('Control');
    } else {
      await page.mouse.move(300, 300);
    }
    await page.evaluate(power => {
      const menu = document.querySelector('[data-node-model-picker="menu-zoom"]');
      const anchor = document.querySelector('[data-node-execution-picker="menu-zoom"] [aria-expanded=true]');
      const item = menu.querySelector('[data-draft-model-option], [data-draft-model-source]');
      const centered = !!menu.querySelector('[data-agent-model-options]');
      const rightAligned = anchor.hasAttribute('data-model-picker-trigger');
      const node = anchor.closest('.conversation-node');
      const canvas = anchor.closest('.react-flow');
      const frames = [];
      let ticket;
      const sample = () => {
        const a = anchor.getBoundingClientRect(), p = menu.getBoundingClientRect(), c = canvas.getBoundingClientRect();
        const z = window.__rf.getViewport().zoom;
        const expected = Math.min(z, 1) ** power;
        const below = c.bottom - a.bottom >= a.top - c.top;
        const idealLeft = centered ? a.left + (a.width - p.width) / 2 : rightAligned ? a.right - p.width : a.left;
        const left = Math.max(c.left + 8 * expected, Math.min(idealLeft, c.right - 8 * expected - p.width));
        const gap = below ? p.top - a.bottom : a.top - p.bottom;
        frames.push({
          z, expected, opener: a.height / anchor.offsetHeight, row: item.getBoundingClientRect().height / item.offsetHeight,
          left: p.left, top: p.top, width: p.width, height: p.height, scale: parseFloat(getComputedStyle(menu).zoom),
          xError: Math.abs(p.left - left), yError: Math.abs(gap - 6 * expected),
          anchorTop: a.top, anchorLeft: a.left, anchorWidth: a.width, anchorHeight: a.height,
          time: Math.round(performance.now()), nodeHeight: node.offsetHeight,
          readingPending: canvas.hasAttribute('data-reading-zoom-pending'),
          open: menu.isConnected && anchor.isConnected && anchor.getAttribute('aria-expanded') === 'true',
        });
        ticket = requestAnimationFrame(sample);
      };
      sample();
      window.__finishMenuSamples = () => {
        cancelAnimationFrame(ticket);
        delete window.__finishMenuSamples;
        return frames;
      };
    }, exponent);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, delta);
    if (modified) await page.keyboard.up('Control');
    await page.waitForTimeout(380);
    const frames = await page.evaluate(() => window.__finishMenuSamples());
    const end = frames.at(-1);
    const resting = frames.filter(frame => frame.z === end.z);
    const lastStep = resting[0];
    const sizeError = Math.max(...frames.flatMap(f => [f.opener, f.row, f.scale].map(scale => Math.abs(scale - f.expected))));
    const positionError = Math.max(...frames.flatMap(f => [f.xError, f.yError]));
    const keys = ['left', 'top', 'width', 'height', 'anchorTop', 'anchorLeft', 'anchorWidth', 'anchorHeight'];
    const idleShift = Math.max(...resting.flatMap(f => keys.map(key => Math.abs(lastStep[key] - f[key]))));
    const label = await panel.getAttribute('data-model-picker-panel');
    console.log(label, modified ? 'Ctrl+wheel' : 'wheel', 'zoom', end.z.toFixed(3), 'scale error', sizeError.toFixed(4),
      'anchor error', positionError.toFixed(3), 'idle shift', idleShift.toFixed(3));
    if (idleShift >= .5) console.table(resting.filter(f => f.time - lastStep.time < 65 || f === end),
      ['time', 'readingPending', 'nodeHeight', ...keys]);
    assert.ok(frames.every(f => f.open), 'Wheel input alone must not dismiss the node menu.');
    assert.ok(new Set(frames.map(f => f.z)).size >= 4 && (end.z - frames[0].z) * delta < 0, 'Expected multiple real zoom steps.');
    assert.ok(end.time - lastStep.time > 180 && !end.readingPending, 'The samples must include the settled reading layout.');
    assert.ok(sizeError < .025, 'The menu, options and opener must all use the live reading curve.');
    assert.ok(positionError < 1, 'The menu must stay aligned with its opener at a six-unit distance.');
    assert.ok(idleShift < .5, 'Menu and trigger must not shift or resize after the last wheel event.');
  };
  await sweep(80, .5);
  await sweep(-80, .5, true);
  await park(440, 1);
  await sweep(-45, 1);
  await sweep(45, 1);
  await page.keyboard.press('Escape');
  assert.equal(await panel.count(), 0);
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  assert.equal(await draft.inputValue(), 'Unsent draft');
  // A wrapped draft grows past the saved node height. Its controls should
  // still follow the first frame of the final zoom step.
  await park(80, .5);
  const longDraft = 'Unsent draft '.repeat(160);
  await draft.fill(longDraft);
  await settle();
  await trigger.click();
  await list.waitFor();
  await sweep(80, .5);
  await sweep(-80, .5, true);
  await page.keyboard.press('Escape');
  assert.equal(await draft.inputValue(), longDraft);
  await draft.fill('Unsent draft');
  await park(80, .5);
  const api = card.locator('[data-node-execution-option="api"]');
  const source = panel.locator('[data-draft-model-source]');
  await api.click();
  await source.waitFor();
  await sweep(60, .5);
  await source.click();
  await panel.locator('[data-draft-model-option]').first().waitFor();
  await sweep(-60, .5);
  await page.keyboard.press('Escape');
  await source.waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await api.evaluate(el => el === document.activeElement));
  await trigger.click();
  await panel.waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: -2000, y: 0, zoom: 1 }, { duration: 0 }));
  await panel.waitFor({ state: 'detached' });
  console.log('PASS node menu wheel, trigger geometry, anchor tracking, Escape and offscreen dismissal');
}, async (route, path) => {
  if (path !== '/api/models') return false;
  await route.fulfill({ json: catalog });
  return true;
});
