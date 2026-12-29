import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createNodeRunHost } from '../runtime/node-run-http.cjs';
import { createNodeRunService } from '../runtime/node-run-service.cjs';

const temporary = await mkdtemp(path.join(tmpdir(), 'thoughtdag-run-service-'));
const host = createNodeRunHost(path.join(temporary, 'workspaces'), { timeoutMs: 2500 });
const server = createServer((req, res) => host.handle(req, res, () => res.writeHead(404).end()));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const headers = { origin, 'content-type': 'application/json', 'x-thoughtdag-run': '1' };
const namespace = randomUUID();
const canvasId = 'test';
const request = async body => {
  const response = await fetch(origin + '/__thoughtdag_run', { method: 'POST', headers, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status });
  return value;
};
const start = (source, extra = {}) => request({ op: 'start', namespace, canvasId, nodeId: 'node', kind: 'python', source, ...extra });
const terminal = new Set(['success', 'error', 'cancelled', 'timeout', 'truncated']);
async function finished(runId) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const value = await request({ op: 'status', runId });
    if (terminal.has(value.status)) return value;
    await delay(25);
  }
  throw new Error('Run did not finish');
}

try {
  const environment = await request({ op: 'environments' });
  assert.equal(environment.local.available, true);
  assert.ok(path.isAbsolute(environment.local.pythonPath));
  const submission = randomUUID();
  const code = 'import time,sys\nprint("before", flush=True)\ntime.sleep(0.2)\nprint(sys.executable)';
  const run = await start(code, { clientRequestId: submission, environment: { type: 'local', pythonPath: environment.local.pythonPath } });
  assert.equal(run.status, 'queued');
  assert.equal(run.source, code);
  assert.equal(run.clientRequestId, submission);
  const duplicate = await start(code, { clientRequestId: submission, environment: { type: 'local', pythonPath: environment.local.pythonPath } });
  assert.equal(duplicate.runId, run.runId, 'a repeated submission does not run twice');
  await assert.rejects(start('print("different")', { clientRequestId: submission }), { status: 409 });
  await assert.rejects(start(code, { clientRequestId: submission, environment: { type: 'local', pythonPath: '/different/python' } }), { status: 409 });
  // The start response closes immediately; execution and streaming continue.
  await delay(80);
  const live = await request({ op: 'status', runId: run.runId });
  assert.equal(live.status, 'running');
  assert.match(live.output, /before/);
  const done = await finished(run.runId);
  assert.equal(done.status, 'success');
  assert.match(done.output, new RegExp(environment.local.pythonPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(done.environment.pythonPath, environment.local.pythonPath);
  assert.ok(done.environment.cwd.endsWith('external'));
  assert.equal(done.cwd, done.environment.cwd, 'the presentation snapshot exposes the executed directory');
  assert.ok(done.finishedAt >= done.startedAt);
  assert.equal((await request({ op: 'runs', namespace, canvasId })).runs.length, 1);
  const missing = await finished((await start('print("must not run")', { environment: { type: 'local', pythonPath: path.join(temporary, 'missing-python') } })).runId);
  assert.equal(missing.status, 'error');
  assert.match(missing.output, /selected Python interpreter/);
  assert.doesNotMatch(missing.output, /must not run/);

  const long = await start('import time\nprint("keep output", flush=True)\ntime.sleep(20)');
  for (let i = 0; i < 50 && (await request({ op: 'status', runId: long.runId })).status === 'queued'; i++) await delay(20);
  await delay(60);
  await request({ op: 'interrupt', runId: long.runId });
  const cancelled = await finished(long.runId);
  assert.equal(cancelled.status, 'cancelled');
  assert.match(cancelled.output, /keep output/);

  const first = await start('import time\ntime.sleep(0.2)\nshared = 42', { kind: 'notebook-cell' });
  const queued = await start('shared = 99', { kind: 'notebook-cell' });
  assert.equal((await request({ op: 'interrupt', runId: queued.runId })).status, 'cancelled');
  assert.equal((await finished(first.runId)).status, 'success');
  const next = await finished((await start('shared', { kind: 'notebook-cell' })).runId);
  assert.equal(next.output.trim(), '42', 'queued cancellation does not alter the shared interpreter');
  assert.equal(next.environment.kernelGeneration, 1);
  assert.equal(next.kernelGeneration, 1, 'the presentation snapshot exposes the immutable session generation');
  const restarted = await request({ op: 'kernelRestart', namespace, canvasId });
  assert.equal(restarted.kernel.kernelGeneration, 2);
  const afterRestart = await finished((await start('shared', { kind: 'notebook-cell' })).runId);
  assert.equal(afterRestart.status, 'error');
  assert.equal(afterRestart.environment.kernelGeneration, 2);
  assert.equal((await request({ op: 'status', runId: next.runId })).output.trim(), '42', 'old output remains a history snapshot');
  const diagnostics = await request({ op: 'diagnose', namespace, canvasId, nodeId: 'syntax', source: 'def broken(:\n    pass' });
  assert.ok(diagnostics.diagnostics.some(item => item.severity === 'error'));
  assert.ok(['pyright', 'python-ast'].includes(diagnostics.provider));
  const completion = await request({ op: 'complete', namespace, canvasId, nodeId: 'completion', source: 'import math\nmath.sq', line: 2, column: 8 });
  assert.ok(completion.items.some(item => item.label === 'sqrt'));

  const calls = [];
  let generation = 1;
  let rejectRestart = false;
  const waiting = [];
  const fake = {
    connections: () => [], close: async () => {},
    execute: async (environment, source, hooks) => {
      calls.push(source);
      hooks.onStart({ ...environment, kernelGeneration: generation, kernelName: 'python3' });
      return new Promise(resolve => waiting.push({ hooks, resolve }));
    },
    interrupt: async () => { calls.push('interrupt-kernel'); },
    restart: async () => {
      if (rejectRestart) throw new Error('Server connection failed during restart');
      generation++; for (const item of waiting.splice(0)) item.resolve({ status: 'unknown', exitCode: null });
      return { kernel: { kernelGeneration: generation } };
    },
  };
  const service = createNodeRunService({ jupyter: fake });
  const remoteRequest = source => ({ namespace, canvasId, canvasKey: 'scope', kind: 'python', source, cwd: temporary,
    environment: { type: 'jupyter', connectionId: 'server', kernelId: 'kernel' } });
  try {
    const a = service.start(remoteRequest('first'));
    await delay(0);
    const b = service.start(remoteRequest('second'));
    await service.interrupt(b.runId);
    assert.deepEqual(calls, ['first']);
    const active = waiting[0];
    const output = (type, content) => active.hooks.onOutput({ header: { msg_type: type }, content });
    output('display_data', { data: { 'text/plain': 'old', 'text/html': '<b>old</b>' }, metadata: {}, transient: { display_id: 'figure' } });
    output('update_display_data', { data: { 'text/plain': 'updated' }, metadata: {}, transient: { display_id: 'figure' } });
    assert.equal(service.status(a.runId).outputs.length, 1);
    assert.equal(service.status(a.runId).outputs[0].data['text/plain'], 'updated');
    output('clear_output', { wait: true });
    assert.equal(service.status(a.runId).outputs.length, 1);
    output('stream', { name: 'stdout', text: 'after clear\n' });
    assert.equal(service.status(a.runId).outputs.length, 1);
    assert.equal(service.status(a.runId).output, 'after clear\n');
    active.hooks.onConnection('disconnected');
    assert.equal(service.status(a.runId).status, 'unknown', 'disconnect does not imply stopped');
    await service.interrupt(a.runId);
    assert.equal(service.status(a.runId).status, 'interrupting');
    assert.equal(service.status(a.runId).interruptScope, 'kernel');
    assert.deepEqual(calls, ['first', 'interrupt-kernel']);
    output('error', { ename: 'KeyboardInterrupt', evalue: '', traceback: ['KeyboardInterrupt'] });
    active.resolve({ status: 'error', exitCode: 1, error: 'KeyboardInterrupt' });
    await delay(0);
    assert.equal(service.status(a.runId).status, 'cancelled');
    assert.equal(service.status(b.runId).status, 'cancelled');
    assert.deepEqual(calls, ['first', 'interrupt-kernel']);
    const unknown = service.start(remoteRequest('unknown'));
    await delay(0);
    waiting.at(-1).resolve({ status: 'unknown', exitCode: null });
    await delay(0);
    const blocked = service.start(remoteRequest('must-not-run'));
    await delay(0);
    assert.equal(service.status(blocked.runId).status, 'cancelled');
    assert.equal(service.status(unknown.runId).status, 'unknown');
    rejectRestart = true;
    await assert.rejects(service.restart({ connectionId: 'server', kernelId: 'kernel' }), /failed during restart/);
    assert.equal(service.status(unknown.runId).status, 'unknown', 'an unconfirmed restart does not claim execution stopped');
    rejectRestart = false;
    await service.restart({ connectionId: 'server', kernelId: 'kernel' });
    assert.equal(service.status(unknown.runId).status, 'cancelled');
    assert.doesNotMatch(calls.join(','), /must-not-run/);
  } finally { await service.close(); }
  let releaseReady;
  let submitted = false;
  const beforeSubmit = createNodeRunService({ jupyter: {
    connections: () => [], close: async () => {},
    execute: async (environment, source, hooks) => {
      await new Promise(resolve => { releaseReady = resolve; });
      hooks.onStart(environment);
      submitted = true;
      return { status: 'success', exitCode: 0 };
    },
  } });
  try {
    const preparing = beforeSubmit.start({ namespace, canvasId, canvasKey: 'scope', kind: 'python', source: 'must not submit', cwd: temporary,
      environment: { type: 'jupyter', connectionId: 'server', kernelId: 'kernel' } });
    await delay(0);
    await beforeSubmit.interrupt(preparing.runId);
    releaseReady();
    await delay(0);
    assert.equal(submitted, false, 'cancelling while connecting does not submit code when the kernel becomes ready');
    assert.equal(beforeSubmit.status(preparing.runId).status, 'cancelled');
  } finally { await beforeSubmit.close(); }
  console.log('PASS host-owned run snapshots, interpreter selection, idempotency, queues, interrupts, restart history, static diagnostics, completion and rich output routing');
} finally {
  await host.close();
  await new Promise(resolve => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
