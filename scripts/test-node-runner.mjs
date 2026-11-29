import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNodeRunHost } from '../runtime/node-run-http.cjs';

const temporary = await mkdtemp(path.join(tmpdir(), 'thoughtdag-node-run-'));
const workspaceRoot = path.join(temporary, 'workspaces');
const host = createNodeRunHost(workspaceRoot, { timeoutMs: 4000 });
const server = createServer((req, res) => host.handle(req, res, () => res.writeHead(404).end()));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const namespace = randomUUID();
const canvasId = 'sample';
const headers = { origin, 'content-type': 'application/json', 'x-thoughtdag-run': '1' };
const request = (body, override = headers, options = {}) => fetch(origin + '/__thoughtdag_run', {
  headers: override, method: 'POST', body: JSON.stringify(body), ...options,
});
async function run(kind, source, canvas = canvasId) {
  const response = await request({ kind, source, canvasId: canvas, namespace });
  assert.equal(response.status, 200);
  return response.json();
}
try {
  const valid = { kind: 'cli', source: 'tree', canvasId, namespace };
  const probe = await fetch(origin + '/__thoughtdag_run', { headers: { 'x-thoughtdag-run': '1' } });
  assert.deepEqual(await probe.json(), { service: 'thoughtdag-local-runner', version: 1 });
  for (const override of [
    { ...headers, origin: 'https://example.invalid' }, { ...headers, origin: 'null' },
    { ...headers, 'x-thoughtdag-run': '' }, { ...headers, 'sec-fetch-site': 'cross-site' },
    { ...headers, host: 'example.invalid', origin: 'http://example.invalid' },
  ]) assert.equal((await request(valid, override)).status, 403);
  assert.equal((await request({ ...valid, namespace: '../bad' })).status, 400);
  assert.equal((await request({ ...valid, source: ' '.repeat(550000) })).status, 413);
  assert.equal((await run('cli', 'tree')).output.trim(), '.');
  const folder = path.join(workspaceRoot, namespace, canvasId, 'external');
  await mkdir(path.join(folder, '测试 子目录'));

  const script = await run('python', 'from pathlib import Path\nPath("测试 子目录/file.txt").write_text("ok")\nprint("完成")');
  assert.equal(script.output.trim(), '完成');
  assert.equal(script.status, 'success');
  const tree = await run('cli', 'tree');
  assert.match(tree.output, /测试[\s\S]*file\.txt/);
  assert.doesNotMatch((await run('cli', 'tree -L 1')).output, /file\.txt/);
  assert.match((await run('cli', 'tree "测试 子目录" -L 1')).output, /^测试 子目录\n└── file\.txt/m);
  assert.match((await run('cli', "tree -L 1 '测试 子目录'")).output, /file\.txt/);
  const shell = await run('cli', process.platform === 'win32' ? 'Write-Output (Get-Content "测试 子目录/file.txt")' : 'cat "测试 子目录/file.txt"');
  assert.equal(shell.output.trim(), 'ok');
  assert.equal(shell.exitCode, 0);
  assert.equal((await run('cli', 'exit 7')).exitCode, 7);
  const failure = await run('python', 'print("before")\nraise ValueError("broken")');
  assert.equal(failure.status, 'error');
  assert.match(failure.output, /before[\s\S]*ValueError: broken/);
  const cell = await run('notebook-cell', 'print("first")\na = 21\na');
  assert.equal(cell.output.replaceAll('\r', ''), 'first\n21\n');
  assert.equal((await run('notebook-cell', 'a * 2')).output.trim(), '42');
  assert.equal((await run('notebook-cell', 'raise Exception("cell error")')).status, 'error');
  assert.equal((await run('notebook-cell', 'a')).output.trim(), '21');
  const first = run('notebook-cell', 'import time\ntime.sleep(0.5)\nb = 17');
  await delay(100);
  const second = run('notebook-cell', 'a + b');
  assert.equal((await first).status, 'success');
  assert.equal((await second).output.trim(), '38');
  assert.equal((await run('notebook-cell', 'a', 'other')).status, 'error');
  assert.equal((await run('python', 'print(a)')).status, 'error');
  const overflow = await run('python', 'print("a" * 90000)');
  assert.equal(overflow.status, 'truncated');
  assert.equal(overflow.output.length, 65536);
  const timedOut = await run('notebook-cell', 'import time\ntime.sleep(12)');
  assert.equal(timedOut.status, 'timeout');
  assert.equal((await run('notebook-cell', 'a')).status, 'error');
  const controller = new AbortController();
  const source = [
    'import subprocess, sys, os, time',
    'from pathlib import Path',
    'child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])',
    'Path("pids").write_text(f"{os.getpid()} {child.pid}")',
    'time.sleep(30)',
  ].join('\n');
  const stopped = request({ kind: 'python', source, canvasId, namespace }, headers, { signal: controller.signal });
  let pids;
  for (let i = 0; i < 50 && !pids; i++) {
    await delay(50);
    const value = await readFile(path.join(folder, 'pids'), 'utf8').catch(() => '');
    if (/^\d+ \d+$/.test(value)) pids = value.split(' ').map(Number);
  }
  assert.ok(pids, 'subprocesses started');
  controller.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  // Windows releases process handles asynchronously after taskkill exits.
  const alive = async pid => {
    try {
      process.kill(pid, 0);
      // Minimal Linux containers can retain exited descendants in the process table.
      if (process.platform === 'linux') return !(await readFile('/proc/' + pid + '/stat', 'utf8')).includes(') Z ');
      return true;
    } catch { return false; }
  };
  const familyAlive = async () => (await Promise.all(pids.map(alive))).some(Boolean);
  for (let i = 0; i < 50 && await familyAlive(); i++) await delay(50);
  assert.ok(!await familyAlive(), 'disconnect killed the process and its child');
  console.log('PASS local run permissions, tree queries, shell, Python, serial notebook cells, limits and process cleanup');
} finally {
  await host.close();
  await new Promise(resolve => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
