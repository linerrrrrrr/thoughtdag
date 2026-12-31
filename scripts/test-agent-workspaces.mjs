// Offline peers: inspect the arguments the real adapters send without
// launching any agent binary or using an account.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import registerFiles from '../runtime/agents/pi-files.mjs';
import fileProtocol from '../runtime/agents/canvas-files.cjs';

const require = createRequire(import.meta.url);
const scratch = await mkdtemp(path.join(os.tmpdir(), 'agent-workspace-'));
const canvas = path.join(scratch, 'Canvas');
const cwd = path.join(canvas, '.thoughtdag', 'work');
const extra = path.join(scratch, 'Shared 资料');
const request = { cwd, prompt: 'question', managedFileDirs: [canvas], additionalDirectories: [extra], permissionMode: 'ask' };
const launches = [];
const workspaceInstructions = 'Write deliverables in "../../AI/#1/Deliverables/".';
const nextInstructions = workspaceInstructions.replace('#1', '#2');
const { fileTool, fileRules } = fileProtocol;
const actions = ['roots', 'list', 'resolve', 'prepare', 'publish'];
const replyFor = action => ({ success: action !== 'publish', text: action === 'publish' ? 'denied' : JSON.stringify({ action }) });
assert.deepEqual(fileTool.inputSchema.properties.action.enum, actions);
assert.ok(fileRules.length < 200 && JSON.stringify(fileTool).length < 800);
let holdPrompt;

function spawn(bin, args, { cwd, env }) {
  assert.ok(bin === 'pi' || bin === 'claude');
  const launch = { bin, args, cwd, env, closed: false };
  launches.push(launch);
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = () => { launch.closed = true; proc.emit('exit', 0); };
  const reply = response => proc.stdout.write(JSON.stringify(response) + '\n');
  const requests = new Map();
  const issue = payload => new Promise(resolve => {
    const id = String(requests.size + 1);
    requests.set(id, resolve);
    reply({ id, request_id: id, ...payload });
  });
  async function testExtension() {
    let tool;
    registerFiles({ registerTool(t) { tool = t; } });
    assert.equal(tool.name, fileTool.name);
    assert.deepEqual(tool.parameters, fileTool.inputSchema);
    const ctx = { ui: { input: (title, placeholder) =>
      issue({ type: 'extension_ui_request', method: 'input', title, placeholder }).then(message => message.value) } };
    for (const action of actions) {
      const result = tool.execute('call', { action }, undefined, undefined, ctx);
      if (action === 'publish') await assert.rejects(result, /denied/);
      else assert.equal((await result).content[0].text, replyFor(action).text);
    }
    reply({ type: 'agent_end' });
  }
  async function testMcp() {
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
    assert.deepEqual(config.mcpServers.thoughtdag, { type: 'sdk', name: 'thoughtdag' });
    const call = async (method, params) => {
      const response = await issue({ type: 'control_request', request: { subtype: 'mcp_message', server_name: 'thoughtdag',
        message: { jsonrpc: '2.0', id: 1, method, params } } });
      return response.response.response.mcp_response;
    };
    assert.deepEqual((await call('initialize', { protocolVersion: '2025-06-18' })).result.capabilities, { tools: {} });
    assert.deepEqual((await call('tools/list')).result.tools, [fileTool]);
    assert.ok((await call('tools/call', { name: 'canvas_edit_node' })).error);
    for (const action of actions) {
      const { result } = await call('tools/call', { name: fileTool.name, arguments: { action } });
      assert.equal(result.isError, !replyFor(action).success);
      assert.equal(result.content[0].text, replyFor(action).text);
    }
    proc.exitCode = 0;
    reply({ type: 'result', subtype: 'success', result: 'ok' });
  }
  proc.stdin.on('data', chunk => {
    const message = JSON.parse(chunk.toString());
    if (message.type === 'extension_ui_response') return requests.get(message.id)(message);
    if (message.type === 'control_response') return requests.get(message.response.request_id)(message);
    if (bin === 'pi') {
      reply({ type: 'response', id: message.id, success: true, data: {} });
      if (message.type === 'prompt') {
        assert.equal(message.message, request.prompt);
        if (args.some(arg => arg.endsWith('pi-files.mjs'))) return void testExtension();
        if (holdPrompt) {
          holdPrompt.resolve(() => reply({ type: 'agent_end' }));
          holdPrompt = undefined;
          return;
        }
        reply({ type: 'agent_end' });
      }
    } else {
      assert.equal(message.message.content[0].text, request.prompt);
      if (args.includes('--mcp-config')) return void testMcp();
      proc.exitCode = 0;
      reply({ type: 'result', subtype: 'success', result: 'ok' });
    }
  });
  return proc;
}

