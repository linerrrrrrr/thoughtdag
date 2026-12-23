import assert from 'node:assert/strict';
import { runBrowserChecks } from './fixtures/browser-checks.mjs';

const suites = {
  property: 'scripts/test-property-detail-ui.mjs',
  canvas: 'scripts/test-canvas-type-scale-ui.mjs',
  spacing: 'scripts/test-settings-spacing-ui.mjs',
};
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: node scripts/run-property-detail-validation.mjs [--suite property|canvas|spacing|all]\nOptional: CHROME_PATH=/absolute/path/to/chromium');
  process.exit(0);
}
assert.ok(args.length === 0 || args.length === 2 && args[0] === '--suite', 'Use --suite property|canvas|spacing|all');
const selection = args[1] ?? 'all';
assert.ok(selection === 'all' || Object.hasOwn(suites, selection), 'Unknown validation suite: ' + selection);
const selected = selection === 'all' ? Object.entries(suites) : [[selection, suites[selection]]];
await runBrowserChecks(selected);
