import { runBrowserChecks } from './fixtures/browser-checks.mjs';

await runBrowserChecks([
  ['visual spacing', 'scripts/test-visual-spacing-ui.mjs'],
  ['settings spacing', 'scripts/test-settings-spacing-ui.mjs'],
]);
