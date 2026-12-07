import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import localFiles from '../runtime/local-files.cjs';

// Keep HTTP, path validation and filesystem reads real. Only the final native
// handoff is replaced, so the test never opens a viewer on the test runner.
export async function createLocalFileServiceFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'td-local-http-'));
  const folder = path.join(root, '中文画布', '指数预测论文');
  await mkdir(folder, { recursive: true });
  const pdf = path.join(folder, '02-研究 [a], & 100%.pdf');
  const text = path.join(folder, '说明.txt');
  const script = path.join(folder, '示例.ps1');
  await Promise.all([
    writeFile(pdf, '%PDF-1.4\nASCII-only PDF'),
    writeFile(text, '文件服务回归测试\n'),
    writeFile(script, 'Write-Output "must not execute"'),
  ]);
  const state = { mode: 'success', calls: [], requests: [] };
  const files = localFiles.createLocalFiles({ shell: {
    async openPath(file) {
      state.calls.push(['open', file]);
      if (state.mode === 'hang-open') return new Promise(() => {});
      if (state.mode === 'throw-open') throw new Error('Native viewer unavailable');
      return state.mode === 'fail-open' ? 'No application can open this file' : '';
    },
    showItemInFolder(file) {
      state.calls.push(['reveal', file]);
      if (state.mode === 'fail-reveal') throw new Error('File manager unavailable');
    },
  } });
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : null;
      state.requests.push({ action: req.url, body });
      if (state.mode === 'http-error') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, reason: 'error', message: 'File service failed' }));
        return;
      }
      if (state.mode === 'malformed') { res.writeHead(200); res.end('<html>Unavailable</html>'); return; }
      if (!await files.handle(req, res, req.url, body)) { res.writeHead(404); res.end(); }
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'error', message: error.message }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return Object.assign(state, {
    api: `http://127.0.0.1:${server.address().port}`,
    folder, pdf, text, script,
    missing: path.join(folder, 'missing.pdf'),
    async close() {
      const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
      await rm(root, { recursive: true, force: true });
    },
  });
}

async function testHttpService() {
  const fixture = await createLocalFileServiceFixture();
  const request = async (action, file, options = {}) => {
    const response = await fetch(`${fixture.api}/local/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5175' },
      body: JSON.stringify({ path: file }),
      signal: AbortSignal.timeout(5000),
      ...options,
    });
    return { status: response.status, result: await response.json() };
  };
  try {
    const read = await request('read', fixture.text);
    assert.equal(read.status, 200);
    assert.equal(read.result.text, '文件服务回归测试\n');
    assert.equal((await request('read', fixture.pdf)).result.reason, 'not-text');
    assert.equal((await request('open', fixture.missing)).result.reason, 'missing');
    assert.equal((await request('reveal', 'relative.pdf')).result.reason, 'invalid');
    assert.deepEqual(fixture.calls, [], 'Reads and invalid targets must not launch anything');
    for (const action of ['open', 'reveal']) {
      const { status, result } = await request(action, fixture.pdf);
      assert.equal(status, 200);
      assert.equal(result.ok, true);
      assert.deepEqual(fixture.calls.at(-1), [action, fixture.pdf]);
    }
    assert.equal((await request('open', fixture.script)).result.ok, true);
    assert.deepEqual(fixture.calls.at(-1), ['reveal', fixture.script], 'Scripts are revealed, never executed');
    assert.equal((await request('reveal', fixture.folder)).result.ok, true);
    assert.deepEqual(fixture.calls.at(-1), ['open', fixture.folder]);
    console.log('PASS real HTTP file routes preserve Chinese paths and separate read/open/reveal');

    const count = fixture.calls.length;
    assert.equal((await request('open', fixture.pdf, {
      headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' },
    })).status, 403);
    assert.equal((await request('open', fixture.pdf, {
      headers: { 'Content-Type': 'text/plain', Origin: 'http://127.0.0.1:5175' },
    })).status, 405);
    assert.equal(fixture.calls.length, count);
    console.log('PASS unauthorized origins and non-JSON requests never reach the native shell');

    for (const [mode, action, message] of [
      ['fail-open', 'open', 'No application can open this file'],
      ['throw-open', 'open', 'Native viewer unavailable'],
      ['fail-reveal', 'reveal', 'File manager unavailable'],
    ]) {
      fixture.mode = mode;
      const { result } = await request(action, fixture.pdf);
      assert.equal(result.ok, false, `${mode} must not report success`);
      assert.equal(result.reason, 'error');
      assert.equal(result.message, message, 'Native failure details survive the HTTP response');
    }
    fixture.mode = 'success';
    assert.equal((await request('open', fixture.pdf)).result.ok, true, 'A failed action does not poison retries');
    console.log('PASS native open/reveal failures retain their reason and message across HTTP and allow retry');
  } finally { await fixture.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await testHttpService();