async function turn(runtime, overrides = {}) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const timer = setTimeout(() => reject(new Error('Offline turn did not complete')), 3000);
  try {
    const seen = [];
    const run = await runtime.run({ ...request, ...overrides }, ({ runId, event }) => {
      if (event.type === 'question') reject(new Error('Internal file call reached the person'));
      if (event.type === 'canvas_tool_call') {
        seen.push(event.arguments.action);
        const reply = replyFor(event.arguments.action);
        if (event.tool !== fileTool.name || runtime.answer('wrong-run', event.id, reply) ||
            !runtime.answer(runId, event.id, reply) || runtime.answer(runId, event.id, reply)) reject(new Error('Unscoped reply'));
      }
      if (event.type === 'run_error') reject(new Error(event.message));
      if (event.type === 'run_end') resolve(event.how);
    });
    assert.equal(await promise, 'end');
    assert.deepEqual(seen, overrides.canvasFiles ? actions : []);
    assert.equal(runtime.answer(run, 'files-stale', {}), false);
    assert.equal(launches.at(-1).cwd, cwd);
    return launches.at(-1);
  } finally { clearTimeout(timer); }
}

let pi, claude, copilot;
try {
  await mkdir(cwd, { recursive: true });
  await mkdir(extra);
  const where = require('../runtime/agents/where.cjs');
  mock.method(os, 'homedir', () => scratch);
  mock.method(where, 'createLocator', bin => async () => ({ path: bin }));
  mock.method(where, 'childEnv', () => ({}));
  mock.method(childProcess, 'spawn', spawn);
  pi = require('../runtime/agents/pi.cjs').createPiRuntime();
  claude = require('../runtime/agents/claude.cjs').createClaudeRuntime();

  const guarded = await turn(pi);
  assert.ok(guarded.args.includes('-e'));
  assert.equal(guarded.env.TD_CANVAS_PERMISSION_MODE, 'ask');
  assert.deepEqual(JSON.parse(guarded.env.TD_CANVAS_FILE_DIRS), [canvas, extra]);
  assert.ok(guarded.args.at(-1).includes(JSON.stringify(extra)));
  await turn(pi);
  assert.equal(launches.length, 1, 'same Pi scope reuses a process');
  const removed = await turn(pi, { additionalDirectories: [] });
  assert.equal(launches.length, 2, 'removing a workspace retires its permission scope');
  assert.deepEqual(JSON.parse(removed.env.TD_CANVAS_FILE_DIRS), [canvas]);
  assert.ok(!removed.args.at(-1).includes(JSON.stringify(extra)));
  const native = await turn(pi, { permissionMode: 'native' });
  assert.ok(!native.args.includes('-e'));
  assert.ok(native.args.at(-1).includes(JSON.stringify(extra)));
  assert.deepEqual(JSON.parse(native.env.TD_CANVAS_FILE_DIRS), []);

  const first = await turn(pi, { workspaceInstructions });
  assert.equal(first.args.filter(arg => arg === '--append-system-prompt').length, 1);
  assert.ok(first.args.at(-1).includes(JSON.stringify(extra)));
  assert.ok(first.args.at(-1).includes(workspaceInstructions));
  assert.equal(await turn(pi, { workspaceInstructions }), first);
  const second = await turn(pi, { workspaceInstructions: nextInstructions });
  assert.ok(second.args.at(-1).includes(nextInstructions));
  assert.ok(!second.args.at(-1).includes(workspaceInstructions));
  assert.ok(first.closed, 'only one idle Pi process is kept for node-specific prompts');
  holdPrompt = Promise.withResolvers();
  const pending = turn(pi, { workspaceInstructions: nextInstructions });
  const resume = await holdPrompt.promise;
  const queued = turn(pi, { workspaceInstructions: nextInstructions });
  const activeCount = launches.length;
  const sibling = await turn(pi, { workspaceInstructions, additionalDirectories: [], managedFileDirs: [] });
  assert.equal(launches.length, activeCount + 1, 'same-node turns queue on the running Pi process');
  assert.equal(sibling.args.at(-1), workspaceInstructions);
  assert.ok(!second.closed, 'concurrent nodes do not close a running Pi turn');
  resume();
  await Promise.all([pending, queued]);
  assert.ok(sibling.closed);
  assert.ok(!second.closed);

  for (const [permissionMode, expected] of [['ask', 'default'], ['auto', 'auto'], ['allow', 'bypassPermissions'], ['native', null]]) {
    const { args } = await turn(claude, { permissionMode, workspaceInstructions });
    assert.equal(args[args.indexOf('--append-system-prompt') + 1], workspaceInstructions);
    assert.deepEqual(args.filter((_, i) => args[i - 1] === '--add-dir'), [canvas, extra]);
    assert.equal(args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] : null, expected);
  }
  const plain = await turn(claude, { additionalDirectories: [] });
  assert.ok(!plain.args.includes(extra));
  assert.ok(!plain.args.includes('--append-system-prompt'));

  const model = { provider: 'copilot_1_00000000-0000-0000-0000-000000000000', id: 'test' };
  const client = {
    async listModels() { return [model]; },
    async createSession(options) {
      launches.push({ cwd: options.workingDirectory, options });
      return {
        rpc: { account: { getActive: async () => ({ accountId: 'test' }) } },
        on() {}, async disconnect() {},
        async sendAndWait({ prompt }) {
          assert.equal(prompt, request.prompt);
          if (options.tools) {
            const [tool] = options.tools.definitions;
            assert.equal(tool.name, fileTool.name);
            assert.deepEqual(tool.parameters, fileTool.inputSchema);
            for (const action of actions) {
              const result = await tool.handler({ action });
              assert.equal(result.textResultForLlm, replyFor(action).text);
              assert.equal(result.resultType, replyFor(action).success ? 'success' : 'failure');
            }
          }
          return { data: { content: 'ok' } };
        },
      };
    },
  };
  copilot = require('../runtime/agents/copilot.cjs').createCopilotRuntime({
    accounts: { available: true, withClient: (_id, fn) => fn(client, 'test', async () => {}) },
  });
  const { options } = await turn(copilot, { model, workspaceInstructions });
  assert.deepEqual(options.systemMessage, { mode: 'append', content: workspaceInstructions });
  assert.deepEqual(options.filesystem.additionalDirectories, [extra, canvas]);
  assert.equal((await turn(copilot, { model })).options.systemMessage, undefined);
  const scoped = { canvasFiles: true, workspaceInstructions: fileRules, canvasFileScope: { nodeNumber: 7 } };
  const enabled = await turn(pi, scoped);
  assert.equal(enabled.args.at(-1), fileRules);
  assert.equal(await turn(pi, scoped), enabled);
  await turn(pi, { ...scoped, permissionMode: 'native' });
  await turn(claude, scoped);
  const copilotRun = await turn(copilot, { model, ...scoped });
  assert.equal((await copilotRun.options.tools.definitions[0].handler({ action: 'roots' })).resultType, 'failure');
  console.log('PASS Pi extension, Claude SDK MCP and Copilot SDK file calls, denials and scoped replies');
  console.log('PASS shared canvas directories, isolated permissions and node output instructions, Pi process reuse and retirement');
} finally {
  pi?.shutdown();
  claude?.shutdown();
  copilot?.shutdown();
  mock.restoreAll();
  await rm(scratch, { recursive: true, force: true });
}
