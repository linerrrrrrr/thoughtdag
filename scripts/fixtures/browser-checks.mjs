// Own the local server and browser processes in one invocation, including isolated executors.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer as createPortProbe } from 'node:net';
import { createServer } from 'vite';

export async function runBrowserChecks(selected) {
  const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
  // Chromium creates its Unix socket below TMPDIR. A checkout path can exceed
  // the socket limit before the browser has even created a page.
  const temporary = await mkdtemp(path.join(tmpdir(), 'td-'));
  const cacheParent = path.join(projectRoot, 'node_modules', '.cache');
  await mkdir(cacheParent, { recursive: true });
  const cacheDirectory = await mkdtemp(path.join(cacheParent, 'browser-checks-'));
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
      define: { 'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:' + port) },
      optimizeDeps: { entries: ['index.html'] },
      server: { host: '127.0.0.1', port, strictPort: true, open: false, hmr: false, watch: null },
    });
    await server.listen();
    const address = server.httpServer.address();
    assert.ok(address && typeof address !== 'string' && address.address === '127.0.0.1', 'The validation server listens only on loopback');
    const appUrl = `http://127.0.0.1:${address.port}`;
    console.log('Validation server:', appUrl);

    for (const [name, script] of selected) {
      console.log('RUN browser check:', name);
      const exitCode = await new Promise((resolve, reject) => {
        activeChild = spawn(process.execPath, [script], {
          cwd: projectRoot, stdio: 'inherit',
          env: { ...process.env, APP_URL: appUrl, VITE_API_BASE: appUrl, TMPDIR: temporary, TMP: temporary, TEMP: temporary },
        });
        activeChild.once('error', reject);
        activeChild.once('exit', (code, signal) => resolve(signal ? 1 : code ?? 1));
      });
      activeChild = undefined;
      console.log(exitCode === 0 ? 'PASS' : 'FAIL', 'browser check:', name);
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
}
