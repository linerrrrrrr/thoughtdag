import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createJupyterRuntime, serverAddress } from '../runtime/node-jupyter.cjs';
import { createNodeRunService } from '../runtime/node-run-service.cjs';
import { createNodeRunHost } from '../runtime/node-run-http.cjs';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');
const { KernelMessage } = require('@jupyterlab/services');
const { serialize, deserialize } = require('@jupyterlab/services/lib/kernel/serialize.js');
const token = 'test-only-credential';
const renewed = 'renewed-test-credential';
const authorized = req => [token, renewed].some(value => req.headers.authorization === `token ${value}`);
const models = new Map([['existing', { id: 'existing', name: 'python3', execution_state: 'idle', connections: 0 }]]);
const sessions = new Map([['existing', 1]]);
const pending = [];
const requests = [];
const sockets = new Map();
const infoRequests = [];
let language = 'python';
let denyMetadata = false;
let modelError;
let ignoreInfo = false;
let deferInterrupt = false;
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(value === undefined ? undefined : JSON.stringify(value)); };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!authorized(req)) return json(res, 403, {
    message: `Authentication failed for ${req.headers.authorization}`, traceback: `Rejected ${req.headers.authorization}`,
  });
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  requests.push({ method: req.method, path: url.pathname, body });
  if (denyMetadata && ['/research/api/sessions', '/research/api/kernelspecs'].includes(url.pathname)) {
    return json(res, 403, { message: 'Insufficient scope' });
  }
  if (url.pathname === '/research/api/sessions') return json(res, 200, [
    { id: 'session', name: 'First.ipynb', path: 'directory/First.ipynb', type: 'notebook', kernel: models.get('existing') },
  ]);
  if (url.pathname === '/research/api/kernelspecs') return json(res, 200, {
    default: 'python3', kernelspecs: { python3: { name: 'python3', resources: {}, spec: { display_name: 'Python test', language: 'python', argv: ['python', '-m', 'ipykernel_launcher'] } } },
  });
  if (url.pathname === '/research/api/kernels') {
    if (req.method === 'GET') return json(res, 200, [...models.values()]);
    if (req.method === 'POST') {
      const model = { id: 'created', name: body.name, execution_state: 'idle', connections: 0 };
      models.set(model.id, model); sessions.set(model.id, 1);
      return json(res, 201, model);
    }
  }
  const match = url.pathname.match(/^\/research\/api\/kernels\/([^/]+)(?:\/(interrupt|restart))?$/);
  if (match) {
    const [, id, action] = match;
    if (modelError) return json(res, modelError, { message: `Request failed: ${token}` });
    const model = models.get(id);
    if (!model) return json(res, 404, { message: 'Kernel missing' });
    if (req.method === 'DELETE') { models.delete(id); return json(res, 204); }
    if (!action) return json(res, 200, model);
    if (action === 'interrupt') {
      if (deferInterrupt) return json(res, 204);
      const item = pending.findLast(item => item.id === id && !item.done);
      if (item) {
        item.send('error', { ename: 'KeyboardInterrupt', evalue: '', traceback: ['KeyboardInterrupt'] });
        item.send('execute_reply', { status: 'error', ename: 'KeyboardInterrupt', evalue: '', traceback: ['KeyboardInterrupt'], execution_count: 2 }, 'shell');
        item.finish();
      }
      return json(res, 204);
    }
    if (action === 'restart') {
      sessions.set(id, sessions.get(id) + 1);
      model.execution_state = 'idle';
      for (const item of pending.filter(item => item.id === id)) item.done = true;
      return json(res, 200, model);
    }
  }
  return json(res, 404, { message: 'Unknown endpoint' });
});
const wss = new WebSocketServer({ server, verifyClient(info, done) {
  if (info.req.url.includes('/created/')) setTimeout(() => done(true), 150);
  else done(true);
} });
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  assert.equal(url.searchParams.has('token'), false, 'credentials stay out of WebSocket URLs');
  assert.ok(authorized(req));
  const id = url.pathname.match(/\/kernels\/([^/]+)\/channels$/)[1];
  sockets.set(id, ws);
  const session = `${id}-${sessions.get(id)}`;
  ws.on('message', raw => {
    const data = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const request = deserialize(data, ws.protocol);
    const send = (type, content, channel = 'iopub', parentHeader = request.header) => {
      if (ws.readyState !== 1) return;
      const message = KernelMessage.createMessage({ msgType: type, channel, session, username: 'fixture', parentHeader, content });
      ws.send(serialize(message, ws.protocol));
    };
    if (request.header.msg_type === 'kernel_info_request') {
      infoRequests.push(id);
      if (ignoreInfo) return;
      send('status', { execution_state: 'busy' });
      send('kernel_info_reply', { status: 'ok', protocol_version: '5.3', implementation: 'ipython', implementation_version: '9.0',
        language_info: { name: language, version: '3.12', mimetype: 'text/x-python', file_extension: '.py' }, banner: '', help_links: [] }, 'shell');
      send('status', { execution_state: 'idle' });
    } else if (request.header.msg_type === 'execute_request') {
      models.get(id).execution_state = 'busy';
      send('status', { execution_state: 'busy' });
      const item = { id, request, send, done: false, finish() {
        this.done = true; models.get(id).execution_state = 'idle'; send('status', { execution_state: 'idle' });
      } };
      pending.push(item);
    }
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/research/`;
const runtime = createJupyterRuntime({ requestTimeoutMs: 3000 });
const service = createNodeRunService({ jupyter: runtime, requestTimeoutMs: 100 });
async function waitFor(test, message) {
  for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await delay(20); }
  throw new Error(message);
}
try {
  assert.throws(() => serverAddress('file:///etc/passwd'), /HTTP/);
  assert.throws(() => serverAddress('http://user:secret@localhost:8888'), /embedded credentials/);
  const connection = await runtime.connect({ baseUrl: `${baseUrl}lab?token=${token}` });
  const previousError = console.error;
  const capturedErrors = [];
  console.error = (...args) => capturedErrors.push(args.join(' '));
  try {
    await assert.rejects(runtime.connect({ baseUrl, token: 'wrong-test-only-credential' }), error => {
      assert.equal(error.reason, 'auth');
      assert.doesNotMatch(error.message, /wrong-test-only-credential/);
      assert.match(error.message, /redacted/);
      return true;
    });
    assert.doesNotMatch(capturedErrors.join('\n'), /wrong-test-only-credential/);
  } finally { console.error = previousError; }
  assert.equal(connection.baseUrl, baseUrl);
  assert.equal(connection.kernelspecs[0].name, 'python3');
  assert.equal(connection.kernels[0].owned, false);
  assert.equal(connection.kernels[0].path, 'directory/First.ipynb');
  assert.doesNotMatch(JSON.stringify(connection), new RegExp(token));
  assert.equal((await runtime.connect({ baseUrl, token })).connectionId, connection.connectionId);
  const environment = { type: 'jupyter', connectionId: connection.connectionId, kernelId: 'existing' };
  const submission = source => ({ namespace: 'test', canvasId: 'test', canvasKey: 'scope', nodeId: 'test-node', kind: 'python', source, environment });
  denyMetadata = true;
  const limited = await runtime.list(connection.connectionId);
  assert.deepEqual(limited.kernelspecs, []);
  assert.equal(limited.kernels[0].id, 'existing');
  assert.equal(limited.kernels[0].path, undefined);
  denyMetadata = false;
  const attach = () => runtime.kernelAttach(environment);
  const model = models.get('existing');
  const attached = await attach();
  assert.equal(attached.kernel.state, 'idle');
  assert.deepEqual(infoRequests, ['existing']);
  await attach();
  assert.deepEqual(infoRequests, ['existing', 'existing'], 'a cached socket must answer a fresh request');
  for (const [state, reason] of [['busy', 'busy'], ['starting', 'not-ready'], ['restarting', 'not-ready'], ['dead', 'missing']]) {
    model.execution_state = state;
    assert.equal((await runtime.list(connection.connectionId)).kernels[0].state, state);
    await assert.rejects(attach(), { reason });
  }
  assert.equal(infoRequests.length, 2, 'unavailable models do not get queued probes');
  model.execution_state = 'idle';
  models.delete('existing');
  await assert.rejects(attach(), { reason: 'missing' });
  models.set('existing', { ...model, id: 'wrong' });
  await assert.rejects(attach(), { reason: 'missing' });
  models.set('existing', model);
  for (const [status, reason] of [[403, 'auth'], [503, 'offline']]) {
    modelError = status;
    await assert.rejects(attach(), error => {
      assert.doesNotMatch(error.message, new RegExp(token));
      assert.equal(error.reason, reason);
      return true;
    });
  }
  modelError = undefined;
  language = 'julia';
  await assert.rejects(attach(), { reason: 'language' });
  const refused = service.start(submission('not Python'));
  await waitFor(() => service.status(refused.runId).status === 'error', 'Incompatible kernel should refuse execution');
  assert.equal(service.status(refused.runId).reason, 'language');
  language = 'python';
  ignoreInfo = true;
  await assert.rejects(attach(), { reason: 'not-ready' });
  await waitFor(() => wss.clients.size === 0, 'An unanswered probe should release its socket');
  ignoreInfo = false;
  model.execution_state = 'unknown';
  assert.equal((await attach()).kernel.state, 'idle', 'a fresh reply can resolve an unknown REST state');
  model.execution_state = 'idle';
  const oldSocket = sockets.get('existing');
  oldSocket.terminate();
  await waitFor(() => oldSocket.readyState === 3, 'Socket did not close');
  assert.equal((await attach()).kernel.id, 'existing');
  assert.notEqual(sockets.get('existing'), oldSocket);
  assert.equal(pending.length, 0, 'probes and rejected submissions never execute code');
  assert.ok(requests.every(request => request.method === 'GET'), 'attach never starts or restarts kernels');
  const first = service.start(submission('rich output'));
  assert.throws(() => service.disconnect(connection.connectionId), { reason: 'active' });
  const active = await waitFor(() => pending[0], 'No execution request');
  assert.throws(() => service.disconnect(connection.connectionId), { reason: 'active' });
  assert.throws(() => runtime.disconnect(connection.connectionId), { reason: 'active' });
  assert.equal(active.request.content.allow_stdin, false);
  active.send('execute_reply', { status: 'ok', execution_count: 1, payload: [], user_expressions: {} }, 'shell');
  await delay(40);
  assert.equal(service.status(first.runId).status, 'running', 'a shell reply alone cannot finish the run');
  active.send('status', { execution_state: 'idle' }, 'iopub', { ...active.request.header, msg_id: 'other-request' });
  await delay(40);
  assert.equal(service.status(first.runId).status, 'running', 'another request idle cannot finish this run');
  active.send('stream', { name: 'stdout', text: 'hello\n' });
  active.send('display_data', { data: { 'text/plain': 'figure', 'image/png': 'iVBORw0KGgo=' }, metadata: {}, transient: { display_id: 'chart' } });
  active.send('update_display_data', { data: { 'text/plain': 'updated figure' }, metadata: {}, transient: { display_id: 'chart' } });
  active.finish();
  await waitFor(() => service.status(first.runId).status === 'success', 'Run did not finish after matching idle');
  const result = service.status(first.runId);
  assert.equal(result.outputs.length, 2);
  assert.equal(result.outputs[1].data['text/plain'], 'updated figure');
  assert.equal(result.environment.kernelName, 'python3');
  assert.equal(result.environment.kernelGeneration, 1);
  assert.equal(result.kernelGeneration, 1);
  assert.equal(result.messageId, active.request.header.msg_id);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(token));

  const stopped = service.start(submission('long running'));
  const long = await waitFor(() => pending[1], 'No second execution');
  long.send('stream', { name: 'stdout', text: 'keep me\n' });
  deferInterrupt = true;
  await service.interrupt(stopped.runId);
  await waitFor(() => service.status(stopped.runId).status === 'unknown', 'HTTP 204 alone cannot confirm an interrupt');
  assert.equal(service.start(submission('blocked during interrupt')).status, 'cancelled');
  deferInterrupt = false;
  await service.interrupt(stopped.runId);
  await waitFor(() => service.status(stopped.runId).status === 'cancelled', 'Interrupt not acknowledged');
  assert.match(service.status(stopped.runId).output, /keep me/);
  assert.ok(requests.some(request => request.path.endsWith('/existing/interrupt')));

  const disconnected = service.start(submission('do not replay'));
  await waitFor(() => pending[2], 'No third execution');
  const waiting = service.start(submission('cancel this backlog'));
  sockets.get('existing').terminate();
  await waitFor(() => service.status(disconnected.runId).status === 'unknown', 'Disconnect was not observable');
  assert.throws(() => service.disconnect(connection.connectionId), { reason: 'active' });
  assert.equal(service.status(waiting.runId).status, 'cancelled');
  assert.equal(service.start(submission('blocked during reconnect')).status, 'cancelled');
  await delay(100);
  assert.equal(pending.filter(item => item.request.content.code === 'do not replay').length, 1, 'reconnection does not replay code');
  // The server can be idle even though the original execution reply was lost.
  model.execution_state = 'idle';
  const replacement = await runtime.connect({ baseUrl, token: renewed });
  const target = { connectionId: replacement.connectionId, kernelId: 'existing' };
  await runtime.kernelAttach(target);
  assert.equal(service.status(disconnected.runId).status, 'unknown', 'a handshake does not settle an earlier execution');
  assert.equal(service.start({ ...submission('same ID, new credential'), environment: { type: 'jupyter', ...target } }).status, 'cancelled');
  const restarting = service.restart(target);
  assert.throws(() => service.disconnect(target.connectionId), { reason: 'active' });
  await assert.rejects(service.restart(target), { reason: 'active' });
  const restarted = await restarting;
  assert.deepEqual(service.disconnect(target.connectionId), { disconnected: true });
  assert.ok(restarted.kernel.kernelGeneration >= 2);
  assert.equal(service.status(disconnected.runId).status, 'cancelled');
  assert.equal(service.status(first.runId).environment.kernelGeneration, 1, 'history keeps the original kernel generation');

  const creating = runtime.start({ connectionId: connection.connectionId, kernelName: 'python3', path: 'explicit-server-directory' });
  assert.throws(() => service.disconnect(connection.connectionId), { reason: 'active' });
  const created = await creating;
  assert.equal(created.kernel.owned, true);
  models.get('created').execution_state = 'starting';
  const createdEnvironment = { ...environment, kernelId: created.kernel.id };
  const firstAttach = await runtime.kernelAttach(createdEnvironment);
  assert.equal(firstAttach.kernel.state, 'idle', 'wait for the initial handshake even when the new socket is still connecting');
  assert.equal(infoRequests.filter(id => id === 'created').length, 1, 'use the automatic kernel_info request on first open');
  await assert.rejects(runtime.kernelAttach(createdEnvironment), { reason: 'not-ready' });
  models.get('created').execution_state = 'idle';
  assert.equal((await runtime.kernelAttach(createdEnvironment)).kernel.owned, true);
  assert.deepEqual(requests.find(request => request.method === 'POST' && request.path === '/research/api/kernels').body,
    { name: 'python3', path: 'explicit-server-directory' });
  assert.deepEqual(service.disconnect(connection.connectionId), { disconnected: true });
  assert.deepEqual(runtime.connections(), []);
  await waitFor(() => wss.clients.size === 0, 'Disconnect should release client sockets');
  assert.throws(() => service.start(submission('stale connection')), { reason: 'expired' });
  await assert.rejects(attach(), { reason: 'expired' });
  assert.equal(service.status(first.runId).status, 'success', 'disconnect preserves completed run history');
  await service.close();

  // Exercise the same-origin request handler in memory, without a second listener.
  const root = await mkdtemp(join(tmpdir(), 'thoughtdag-jupyter-test-'));
  const host = createNodeRunHost(join(root, 'workspace'), { requestTimeoutMs: 3000 });
  async function post(body, expected = 200) {
    let data;
    await host.handle({ url: '/__thoughtdag_run', method: 'POST', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost', origin: 'http://localhost', 'x-thoughtdag-run': '1', 'content-type': 'application/json' }, body },
    { writeHead(status) { assert.equal(status, expected); }, end(text) { assert.doesNotMatch(text, new RegExp(token)); data = JSON.parse(text); } });
    return data;
  }
  try {
    const expired = await post({ op: 'start', ...submission('host restarted'), namespace: randomUUID() }, 404);
    assert.ok(expired.error);
    assert.equal(expired.reason, 'expired');
    const reconnected = await post({ op: 'connect', baseUrl, token });
    const { connectionId } = reconnected;
    assert.notEqual(connectionId, connection.connectionId);
    assert.deepEqual(await post({ op: 'connections' }), { connections: [{ id: connectionId, baseUrl }] });
    const attached = await post({ op: 'kernelAttach', connectionId, kernelId: 'existing' });
    assert.equal(attached.kernel.path, 'directory/First.ipynb');
    assert.equal(attached.kernel.id, 'existing');
    assert.equal(pending.length, 3, 'reconnecting never replays earlier runs');
    ignoreInfo = true;
    const previous = infoRequests.length;
    const probing = post({ op: 'kernelAttach', connectionId, kernelId: 'created' }, 404);
    await waitFor(() => infoRequests.length > previous, 'A second kernel did not receive its probe');
    assert.deepEqual(await post({ op: 'disconnect', connectionId }), { disconnected: true });
    assert.equal((await probing).reason, 'expired', 'disconnect invalidates in-flight probes');
    await waitFor(() => wss.clients.size === 0, 'Disconnect leaked a probe socket');
    assert.deepEqual(await post({ op: 'connections' }), { connections: [] });
    assert.equal((await post({ op: 'kernels', connectionId }, 404)).reason, 'expired');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/research/api/kernels').length, 1);
  assert.equal(requests.filter(request => request.method === 'DELETE').length, 0, 'disposing views/connections never shuts down external kernels');
  console.log('PASS Jupyter REST/WebSocket, optional metadata, fresh Python handshake, failure reasons, reply+idle, interrupt, restart, safe disconnect, reconnect without replay');
} finally {
  await service.close();
  for (const client of wss.clients) client.terminate();
  await new Promise(resolve => wss.close(resolve));
  await new Promise(resolve => server.close(resolve));
}
