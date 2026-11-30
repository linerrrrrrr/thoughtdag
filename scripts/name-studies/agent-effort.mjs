import { openAgentSettings } from './agent-panel.mjs';

export async function capture(page, base, state, snapshot, ids) {
  const { panel } = await openAgentSettings(page, base, state);
  const parameters = panel.locator('.agent-options-parameters');
  const heading = parameters.locator('header');
  // Use one crop so the marked boundary is the only visual difference between candidates.
  const locators = {
    parameters,
    field: parameters.locator('[data-agent-effort-field]'),
    heading,
    label: heading.locator('label'),
    value: parameters.locator('output'),
    slider: parameters.locator('input[type="range"]'),
    levels: parameters.locator('.agent-options-bars'),
  };
  const shots = {};
  for (const id of ids) shots[id] = await snapshot(locators[id], panel);
  return shots;
}
