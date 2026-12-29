// Loopback only. The optional real-CLI leg has a fresh home, no saved auth and no paid endpoint.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { checkModel, openAgentConnection } from '../runtime/agents/api-connection.cjs';
import { AGENT_API_PREFIX } from '../runtime/api-model-sources.mjs';

const records = [];
const model = 'gpt-5.4';
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  records.push({ auth: req.headers.authorization, path: req.url, body });
  if (body.model === 'unauthorized') return res.writeHead(401).end();
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  const emit = frame => res.write((frame.type ? 'event: ' + frame.type + '\n' : '') + 'data: ' + JSON.stringify(frame) + '\n\n');
  const probe = body.model === model && JSON.stringify(body).includes('Call check_connection once');
  if (req.url.endsWith('/responses')) {
    const base = { id: 'resp_123', model, object: 'response', created_at: 1234 };
    const start = { type: 'message', role: 'assistant', id: 'msg_1', status: 'in_progress', content: [] };
    const text = { type: 'output_text', text: 'Loopback answer', annotations: [] };
    const item = probe ? { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'check_connection', arguments: '{}', status: 'completed' }
      : { ...start, status: 'completed', content: [text] };
    emit({ type: 'response.created', response: { ...base, status: 'in_progress', output: [] } });
    if (!probe) {
      emit({ type: 'response.output_item.added', output_index: 0, item: start });
      emit({ type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: start.id, part: { ...text, text: '' } });
      emit({ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: start.id, delta: text.text });
      emit({ type: 'response.output_text.done', output_index: 0, content_index: 0, item_id: start.id, text: text.text });
      emit({ type: 'response.content_part.done', output_index: 0, content_index: 0, item_id: start.id, part: text });
    }
    emit({ type: 'response.output_item.done', output_index: 0, item });
    emit({ type: 'response.completed', response: { ...base, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } });
    res.end();
  } else {
    const frame = { model, id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1234 };
    const tool = { index: 0, id: 'call_1', type: 'function', function: { name: 'check_connection', arguments: '{}' } };
    emit({ ...frame, choices: [{ index: 0, delta: { role: 'assistant', ...probe ? { tool_calls: [tool] } : { content: 'Loopback answer' } }, finish_reason: null }] });
    emit({ ...frame, choices: [{ index: 0, delta: {}, finish_reason: probe ? 'tool_calls' : 'stop' }] });
    res.end('data: [DONE]\n\n');
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1';
const binding = protocol => ({ id: 'demo', baseURL, protocol, apiKey: 'fixture-only', model: { id: model, efforts: ['low', 'medium', 'high'] } });
const request = protocol => ({ model: { id: model, provider: AGENT_API_PREFIX + 'demo' }, apiConnection: binding(protocol) });
const signal = new AbortController().signal;

async function testCli(name) {
  const home = await mkdtemp(path.join(tmpdir(), 'td-connection-'));
  const cwd = path.join(home, 'canvas');
  const codex = path.join(home, 'codex');
  await Promise.all([mkdir(cwd), mkdir(codex)]);
  const previous = { ...process.env };
  let runtime;
  try {
    for (const key of Object.keys(process.env)) {
      if (!/^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|WINDIR|PROGRAMFILES.*|TEMP|TMP|USER|USERNAME|SYSTEMDRIVE|LANG|LC_ALL|SHELL|CODEX_APP_RUNTIME_CLI_PATH)$/i.test(key)) delete process.env[key];
    }
    Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      CODEX_HOME: codex, PI_CODING_AGENT_DIR: path.join(home, 'pi'), PI_SKIP_VERSION_CHECK: '1',
      XDG_CONFIG_HOME: home, TD_AGENT_IDLE_MS: '25000', NO_PROXY: '127.0.0.1,localhost',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1' });
    if (name === 'pi' && previous.THOUGHTDAG_TEST_PI_BIN) process.env.PATH = previous.THOUGHTDAG_TEST_PI_BIN + path.delimiter + process.env.PATH;
    runtime = name === 'pi' ? (await import('../runtime/agents/pi.cjs')).createPiRuntime()
      : (await import('../runtime/agents/plan-codex.cjs')).createAccountCodex({});
    assert.ok(await runtime.available(), name + ' not installed');
    const catalog = await runtime.models();
    assert.ok(catalog.installed && catalog.apiConnections, name + ' missing API capability');
    for (const protocol of name === 'pi' ? ['chat', 'responses'] : ['responses']) {
      const events = [];
      const count = records.length;
      let done;
      const finish = new Promise(resolve => { done = resolve; });
      const timer = setTimeout(() => done({ how: 'timeout' }), 45000);
      const runId = await runtime.run({ ...request(protocol), cwd, prompt: 'Local fixture turn.', effort: 'high', permissionMode: 'ask',
        codexWorkspace: { explicitContextOnly: true, permissionMode: 'ask' } }, ({ event }) => {
        events.push(event);
        if (event.type === 'run_end' || event.type === 'run_error') done(event);
      });
      const end = await finish;
      clearTimeout(timer);
      if (end.how === 'timeout') runtime.abort(runId);
      assert.equal(end.how, 'end', JSON.stringify({ end, received: records.length - count, events: events.map(e => e.type) }).slice(0, 650));
      assert.equal(end.text, 'Loopback answer');
      assert.ok(events.some(e => e.type === 'session' && e.effort === 'high' && e.model?.provider === AGENT_API_PREFIX + 'demo'));
      assert.ok(!JSON.stringify(events).includes('fixture-only'));
      assert.equal(records.length, count + 1);
      const { body, auth } = records.at(-1);
      assert.equal(body.model, model);
      assert.equal(auth, 'Bearer fixture-only');
      assert.equal(body.reasoning?.effort ?? body.reasoning_effort, 'high', name + ' forwarded effort via ' + protocol);
      console.log('PASS real ' + name + ' CLI + local ' + protocol + ' API, no login, correct authorization, model, effort and streamed answer');
    }
  } finally {
    runtime?.shutdown();
    for (const key in process.env) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    await rm(home, { force: true, recursive: true, maxRetries: 10, retryDelay: 150 });
  }
}

