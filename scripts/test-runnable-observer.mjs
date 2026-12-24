import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
await mkdir(path.join(root, 'tmp'), { recursive: true });
const folder = await mkdtemp(path.join(root, 'tmp', 'runnable-observer-'));
const bundle = path.join(folder, 'observer.mjs');
const stubs = {
  '../store': 'export const useStore = globalThis.__runnableObserverFixture.store;',
  '../store/projects': 'export const useProjects = globalThis.__runnableObserverFixture.projects;',
  '../store/streaming': 'export const triggerParadigmCascade = () => {};',
  '../i18n': 'export const t = key => key;',
  '../utils': 'export const countTokens = value => value.length;',
  './content': 'export const saveContentNodeSource = globalThis.__runnableObserverFixture.save;',
  './disk-storage': 'export const diskStorageNamespace = () => "test";',
  './managed-document-file': 'export const browserNamespace = () => "test";',
  './condense-guard': 'export const condenseGuard = () => false;',
  './ui-store': 'export const toast = (...args) => globalThis.__runnableObserverFixture.toasts.push(args);',
  './viewer': 'export const isViewerMode = false; export const isLocalViewerOrigin = () => true;',
};
await build({ entryPoints: [path.join(root, 'src/lib/runnable-node.ts')], bundle: true, platform: 'node',
  format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent', plugins: [{ name: 'observer-fixture', setup(plugin) {
    plugin.onResolve({ filter: /.*/ }, args => args.importer === path.join(root, 'src/lib/runnable-node.ts') && stubs[args.path]
      ? { path: args.path, namespace: 'observer-fixture' } : undefined);
    plugin.onLoad({ filter: /.*/, namespace: 'observer-fixture' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  } }],
});
after(() => rm(folder, { recursive: true, force: true }));

const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
let fixtureId = 0;

