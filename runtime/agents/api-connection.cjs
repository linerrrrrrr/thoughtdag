'use strict';

const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { AGENT_API_PREFIX, agentApiSource, supportsAgentProtocol, apiReasoning } = require('../api-model-sources.mjs');

function endpoint(binding, runtime) {
  if (!binding || !supportsAgentProtocol(runtime, binding.protocol) || typeof binding.apiKey !== 'string'
      || typeof binding.model?.id !== 'string' || !binding.model.id.trim()
      || /[\r\n]/.test(binding.apiKey)) throw new Error('connection:invalid');
  let url;
  try { url = new URL(binding.baseURL); } catch { throw new Error('connection:invalid'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('connection:invalid');
  }
  const route = binding.protocol === 'responses' ? '/responses' : '/chat/completions';
  return { url: url.href.replace(/\/+$/, '') + route, route, headers: {
    'Content-Type': 'application/json', Accept: 'text/event-stream',
    ...(binding.apiKey && { Authorization: 'Bearer ' + binding.apiKey }),
  } };
}

// Test a real streamed function call without running tools or transmitting a conversation.
// An HTTP 200 alone does not establish that an executor can use this model.
async function checkModel(binding, runtime, signal) {
  const { EventSourceParserStream } = require('eventsource-parser/stream');
  const { url, headers } = endpoint(binding, runtime);
  const tool = { name: 'check_connection', description: 'Confirm compatibility', parameters: {
    type: 'object', properties: {}, required: [], additionalProperties: false,
  } };
  const content = 'Call check_connection once with no arguments.';
  const responses = binding.protocol === 'responses';
  const input = responses
    ? { input: [{ role: 'user', content }], tools: [{ type: 'function', ...tool }], store: false }
    : { messages: [{ role: 'user', content }], tools: [{ type: 'function', function: tool }] };
  const response = await fetch(url, {
    method: 'POST', headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    body: JSON.stringify({ model: binding.model.id, ...input, stream: true }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { ok: false, status: response.status };
  }
  const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream());
  let matched = false;
  for await (const { data } of events) {
    if (data === '[DONE]') break;
    const frame = JSON.parse(data);
    if (frame.error || frame.type === 'response.failed' || frame.type === 'error') return { ok: false };
    if (responses) {
      const call = item => item?.type === 'function_call' && item.name === tool.name;
      if (call(frame.item) || frame.response?.output?.some(call)) matched = true;
      if (frame.type === 'response.completed') return { ok: matched };
    } else {
      const choice = frame.choices?.[0];
      if (choice?.delta?.tool_calls?.some(c => c.function?.name === tool.name)) matched = true;
      if (choice?.finish_reason) return { ok: matched && ['stop', 'tool_calls'].includes(choice.finish_reason) };
    }
  }
  return { ok: false };
}

// The CLI receives a short-lived loopback URL and random token, never the user's
// key. Only the bound model and inference path are accepted for this run.
async function openAgentConnection(req, runtime) {
  const binding = req.apiConnection;
  const id = req.model?.provider;
  if (!binding && !id?.startsWith?.(AGENT_API_PREFIX)) return null;
  if (!binding || !agentApiSource(id) || binding.id !== agentApiSource(id) || binding.model?.id !== req.model?.id) {
    throw new Error('connection:invalid');
  }
  const { url, route, headers } = endpoint(binding, runtime);
  const token = randomBytes(32).toString('hex');
  const model = { id: binding.model.id, vision: !!binding.model.vision, ...apiReasoning(binding.model, binding.baseURL) };
  if (Number.isSafeInteger(binding.model.contextLength) && binding.model.contextLength > 0) model.contextLength = binding.model.contextLength;
  // A local CLI may inject its own default even when the chosen API model
  // does not accept it. Keep the whole turn on one advertised wire level.
  const accepts = value => model.efforts?.includes(value);
  let effort = accepts(req.effort) ? req.effort : model.defaultEffort;
  const nested = route === '/responses' || new URL(url).hostname === 'openrouter.ai';
  function applyEffort(payload) {
    const level = payload.reasoning?.effort ?? payload.reasoning_effort;
    if (!effort && accepts(level)) effort = level;
    if (nested && effort) payload.reasoning = { ...payload.reasoning, effort };
    else delete payload.reasoning;
    if (!nested && effort) payload.reasoning_effort = effort;
    else delete payload.reasoning_effort;
  }
  const closing = new AbortController();
  const server = createServer(async (request, response) => {
    const fail = code => {
      if (response.headersSent) return response.destroy();
      response.writeHead(code, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'Model connection failed (HTTP ' + code + ').' } }));
    };
    if (request.method !== 'POST' || request.url !== '/v1' + route
        || request.headers.authorization !== 'Bearer ' + token) return fail(403);
    const abort = new AbortController();
    response.once('close', () => { if (!response.writableFinished) abort.abort(); });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 100 * 1024 * 1024) return fail(413);
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (payload.model !== model.id) return fail(400);
      applyEffort(payload);
      if (route === '/responses') payload.store = false;
      const upstream = await fetch(url, { method: 'POST', headers, signal: AbortSignal.any([abort.signal, closing.signal]),
        redirect: 'error', body: JSON.stringify(payload) });
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        return fail(upstream.ok ? 502 : upstream.status);
      }
      response.writeHead(200, { 'Content-Type': upstream.headers.get('content-type') || 'text/event-stream', 'Cache-Control': 'no-store' });
      await pipeline(Readable.fromWeb(upstream.body), response);
    } catch { if (!response.destroyed) fail(502); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  return {
    id, token, baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', protocol: binding.protocol, model,
    get effort() { return effort; },
    close() {
      if (closing.signal.aborted) return;
      closing.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}

module.exports = { checkModel, openAgentConnection };
