'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createNodeRunner } = require('./node-runner.cjs');
const { createJupyterRuntime } = require('./node-jupyter.cjs');
const { createManagedNotebooks } = require('./managed-notebook.cjs');

const TERMINAL = new Set(['success', 'error', 'cancelled', 'timeout', 'truncated']);
const MAX_TEXT = 64 * 1024;
const MAX_RICH = 2 * 1024 * 1024;
const MAX_ITEMS = 200;
const failure = (status, message) => Object.assign(new Error(message), { status });
const textOf = value => Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '';

function createNodeRunService(options = {}) {
  const runner = options.runner || createNodeRunner(options);
  const jupyter = options.jupyter || createJupyterRuntime(options);
  const notebooks = createManagedNotebooks(options);
  const records = new Map();
  const deduplication = new Map();
  const queues = new Map();
  const blockedKernels = new Set();
  const restartingKernels = new Set();
  const maxRuns = options.maxRuns || 64;
  let closed = false;
  const snapshot = record => structuredClone(record.snapshot);
  const change = (record, patch) => {
    if (TERMINAL.has(patch.status)) clearTimeout(record.interruptTimer);
    Object.assign(record.snapshot, patch);
    record.snapshot.revision++;
  };
  const get = id => {
    const record = records.get(id);
    if (!record) throw failure(404, 'This run is no longer retained by the execution host.');
    return record;
  };
  const queueKey = request => request.environment?.type === 'jupyter'
    ? jupyter.key ? jupyter.key(request.environment) : JSON.stringify(['jupyter', request.environment.connectionId, request.environment.kernelId])
    : request.kind === 'notebook-cell' ? JSON.stringify(['local', request.canvasKey, request.environment?.pythonPath || '']) : null;
  function prune() {
    for (const [id, record] of records) {
      if (records.size < maxRuns) break;
      if (TERMINAL.has(record.snapshot.status)) {
        records.delete(id);
        // Keep a small submission tombstone: an old retry must not execute
        // again merely because its full output was evicted.
      }
    }
    if (records.size >= maxRuns) throw failure(429, 'Too many retained active runs. Finish or restart an active session first.');
  }
  function textOutput(record) {
    let text = '';
    for (const item of record.snapshot.outputs) {
      if (item.output_type === 'stream') text += textOf(item.text);
      else if (item.output_type === 'error') text += (item.traceback || []).join('\n') + '\n';
      else if (item.data?.['text/plain']) text += textOf(item.data['text/plain']) + '\n';
    }
    return text.slice(0, MAX_TEXT);
  }
  function richOutput(record, message) {
    if (record.restartInvalidated) return;
    const { msg_type: type } = message.header;
    const content = message.content || {};
    if (type === 'status') {
      // An idle message alone cannot mark a run complete. The official future
      // waits for both the matching shell reply and matching idle message.
      if (content.execution_state === 'busy' && record.snapshot.status === 'unknown' && !record.restartInvalidated) change(record, { status: 'running' });
      return;
    }
    if (type === 'clear_output') {
      if (content.wait) record.clearOnNext = true;
      else { record.snapshot.outputs = []; record.richBytes = 0; change(record, { output: '' }); }
      return;
    }
    if (!['stream', 'display_data', 'execute_result', 'update_display_data', 'error'].includes(type)) return;
    if (record.clearOnNext) {
      record.snapshot.outputs = [];
      record.richBytes = 0;
      record.clearOnNext = false;
    }
    const outputs = record.snapshot.outputs;
    const displayId = content.transient?.display_id;
    let item;
    if (type === 'stream') item = { output_type: 'stream', name: content.name === 'stderr' ? 'stderr' : 'stdout', text: textOf(content.text) };
    else if (type === 'error') item = { output_type: 'error', ename: String(content.ename || ''),
      evalue: String(content.evalue || ''), traceback: Array.isArray(content.traceback) ? content.traceback.map(String) : [] };
    else item = { output_type: type === 'execute_result' ? 'execute_result' : 'display_data',
      data: content.data || {}, metadata: content.metadata || {},
      ...(type === 'execute_result' && { execution_count: content.execution_count }),
      ...(displayId && { transient: { display_id: displayId } }) };
    const size = Buffer.byteLength(JSON.stringify(item));
    if (record.richBytes + size > MAX_RICH || outputs.length >= MAX_ITEMS) {
      change(record, { outputTruncated: true });
      return;
    }
    record.richBytes += size;
    if (type === 'update_display_data') {
      // Updates only alter displays already associated with this run.
      for (const existing of outputs) if (displayId && existing.transient?.display_id === displayId) {
        existing.data = item.data;
        existing.metadata = item.metadata;
      }
    } else if (type === 'stream' && outputs.at(-1)?.output_type === 'stream' && outputs.at(-1).name === item.name) {
      outputs.at(-1).text += item.text;
    } else outputs.push(item);
    change(record, { output: textOutput(record) });
  }
  function cancelBlocked(record) {
    record.controller.abort();
    change(record, { status: 'cancelled', reason: 'active', finishedAt: Date.now(),
      error: 'The shared kernel is restarting or a previous run has an unknown outcome. No code was submitted.' });
  }
  function markUnknown(record, patch = {}) {
    if (record.restartInvalidated || TERMINAL.has(record.snapshot.status)) return;
    record.unresolved = true;
    change(record, { ...patch, status: 'unknown', outputIncomplete: true });
    // A reconnect must not silently release a backlog of submitted code.
    for (const waiting of records.values()) {
      if (waiting !== record && waiting.queueKey === record.queueKey && waiting.snapshot.status === 'queued') cancelBlocked(waiting);
    }
  }
  async function perform(record, request) {
    if (record.controller.signal.aborted || closed) {
      change(record, { status: 'cancelled', finishedAt: Date.now() });
      return;
    }
    const key = record.queueKey;
    if (key && blockedKernels.has(key)) {
      cancelBlocked(record);
      return;
    }
    const remote = request.environment?.type === 'jupyter';
    const managed = !remote && request.kind === 'notebook-cell';
    try {
      const onStart = environment => {
        if (record.controller.signal.aborted || record.restartInvalidated || closed) throw failure(409, 'Run cancelled before code was submitted.');
        change(record, { status: 'running', startedAt: Date.now(), environment, notebookPhase: undefined,
          ...(environment.cwd !== undefined && { cwd: environment.cwd }),
          ...(environment.kernelGeneration !== undefined && { kernelGeneration: environment.kernelGeneration }) });
      };
      let result;
      if (remote || managed) {
        const hooks = {
          onStart,
          onPhase: notebookPhase => {
            if (record.snapshot.status === 'queued') change(record, { notebookPhase });
          },
          onMessageId: messageId => change(record, { messageId }),
          onOutput: message => richOutput(record, message),
          onWarning: warning => change(record, { warning }),
          onConnection: connectionStatus => {
            if (remote && connectionStatus !== 'connected') return markUnknown(record, { connectionStatus });
            if (!TERMINAL.has(record.snapshot.status) && !record.restartInvalidated) change(record, { connectionStatus,
              ...(connectionStatus !== 'connected' && { status: 'unknown', outputIncomplete: true }) });
          },
        };
        result = remote ? await jupyter.execute(request.environment, request.source, hooks)
          : await notebooks.execute(key, { ...request, signal: record.controller.signal }, hooks);
      } else {
        result = await runner.run({ ...request, pythonPath: request.environment?.pythonPath,
          signal: record.controller.signal, onStart,
          onOutput: output => change(record, { output, outputs: output ? [{ output_type: 'stream', name: 'stdout', text: output }] : [] }) });
      }
      if (record.restartInvalidated) return;
      if (record.interruptRequested && result.status === 'error' && (record.snapshot.outputs.some(output => output.ename === 'KeyboardInterrupt') || /KeyboardInterrupt/.test(result.error || ''))) {
        result.status = 'cancelled';
      }
      if (result.status === 'unknown' && key) blockedKernels.add(key);
      const output = remote || managed ? textOutput(record) : result.output || '';
      change(record, { ...result, output, notebookPhase: undefined,
        ...(!remote && !managed && { outputs: output ? [{ output_type: 'stream', name: 'stdout', text: output }] : [] }),
        ...(TERMINAL.has(result.status) && { finishedAt: Date.now() }) });
    } catch (error) {
      if (!record.restartInvalidated) change(record, { status: record.controller.signal.aborted ? 'cancelled' : 'error',
        notebookPhase: undefined, notebookError: record.controller.signal.aborted ? undefined : error.notebookError,
        ...(remote && !record.controller.signal.aborted && error.reason && { reason: error.reason }),
        error: jupyter.sanitize ? jupyter.sanitize(error.message || error) : String(error.message || error), exitCode: null, finishedAt: Date.now() });
    }
  }
  function start(request) {
    if (closed) throw failure(503, 'The execution host is closing.');
    const environment = request.environment || { type: 'local' };
    if (!['local', 'jupyter'].includes(environment.type)) throw failure(400, 'Invalid execution environment.');
    if (environment.type === 'jupyter' && (request.kind === 'cli' || typeof environment.connectionId !== 'string' || typeof environment.kernelId !== 'string')) {
      throw failure(400, 'Select a kernel for the Python code.');
    }
    const safeEnvironment = environment.type === 'jupyter'
      ? { type: 'jupyter', connectionId: environment.connectionId, kernelId: environment.kernelId }
      : { type: 'local', ...(environment.pythonPath && { pythonPath: environment.pythonPath }) };
    const submissionHash = createHash('sha256').update(JSON.stringify([request.kind, request.nodeId, request.source, safeEnvironment])).digest('hex');
    const dedupKey = request.clientRequestId ? JSON.stringify([request.canvasKey, request.clientRequestId]) : null;
    if (dedupKey && deduplication.has(dedupKey)) {
      const existing = records.get(deduplication.get(dedupKey));
      if (!existing) throw failure(410, 'This submission was already executed and its result has expired. Use the recorded history; it will not be executed again.');
      if (existing.submissionHash !== submissionHash) throw failure(409, 'The submission identifier was already used for different code or environment.');
      return snapshot(existing);
    }
    if (deduplication.size >= 10000) throw failure(429, 'The execution host has reached its submission history limit. Restart it before submitting new work.');
    const actual = { ...request, environment: safeEnvironment };
    const key = queueKey(actual);
    if ([...records.values()].filter(record => !TERMINAL.has(record.snapshot.status)).length >= (options.maxActive || 8)) throw failure(429, 'Too many concurrent or unresolved runs.');
    prune();
    const record = { controller: new AbortController(), richBytes: 0, dedupKey, submissionHash,
      snapshot: { runId: randomUUID(), clientRequestId: request.clientRequestId, namespace: request.namespace,
        canvasId: request.canvasId, nodeId: request.nodeId, kind: request.kind, source: request.source,
        sourceHash: createHash('sha256').update(request.source).digest('hex'), status: 'queued',
        output: '', outputs: [], exitCode: null, createdAt: Date.now(), environment: safeEnvironment, revision: 0 } };
    records.set(record.snapshot.runId, record);
    if (dedupKey) deduplication.set(dedupKey, record.snapshot.runId);
    record.queueKey = key;
    if (environment.type === 'jupyter' && (blockedKernels.has(key) || restartingKernels.has(key) ||
        [...records.values()].some(other => other.queueKey === key && other.unresolved && !TERMINAL.has(other.snapshot.status)))) {
      cancelBlocked(record);
      return snapshot(record);
    }
    const work = (key ? queues.get(key) || Promise.resolve() : Promise.resolve()).then(() => perform(record, actual));
    if (key) {
      queues.set(key, work);
      void work.finally(() => { if (queues.get(key) === work) queues.delete(key); });
    }
    record.done = work;
    return snapshot(record);
  }
  async function interrupt(runId) {
    const record = get(runId);
    if (TERMINAL.has(record.snapshot.status)) return snapshot(record);
    record.interruptRequested = true;
    if (record.snapshot.status === 'queued') {
      record.controller.abort();
      change(record, { status: 'cancelled', notebookPhase: undefined, finishedAt: Date.now() });
    } else if (record.snapshot.environment.type === 'jupyter') {
      if (record.snapshot.status === 'interrupting' || record.restartInvalidated) return snapshot(record);
      change(record, { status: 'interrupting', interruptScope: 'kernel' });
      try {
        await jupyter.interrupt(record.snapshot.environment);
        // HTTP 204 acknowledges the interrupt request, not the execution result.
        if (record.snapshot.status === 'interrupting' && !record.restartInvalidated) {
          clearTimeout(record.interruptTimer);
          record.interruptTimer = setTimeout(() => markUnknown(record), options.requestTimeoutMs || 15000);
          record.interruptTimer.unref?.();
        }
      } catch (error) {
        markUnknown(record, { error: jupyter.sanitize ? jupyter.sanitize(error.message || error) : String(error.message || error) });
      }
    } else {
      change(record, { status: 'interrupting', interruptScope: record.snapshot.kind === 'notebook-cell' ? 'session' : 'process' });
      record.controller.abort();
    }
    return snapshot(record);
  }
  async function restart(request) {
    if (request.connectionId) {
      const key = queueKey({ environment: { type: 'jupyter', ...request } });
      if (restartingKernels.has(key)) throw Object.assign(failure(409, 'The kernel is already restarting.'), { reason: 'active' });
      restartingKernels.add(key);
      const affected = [...records.values()].filter(record => record.queueKey === key && !TERMINAL.has(record.snapshot.status));
      for (const record of affected) {
        record.restartInvalidated = true;
        clearTimeout(record.interruptTimer);
        record.controller.abort();
        change(record, record.snapshot.startedAt
          ? { status: 'interrupting', interruptScope: 'kernel' }
          : { status: 'cancelled', error: 'Cancelled before submission because the shared kernel is restarting.', finishedAt: Date.now() });
      }
      let result;
      try { result = await jupyter.restart(request); }
      catch (error) {
        blockedKernels.add(key);
        for (const record of affected) if (record.snapshot.startedAt) {
          change(record, { status: 'unknown', outputIncomplete: true, error: 'Kernel restart could not be confirmed.' });
        }
        throw error;
      } finally { restartingKernels.delete(key); }
      blockedKernels.delete(key);
      for (const record of affected) {
        change(record, { status: 'cancelled', error: 'The shared kernel was restarted. Earlier state is no longer available.', finishedAt: Date.now() });
      }
      return result;
    }
    const key = JSON.stringify(['local', request.canvasKey, request.pythonPath || '']);
    if ([...records.values()].some(record => record.queueKey === key && !TERMINAL.has(record.snapshot.status))) {
      throw failure(409, 'Interrupt the running cell before restarting its session.');
    }
    const kernel = await notebooks.reset(key);
    runner.reset(request);
    return { kernel: { type: 'local', ...kernel } };
  }
  function disconnect(connectionId) {
    for (const { snapshot: run } of records.values()) {
      if (run.environment.type === 'jupyter' && run.environment.connectionId === connectionId && !TERMINAL.has(run.status)) {
        throw Object.assign(failure(409, 'Finish or resolve active runs before disconnecting this server.'), { reason: 'active' });
      }
    }
    return jupyter.disconnect(connectionId);
  }
  async function close() {
    closed = true;
    for (const record of records.values()) {
      clearTimeout(record.interruptTimer);
      if (record.snapshot.environment.type === 'local') record.controller.abort();
    }
    await Promise.all([runner.close(), notebooks.close(), jupyter.close()]);
  }
  return { start, interrupt, restart, disconnect, close, jupyter, runner,
    status: runId => snapshot(get(runId)),
    runs: ({ namespace, canvasId }) => ({ runs: [...records.values()].filter(record => record.snapshot.namespace === namespace && record.snapshot.canvasId === canvasId).map(snapshot) }) };
}

module.exports = { createNodeRunService, TERMINAL };
