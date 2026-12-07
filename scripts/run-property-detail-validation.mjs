// Own the local server and browser processes in one invocation, including isolated executors.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer as createPortProbe } from 'node:net';
import { createServer } from 'vite';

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
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const outputRoot = path.join(projectRoot, 'local-tests');
await mkdir(outputRoot, { recursive: true });
const temporary = await mkdtemp(path.join(outputRoot, '.property-validation-'));
const cacheParent = path.join(projectRoot, 'node_modules', '.cache');
await mkdir(cacheParent, { recursive: true });
const cacheDirectory = await mkdtemp(path.join(cacheParent, 'property-validation-'));
const priorStorage = process.env.THOUGHTDAG_DISK_STORAGE;
const priorDataHome = process.env.THOUGHTDAG_HOME;
// UI fixtures intercept storage and API routes. The server must never require a real user vault.
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.THOUGHTDAG_HOME = path.join(temporary, 'data');
let server, activeChild;
const interrupt = signal => { activeChild?.kill(signal); };
const onInterrupt = () => interrupt('SIGINT');
const onTerminate = () => interrupt('SIGTERM');
process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);
try {
  // Vite treats port 0 as its default port. Ask the OS for an available loopback port first.
  const probe = createPortProbe();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  // Keep optimized dependencies under node_modules so the normal React transform excludes them.
  server = await createServer({ root: projectRoot, mode: 'test', cacheDir: cacheDirectory,
    optimizeDeps: { entries: ['index.html'] },
    server: { host: '127.0.0.1', port, strictPort: true, open: false },
  });
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string' && address.address === '127.0.0.1', 'The validation server listens only on loopback');
  const appUrl = `http://127.0.0.1:${address.port}`;
  console.log('Validation server:', appUrl);
  for (const [name, script] of selected) {
    console.log('RUN node display suite:', name);
    const exitCode = await new Promise((resolve, reject) => {
      activeChild = spawn(process.execPath, [script], {
        cwd: projectRoot, stdio: 'inherit',
        env: { ...process.env, APP_URL: appUrl, TMPDIR: temporary, TMP: temporary, TEMP: temporary },
      });
      activeChild.once('error', reject);
      activeChild.once('exit', (code, signal) => resolve(signal ? 1 : code ?? 1));
    });
    activeChild = undefined;
    console.log(exitCode === 0 ? 'PASS' : 'FAIL', 'node display suite:', name);
    if (exitCode !== 0) process.exitCode = 1;
  }
} finally {
  activeChild?.kill('SIGTERM');
  await server?.close();
  process.off('SIGINT', onInterrupt);
  process.off('SIGTERM', onTerminate);
  if (priorStorage === undefined) delete process.env.THOUGHTDAG_DISK_STORAGE;
  else process.env.THOUGHTDAG_DISK_STORAGE = priorStorage;
  if (priorDataHome === undefined) delete process.env.THOUGHTDAG_HOME;
  else process.env.THOUGHTDAG_HOME = priorDataHome;
  await rm(temporary, { recursive: true, force: true });
  await rm(cacheDirectory, { recursive: true, force: true });
}
