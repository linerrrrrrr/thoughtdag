import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import configuration from '../runtime/desktop-office-config.cjs';

for (const file of ['package.json', 'package-lock.json', 'desktop/package.json', 'desktop/package-lock.json']) {
  assert.doesNotMatch(await readFile(file, 'utf8'), /superdoc/i, file + ' must not restore a second DOCX editor');
}
const { loadDesktopOfficeEnvironment } = configuration;
const directory = await mkdtemp(path.join(process.cwd(), '.office-runtime-test-'));
const old = path.join(directory, 'office-config.json');
const root = path.join(directory, 'office-server');
const file = path.join(root, 'office-config.json');
const secret = 'private-test-key-never-written-to-product-0123456789';
const input = { version: 1, url: 'http://127.0.0.1:8080', jwtSecret: secret,
  callbackBaseUrl: 'http://host.docker.internal:3002', callbackHost: '0.0.0.0', callbackPort: 3002 };
let status = 200, requests = 0;
const runtime = { mode: 'local', local: { configured: false, available: false }, server: { configured: false, available: false }, editors: [] };
const host = createServer((request, response) => {
  assert.equal(request.url, '/api/office/runtime');
  assert.equal(request.headers['x-thoughtdag-office'], '1');
  assert.equal(request.headers.authorization, undefined, 'Discovery never transports the shared secret');
  requests++;
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(runtime));
});
const originalWindow = globalThis.window;

try {
  assert.deepEqual(await loadDesktopOfficeEnvironment(directory), {}, 'Missing optional configuration preserves the existing environment');
  await assert.rejects(stat(root), { code: 'ENOENT' }, 'Discovery must not provision a server');
  await writeFile(old, JSON.stringify(input));
  assert.equal((await loadDesktopOfficeEnvironment(directory)).ONLYOFFICE_JWT_SECRET, secret);
  await assert.rejects(stat(root), { code: 'ENOENT' }, 'Legacy credentials are not copied');
  await mkdir(root);
  await writeFile(file, '\uFEFF' + JSON.stringify(input));
  await assert.rejects(loadDesktopOfficeEnvironment(directory), error =>
    error.message.includes(file) && error.message.includes(old) && !error.message.includes(secret));
  await rm(old);
  assert.deepEqual(await loadDesktopOfficeEnvironment(path.join(directory, 'another-profile')), {});
  const env = await loadDesktopOfficeEnvironment(directory);
  assert.deepEqual(env, {
    ONLYOFFICE_URL: input.url, ONLYOFFICE_INTERNAL_URL: input.url, ONLYOFFICE_JWT_SECRET: secret,
    ONLYOFFICE_CALLBACK_BASE_URL: input.callbackBaseUrl, ONLYOFFICE_CALLBACK_HOST: '0.0.0.0', ONLYOFFICE_CALLBACK_PORT: '3002',
  });
  await writeFile(file, JSON.stringify({ ...input, url: 'https://documents.example.test/office',
    internalUrl: 'http://127.0.0.1:8081' }));
  const changed = await loadDesktopOfficeEnvironment(directory);
  assert.equal(changed.ONLYOFFICE_URL, 'https://documents.example.test/office', 'A new launch reloads the file rather than cached configuration');
  assert.equal(changed.ONLYOFFICE_INTERNAL_URL, 'http://127.0.0.1:8081');

  for (const invalid of [
    '{"jwtSecret":"' + secret,
    JSON.stringify({ ...input, NODE_OPTIONS: '--require attacker.cjs' }),
    JSON.stringify({ ...input, version: 2 }),
    JSON.stringify({ ...input, url: 'file:///private/document.docx' }),
    JSON.stringify({ ...input, url: `https://user:${secret}@documents.example.test` }),
    JSON.stringify({ ...input, callbackBaseUrl: 'https://host.example.test/callback?key=' + secret }),
    JSON.stringify({ ...input, callbackHost: 'https://host.example.test' }),
    JSON.stringify({ ...input, callbackPort: 0 }),
    JSON.stringify({ ...input, jwtSecret: 'too short' }),
    JSON.stringify({ ...input, jwtSecret: secret + '\u0000' }),
    ' '.repeat(65 * 1024),
  ]) {
    await writeFile(file, invalid);
    await assert.rejects(loadDesktopOfficeEnvironment(directory), error => {
      assert.match(error.message, /Document service configuration/);
      assert.ok(error.message.includes(file), 'An invalid configuration points to the file to fix');
      assert.ok(!error.message.includes(secret), 'Diagnostics never repeat a credential or malformed JSON snippet');
      return true;
    });
  }
  const other = path.join(directory, 'other');
  await mkdir(other);
  await symlink(root, path.join(other, 'office-server'), 'junction');
  await assert.rejects(loadDesktopOfficeEnvironment(other), /Document service configuration/);
  console.log('PASS profile isolation, legacy config, conflict rejection and linked folder protection');
  console.log('PASS desktop configuration reload, fixed environment mapping, invalid file failures and secret-safe diagnostics');

  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${host.address().port}`;
  const bundle = await build({ entryPoints: ['src/lib/office-document-client.ts'], bundle: true, format: 'esm', platform: 'node', write: false,
    define: { 'import.meta.env': JSON.stringify({ VITE_API_BASE: base, DEV: false }) } });
  const url = 'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64');
  globalThis.window = undefined;
  const web = await import(url + '#web');
  assert.deepEqual(await web.officeRuntime(), runtime, 'An unconfigured service remains visible to the settings screen');
  status = 503;
  await assert.rejects(web.officeRuntime(), /Document service request failed/);
  status = 200;
  runtime.local = { configured: true, available: true };
  assert.deepEqual(await web.officeRuntime(), runtime, 'A recovered service is available without a frontend rebuild');
  assert.equal(requests, 3);
  globalThis.window = { desktop: {}, location: { origin: 'http://127.0.0.1:12345' } };
  const desktop = await import(url + '#desktop');
  assert.equal(desktop.officeApiBase, '/api/office', 'Desktop always uses the host of its own window');
  assert.equal(requests, 3, 'Importing the desktop client never contacts a different host');
  console.log('PASS service state, explicit failure and recovery, desktop host isolation');
} finally {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (host.listening) {
    const closed = new Promise(resolve => host.close(resolve));
    host.closeAllConnections();
    await closed;
  }
  await rm(directory, { recursive: true, force: true });
}
