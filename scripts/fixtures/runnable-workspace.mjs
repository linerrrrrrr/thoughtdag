import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** Count executions separately from discovery, diagnostics and polling. */
export function isRunnableExecution(request) {
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/__thoughtdag_run') return false;
  let body;
  try { body = request.postDataJSON(); } catch { return false; }
  return body?.op === 'start' || (!body?.op && typeof body?.kind === 'string');
}

export async function runnableNodeId(surface) {
  return surface.evaluate(element => element.closest('.react-flow__node')?.getAttribute('data-id')
    ?? element.closest('[data-focus-node-id]')?.getAttribute('data-focus-node-id'));
}

export async function readRunnableDraft(page, nodeId) {
  return page.evaluate(id => {
    const projectId = window.__projects.getState().activeId;
    return window.__ui.getState().drafts[`runnable:${projectId}:${id}`];
  }, nodeId);
}

/** Use the editor's real keyboard input, without exporting its model to window. */
export async function replaceRunnableSource(page, surface, source) {
  const nodeId = await runnableNodeId(surface);
  assert.ok(nodeId, 'The editor belongs to a canvas node or its details.');
  const editor = surface.locator('[data-runnable-source] .monaco-editor').first();
  await editor.waitFor({ state: 'visible' });
  const input = editor.locator('textarea.inputarea');
  if (await input.count()) await input.first().focus();
  else await editor.locator('.view-lines').click({ position: { x: 10, y: 10 } });
  await page.keyboard.press('ControlOrMeta+A');
  if (source) await page.keyboard.insertText(source);
  else await page.keyboard.press('Backspace');
  await page.waitForFunction(({ nodeId, source }) => {
    const projectId = window.__projects.getState().activeId;
    return window.__ui.getState().drafts[`runnable:${projectId}:${nodeId}`] === source;
  }, { nodeId, source });
}

