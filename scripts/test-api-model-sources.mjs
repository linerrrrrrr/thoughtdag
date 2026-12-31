import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { onRequest } from '../functions/api/[[path]].js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPackagedHarness } from './fixtures/packaged-harness.mjs';
import { generatedImageEvents, pixel } from './fixtures/chat-media.mjs';
import { apiConnectionModelId, parseApiConnectionModelId } from '../runtime/api-model-sources.mjs';

const sharedId = 'vendor/shared:beta';
const visionId = 'vendor/vision';
const alphaId = apiConnectionModelId('alpha', sharedId);
const betaId = apiConnectionModelId('beta', sharedId);
const visionBetaId = apiConnectionModelId('beta', visionId);
assert.deepEqual(parseApiConnectionModelId(betaId), { sourceId: 'beta', modelId: sharedId });

const providersFor = base => [
  { id: 'alpha', name: 'Shared provider', connectionName: 'Alpha account', baseURL: `${base}/alpha/v1`, apiKey: 'alpha-key', models: [{ id: sharedId, vision: true }] },
  { id: 'beta', name: 'Shared provider', baseURL: `${base}/beta/v1`, apiKey: 'beta-key', models: [{ id: sharedId, vision: false }, { id: visionId, vision: true }] },
];
const messages = [{ role: 'user', content: 'hello' }];
const images = [{ data: 'aGVsbG8=', mimeType: 'image/png' }];
const completions = ({ model }) => ({
  id: 'fixture', object: 'chat.completion', created: 0, model,
  choices: [{ index: 0, message: { role: 'assistant', content: 'fixture answer' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

function streamResponse(body) {
  const finish = body.messages.at(-1).content;
  const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({
    id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
    choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n';
  if (['pictured', 'image-only', 'same-frame', 'ordered-parts'].includes(finish)) {
    const picture = { type: 'image_url', image_url: { url: pixel } };
    const end = frame({}, 'stop') + 'data: [DONE]\n\n';
    if (finish === 'same-frame') return frame({ content: 'first', images: [picture] }, null) + frame({ content: 'last' }, null) + end;
    if (finish === 'ordered-parts') return frame({ content: [
      { type: 'text', text: 'first' }, picture, { type: 'text', text: 'last' },
    ] }, null) + end;
    const output = frame({ images: [picture, { image_url: { url: 'https://private.invalid/secret' } }] }, null);
    return (finish === 'image-only' ? output :
      frame({ content: 'before' }, null) + frame({ content: ' the picture' }, null)
      + frame({ reasoningImage: picture }, null) + output + frame({ content: 'after' }, null))
      + end;
  }
  return frame({ role: 'assistant', content: 'test answer' }, null)
    + (finish === 'cut' ? '' : frame({}, finish) + 'data: [DONE]\n\n');
}

function responseBody(body, stream) {
  const msg = { type: 'message', role: 'assistant', id: 'msg_1', status: 'in_progress', content: [] };
  const part = { type: 'output_text', text: 'test answer', annotations: [] };
  const item = { ...msg, status: 'completed', content: [part] };
  const base = { id: 'resp_123', model: body.model, object: 'response', created_at: 12 };
  const response = { ...base, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } };
  if (!stream) return JSON.stringify(response);
  const indexes = { output_index: 0, item_id: msg.id, content_index: 0 };
  if (JSON.stringify(body.input.at(-1)).includes('image-only')) {
    const events = generatedImageEvents();
    return [
      { type: 'response.created', response: { ...base, status: 'in_progress', output: [] } },
      ...events,
      { type: 'response.completed', response: { ...response, output: [events.at(-1).item] } },
    ].map((entry, i) => 'data: ' + JSON.stringify({ ...entry, sequence_number: i }) + '\n\n').join('');
  }
  return [
    { type: 'response.created', response: { ...base, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: msg },
    { type: 'response.content_part.added', ...indexes, part: { ...part, text: '' } },
    { type: 'response.output_text.delta', ...indexes, delta: part.text },
    { type: 'response.output_text.done', ...indexes, text: part.text },
    { type: 'response.content_part.done', ...indexes, part },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ].map((entry, i) => 'data: ' + JSON.stringify({ ...entry, sequence_number: i }) + '\n\n').join('');
}

async function checkImages(post, providers, model = alphaId) {
  const cases = [['chat', 'pictured'], ['chat', 'image-only']];
  if (providers.length) cases.push(['responses', 'image-only'], ['chat', 'same-frame'], ['chat', 'ordered-parts']);
  for (const [protocol, content] of cases) {
    const response = await post('stream', { model, providers: providers.map(p => ({ ...p, protocol })),
      explicitContextOnly: true, messages: [{ role: 'user', content }] });
    const raw = await response.text();
    assert.match(raw, /data: \[DONE\]/);
    assert.doesNotMatch(raw, /private\.invalid|"error"/);
    const frames = raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    assert.equal(frames.find(f => f.finishReason)?.finishReason, 'stop', raw);
    assert.deepEqual(frames.filter(f => f.image).map(f => f.image), [pixel], raw);
    assert.deepEqual(frames.filter(f => f.reasoningImage).map(f => f.reasoningImage), content === 'pictured' ? [pixel] : []);
    const expected = content === 'pictured' ? 'before the picture*after' : content === 'image-only' ? '*' : 'first*last';
    assert.equal(frames.map(f => f.text ?? (f.image && '*') ?? '').join(''), expected, protocol + ' ' + content + ': ' + raw);
  }
}

async function checkEffort(post, providers, seen) {
  for (const protocol of ['chat','responses']) {
    const source = { ...providers[0], protocol, models: [{ id: sharedId, vision: true, efforts: ['low','high'], defaultEffort: 'low' }] };
    const payload = { model: alphaId, providers: [source], messages: [{ role: 'user', content: 'stop' }],
      webSearch: false, scholarSearch: false, explicitContextOnly: true };
    const catalog = await (await post('runtime-providers', { providers: [source] })).json();
    assert.deepEqual(catalog.models.find(m => m.id === alphaId)?.efforts, ['low','high']);
    for (const level of ['high','invalid']) {
      const response = await post('stream', { ...payload, effort: level });
      const raw = await response.text();
      const frames = raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
      const call = seen.at(-1);
      const sent = level === 'high' ? level : undefined;
      assert.equal(call.path.endsWith(protocol === 'chat' ? '/chat/completions' : '/responses'), true, call.path);
      assert.equal(call.body.model, sharedId);
      if (protocol === 'responses') assert.equal(call.body.store, false);
      assert.equal(protocol === 'chat' ? call.body.reasoning_effort : call.body.reasoning?.effort, sent, JSON.stringify(call.body));
      assert.equal(frames.map(item => item.text ?? '').join(''), 'test answer', raw);
      const finish = frames.find(f => f.finishReason);
      assert.equal(finish?.finishReason, 'stop', raw);
      assert.equal(finish.effort, sent);
    }
    if (protocol === 'responses') {
      const response = await post('claude', { ...payload, images });
      const result = await response.json();
      assert.equal(result.text, 'test answer', JSON.stringify(result));
      assert.ok(JSON.stringify(seen.at(-1).body.input).includes('input_image'));
    }
  }
}

async function checkStream(post, providers, model = alphaId, reasons = ['stop', 'length', 'cut']) {
  for (const reason of reasons) {
    const response = await post('stream', { providers, model, webSearch: false, scholarSearch: false,
      messages: [{ role: 'user', content: reason }] });
    const data = await response.text();
    assert.equal(response.status, 200, data);
    assert.ok(data.includes('data: [DONE]'), data);
    const frames = data.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    assert.equal(frames.map(item => item.text ?? '').join(''), 'test answer', data);
    const finish = frames.find(item => item.finishReason)?.finishReason;
    assert.ok(finish, data);
    if (reason === 'cut') assert.notEqual(finish, 'stop', data);
    else assert.equal(finish, reason, data);
  }
}

async function checkExplicitContext(post, providers, seen) {
  const messages = [
    { role: 'user', content: 'Upstream question' },
    { role: 'assistant', content: 'Upstream answer' },
    { role: 'user', content: 'stop' },
  ];
  const before = seen.length;
  const response = await post('stream', {
    providers, model: alphaId, messages, explicitContextOnly: true,
    webSearch: true, scholarSearch: true, mcpTools: true,
  });
  assert.match(await response.text(), /\[DONE\]/);
  assert.equal(seen.length, before + 1);
  const { body } = seen.at(-1);
  assert.deepEqual(body.messages, messages, 'No default or empty system prompt reaches the provider');
  assert.ok(!body.tools && !body.tool_choice && !body.model.endsWith(':online'));
}

async function checkConnectionRoutes(post, providers, seen, hasEnv = false) {
  const catalog = await post('runtime-providers', { providers });
  assert.equal(catalog.status, 200);
  const { models } = await catalog.json();
  const matching = models.filter(model => model.modelId === sharedId && model.sourceId !== 'env:Ollama');
  assert.deepEqual(matching.map(model => model.id), [alphaId, betaId]);
  assert.deepEqual(matching.map(model => model.sourceLabel), ['Shared provider (1)', 'Shared provider (2)']);
  assert.equal(matching[0].connectionName, 'Alpha account');
  assert.ok(!JSON.stringify(matching).includes('alpha-key'));

  async function check(model, source, upstream, options = {}) {
    const result = await post('claude', { providers, messages, model, ...options });
    assert.equal(result.status, 200);
    assert.equal((await result.json()).model, upstream === visionId ? visionBetaId : model === sharedId ? hasEnv ? sharedId : alphaId : model);
    const call = seen.at(-1);
    assert.equal(call.source, source);
    assert.equal(call.model, upstream);
    if (source !== 'env') assert.equal(call.authorization, `Bearer ${source}-key`);
  }
  await check(alphaId, 'alpha', sharedId);
  await check(betaId, 'beta', sharedId);
  await check(betaId, 'beta', visionId, { images });
  await check(betaId, 'beta', sharedId, { images, providers: [providers[0], { ...providers[1], models: providers[1].models.slice(0, 1) }] });
  await check(sharedId, hasEnv ? 'env' : 'alpha', sharedId);

  const count = seen.length;
  const missing = await post('claude', { providers: providers.slice(0, 1), messages, model: betaId });
  assert.equal(missing.status, 503);
  assert.equal(seen.length, count);
  await checkStream(post, providers);
  await checkImages(post, providers);
  await checkExplicitContext(post, providers, seen);
  await checkEffort(post, providers, seen);
}

const loopback = await (async () => {
  const lib = await mkdtemp(join(tmpdir(), 'thoughtdag-harness-'));
  const seen = [];
  const upstream = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    seen.push({ body, path: req.url, source: req.url.split('/')[1], model: body.model, authorization: req.headers.authorization });
    if (req.url.endsWith('/responses')) {
      res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
      return res.end(responseBody(body, body.stream));
    }
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(streamResponse(body));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(completions(body)));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const base = `http://127.0.0.1:${upstream.address().port}`;
  const port = String(portProbe.address().port);
  await new Promise(resolve => portProbe.close(resolve));
  const env = { ...process.env, PORT: port, HOST: '127.0.0.1', THOUGHTDAG_DISK_STORAGE: '0', SERVE_DIST: '', OLLAMA_MODELS: sharedId, OLLAMA_BASE_URL: `${base}/env` };
  for (const name of ['ZHIPU_API_KEY', 'DASHSCOPE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'OPENROUTER_API_KEY']) env[name] = '';
  const server = spawn(process.execPath, ['server.mjs'], { env, windowsHide: true, cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { output += data; });
  try {
    for (let i = 0; i < 100 && !output.includes('running on') && server.exitCode === null; i++) await delay(50);
    assert.match(output, /running on/);
    const post = (route, body) => fetch(`http://127.0.0.1:${port}/api/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const initial = await fetch(`http://127.0.0.1:${port}/api/models`).then(r => r.json());
    assert.ok(!initial.models.some(model => model.sourceId?.startsWith('env:')), 'Environment keys do not create connections');
    await checkConnectionRoutes(post, providersFor(base), seen);
    let handler;
    const noop = () => {};
    const { apply: mountHarness } = await loadPackagedHarness(lib);
    const hooks = new Map();
    const session = { id: 'synthetic' };
    const agent = { session, inject: noop, whenIdle: async () => {} };
    async function prompt({ requestId }) {
      const log = (type, data) => hooks.get('session/event')(session, { type, data: { turn: 4, ...data } });
      const image = { type: 'image', mediaType: 'image/png', data: pixel.split(',')[1] };
      log('turn/start');
      log('user/message', { id: 'question', source: { kind: 'user', rpcId: requestId } });
      log('assistant/chunk', { chunk: { type: 'text-delta', text: 'before' } });
      log('assistant/chunk', { chunk: { type: 'block-end', block: image } });
      log('assistant/message', { message: { content: [{ type: 'text', text: 'before' }, image] } });
      log('assistant/message', { message: { content: [{ type: 'text', text: 'next' }, image, { type: 'text', text: 'after' }] } });
      for (const [callId, turn, isError] of [['view', 4, false], ['failed', 4, true], ['other-turn', 7, false]]) {
        log('tool/call', { callId, name: 'view_image', arguments: '{}' });
        log('tool/result', { turn, message: { source: { callId }, content: [
          { type: 'tool-result', isError, content: [{ type: 'text', text: 'PRIVATE_TOOL_TEXT' }, image] },
        ] } });
      }
      log('turn/end');
    }
    await mountHarness({
      effect: fn => fn(), inject: noop, on(key, fn) { hooks.set(key, fn); return () => hooks.delete(key); },
      logger: { info: noop, warn: noop, error: noop }, agents: new Map([[session.id, agent]]),
      sessionController: { create: async () => ({ sessionId: session.id }), prompt,
        modelCatalog: async () => ({ groups: [{ id: 'host', models: [{ id: 'local' }] }] }) },
      webServer: { register: ({ path, handler: api }) => { if (path.endsWith('/api')) handler = api; return noop; } },
      llm: { listModels: async () => [], async *stream({ messages }) {
        const kind = messages.at(-1).content[0].text;
        if (kind === 'pictured' || kind === 'image-only') {
          if (kind === 'pictured') {
            yield { type: 'text-delta', index: 0, text: 'before the picture' };
            yield { type: 'block-end', index: 1, block: { type: 'reasoning-image', mediaType: 'image/png', data: pixel.split(',')[1] } };
          }
          yield { type: 'block-end', index: 2, block: { type: 'image', mediaType: 'image/png', data: pixel.split(',')[1] } };
          if (kind === 'pictured') yield { type: 'text-delta', index: 3, text: 'after' };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        yield { type: 'text-delta', index: 0, text: 'test answer' };
        if (kind !== 'cut') yield { type: 'finish', reason: { kind } };
      } },
    }, { whyTools: false, whyPrompt: false });
    const host = createServer(handler).listen(0, '127.0.0.1');
    await once(host, 'listening');
    try {
      const send = (route, body) => fetch(`http://127.0.0.1:${host.address().port}/thoughtdag/api/${route}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      await checkStream(send, providersFor(base));
      await checkImages(send, providersFor(base));
      await checkImages(send, [], 'host/local');
      const raw = await (await send('stream', { model: 'harness/agent', messages })).text();
      const frames = raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
      assert.doesNotMatch(raw, /PRIVATE_TOOL_TEXT|"error"/);
      assert.equal(frames.map(f => f.text ?? (f.image && '*') ?? '').join(''), 'before*next*after', raw);
      assert.deepEqual(frames.filter(f => f.toolImages).map(f => f.toolImages),
        [{ id: 'view', name: 'view_image', images: [pixel] }]);
      await checkExplicitContext(send, providersFor(base), seen);
      await checkEffort(send, providersFor(base), seen);
      await checkStream(send, [], 'host/local', ['stop', 'max-tokens', 'aborted', 'cut']);
    } finally { host.close(); }
    return true;
  } finally {
    server.kill();
    upstream.close();
    await rm(lib, { recursive: true, force: true });
  }
})();

assert.equal(loopback, true);
const workerFetch = globalThis.fetch;
const workerSeen = [];
try {
  globalThis.fetch = async (url, options) => {
    const req = new Request(url, options);
    const body = await req.json();
    workerSeen.push({ body, path: req.url, source: new URL(req.url).pathname.split('/')[1], model: body.model, authorization: req.headers.get('authorization') });
    if (req.url.endsWith('/responses')) return new Response(responseBody(body, body.stream), {
      headers: { 'content-type': body.stream ? 'text/event-stream' : 'application/json' } });
    if (body.stream) return new Response(streamResponse(body), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json(completions(body));
  };
  const post = (route, body) => onRequest({
    request: new Request(`https://fixture.invalid/api/${route}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    params: { path: [route] },
  });
  await checkConnectionRoutes(post, providersFor('https://upstream.invalid'), workerSeen);
} finally {
  globalThis.fetch = workerFetch;
}
console.log('PASS API connection catalog, protocols, effort, routing, complete and interrupted streams in Node, Workers and embedded hosts');
