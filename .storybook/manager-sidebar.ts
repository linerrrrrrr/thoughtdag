import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPatch } from 'diff';

// 10.6.9 unmounts the sidebar handle on close but only rebinds listeners on
// desktop/panel changes. Keep its native drag and keyboard logic in both builds.
export function sidebarManagerAsset() {
  const require = createRequire(import.meta.url);
  if (require('storybook/package.json').version !== '10.6.9') return [];
  const pkg = dirname(require.resolve('storybook/package.json'));
  const source = readFileSync(join(pkg, 'dist/manager/runtime.js'), 'utf8');
  const patch = readFileSync(new URL('./manager-sidebar.patch', import.meta.url), 'utf8');
  const patched = applyPatch(source, patch);
  if (patched === false) throw new Error('The Storybook 10.6.9 sidebar fix does not match the installed manager.');

  const from = '../tmp/storybook-manager-10.6.9/runtime.js';
  const file = fileURLToPath(new URL(from, import.meta.url));
  if (!existsSync(file) || readFileSync(file, 'utf8') !== patched) {
    mkdirSync(dirname(file), { recursive: true });
    const temp = file + '.' + process.pid + '.tmp';
    writeFileSync(temp, patched);
    renameSync(temp, file);
  }
  return [{ from, to: '/sb-manager/runtime.js' }];
}
