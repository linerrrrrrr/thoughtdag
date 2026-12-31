// Exercise the real npm and Vite entry points against an isolated copy.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { on } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createTestServer } from './vite-test-server.mjs';

async function waitForResponse(url, expected) {
  const deadline = Date.now() + 20000;
  let last;
  do {
    const res = await fetch(url);
    const body = await res.text();
    last = res.status + ' ' + body.slice(0, 600);
    if (expected ? res.status === 503 && expected.test(body) : res.status === 200) return;
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('Unexpected dev server response: ' + last);
}

async function storageRequest(url, request) {
  const res = await fetch(url + '/__thoughtdag_storage', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-thoughtdag-storage': '1' },
    body: JSON.stringify({ protocol: 3, ...request }),
  });
  assert.equal(res.status, 200, 'The design gate must leave local storage available');
  return res.json();
}

export async function testRegistrationGate({ name, sourceFile, marker, replacement = '', expected, check, extraBuildTest }) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const scratch = path.join(root, 'local-tests');
  await fs.mkdir(scratch, { recursive: true });
  const fixture = await fs.mkdtemp(path.join(scratch, name + '-gate-'));
  let server;
  process.env.THOUGHTDAG_DISK_STORAGE = '1';
  // Test mode never opens a checkout's live library, even in a copied project.
  process.env.THOUGHTDAG_HOME = path.join(fixture, 'test-home');
  function rejectedBuild() {
    const build = spawnSync('npm run build', { cwd: fixture, shell: true, encoding: 'utf8', timeout: 180000 });
    assert.ifError(build.error);
    assert.notEqual(build.status, 0, 'the normal production build must reject the omission');
    return build.stdout + build.stderr;
  }
  try {
    // The production registry gate runs in Vite, after the real type check.
    const files = ['package.json', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json', 'vite.config.ts', 'scripts', 'src',
      'public', 'runtime', 'desktop', 'workbench/examples/canvas-fixture.tsx', 'vendor/design-references', 'server.mjs',
      ...(await fs.readdir(root)).filter(file => /\.html?$/.test(file))];
    for (const name of files) {
      const target = path.join(fixture, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.cp(path.join(root, name), target, {
        recursive: true,
        filter: file => !['node_modules', 'dist', 'out', 'payload', 'build'].includes(path.basename(file)),
      });
    }
    assert.deepEqual(check(fixture), [], 'the unmodified source must pass the same gate');
    // The live project ignores local-tests. The copy has its own watcher.
    process.chdir(fixture);
    const config = {
      root: fixture, cacheDir: path.join(fixture, '.vite'), configFile: path.join(fixture, 'vite.config.ts'), logLevel: 'silent',
      optimizeDeps: { noDiscovery: true, include: [] },
    };
    server = await createTestServer(config);
    await server.listen();
    const url = 'http://127.0.0.1:' + server.httpServer.address().port;
    await waitForResponse(url);
    const { namespace } = await storageRequest(url, { op: 'connect', origin: url });
    const file = path.join(fixture, sourceFile);
    // The HTTP listener can start before the initial recursive watch scan.
    const deadline = Date.now() + 15000;
    while (!Object.values(server.watcher.getWatched()).some(entries => entries.includes(path.basename(file)))) {
      assert.ok(Date.now() < deadline, 'Vite must be watching ' + sourceFile + ' before editing it');
      await delay(50);
    }
    const original = await fs.readFile(file, 'utf8');
    assert.equal(original.split(marker).length, 2, 'remove exactly one real registration');
    await fs.writeFile(file, original.replace(marker, replacement));
    assert.match(check(fixture).join('\n'), expected);
    await waitForResponse(url, expected);
    const canvas = { namespace, space: 'kv', key: 'thoughtdag:project:registry-test' };
    const value = JSON.stringify({ format: 1, value: { state: { nodes: [], edges: [] }, version: 1 }, special: [] });
    const save = await storageRequest(url, { ...canvas, op: 'compareSet', expectedRevision: null, value });
    assert.equal(save.applied, true);
    const loaded = await storageRequest(url, { ...canvas, op: 'get' });
    assert.equal(loaded.value, value);
    assert.equal(loaded.revision, save.revision);
    console.log('PASS local canvas storage stays available while the design gate rejects hot edits');
    const output = rejectedBuild();
    assert.match(output, expected);
    console.log('PASS npm run build rejected the omitted registration:', output.split(/\r?\n/).find(line => expected.test(line)));
    await assert.rejects(() => createTestServer(config), expected);
    if (extraBuildTest) await extraBuildTest(fixture, rejectedBuild);
    await fs.writeFile(file, original);
    await waitForResponse(url);
    assert.deepEqual(check(fixture), [], 'restoring the marker repairs the gate');
    // A browser may open after both the invalid edit and its repair.
    const probe = 'registry-test:probe';
    server.ws.on(probe, (_data, client) => client.send(probe));
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/?token=' + server.config.webSocketToken, 'vite-hmr');
    try {
      for await (const [message] of on(socket, 'message', { signal: AbortSignal.timeout(5000) })) {
        const payload = JSON.parse(message.data);
        assert.notEqual(payload.type, 'error', 'restored sources replayed an old overlay: ' + payload.err?.message);
        if (payload.type === 'connected') socket.send(JSON.stringify({ type: 'custom', event: probe }));
        if (payload.type === 'custom' && payload.event === probe) break;
      }
    } finally { socket.close(); }
    console.log('PASS Vite rejected invalid startup and hot edits, then resumed after restoration');
  } finally {
    await server?.close();
    process.chdir(root);
    if (path.dirname(await fs.realpath(fixture)) === await fs.realpath(scratch)) {
      await fs.rm(fixture, { recursive: true, force: true });
    }
  }
}
