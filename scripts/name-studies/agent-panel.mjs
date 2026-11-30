import assert from 'node:assert/strict';

export async function openAgentSettings(page, base, state) {
  const url = new URL('iframe.html', base);
  url.search = new URLSearchParams({
    id: 'page-inspector--inspect', viewMode: 'story', 'wb-example': 'PageInspector',
    scene: 'canvas', globals: 'theme:' + state.theme,
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.locator('html[data-scenario-ready=true]').evaluate(() => {
    window.dispatchEvent(new CustomEvent('workbench:focus-scenario-node', { detail: 'agent-ready' }));
  });
  const node = page.locator('.react-flow__node[data-id="agent-ready"]');
  const trigger = node.locator('[data-model-picker-trigger]');
  const sources = node.locator('[data-node-execution-option="codex"]');
  const panel = page.locator('.draft-source-panel[data-model-picker-panel]');
  await trigger.waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), state.theme);
  await trigger.click();
  const model = panel.getByRole('button', { name: state.model, exact: true });
  await model.click();
  const effort = panel.locator('.agent-options-bars').getByRole('button', { name: state.effort, exact: true });
  await effort.click();
  assert.equal(await model.getAttribute('aria-pressed'), 'true');
  assert.equal(await effort.getAttribute('aria-pressed'), 'true');
  return { node, trigger, sources, panel, model, effort };
}

// Define the visual boundaries independently of the inspector's hit test, labels and ownership.
export async function capture(page, base, state, snapshot) {
  const { trigger, sources, panel, model, effort } = await openAgentSettings(page, base, state);
  const shots = {};
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await trigger.blur();
  await page.getByRole('tooltip').waitFor({ state: 'hidden' });
  shots.canvas = await snapshot(page.locator('.react-flow__pane'));
  shots.trigger = await snapshot(trigger);
  await sources.click();
  await panel.locator('[data-draft-model-source="agent/Codex"]').waitFor();
  shots.sources = await snapshot(panel);
  await panel.locator('[data-draft-model-source="agent/Codex"]').click();
  await effort.waitFor();
  assert.equal(await model.getAttribute('aria-pressed'), 'true');
  assert.equal(await effort.getAttribute('aria-pressed'), 'true');
  shots.panel = await snapshot(panel, panel);
  shots.list = await snapshot(panel.locator('.agent-options-catalog'), panel);
  shots.parameters = await snapshot(panel.locator('.agent-options-parameters'), panel);
  return shots;
}
