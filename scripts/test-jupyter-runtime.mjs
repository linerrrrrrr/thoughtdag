import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { createJupyterRuntime, serverAddress } from '../runtime/node-jupyter.cjs';
import { createNodeRunService } from '../runtime/node-run-service.cjs';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');
const { KernelMessage } = require('@jupyterlab/services');
const { serialize, deserialize } = require('@jupyterlab/services/lib/kernel/serialize.js');
const token = 'test-only-credential';
const models = new Map([['existing', { id: 'existing', name: 'python3', execution_state: 'idle', connections: 0 }]]);
const sessions = new Map([['existing', 1]]);
const pending = [];
const requests = [];
const sockets = new Map();
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(value === undefined ? undefined : JSON.stringify(value)); };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.headers.authorization !== `token ${token}`) return json(res, 403, {
    message: `Authentication failed for ${req.headers.authorization}`, traceback: `Rejected ${req.headers.authorization}`,
  });
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  requests.push({ method: req.method, path: url.pathname, body });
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
    const model = models.get(id);
    if (!model) return json(res, 404, { message: 'Kernel missing' });
    if (req.method === 'DELETE') { models.delete(id); return json(res, 204); }
    if (!action) return json(res, 200, model);
    if (action === 'interrupt') {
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
const wss = new WebSocketServer({ server });
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  assert.equal(url.searchParams.has('token'), false, 'credentials stay out of WebSocket URLs');
  assert.equal(req.headers.authorization, `token ${token}`);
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
      send('status', { execution_state: 'busy' });
      send('kernel_info_reply', { status: 'ok', protocol_version: '5.3', implementation: 'ipython', implementation_version: '9.0',
        language_info: { name: 'python', version: '3.12', mimetype: 'text/x-python', file_extension: '.py' }, banner: '', help_links: [] }, 'shell');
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
const service = createNodeRunService({ jupyter: runtime });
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
      assert.doesNotMatch(error.message, /wrong-test-only-credential/);
      assert.match(error.message, /redacted/);
      return true;
    });
    assert.doesNotMatch(capturedErrors.join('\n'), /wrong-test-only-credential/);
  } finally { console.error = previousError; }
  assert.equal(connection.baseUrl, baseUrl);
  assert.equal(connection.kernelspecs[0].name, 'python3');
  assert.equal(connection.kernels[0].owned, false);
  assert.doesNotMatch(JSON.stringify(connection), new RegExp(token));
  assert.equal((await runtime.connect({ baseUrl, token })).connectionId, connection.connectionId);
  const environment = { type: 'jupyter', connectionId: connection.connectionId, kernelId: 'existing' };
  const submission = source => ({ namespace: 'test', canvasId: 'test', canvasKey: 'scope', nodeId: 'test-node', kind: 'python', source, environment });
  const first = service.start(submission('rich output'));
  const active = await waitFor(() => pending[0], 'No execution request');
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
  await service.interrupt(stopped.runId);
  await waitFor(() => service.status(stopped.runId).status === 'cancelled', 'Interrupt not acknowledged');
  assert.match(service.status(stopped.runId).output, /keep me/);
  assert.ok(requests.some(request => request.path.endsWith('/existing/interrupt')));

  const disconnected = service.start(submission('do not replay'));
  await waitFor(() => pending[2], 'No third execution');
  sockets.get('existing').terminate();
  await waitFor(() => service.status(disconnected.runId).status === 'unknown', 'Disconnect was not observable');
  await delay(100);
  assert.equal(pending.filter(item => item.request.content.code === 'do not replay').length, 1, 'reconnection does not replay code');
  const restarted = await service.restart({ connectionId: connection.connectionId, kernelId: 'existing' });
  assert.ok(restarted.kernel.kernelGeneration >= 2);
  assert.equal(service.status(disconnected.runId).status, 'cancelled');
  assert.equal(service.status(first.runId).environment.kernelGeneration, 1, 'history keeps the original kernel generation');

  const created = await runtime.start({ connectionId: connection.connectionId, kernelName: 'python3', path: 'explicit-server-directory' });
  assert.equal(created.kernel.owned, true);
  assert.deepEqual(requests.find(request => request.method === 'POST' && request.path === '/research/api/kernels').body,
    { name: 'python3', path: 'explicit-server-directory' });
  await service.close();
  assert.equal(requests.filter(request => request.method === 'DELETE').length, 0, 'disposing views/connections never shuts down external kernels');
  console.log('PASS official Jupyter client, authenticated REST/WebSocket, kernelspecs, attached/created kernels, reply+idle routing, rich output, interrupt, disconnect and restart generations');
} finally {
  await service.close();
  for (const client of wss.clients) client.terminate();
  await new Promise(resolve => wss.close(resolve));
  await new Promise(resolve => server.close(resolve));
}
