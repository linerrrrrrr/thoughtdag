import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { apiConnectionModelId, planModel, planModelId, planTool } from '../runtime/api-model-sources.mjs';
import { createCopilotAccounts } from '../runtime/copilot-accounts.mjs';
import { createCopilotRuntime } from '../runtime/agents/copilot.cjs';
import { mountPlanChat } from '../runtime/plan-chat.mjs';
import { pixel } from './fixtures/chat-media.mjs';

const directory = await mkdtemp(path.join(tmpdir(), 'td-github-'));
const profiles = new Map();
const calls = [], sessions = [], requests = [];
let login = 'alice', plain = false, wrong = false, wait = false, cancel, revoked = 0, plainDenied = false;
function createClient(home) {
  let started = false, authStep = 0;
  const account = {
    async list() { return profiles.has(home) ? [profiles.get(home)] : []; },
    async logout({ accountId }) {
      assert.equal(profiles.get(home)?.accountId, accountId);
      profiles.delete(home);
      revoked++;
    },
    authenticate: {
      async begin(params) { assert.deepEqual(params, { kind: 'gitHub', method: 'device-code' }); return { flowId: 'sdk-flow' }; },
      async advance({ flowId, allowPlaintext }) {
        assert.equal(flowId, 'sdk-flow');
        if (authStep++ === 0) return { kind: 'device-code', verificationUri: 'https://github.com/login/device', userCode: 'TEST-ONLY', expiresIn: 900 };
        if (wait === 'late') await new Promise(resolve => { cancel = resolve; });
        else if (wait) return new Promise(resolve => { cancel = () => resolve({ kind: 'failed', reason: 'cancelled' }); });
        if (plain && allowPlaintext === undefined) return { kind: 'plaintext-consent-required' };
        if (plain) { plainDenied = allowPlaintext === false; return { kind: 'failed' }; }
        const account = { login, accountId: 'github:' + login, kind: 'gitHub', health: 'available', supportsInference: true };
        profiles.set(home, account);
        return { kind: 'completed', account };
      },
      async cancel() { cancel?.(); },
    },
  };
  return {
    async start() { started = true; }, async stop() { started = false; },
    rpc: { account },
    async listModels() {
      assert.ok(started);
      return [{ id: 'same', name: 'Shared', capabilities: { supports: { vision: true } },
        supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low' }, { id: 'policy-hidden', policy: { state: 'disabled' } }];
    },
    async deleteSession() {},
    async createSession(options) {
      let onEvent, selected, stop;
      sessions.push(options);
      return {
        sessionId: 'sdk-session',
        rpc: { account: {
          async getActive() { return wrong ? { accountId: 'other' } : selected; },
          async setActive({ accountId }) { assert.equal(accountId, profiles.get(home).accountId); selected = { accountId }; },
        } },
        on(fn) { onEvent = fn; },
        async sendAndWait(message) {
          calls.push({ options, message, selected });
          if (message.prompt === 'pending') return new Promise(resolve => { stop = resolve; });
          if (message.prompt === 'canvas') {
            assert.match(options.systemMessage.content,/canvas_help/);
            const [help,call] = options.tools.definitions;
            assert.equal(help.name,'canvas_help');
            assert.equal(call.name,'canvas_call');
            assert.match((await help.handler({ action:'canvas_create_draft' })).textResultForLlm,/effort/);
            const answer = await call.handler({ action:'canvas_geometry',args:{} },{toolCallId:'geometry'});
            assert.equal(answer.resultType,'success');
            assert.equal(JSON.parse(answer.textResultForLlm).ownerNumber,6);
          }
          if (message.prompt === 'approve') {
            const decision = await options.permissions.onRequest({ kind: 'shell', fullCommandText: 'example' });
            assert.equal(decision.kind, 'approve-once');
            onEvent({ type: 'tool.execution_start', data: { toolCallId: '1', toolName: 'shell' } });
            onEvent({ type: 'tool.execution_complete', data: { toolCallId: '1', success: true } });
            const picture = { type: 'image', mimeType: 'image/png', data: pixel.split(',')[1] };
            for (const [id, success, contents] of [['2', true, [picture]], ['3', false, [picture]], ['4', true, undefined]]) {
              onEvent({ type: 'tool.execution_start', data: { toolCallId: id, toolName: 'view' } });
              onEvent({ type: 'tool.execution_complete', data: { toolCallId: id, success,
                result: { content: 'PRIVATE_RESULT', contents, binaryResultsForLlm: [picture] } } });
            }
          }
          onEvent({ type: 'assistant.message_delta', data: { deltaContent: 'Response for ' + selected.accountId } });
          onEvent({ type: 'assistant.usage', data: { inputTokens: 8, outputTokens: 1 } });
        },
        async disconnect() {}, async abort() { stop?.(); },
      };
    },
  };
}
const copilot = createCopilotAccounts({ directory, createClient, available: true });
const runtime = createCopilotRuntime({ accounts: copilot });
const app = express();
app.use(express.json());
const host = '127.0.0.1';
const auth = mountPlanChat(app, {
  copilot, host, accounts: { list: async () => [], close() {}, access() { throw new Error('Unexpected ChatGPT access'); } },
  onSignOut: id => runtime.signOut(id),
});
app.get('/models', async (req, res) => res.json(await auth.catalog(req, { models: [], capabilities: {} })));
const server = app.listen(0, host);
await once(server, 'listening');
const origin = 'http://' + host + ':' + server.address().port;
const post = (path, body) => fetch(origin + '/api/' + path, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const command = async (action, body) => (await post('plan-chat/' + action, body)).json();
const catalog = async () => (await fetch(origin + '/models', { headers: { origin } })).json();
async function connect(id) {
  const start = await command('start', { id, service: 'copilot' });
  assert.equal(start.userCode, 'TEST-ONLY');
  assert.equal(start.url, 'https://github.com/login/device');
  assert.ok(!JSON.stringify(start).includes('sdk-flow'));
  for (let i = 0; i < 40; i++) {
    const result = await command('poll', { ticket: start.ticket });
    if (result.status !== 'waiting') return result;
    await delay(10);
  }
  assert.fail('device login did not finish');
}
const run = async (provider, prompt) => {
  let end;
  const done = new Promise(resolve => { end = resolve; });
  const runId = await runtime.run({ cwd: path.join(directory, 'work'), model: { provider, id: 'same' },
    permissionMode: 'ask', prompt, canvasTools:prompt === 'canvas', additionalDirectories: [directory], effort: 'high' }, payload => {
    const { event } = payload;
    requests.push(event);
    if (event.type === 'canvas_tool_call') runtime.answer(payload.runId,event.id,{success:true,text:'{"ownerNumber":6}'});
    if (event.type === 'question') runtime.answer(payload.runId, event.id, { confirmed: true });
    if (event.type === 'run_end' || event.type === 'run_error') end(event);
  });
  return { runId, done };
};
try {
  assert.equal((await catalog()).planChat.copilot, true);
  assert.equal((await (await fetch(origin + '/models')).json()).planChat, undefined);
  const anonymous = await fetch(origin + '/api/plan-chat/start', { method: 'POST',
    headers: { origin: 'https://untrusted.invalid', 'content-type': 'application/json' }, body: '{"service":"copilot"}' });
  assert.equal(anonymous.status, 403);
  wait = true;
  const pending = await command('start', { service: 'copilot' });
  assert.equal((await command('cancel', pending)).error, 'cancelled');
  wait = false;
  plain = true;
  assert.equal((await connect()).error, 'permission');
  assert.ok(plainDenied);
  plain = false;
  const a = (await connect()).id;
  login = 'bob';
  const b = (await connect()).id;
  assert.ok(a && b && a !== b);
  const api = apiConnectionModelId(a, 'same');
  const agent = planModelId(api, 'copilot');
  assert.equal(planModelId(api, 'codex'), undefined);
  assert.equal(planTool(api), 'copilot');
  assert.equal(planModelId(agent, 'api'), api);
  assert.equal(planModel('codex/' + a + '/same'), null);
  const listing = await catalog();
  assert.deepEqual(listing.models.map(model => model.sourceId), [a, b]);
  assert.ok(listing.models.every(m => m.vision && m.efforts.join(',') === 'low,high'));
  assert.equal(listing.planChat.accounts[0].handle, '@alice');
  assert.ok(!JSON.stringify(listing).includes('github:alice'));
  assert.ok(!(await readFile(path.join(directory, 'profiles.json'), 'utf8')).includes('TEST-ONLY'));
  const input = { model: api, messages: [{ role: 'user', content: 'hello' }], effort: 'high', images: [{ mimeType: 'image/png', data: 'aQ==' }] };
  const stream = await (await post('stream', input)).text();
  assert.match(stream, /Response for github:alice/);
  assert.match(stream, /"effort":"high"/);
  assert.match(stream, /\[DONE\]/);
  assert.equal(calls[0].message.attachments[0].type, 'blob');
  assert.deepEqual(calls[0].options.tools.availableTools, []);
  assert.equal(calls[0].options.enableConfigDiscovery, false);
  assert.equal((await calls[0].options.permissions.onRequest({})).kind, 'denied-interactively-by-user');
  const complete = await (await post('claude', { ...input, model: apiConnectionModelId(b, 'same') })).json();
  assert.equal(complete.text, 'Response for github:bob');
  wrong = true;
  assert.equal((await (await post('stream', input)).json()).planError, 'identity');
  assert.equal(calls.length, 2);
  wrong = false;
  const active = await run(a, 'approve');
  assert.equal((await active.done).text, 'Response for github:alice');
  assert.ok(requests.some(r => r.type === 'question' && r.message === 'example'));
  assert.ok(requests.some(r => r.type === 'tool_execution_end'));
  const completed = requests.filter(event => event.type === 'tool_execution_end');
  assert.deepEqual(completed.map(event => event.images), [undefined, [{ dataUrl: pixel }], undefined, [{ dataUrl: pixel }]]);
  assert.doesNotMatch(JSON.stringify(completed), /PRIVATE_RESULT/);
  assert.equal(sessions.at(-1).permissions.mode, 'manual');
  assert.deepEqual(sessions.at(-1).filesystem.additionalDirectories, [directory]);
  assert.equal(sessions.at(-1).tools,undefined);
  const canvas = await run(a,'canvas');
  assert.equal((await canvas.done).text,'Response for github:alice');
  assert.equal(requests.find(e => e.type === 'canvas_tool_call')?.tool,'canvas_geometry');
  const closed = await sessions.at(-1).tools.definitions[1].handler({action:'canvas_geometry',args:{}});
  assert.equal(closed.resultType,'failure');
  const stopped = await run(b, 'pending');
  for (let i = 0; i < 30 && calls.at(-1).message.prompt !== 'pending'; i++) await delay(10);
  assert.equal(calls.at(-1).message.prompt, 'pending');
  assert.equal((await command('sign-out', { id: b })).revoked, true);
  assert.equal((await stopped.done).how, 'aborted');
  assert.equal(revoked, 1);
  assert.deepEqual((await catalog()).models.map(m => m.sourceId), [a]);
  assert.equal((await (await run(b, 'approve')).done).message, 'plan:reauthorize');
  login = 'other';
  assert.equal((await connect(b)).error, 'identity');
  login = 'bob';
  assert.equal((await connect(b)).id, b);
  const existing = profiles.size;
  const before = revoked;
  wait = 'late';
  const late = await command('start', { service: 'copilot' });
  assert.equal((await command('cancel', late)).error, 'cancelled');
  for (let i = 0; i < 25 && revoked === before; i++) await delay(10);
  assert.equal(revoked, before + 1, 'A late SDK success must not leave an orphaned session.');
  assert.equal(profiles.size, existing);
  assert.deepEqual((await catalog()).models.map(model => model.sourceId), [a, b]);
  console.log('PASS Copilot device authorization, cancellation, no plaintext, isolated accounts, Chat tools disabled, Agent approval, logout during a run and reauthorization');
} finally {
  auth.close(); runtime.shutdown();
  server.closeAllConnections();
  server.close();
  await rm(directory, { recursive: true, force: true });
}
