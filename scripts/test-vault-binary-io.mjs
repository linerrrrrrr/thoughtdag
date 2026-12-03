// Test the binary vault path against private, disposable local libraries.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBrowserStorage } from '../runtime/browser-storage.cjs';

const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-vault-binary-'));
try {
  for (const database of [false, true]) {
    const handler = createBrowserStorage({ dataRoot: path.join(root, database ? 'database' : 'files'), database });
    const server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end()));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = origin + '/__thoughtdag_storage';
    const json = (body, extra = {}) => fetch(url, { method: 'POST', headers: {
      'content-type': 'application/json', 'x-thoughtdag-storage': '1', origin, ...extra,
    }, body: JSON.stringify({ protocol: 3, ...body }) });
    try {
      const status = await (await fetch(url, { headers: { 'x-thoughtdag-storage': '1' } })).json();
      assert.equal(status.capabilities.vaultBinaryIO, true);
      const connected = await (await json({ op: 'connect', origin })).json();
      const namespace = connected.namespace;
      assert.ok(namespace);
      const key = `att-content:${randomUUID()}`;
      const bytes = randomBytes(1024 * 1024 + 37);
      const put = body => fetch(url, { method: 'POST', headers: {
        'content-type': 'application/octet-stream', 'x-thoughtdag-storage': '1', origin,
        'x-thoughtdag-vault-put': '1', 'x-thoughtdag-namespace': namespace, 'x-thoughtdag-vault-key': key,
      }, body });
      assert.equal((await put(bytes)).status, 200);
      assert.equal((await put(Buffer.from('other'))).status, 409, 'existing originals are immutable');
      const legacy = await (await json({ op: 'get', namespace, space: 'kv', key })).json();
      assert.equal(JSON.parse(legacy.value).value, bytes.toString('base64'), 'existing storage format is preserved');
      const read = await json({ op: 'get', namespace, space: 'kv', key }, { 'x-thoughtdag-vault-get': '1' });
      assert.equal(read.status, 200);
      assert.deepEqual(Buffer.from(await read.arrayBuffer()), bytes);
      const missing = await json({ op: 'get', namespace, space: 'kv', key: `att-content:${randomUUID()}` }, { 'x-thoughtdag-vault-get': '1' });
      assert.equal(missing.status, 404);
      const denied = await json({ op: 'get', namespace, space: 'kv', key }, { 'x-thoughtdag-vault-get': '1', origin: 'http://example.com' });
      assert.equal(denied.status, 403);
      const request = { op: 'ensureVault', vaultKey: key, canvasId: 'canvas', nodeId: 'node', attachmentId: 'file', name: 'sample.pdf' };
      const ensure = await json({ op: 'document', namespace, origin, request }, { 'x-thoughtdag-vault-ensure': '1' });
      assert.equal(ensure.status, 200);
      const saved = await ensure.json();
      assert.deepEqual(await readFile(saved.path), bytes);
      await writeFile(saved.path, 'external edit');
      const changed = await json({ op: 'document', namespace, origin, request }, { 'x-thoughtdag-vault-ensure': '1' });
      const changedFile = await changed.json();
      assert.equal(changedFile.base64, Buffer.from('external edit').toString('base64'));
      assert.equal(await readFile(saved.path, 'utf8'), 'external edit', 'background synchronization preserves external edits');
      console.log(`PASS binary vault write, read, compatibility and background synchronization (${database ? 'sqlite' : 'files'})`);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
} finally {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith('thoughtdag-vault-binary-'));
  await rm(root, { recursive: true, force: true });
}
