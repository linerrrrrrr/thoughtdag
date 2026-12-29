import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createNodeRunService, TERMINAL } from '../runtime/node-run-service.cjs';
import { pythonCommand } from '../runtime/node-runner.cjs';

async function finished(service, { runId }) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const run = service.status(runId);
    if (TERMINAL.has(run.status)) return run;
    await delay(50);
  }
  assert.fail(`Timed out waiting for cell ${runId} (${service.status(runId).status})`);
}

async function alive(pid) {
  try {
    process.kill(pid, 0);
    // A child that exited in a minimal container may still be awaiting reaping.
    return process.platform !== 'linux' || !(await readFile(`/proc/${pid}/stat`, 'utf8')).includes(') Z ');
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'ENOENT') return false;
    throw error;
  }
}

test('managed cells start on demand, serialize per canvas, reuse state and release their processes', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-managed-notebook-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const { command, args } = await pythonCommand();
  const { stdout } = await promisify(execFile)(command, [...args, '-c', [
    'from importlib.util import find_spec',
    'print(", ".join(name for name in ("jupyter_server", "ipykernel") if find_spec(name) is None))',
  ].join('\n')], { cwd: root, windowsHide: true, timeout: 10_000 });
  if (stdout.trim()) return t.skip('Missing managed notebook components: ' + stdout.trim());

  const namespace = randomUUID();
  async function workspace(canvasId) {
    const cwd = path.join(root, canvasId);
    await mkdir(cwd);
    return { namespace, canvasId, canvasKey: JSON.stringify([namespace, canvasId]), cwd: await realpath(cwd) };
  }
  const a = await workspace('canvas A');
  const b = await workspace('canvas B');
  const cancelled = await workspace('cancelled');
  const processes = new Set();
  const service = createNodeRunService();
  const submit = (canvas, source, environment) => service.start({
    ...canvas, kind: 'notebook-cell', nodeId: randomUUID(), clientRequestId: randomUUID(), source, environment,
  });
  // This must be a real kernel, not just a Python loop that happens to retain globals.
  const probe = [
    'import json, os',
    'assert get_ipython().kernel is not None',
    'if os.name == "nt":',
    '    import ctypes',
    '    console = ctypes.windll.kernel32.GetConsoleWindow',
    '    console.restype = ctypes.c_void_p',
    '    assert not ctypes.windll.user32.IsWindowVisible(ctypes.c_void_p(console())), "kernel opened a console window"',
    'print(json.dumps([os.getpid(), os.getppid(), os.getcwd(), globals().get("td_count")]))',
  ].join('\n');
  async function inspect(run, canvas, expected) {
    const result = await finished(service, run);
    assert.equal(result.status, 'success', result.error || result.output);
    assert.equal(result.environment.type, 'local');
    assert.equal(result.environment.connectionId, undefined);
    assert.equal(result.environment.baseUrl, undefined);
    assert.equal(result.notebookPhase, undefined);
    assert.deepEqual(service.jupyter.connections(), []);
    const [pid, parent, cwd, count] = JSON.parse(result.output.trim());
    assert.ok(pid > 0 && parent > 0 && parent !== process.pid, 'the managed service owns the kernel');
    processes.add(pid);
    processes.add(parent);
    assert.equal(await realpath(cwd), canvas.cwd);
    assert.equal(count, expected);
    return { pid, parent, generation: result.kernelGeneration };
  }

  async function waitFor(run, predicate) {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const state = service.status(run.runId);
      if (predicate(state)) return;
      assert.ok(!TERMINAL.has(state.status), state.error || state.status);
      await delay(10);
    }
    assert.fail('The cell never reached the expected phase');
  }

  try {
    // Submit both cells during cold start. The second needs the first cell's variables.
    const first = submit(a, 'td_count = 41\n' + probe);
    const queued = submit(a, 'td_count += 1\n' + probe, { type: 'local' });
    await waitFor(first, state => state.notebookPhase === 'starting-server');
    assert.equal(service.status(queued.runId).status, 'queued');
    const original = await inspect(first, a, 41);
    assert.deepEqual(await inspect(queued, a, 42), original);
    const other = await inspect(submit(b, probe), b, null);
    assert.notEqual(other.pid, original.pid);

    const invalid = await finished(service, submit(a, 'td_count = -1', {
      type: 'local', pythonPath: path.join(root, 'missing-python'),
    }));
    assert.equal(invalid.status, 'error', 'an invalid interpreter must not fall back to the running kernel');
    assert.equal(invalid.notebookError, 'interpreter');
    assert.deepEqual(await inspect(submit(a, probe), a, 42), original);

    await service.restart(a);
    const restarted = await inspect(submit(a, probe), a, null);
    assert.ok(restarted.generation > original.generation);
    assert.deepEqual(await inspect(submit(b, probe), b, null), other);

    const cold = submit(cancelled, 'from pathlib import Path\nPath("unexpected").touch()');
    await waitFor(cold, state => state.notebookPhase === 'starting-kernel' || state.notebookPhase === 'connecting-kernel');
    const stopped = await service.interrupt(cold.runId);
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.notebookPhase, undefined);
    await inspect(submit(cancelled, probe), cancelled, null);
    await assert.rejects(readFile(path.join(cancelled.cwd, 'unexpected')), { code: 'ENOENT' });

    const slow = submit(b, 'import time\ntime.sleep(20)');
    await waitFor(slow, state => state.status === 'running');
    await service.interrupt(slow.runId);
    assert.equal((await finished(service, slow)).status, 'cancelled');
    assert.ok((await inspect(submit(b, probe), b, null)).generation > other.generation);
  } finally {
    await service.close();
  }

  const deadline = Date.now() + 10_000;
  for (const pid of processes) {
    while (Date.now() < deadline && await alive(pid)) await delay(50);
    assert.equal(await alive(pid), false, `Managed notebook process ${pid} survived host close`);
  }
});
