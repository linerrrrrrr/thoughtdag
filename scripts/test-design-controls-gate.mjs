import { testRegistrationGate } from './fixtures/design-registry-gate.mjs';
import { readDesignSources } from './check-design-sources.mjs';
import { inspectControls } from './check-design-controls.mjs';

// The buttons still type-check and render, but lose their shared wrapping
// boundary. All entry points must report the same structural violation.
await testRegistrationGate({
  name: 'controls', sourceFile: 'src/design-system/MetadataFields.tsx',
  marker: 'data-action-pair', replacement: 'data-pair-probe',
  expected: /MetadataFields\.tsx:\d+ <button> Use one editor action role/,
  check: root => inspectControls(readDesignSources(root)).issues,
});
