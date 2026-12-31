// Exercise the real host, transport and prompt conversion with a private
// app-server fixture. Never read or change an installed CLI's credentials.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createAccountCodex } from '../runtime/agents/plan-codex.cjs';

const filename = fileURLToPath(new URL('../runtime/agents/codex.cjs', import.meta.url));
const runtimeRequire = createRequire(filename);
const clients = [];
let scenario, scanned = 0, grants = 0;
function spawn(command, args, { cwd }) {
  const mode = scenario;
  const child = new EventEmitter();
  const calls = [];
  clients.push({ args, cwd, calls, child });
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; child.emit('exit', 0); };
  const send = value => child.stdout.emit('data', Buffer.from(JSON.stringify(value) + '\n'));
  const event = (method, data, id) => send({ method, id, params: { threadId: 'thread', turnId: 'turn', ...data } });
  child.stdin = { write(line) {
    const { method, params, id, result } = JSON.parse(line);
    calls.push({ method, params, id, result });
    const answer = value => queueMicrotask(() => send({ id, result: value }));
    if (method === 'initialize' && mode !== 'stalled') answer({});
    if (method === 'model/list') answer({ data: [{ id: 'shared/v2', isDefault: true, supportedReasoningEfforts: ['low', 'high'] }] });
    if (method === 'config/read') answer({ config: {
      web_search: 'disabled', project_doc_max_bytes: 0, features: { hooks: false, shell_tool: mode === 'shell' },
      mcp_servers: { notes: { enabled: true }, 'company.project': { url: 'https://example.invalid' } },
    } });
    if (method === 'thread/start') answer({
      model: mode === 'changed' ? 'other' : params.model, thread: { id: 'thread', ephemeral: true },
      approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: mode === 'network' },
      instructionSources: mode === 'project' ? [join(cwd, 'AGENTS.md')] : [],
    });
    if (method === 'thread/inject_items') answer({});
    if (method === 'turn/start') {
      answer({ turn: { id: 'turn' } });
      setImmediate(() => {
        event('item/tool/requestUserInput', {}, 'input');
        event('item/commandExecution/requestApproval', {}, 'command');
        event('item/permissions/requestApproval', {}, 'permissions');
        event('item/tool/call', { tool: 'canvas_read' }, 'tool');
        event('item/reasoning/textDelta', { itemId: 'thought', delta: 'private raw block' });
        event('item/reasoning/summaryTextDelta', { itemId: 'thought', summaryIndex: 0, delta: 'Checking the figure' });
        event('item/completed', { item: { id: 'thought', type: 'reasoning', summary: ['Checking the figure'],
          content: ['private raw block'], encryptedContent: 'opaque block' } });
        const item = { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: '' };
        event('item/started', { item });
        event('item/agentMessage/delta', { itemId: item.id, delta: '回答' });
        event('item/completed', { item: { ...item, text: '回答' } });
        event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
      });
    }
    return true;
  } };
  return child;
}

const loaded = { exports: {} };
vm.runInNewContext(readFileSync(filename, 'utf8'), {
  module: loaded, exports: loaded.exports, Buffer, Error, setTimeout, clearTimeout, setInterval, clearInterval,
  process: { env: { CODEX_HOME: join(filename, 'no-home') } },
  require(name) {
    if (name === 'node:child_process') return { spawn };
    if (name === './fs-diff.cjs') return { snapshotDir: async () => { scanned++; } };
    if (name === './codex-launch.cjs') return { createCodexLaunchResolver: () => async () =>
      ({ path: 'fixture', command: 'fixture', args: ['app-server'], env: {} }) };
    return runtimeRequire(name);
  },
}, { filename });