try {
  for (const [runtime, protocol] of [['pi', 'chat'], ['pi', 'responses'], ['codex', 'responses']]) {
    const api = binding(protocol);
    assert.deepEqual(await checkModel(api, runtime, signal), { ok: true });
    const row = records.at(-1);
    assert.equal(row.auth, 'Bearer fixture-only');
    assert.equal(row.body.tools.length, 1);
    assert.equal(row.body.stream, true);
    assert.deepEqual(await checkModel({ ...api, model: { id: 'plain' } }, runtime, signal), { ok: false });
    assert.deepEqual(await checkModel({ ...api, model: { id: 'unauthorized' } }, runtime, signal), { ok: false, status: 401 });
    const relay = await openAgentConnection(request(protocol), runtime);
    const url = relay.baseURL + (protocol === 'chat' ? '/chat/completions' : '/responses');
    const post = (model, token = relay.token, address = url, params) => fetch(address, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'x-rejected': 'do not forward' }, body: JSON.stringify({ model, store: true, ...params }),
    });
    try {
      assert.equal(JSON.stringify(relay).includes('fixture-only'), false);
      const before = records.length;
      assert.equal((await post(model, 'invalid')).status, 403);
      assert.equal((await post('different')).status, 400);
      assert.equal((await post(model, relay.token, url + '/other')).status, 403);
      assert.equal(records.length, before);
      const pass = await post(model);
      assert.ok((await pass.text()).includes('Loopback answer'));
      assert.equal(records.at(-1).auth, 'Bearer fixture-only');
      if (protocol === 'responses') assert.equal(records.at(-1).body.store, false);
      await (await post(model, relay.token, url, { reasoning: { effort: 'xhigh' }, reasoning_effort: 'xhigh' })).text();
      assert.equal(records.at(-1).body.reasoning, undefined);
      assert.equal(records.at(-1).body.reasoning_effort, undefined);
      assert.equal(relay.effort, undefined);
      await (await post(model, relay.token, url, { reasoning_effort: 'low' })).text();
      const body = records.at(-1).body;
      assert.equal(relay.effort, 'low');
      assert.equal(protocol === 'chat' ? body.reasoning_effort : body.reasoning.effort, 'low');
    } finally { relay.close(); }
    await assert.rejects(post(model));
  }
  const manual = request('responses');
  manual.model.id = 'gpt-5.4';
  manual.apiConnection.model = { id: manual.model.id };
  manual.apiConnection.baseURL = 'https://api.openai.com/v1/';
  const inferred = await openAgentConnection({ ...manual, effort: 'high' }, 'codex');
  try { assert.equal(inferred.effort, 'high'); } finally { inferred.close(); }
  manual.apiConnection.baseURL = baseURL;
  const custom = await openAgentConnection({ ...manual, effort: 'high' }, 'codex');
  try { assert.equal(custom.effort, undefined); } finally { custom.close(); }
  await assert.rejects(checkModel(binding('chat'), 'codex', signal), /connection:invalid/);
  await assert.rejects(checkModel(binding('responses'), 'claude-code', signal), /connection:invalid/);
  await assert.rejects(openAgentConnection({ model: request('chat').model }, 'pi'), /connection:invalid/);
  await assert.rejects(openAgentConnection({ ...request('chat'), model: { provider: 'native', id: model } }, 'pi'), /connection:invalid/);
  await assert.rejects(openAgentConnection({ ...request('chat'), model: { provider: AGENT_API_PREFIX + 'demo', id: 'other' } }, 'pi'), /connection:invalid/);
  console.log('PASS explicit compatibility checks, authorization, scope, request filtering and cleanup of isolated API relays');
  for (const name of ['codex', 'pi']) if (process.env.THOUGHTDAG_TEST_AGENT_CLI?.split(',').includes(name)) await testCli(name);
} finally {
  server.close();
  server.closeAllConnections();
}
