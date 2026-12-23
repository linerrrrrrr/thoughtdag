import { testRegistrationGate } from './fixtures/design-registry-gate.mjs';
import { checkCursors } from './check-cursors.mjs';

await testRegistrationGate({
  name: 'cursor', sourceFile: 'src/components/ui/CondenseDialog.tsx',
  // Keep the drag state read so TypeScript reaches the missing cursor check.
  marker: 'data-cursor={dragging', replacement: 'data-probe={dragging',
  expected: /CondenseDialog\.tsx:\d+: [^\n]*cursor/i, check: checkCursors,
});