/** A deterministic runner transport. Real process coverage lives in the runner tests. */
export async function installRunnableRunnerFixture(page) {
  const requests = [];
  const runs = new Map();
  const plans = [];
  const kernels = [{ id: 'fixture-kernel', name: 'python3', state: 'idle', connections: 1,
    owned: false, kernelGeneration: 0 }];
  const kernelspecs = [{ name: 'python3', displayName: 'Fixture Python', language: 'python' }];
  let connection;
  let connectionSequence = 0;
  let kernelSequence = 0;
  let sequence = 0;
  let failedRecoveries = 0;
  let probeUnavailable = false;
  let serverOffline = false;

  const connections = () => connection ? [{ id: connection.connectionId, baseUrl: connection.baseUrl }] : [];
  const snapshot = run => Object.fromEntries(Object.entries(run).filter(([key]) => !key.startsWith('_')));
  const finish = (run, patch = {}) => {
    Object.assign(run, { status: 'success', exitCode: 0, output: 'fixture-output\n',
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'fixture-output\n' }],
      finishedAt: new Date().toISOString(), revision: run.revision + 1 }, patch);
    run._hold = true;
    return snapshot(run);
  };

  await page.route('**/__thoughtdag_run', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill(probeUnavailable
      ? { status: 503, json: { error: 'Fixture runner probe is temporarily unavailable.' } }
      : { json: { service: 'thoughtdag-local-runner', version: 1 } });
    let body;
    try { body = request.postDataJSON(); } catch {
      return route.fulfill({ status: 400, json: { error: 'Invalid fixture request.' } });
    }
    // Never copy even fake credentials into reports or assertion messages.
    if (body.op === 'connect') {
      if (!URL.canParse(body.baseUrl)) return route.fulfill({ status: 400, json: { error: 'Invalid fixture server URL.' } });
      const url = new URL(body.baseUrl);
      body.baseUrl = url.origin + url.pathname;
    }
    requests.push({ ...body, ...(body.token !== undefined ? { token: '[redacted]' } : {}) });
    if (serverOffline && ['kernels', 'kernelAttach', 'connect'].includes(body.op)) {
      return route.fulfill({ status: 503, json: { reason: 'offline', error: 'The fixture server is offline.' } });
    }
    if (['kernels', 'kernelAttach', 'kernelStart', 'kernelRestart', 'disconnect'].includes(body.op)
      && (!connection || body.connectionId !== connection.connectionId)) {
      return route.fulfill({ status: 404, json: { reason: 'expired', error: 'The fixture connection expired.' } });
    }
    switch (body.op) {
      case 'environments':
        return route.fulfill({ json: { local: { pythonPath: body.pythonPath || '/fixture/bin/python', version: '3.11.9', available: true },
          connections: connections() } });
      case 'connections':
        return route.fulfill({ json: { connections: connections() } });
      case 'connect':
        connection = { connectionId: `fixture-connection-${++connectionSequence}`, baseUrl: body.baseUrl };
        return route.fulfill({ json: { ...connection, kernelspecs, kernels } });
      case 'kernels':
        return route.fulfill({ json: { ...connection, kernelspecs, kernels } });
      case 'disconnect':
        connection = undefined;
        return route.fulfill({ json: { disconnected: true } });
      case 'kernelAttach': {
        const kernel = kernels.find(item => item.id === body.kernelId);
        if (!kernel) return route.fulfill({ status: 404, json: { reason: 'missing', error: 'The fixture kernel is gone.' } });
        if (kernel.state === 'starting') {
          kernel.state = 'idle';
          return route.fulfill({ status: 409, json: { reason: 'not-ready', error: 'Still starting.' } });
        }
        if (kernel.state !== 'idle') return route.fulfill({ status: 409, json: { reason: 'busy', error: 'The fixture kernel is busy.' } });
        return route.fulfill({ json: { kernel } });
      }
      case 'kernelStart': {
        const kernel = { id: `created-kernel-${++kernelSequence}`, name: body.kernelName, state: 'starting',
          connections: 1, owned: true, kernelGeneration: 0 };
        kernels.push(kernel);
        return route.fulfill({ json: { kernel } });
      }
      case 'kernelRestart': {
        const kernel = kernels.find(item => item.id === body.kernelId);
        if (!kernel) return route.fulfill({ status: 404, json: { error: 'Unknown fixture kernel.' } });
        kernel.kernelGeneration += 1;
        return route.fulfill({ json: { kernel } });
      }
      case 'start': {
        const plan = plans.shift() ?? {};
        const environment = body.environment?.type === 'jupyter'
          ? { ...body.environment, kernelName: 'python3', kernelGeneration: kernels.find(item => item.id === body.environment.kernelId)?.kernelGeneration ?? 0 }
          : { type: 'local', pythonPath: body.environment?.pythonPath || '/fixture/bin/python', cwd: '/fixture/canvas' };
        const run = { runId: `fixture-run-${++sequence}`, nodeId: body.nodeId, source: body.source,
          sourceHash: createHash('sha256').update(body.source).digest('hex'), clientRequestId: body.clientRequestId,
          status: 'running', output: '', outputs: [], exitCode: null,
          startedAt: new Date().toISOString(), environment, revision: 1,
          _namespace: body.namespace, _canvasId: body.canvasId, _hold: !!plan.hold, _plan: plan };
        runs.set(run.runId, run);
        return route.fulfill({ status: 202, json: snapshot(run) });
      }
      case 'status': {
        const run = runs.get(body.runId);
        if (!run) return route.fulfill({ status: 404, json: { error: 'Unknown fixture run.' } });
        if (!run._hold && run.status === 'running') finish(run, run._plan.result);
        return route.fulfill({ json: snapshot(run) });
      }
      case 'interrupt': {
        const run = runs.get(body.runId);
        if (!run) return route.fulfill({ status: 404, json: { error: 'Unknown fixture run.' } });
        run.status = 'interrupting';
        run.revision += 1;
        run._hold = true;
        return route.fulfill({ json: snapshot(run) });
      }
      case 'runs':
        if (failedRecoveries > 0) {
          failedRecoveries -= 1;
          return route.fulfill({ status: 503, json: { error: 'Fixture recovery is temporarily unavailable.' } });
        }
        return route.fulfill({ json: { runs: [...runs.values()].filter(run => run._canvasId === body.canvasId && run._namespace === body.namespace).map(snapshot) } });
      case 'diagnose':
        return route.fulfill({ json: { provider: 'pyright', scope: 'local', diagnostics: body.source?.includes('typed_value: int = "wrong"')
          ? [{ message: 'Fixture assignment type mismatch.', line: 1, column: 20, endColumn: 27, severity: 'error', code: 'reportAssignmentType' }] : [] } });
      case 'complete':
        return route.fulfill({ json: { isIncomplete: false, items: body.source?.includes('fixture')
          ? [{ label: 'fixture_value', kind: 6, detail: 'Fixture symbol', insertText: 'fixture_value' }] : [] } });
      default:
        return route.fulfill({ status: 400, json: { error: `Unexpected fixture operation: ${body.op}` } });
    }
  });

  return {
    requests,
    executions: () => requests.filter(request => request.op === 'start'),
    removeKernel: id => {
      const index = kernels.findIndex(kernel => kernel.id === id);
      assert.ok(index >= 0, 'The session being removed externally exists on the fixture server.');
      kernels.splice(index, 1);
    },
    enqueue: plan => plans.push(plan),
    latest: () => [...runs.values()].at(-1),
    failNextRecovery: () => { failedRecoveries += 1; },
    setProbeUnavailable: value => { probeUnavailable = value; },
    setServerOffline: value => { serverOffline = value; },
    addEarlierExternalRun: nodeId => {
      const template = [...runs.values()].at(-1);
      assert.ok(template, 'A host workspace exists before another client submits a fixture run.');
      const createdAt = new Date(Date.parse(template.startedAt) - 1000).toISOString();
      const run = { ...template, runId: `fixture-external-${++sequence}`, clientRequestId: `external-${sequence}`,
        nodeId, createdAt, startedAt: createdAt, finishedAt: undefined, status: 'running', output: '', outputs: [],
        exitCode: null, revision: 1, _hold: true };
      runs.set(run.runId, run);
      return snapshot(run);
    },
    finishRun: (runId, patch) => {
      const run = runs.get(runId);
      assert.ok(run, 'The requested fixture run exists.');
      return finish(run, patch);
    },
    finishLatest: patch => {
      const run = [...runs.values()].at(-1);
      assert.ok(run, 'An explicit run has started.');
      return finish(run, patch);
    },
    snapshots: () => [...runs.values()].map(snapshot),
  };
}