const host = createAccountCodex({ createRuntime: loaded.exports.createCodexRuntime, accounts: {
  async access() { grants++; throw new Error('Unexpected grant request'); },
} });
const request = {
  runtime: 'codex', model: { provider: 'codex-chat', id: 'shared/v2' },
  codexChat: { explicitContextOnly: true, messages: [
    { role: 'system', content: 'Brief answers' }, { role: 'user', content: 'first' },
    { role: 'assistant', content: 'second' }, { role: 'user', content: 'third' },
  ] },
  images: [{ data: 'AQ==', mimeType: 'image/png' }],
  // None of these agent fields may change the chat.
  cwd: process.cwd(), sessionId: 'private', codexHistory: { items: [{ type: 'function_call' }] },
  codexWorkspace: { permissionMode: 'full' }, allowRules: ['codex:always'], canvasTools: true,
  instructions: 'private', prompt: 'private', additionalDirectories: [process.cwd()],
};
async function run(mode) {
  scenario = mode;
  const events = [];
  const done = Promise.withResolvers();
  const timeout = setTimeout(() => done.reject(new Error('Chat timeout in ' + mode)), 3000);
  try {
    const id = await host.run(request, ({ event }) => {
      events.push(event);
      if (event.type === 'run_end') done.resolve();
    });
    if (mode === 'stalled') assert.equal(await host.abort(id), true);
    await done.promise;
    const client = clients.at(-1);
    assert.equal(client.child.killed, true);
    assert.equal(clients[0].child.killed, undefined);
    return { ...client, events, params: method => client.calls.find(c => c.method === method)?.params };
  } finally { clearTimeout(timeout); }
}
try {
  assert.equal((await host.models()).localChat, true);
  await assert.rejects(host.run({ ...request, model: { provider: 'plan_1', id: 'shared/v2' } }), /chat:unavailable/);
  await assert.rejects(host.run({ ...request, codexChat: { messages: [{ role: 'tool', content: 'x' }] } }), /chat:unavailable/);
  assert.equal(clients.length, 1);
  const a = await run('success');
  assert.ok(a.args.includes('features.shell_tool=false') && a.args.includes('web_search="disabled"'));
  assert.notEqual(a.cwd, process.cwd());
  assert.deepEqual(a.calls.filter(c => c.method).map(c => c.method),
    ['initialize', 'initialized', 'config/read', 'thread/start', 'thread/inject_items', 'turn/start']);
  const thread = a.params('thread/start');
  assert.equal(thread.cwd, a.cwd);
  assert.equal(thread.developerInstructions, 'Brief answers');
  assert.equal(thread.ephemeral, true);
  assert.equal(thread.sandbox, 'read-only');
  assert.equal(thread.approvalPolicy, 'never');
  assert.deepEqual(thread.environments, []);
  assert.equal(thread.dynamicTools, undefined);
  assert.deepEqual(thread.config.mcp_servers, { notes: { enabled: false }, 'company.project': { enabled: false } });
  assert.deepEqual(a.params('thread/inject_items').items.map(m => [m.role, m.content[0].type, m.content[0].text]),
    [['user', 'input_text', 'first'], ['assistant', 'output_text', 'second']]);
  assert.equal(a.params('turn/start').model, 'shared/v2');
  assert.equal(a.params('turn/start').input[0].text, 'third');
  assert.equal(a.params('turn/start').input[1].url, 'data:image/png;base64,AQ==');
  const reply = id => a.calls.find(c => c.id === id).result;
  assert.deepEqual(reply('input'), { answers: {} });
  assert.deepEqual(reply('permissions').permissions, {});
  assert.equal(reply('command').decision, 'decline');
  assert.equal(reply('tool').success, false);
  assert.ok(a.events.some(e => e.assistantMessageEvent?.delta === '回答'));
  assert.deepEqual(a.events.filter(e => e.assistantMessageEvent?.type === 'thinking_replace').map(e => e.assistantMessageEvent.text), ['Checking the figure']);
  assert.doesNotMatch(JSON.stringify(a.events), /private raw block|opaque block/);
  assert.ok(a.events.every(e => ['message_update', 'run_end'].includes(e.type)));
  assert.equal(a.events.at(-1).text, '回答');
  assert.equal(a.events.at(-1).how, 'end');
  request.codexChat.effort = 'high';
  const explicit = await run('ok');
  assert.equal(explicit.params('turn/start').effort, 'high');
  assert.equal(explicit.events.at(-1).effort, 'high');
  delete request.codexChat.effort;
  for (const mode of ['shell', 'network', 'project', 'changed']) {
    const b = await run(mode);
    assert.notEqual(b.cwd, a.cwd);
    assert.equal(b.params('turn/start'), undefined);
    assert.equal(b.events[0].message, mode === 'changed' ? 'chat:unavailable' : 'chat:restricted');
    assert.equal(b.events.at(-1).how, 'error');
  }
  const cancelled = await run('stalled');
  assert.equal(cancelled.events.at(-1).how, 'aborted');
  assert.equal(cancelled.params('turn/start'), undefined);
  assert.equal(scanned, 0);
  assert.equal(grants, 0);
  console.log('Local chat isolation, history, streaming, denied tools and cancellation passed.');
} finally { host.shutdown(); }