async function fixture(body) {
  const prior = { fetch: globalThis.fetch, window: globalThis.window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers = new Map();
  let timerSequence = 0;
  const requests = [];
  let route = () => { throw new Error('Unexpected observer request.'); };
  const state = { nodes: [{ id: 'node', data: { stepKind: 'python', question: 'print(1)', response: '', runHistory: [] } }],
    pushHistory() {}, setNodes(nodes) { state.nodes = nodes; } };
  const project = { activeId: 'canvas', switching: false, projects: [{ id: 'canvas' }] };
  globalThis.__runnableObserverFixture = {
    store: { getState: () => state }, projects: { getState: () => project }, toasts: [],
    save(id, kind, source) { const node = state.nodes.find(item => item.id === id); if (!node) return false; node.data.question = source; return true; },
  };
  globalThis.window = { location: { hash: '', protocol: 'http:' } };
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    return route(request);
  };
  const module = await import(pathToFileURL(bundle).href + '?fixture=' + ++fixtureId);
  globalThis.setTimeout = (callback, delay) => { const id = ++timerSequence; timers.set(id, { callback, delay }); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  module.useRunnableTasks.setState({ available: true });
  const current = () => module.useRunnableTasks.getState().active.get(module.runnableTaskKey('canvas', 'node'));
  const snapshot = (status, extra = {}) => ({
    runId: 'run-1', nodeId: 'node', source: 'print(1)', status, output: '', exitCode: null,
    clientRequestId: requests.find(item => item.op === 'start')?.clientRequestId,
    createdAt: Date.now(), revision: 1, ...extra,
  });
  const poll = () => {
    const item = timers.entries().next().value;
    assert.ok(item, 'an observation should be scheduled');
    timers.delete(item[0]);
    return item[1].callback();
  };
  try {
    await body({ module, requests, current, snapshot, state, project, poll, timers,
      loadFresh: async () => {
        const fresh = await import(pathToFileURL(bundle).href + '?fixture=' + ++fixtureId);
        fresh.useRunnableTasks.setState({ available: true });
        return fresh;
      },
      setRoute: next => { route = next; } });
  } finally {
    globalThis.fetch = prior.fetch; globalThis.window = prior.window;
    globalThis.setTimeout = prior.setTimeout; globalThis.clearTimeout = prior.clearTimeout;
    delete globalThis.__runnableObserverFixture;
  }
}

test('definitive start rejection records failure and allows an explicit retry', async () => fixture(async ({ module, setRoute, state, current, requests }) => {
  setRoute(() => response({ error: 'Select a valid interpreter.' }, 400));
  assert.equal(module.runRunnableNode('node', 'python', 'print(1)'), true);
  await settle();
  assert.equal(current(), undefined);
  assert.equal(state.nodes[0].data.runResult.status, 'error');
  assert.equal(state.nodes[0].data.response, 'Select a valid interpreter.');
  assert.equal(module.runRunnableNode('node', 'python', 'print(2)'), true, 'retry is a new explicit user action');
  await settle();
  assert.equal(requests.filter(item => item.op === 'start').length, 2);
}));

test('network/5xx/timeout ambiguity recovers by observation and never resubmits', async () => {
  for (const failure of [() => Promise.reject(new TypeError('offline')), () => response({ error: 'host failed' }, 500), () => response({ error: 'timeout' }, 408)]) {
    await fixture(async ({ module, setRoute, current, requests, poll, snapshot, state }) => {
      setRoute(request => request.op === 'start' ? failure() : response({ runs: [snapshot('success', { output: '1\n', finishedAt: Date.now(), revision: 4 })] }));
      module.runRunnableNode('node', 'python', 'print(1)');
      await settle();
      assert.equal(current().status, 'unknown');
      assert.equal(module.runRunnableNode('node', 'python', 'print(1)'), false, 'unknown outcome cannot be retried implicitly');
      await poll();
      await settle();
      assert.equal(current(), undefined);
      assert.equal(state.nodes[0].data.response, '1\n');
      assert.equal(requests.filter(item => item.op === 'start').length, 1);
    });
  }
});

test('recovery completion wins over a delayed queued start response', async () => fixture(async ({ module, setRoute, current, snapshot, state }) => {
  const start = deferred();
  setRoute(request => request.op === 'start' ? start.promise : response({ runs: [snapshot('success', {
    output: 'done', finishedAt: Date.now(), revision: 5, outputTruncated: true, outputIncomplete: true,
  })] }));
  module.runRunnableNode('node', 'python', 'print(1)');
  await settle();
  assert.equal(await module.recoverRunnableCanvas('canvas', true), true);
  assert.equal(current(), undefined);
  start.resolve(response(snapshot('queued', { revision: 0 })));
  await settle();
  assert.equal(current(), undefined, 'late start acknowledgment must not revive the completed run');
  assert.equal(state.nodes[0].data.response, 'done');
  assert.equal(state.nodes[0].data.runResult.outputTruncated, true);
  assert.equal(state.nodes[0].data.runResult.outputIncomplete, true);
}));

test('lower revisions cannot downgrade recovered status/output', async () => fixture(async ({ module, setRoute, current, snapshot, poll }) => {
  const status = deferred();
  setRoute(request => request.op === 'start' ? response(snapshot('running', { revision: 2 }))
    : request.op === 'status' ? status.promise : response({ runs: [snapshot('running', { output: 'new output', revision: 8 })] }));
  module.runRunnableNode('node', 'python', 'print(1)');
  await settle();
  const pending = poll();
  assert.equal(await module.recoverRunnableCanvas('canvas', true), true);
  status.resolve(response(snapshot('running', { output: 'old output', revision: 3 })));
  await pending;
  assert.equal(current().revision, 8);
  assert.equal(current().output, 'new output');
}));

test('a late previous poll cannot delete or overwrite a newer submission', async () => fixture(async ({ module, setRoute, current, snapshot, poll, state }) => {
  const status = deferred();
  let second = false;
  setRoute(request => {
    if (request.op === 'start') return response(snapshot('running', { runId: second ? 'run-2' : 'run-1',
      source: request.source, clientRequestId: request.clientRequestId, revision: 2, createdAt: Date.now() + (second ? 1000 : 0) }));
    if (request.op === 'status') return status.promise;
    return response({ runs: [snapshot('success', { output: 'first done', finishedAt: Date.now(), revision: 8 })] });
  });
  module.runRunnableNode('node', 'python', 'print(1)');
  await settle();
  const oldPoll = poll();
  await module.recoverRunnableCanvas('canvas', true);
  second = true;
  assert.equal(module.runRunnableNode('node', 'python', 'print(2)'), true);
  await settle();
  status.resolve(response(snapshot('success', { output: 'late old', finishedAt: Date.now(), revision: 9 })));
  await oldPoll;
  assert.equal(current().runId, 'run-2');
  assert.equal(state.nodes[0].data.response, 'first done');
}));

test('timestamps normalize and failed recovery remains explicitly unverified', async () => fixture(async ({ module, setRoute, snapshot, current }) => {
  const now = Date.now();
  const normalized = module.normalizeRunnableSnapshot(snapshot('success', { createdAt: now, startedAt: now + 1, finishedAt: now + 2 }));
  assert.equal(normalized.createdAt, new Date(now).toISOString());
  assert.equal(normalized.finishedAt, new Date(now + 2).toISOString());
  setRoute(request => request.op === 'start' ? response(snapshot('running')) : Promise.reject(new TypeError('offline')));
  module.runRunnableNode('node', 'python', 'print(1)');
  await settle();
  assert.equal(await module.recoverRunnableCanvas('canvas', true), false);
  assert.equal(current().status, 'running', 'failed listing must not remove a known execution');
}));

test('explicitly ending unknown tracking records uncertainty and survives refresh/history rotation', async () => fixture(async ({ module, setRoute, snapshot, current, state, requests, timers, loadFresh }) => {
  setRoute(request => request.op === 'start' ? Promise.reject(new TypeError('offline'))
    : response({ runs: [snapshot('running', { runId: 'accepted-but-ack-lost', revision: 2 })] }));
  module.runRunnableNode('node', 'python', 'print(1)');
  await settle();
  assert.equal(current().status, 'unknown');
  module.useRunnableTasks.setState(state => ({ active: new Map(state.active).set(module.runnableTaskKey('canvas', 'node'), {
    ...current(), outputTruncated: true, outputIncomplete: true,
  }) }));
  assert.equal(module.dismissRunnableObservation('canvas', 'node'), true);
  assert.equal(current(), undefined);
  assert.equal(timers.size, 0);
  const result = state.nodes[0].data.runResult;
  assert.equal(result.status, 'unknown');
  assert.equal(result.observationDismissed, true);
  assert.equal(result.finishedAt, undefined, 'ending observation must not claim execution finished');
  assert.equal(result.exitCode, null);
  assert.equal(result.outputTruncated, true);
  assert.equal(result.outputIncomplete, true);
  // The visible history can rotate independently of the persisted decision.
  state.nodes[0].data.runHistory = [];
  state.nodes[0].data.runResult = undefined;
  const fresh = await loadFresh();
  assert.equal(await fresh.recoverRunnableCanvas('canvas', true), true);
  assert.equal(fresh.useRunnableTasks.getState().active.size, 0, 'refresh must not revive the acknowledged unknown run');
  const runs = fresh.getRecoveredRunnableRuns('canvas');
  assert.equal(runs.length, 1);
  assert.equal(fresh.isRunnableObservationDismissed('canvas', runs[0]), true, 'deletion can distinguish an acknowledged unresolved run');
  assert.equal(requests.filter(item => item.op === 'start').length, 1, 'ending observation never resubmits code');
}));

test('running executions cannot be dismissed as unknown', async () => fixture(async ({ module, setRoute, snapshot, current }) => {
  setRoute(() => response(snapshot('running')));
  module.runRunnableNode('node', 'python', 'print(1)');
  await settle();
  assert.equal(module.dismissRunnableObservation('canvas', 'node'), false);
  assert.equal(current().status, 'running');
}));
