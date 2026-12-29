import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';

function assertFileShadow(shadow, opacity) {
  const match = /^rgba\(\d+, \d+, \d+, ([\d.]+)\) 0px 2\.5px 7\.5px 0px$/.exec(shadow);
  assert.ok(match, 'Expected one file shadow at 1.25× the soft offset and blur, got ' + shadow);
  // Computed rgba() rounds alpha to the browser's 8-bit color precision.
  assert.ok(Math.abs(Number(match[1]) - opacity) < 1 / 255, 'Unexpected file shadow opacity: ' + shadow);
}

await withInteractionApp(async page => {
  const answer = '这段历史回答用来检查回放。节点会逐段收到原文，结束之后可以继续操作。'.repeat(3);
  await page.evaluate(async text => {
    const { makeNode } = await window.__importLive('/src/lib/import-chat.ts');
    const nodes = [makeNode('下次观察有哪些安排？', text)];
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, answer);
  const original = () => page.evaluate(() => window.__store.getState().nodes.map(n => [n.id, n.data.question, n.data.response]));
  const before = await original();
  const card = page.locator('[data-visual-card]');
  const frame = page.frameLocator('[data-visual-frame]');
  const play = card.locator('[data-visual-play]');
  const noNestedSettings = async () => {
    assert.equal(await frame.locator('[data-settings-entry], [data-settings-panel]').count(), 0);
    assert.equal(await frame.locator('body').evaluate(() => {
      window.__ui.getState().setApiKeyModalOpen(true, 'visual');
      return window.__ui.getState().apiKeyModalOpen;
    }), false);
  };
  const shadow = (type, value) => card.locator('[data-' + type + '-shadow="' + value + '"]').click();
  const savedShadows = () => page.locator('html').evaluate(el => [el.dataset.nodeShadow, el.dataset.selectionShadow]);
  const demoSettings = page.locator('[data-demo-canvas-preferences]');
  const openSamples = async () => {
    await openSettingsSection(page, 'demoCanvas');
    await demoSettings.locator('[data-overview-upload]:enabled').waitFor();
    assert.equal(await demoSettings.locator('[data-edit-visual-scene]').count(), 0);
  };
  const compareAfterListing = async () => {
    await demoSettings.waitFor();
    await openSettingsSection(page, 'visual');
    await page.locator('[data-open-visual-preview]').click();
    await card.locator('[data-visual-apply]:enabled').waitFor({ timeout: 30000 });
    assert.equal(await card.locator('[data-visual-tab="parameters"]').getAttribute('aria-selected'), 'true');
    assert.equal(await play.isVisible(), false);
    assert.equal(await card.locator('.visual-views').isVisible(), false);
    assert.equal(await card.locator('[data-edit-visual-scene], [data-save-visual-scene]').count(), 0);
    await noNestedSettings();
  };
  await openSettingsSection(page, 'visual');
  assert.equal(await page.locator('[data-edit-visual-scene]').count(), 0);
  assert.deepEqual(await savedShadows(), ['document', 'none']);
  const sampleShadows = preset => page.locator('[data-visual-preferences] [data-node-shadow="' + preset + '"] [data-shadow-face]')
    .evaluateAll(faces => faces.map(face => getComputedStyle(face).boxShadow));
  const soft = await sampleShadows('soft');
  assert.equal(soft.length, 2);
  assert.equal(soft[0], soft[1], 'Soft applies to both the conversation and file sample');
  const [chatShadow, fileShadow] = await sampleShadows('document');
  assert.equal(chatShadow, soft[0], 'Only the file sample gets the 1.25× shadow');
  assertFileShadow(fileShadow, 0.1125);
  // Existing installations can have a saved layout and camera before the
  // collection is opened for the first time. Exercise that upgrade directly.
  await page.evaluate(async pdf => {
    const { makeWetlands } = await window.__importLive('/src/lib/visual-scene.ts');
    const { set } = await window.__importLive('/src/lib/disk-storage.ts');
    const { nodes, edges } = await makeWetlands({ pdf });
    const chat = nodes.find(n => n.id === 'chat');
    chat.position = { x: 125, y: 44 };
    chat.data.question = 'Edited demo';
    const center = { x: (innerWidth / 2 - 145) / .73, y: (innerHeight / 2 - 80) / .73, zoom: .73 };
    await set('thoughtdag:visual-scene:v1', { graph: { nodes, edges: edges.filter(e => e.source !== 'chat') }, center });
  }, readFileSync(new URL('../src/assets/canvas-example/pdf.pdf', import.meta.url)).toString('base64'));
  await openSamples();
  await demoSettings.locator('[data-overview-card="legacy"]').waitFor();
  await compareAfterListing();
  await frame.locator('.react-flow__node[data-id="docx"] canvas').first().waitFor();
  const doc = frame.locator('.react-flow__node[data-id="docx"] .material-file');
  const graph = () => frame.locator('.react-flow').evaluate(() => {
    const state = window.__store.getState(), node = state.nodes.find(n => n.id === 'chat');
    return [node.position.x, node.data.question, state.edges.some(e => e.source === 'chat')];
  });
  assert.deepEqual(await graph(), [125, 'Edited demo', false]);
  const view = await frame.locator('.react-flow').evaluate(() => window.__rf.getViewport());
  assert.ok(Math.abs(view.x - 145) < 1 && Math.abs(view.y - 80) < 1 && Math.abs(view.zoom - 0.73) < 0.001,
    'The saved camera should survive reopening: ' + JSON.stringify(view));
  const style = () => doc.evaluate(el => getComputedStyle(el).boxShadow);
  const rest = await style();
  assert.equal(rest, fileShadow, 'The document on the canvas matches its settings sample');
  await card.getByRole('button', { name: '暗', exact: true }).click();
  await frame.locator('html[data-theme="dark"]').waitFor();
  assertFileShadow(await style(), 0.4);
  await card.getByRole('button', { name: '亮', exact: true }).click();
  await frame.locator('html[data-theme="light"]').waitFor();
  await shadow('node', 'soft');
  await frame.locator('html[data-node-shadow="soft"]').waitFor();
  assert.match(await style(), /0px 2px 6px/);
  assert.doesNotMatch(await style(), /,\s*rgba?\(/);
  await shadow('node', 'floating');
  await frame.locator('html[data-node-shadow="floating"]').waitFor();
  assert.match(await style(), /0px 8px 22px/);
  await shadow('node', 'document');
  await frame.locator('html[data-node-shadow="document"]').waitFor();
  assert.equal(await style(), rest);
  await doc.locator('.drag-handle').first().click({ position: { x: 8, y: 10 } });
  assert.equal(await style(), 'none');
  await shadow('selection', 'glow');
  assert.notEqual(await style(), 'none');
  await frame.locator('html[data-node-shadow="document"][data-selection-shadow="glow"]').waitFor();
  assert.deepEqual(await savedShadows(), ['document', 'none']);

  await card.locator('[data-visual-tab="canvasTools"]').click();
  await play.waitFor();
  assert.equal(await card.locator('[data-node-shadow-options]').isVisible(), false);
  assert.equal(await card.locator('[data-visual-apply]').isVisible(), false);
  const child = await page.locator('[data-visual-frame]').elementHandle().then(el => el.contentFrame());
  const last = () => child.evaluate(() => window.__store.getState().nodes.at(-1).data.response);
  for (const channel of ['cli','app','api']) {
    await card.locator('.canvas-layout-choice:has(input[value="' + channel + '"])').click();
    await play.click();
    await child.waitForFunction(() => {
      const data = window.__store.getState().nodes.at(-1).data;
      return data.isLoading && data.response.length > 0;
    });
    assert.ok(answer.startsWith(await last()));
    if (channel === 'cli') {
      await card.locator('[data-visual-tab="parameters"]').click();
      assert.equal(await play.isVisible(), false);
      await card.locator('[data-visual-tab="canvasTools"]').click();
      if (await card.getAttribute('data-visual-playing')) await play.click();
    }
    await child.waitForFunction(() => !window.__store.getState().nodes.at(-1).data.isLoading);
    if (channel !== 'cli') assert.equal(await last(), answer);
  }
  await card.getByRole('button', { name: '退出对比' }).click();
  await page.locator('[data-visual-preferences]').waitFor();
  assert.deepEqual(await savedShadows(), ['document', 'none']);
  await page.locator('[data-visual-preferences] [data-node-shadow="soft"]').click();
  await shadow('selection', 'glow');
  await card.locator('[data-visual-apply]').click({ timeout: 30000 });
  await card.waitFor({ state: 'detached' });
  await page.locator('html[data-node-shadow="soft"][data-selection-shadow="glow"]').waitFor();
  for (const section of ['general', 'nodes', 'edges']) {
    const origin = section === 'general' ? 'visual' : section;
    await openSettingsSection(page, origin);
    const preview = page.locator(`[data-preview-settings="${section}"]`);
    await preview.click();
    await card.locator('[data-visual-apply]:enabled').waitFor({ timeout: 30000 });
    assert.equal(await card.getAttribute('data-preview-section'), section);
    await noNestedSettings();
    await card.locator('[data-visual-tab="canvasTools"]').click();
    if (section === 'nodes') {
      assert.ok(await card.locator('[data-focus-highlight]').isVisible());
      assert.equal(await play.isVisible(), false);
      await card.locator('[data-ruler-view="replay"]').click();
      assert.equal(await card.locator('[data-focus-highlight]').isVisible(), false);
    } else {
      assert.equal(await card.locator('[data-ruler-view]').count(), 0);
    }
    assert.ok(await play.isVisible());
    assert.equal(await card.locator('[data-visual-pane="parameters"]').isVisible(), false);
    await card.locator('[data-visual-tab="parameters"]').click();
    assert.ok(await card.locator('[data-visual-apply]').isVisible());
    assert.equal(await card.locator('[data-node-shadow-options], [data-save-visual-scene]').count(), 0);
    if (section === 'general') {
      const old = await page.locator('html').getAttribute('data-paper');
      const next = old === 'plain' ? 'grid' : 'plain';
      await card.locator(`[data-paper="${next}"]`).click();
      await frame.locator(`html[data-paper="${next}"]`).waitFor();
      await card.getByRole('button', { name: '退出对比' }).click();
      await page.locator('[data-visual-theme]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-paper'), old);
      await preview.click();
      await card.locator('[data-visual-apply]:enabled').waitFor({ timeout: 30000 });
      await card.locator(`[data-paper="${next}"]`).click();
      await card.locator('[data-visual-apply]').click();
      await page.locator(`html[data-paper="${next}"]`).waitFor();
    } else if (section === 'nodes') {
      assert.ok(await card.locator('[data-canvas-detail="summary"] + span').isVisible());
      await card.locator('label:has([data-canvas-detail="summary"])').click();
      assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
      await frame.locator('[data-node-detail-level="summary"]').first().waitFor({ state: 'attached' });
      await card.getByRole('button', { name: '退出对比' }).click();
      assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
    } else {
      const lead = card.locator('[data-routing-lead-length] input[type=number]');
      await lead.fill('');
      await card.locator('[data-visual-apply]:disabled').waitFor();
      await lead.fill('5');
      await card.locator('[data-visual-apply]').click();
      await page.locator('[data-settings-panel] [data-routing-lead-length] input[type=number]').waitFor();
      assert.equal(await page.locator('[data-settings-panel] [data-routing-lead-length] input[type=number]').inputValue(), '5');
    }
    await page.locator(`[data-settings-section="${origin}"][aria-current=page]`).waitFor({ state: 'attached' });
    assert.deepEqual(await savedShadows(), ['soft', 'glow']);
  }
  await openSamples();
  await demoSettings.locator('[data-overview-card="legacy"] .overview-open').click();
  const viewer = page.locator('[data-overview-viewer]');
  await viewer.locator('[data-overview-review]:enabled').waitFor({ timeout: 30000 });
  await noNestedSettings();
  assert.deepEqual(await graph(), [125, 'Edited demo', false]);
  assert.equal(await frame.locator('.react-flow__node').count(), 14, 'Replayed nodes are temporary during comparison');
  await viewer.locator('[data-overview-back]').click();
  await compareAfterListing();
  assert.deepEqual(await graph(), [125, 'Edited demo', false]);
  await card.getByRole('button', { name: '退出对比' }).click();
  await openSamples();
  await demoSettings.locator('[data-overview-action="copy"]').first().click();
  await demoSettings.locator('[data-group="overview"] [data-overview-card]').nth(1).waitFor();
  await demoSettings.locator('[data-group="overview"] .overview-open').nth(1).press('Alt+ArrowLeft');
  await demoSettings.locator('[data-overview-upload]:enabled').waitFor();
  await compareAfterListing();
  assert.deepEqual(await frame.locator('.react-flow').evaluate(() =>
    window.__store.getState().nodes.map(n => [n.id, n.data.question, n.data.response])), before,
    'The new first copy drives visual comparisons');
  assert.deepEqual(await original(), before);
});
console.log('Visual comparison and isolated replay passed.');
