import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { testRegistrationGate } from './fixtures/design-registry-gate.mjs';
import { checkSettingsSpacing } from './check-settings-spacing.mjs';

await testRegistrationGate({
  name: 'settings-spacing',
  sourceFile: 'src/components/ui/WorkspaceSettings.css',
  marker: 'row-gap: var(--settings-space-row);',
  expected: /Missing registered CSS declaration: .*WorkspaceSettings\.css \| \.settings-route-controls/,
  check: checkSettingsSpacing,
  async extraBuildTest(fixture) {
    const file = path.join(fixture, 'src/design-system/settings-spacing.json');
    const original = await fs.readFile(file, 'utf8');
    const registry = JSON.parse(original);
    delete registry.pages.nodes;
    registry.measurement.boundary = 'container';
    registry.roles['slider-row'].px = registry.roles.row.px;
    registry.roles['field-heading'].px = registry.roles['field-hint'].px;
    registry.roles['text-row'].px = registry.roles['text-heading'].px;
    registry.roles['switch-row'].px = registry.roles.row.px;
    registry.principles.forms.source = 'missing-source';
    await fs.writeFile(file, JSON.stringify(registry));
    const diagnostics = checkSettingsSpacing(fixture).join('\n');
    assert.match(diagnostics, /unregistered settings page nodes/);
    assert.match(diagnostics, /expected painted edges/);
    assert.match(diagnostics, /expected hint < heading < row < slider-row < section/);
    assert.match(diagnostics, /expected field-hint < field-heading < row < section/);
    assert.match(diagnostics, /expected text-hint < text-heading < text-row < section/);
    assert.match(diagnostics, /expected switch-hint < switch-heading < switch-row < section/);
    assert.match(diagnostics, /incomplete upstream reference or adaptation for forms/);
    await fs.writeFile(file, original);
  },
});
