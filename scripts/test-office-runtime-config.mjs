import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import configuration from '../runtime/desktop-office-config.cjs';

const { loadDesktopOfficeEnvironment } = configuration;
const directory = await mkdtemp(path.join(process.cwd(), '.office-runtime-test-'));
const file = path.join(directory, 'office-config.json');
const secret = 'private-test-key-never-written-to-product-0123456789';
const input = { version: 1, url: 'http://127.0.0.1:8080', jwtSecret: secret,
  callbackBaseUrl: 'http://host.docker.internal:3002', callbackHost: '0.0.0.0', callbackPort: 3002 };
let health = { configured: false, available: false }, status = 200, requests = 0;
const host = createServer((request, response) => {
  assert.equal(request.url, '/api/office/health');
  assert.equal(request.headers['x-thoughtdag-office'], '1');
  assert.equal(request.headers.authorization, undefined, 'Discovery never transports the shared secret');
  requests++;
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(health));
});
let sequence = 0;
const originalWindow = globalThis.window;

try {
  assert.deepEqual(await loadDesktopOfficeEnvironment(directory), {}, 'Missing optional configuration preserves the existing environment');
  await writeFile(file, '\uFEFF' + JSON.stringify(input));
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
  console.log('PASS desktop configuration reload, fixed environment mapping, invalid file failures and secret-safe diagnostics');

  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${host.address().port}`;
  async function loadEngine(setting, desktop) {
    globalThis.window = desktop ? { desktop: {} } : undefined;
    const bundle = await build({ entryPoints: ['src/lib/document-engine.ts'], bundle: true, format: 'esm', platform: 'node', write: false,
      define: { 'import.meta.env': JSON.stringify({ VITE_API_BASE: base, DEV: false, ...(setting && { VITE_DOCX_ENGINE: setting }) }) } });
    return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}#${sequence++}`);
  }
  const ordinaryWeb = await loadEngine(undefined, false);
  assert.equal(await ordinaryWeb.discoverDocumentEngine(), 'builtin');
  assert.equal(requests, 0, 'Static/default web builds do not require a backend');
  const pinnedWeb = await loadEngine('onlyoffice', false);
  assert.equal(await pinnedWeb.discoverDocumentEngine(), 'office');
  assert.equal(requests, 0, 'Explicit service web builds retain their existing contract');

  const desktop = await loadEngine(undefined, true);
  assert.equal(desktop.configuredDocumentEngine(), undefined);
  assert.equal(await desktop.discoverDocumentEngine(), 'builtin', 'An unconfigured installed app keeps local editing');
  const before = requests;
  await desktop.discoverDocumentEngine();
  assert.equal(requests, before, 'A healthy discovery result is shared across document surfaces');
  health = { configured: true, available: true };
  assert.equal(await desktop.discoverDocumentEngine(true), 'office', 'Runtime configuration enables office without rebuilding the frontend');
  health = { configured: true, available: false, reason: 'invalid_configuration' };
  assert.equal(await desktop.discoverDocumentEngine(true), 'office', 'A configured service failure cannot silently choose a different editor');

  const builtWithLegacyPin = await loadEngine('onlyoffice', true);
  health = { configured: false, available: false };
  assert.equal(await builtWithLegacyPin.discoverDocumentEngine(), 'builtin', 'Desktop runtime settings take precedence over an inherited build flag');
  status = 503;
  await assert.rejects(builtWithLegacyPin.discoverDocumentEngine(true), /Document service request failed/);
  status = 200;
  health = { configured: true, available: true };
  assert.equal(await builtWithLegacyPin.discoverDocumentEngine(), 'office', 'Failed discovery can be retried after service recovery');
  console.log('PASS installed desktop runtime discovery, static web isolation, explicit failure and recovery');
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
