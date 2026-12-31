// Recorded-protocol regressions: no network, model credentials, or inference.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const { createCodexEventProjector } = require('../runtime/agents/codex.cjs');

const events = [];
const run = { text: '', final: null, turnId: null, emit: (event) => events.push(structuredClone(event)) };
const projector = createCodexEventProjector(run);
const emit = (method, params = {}) => projector.notification(method, { threadId: 'thread-1', turnId: 'turn-1', ...params });
const start = (item) => emit('item/started', { item, startedAtMs: 1000 });
const complete = (item) => emit('item/completed', { item, completedAtMs: 2000 });
const latest = (id) => events.findLast((event) => event.type === 'activity' && event.item.id === id)?.item;
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok ${checks} - ${name}`); };

emit('turn/started', { turn: { id: 'turn-1', status: 'inProgress' } });
check('the turn is visible before any model text', () => assert.equal(latest('turn:turn-1').status, 'running'));
start({ id: 'reason-1', type: 'reasoning', summary: [] });
emit('item/reasoning/summaryTextDelta', { itemId: 'reason-1', summaryIndex: 0, delta: 'Inspecting the stream.' });
emit('item/reasoning/textDelta', { itemId: 'reason-1', delta: 'Private raw content must never appear.' });
emit('item/reasoning/summaryPartAdded', { itemId: 'reason-1', summaryIndex: 1 });
emit('item/reasoning/summaryTextDelta', { itemId: 'reason-1', summaryIndex: 1, delta: 'Checking command events.' });
check('summary sections retain their boundaries without raw reasoning', () => assert.equal(latest('reason-1').text, 'Inspecting the stream.\n\nChecking command events.'));
complete({ id: 'reason-1', type: 'reasoning', summary: ['Inspecting the stream.', 'Checking command events.'], content: ['Private raw content must never appear.'] });
check('authoritative reasoning is not appended twice', () => assert.equal(latest('reason-1').text, 'Inspecting the stream.\n\nChecking command events.'));
check('raw reasoning is absent from every emitted event', () => assert.ok(!JSON.stringify(events).includes('Private raw content')));
start({ id: 'comment-1', type: 'agentMessage', phase: 'commentary', text: '' });
emit('item/agentMessage/delta', { itemId: 'comment-1', delta: '我先检查协议。' });
complete({ id: 'comment-1', type: 'agentMessage', phase: 'commentary', text: '我先检查协议。' });
check('commentary appears as activity without contaminating answer text', () => {
  assert.equal(latest('comment-1').kind, 'commentary');
  assert.equal(latest('comment-1').text, '我先检查协议。');
  assert.equal(run.text, '');
});

start({ id: 'cmd-1', type: 'commandExecution', command: 'npm test', cwd: 'D:/workspace', status: 'inProgress', commandActions: [] });
emit('item/commandExecution/outputDelta', { itemId: 'cmd-1', delta: 'first line\n' });
check('command output is visible before completion', () => {
  assert.equal(latest('cmd-1').status, 'running');
  assert.equal(latest('cmd-1').output, 'first line\n');
});
emit('item/commandExecution/outputDelta', { itemId: 'cmd-1', delta: 'second line\n' });
complete({ id: 'cmd-1', type: 'commandExecution', command: 'npm test', cwd: 'D:/workspace', status: 'completed', aggregatedOutput: 'first line\nsecond line\n', exitCode: 0, durationMs: 83 });
check('final command output replaces deltas and retains execution metadata', () => {
  const item = latest('cmd-1');
  assert.equal(item.output, 'first line\nsecond line\n');
  assert.equal(item.exitCode, 0);
  assert.equal(item.durationMs, 83);
  assert.equal(item.startedAt, 1000);
  assert.equal(item.endedAt, 2000);
});
start({ id: 'cmd-big', type: 'commandExecution', command: 'noisy', status: 'inProgress' });
emit('item/commandExecution/outputDelta', { itemId: 'cmd-big', delta: 'x'.repeat(100001) });
emit('item/commandExecution/outputDelta', { itemId: 'cmd-big', delta: 'more' });
await new Promise(resolve => setTimeout(resolve, 120));
check('unbounded command output is explicitly marked as truncated', () => {
  assert.equal(latest('cmd-big').output.length, 100000);
  assert.ok(latest('cmd-big').output.endsWith('more'));
  assert.equal(latest('cmd-big').truncated, true);
});
complete({ id: 'cmd-big', type: 'commandExecution', command: 'noisy', status: 'failed', aggregatedOutput: 'failure', exitCode: 2 });
check('nonzero command exit is a failure', () => assert.equal(latest('cmd-big').status, 'failed'));

// A noisy tool and a file edit run concurrently. Retain only the existing
// log limit, and flush buffered deltas before a completion or interruption.
const burstEvents = [];
const burst = createCodexEventProjector({ emit: event => burstEvents.push(event) });
const write = (kind, itemId, delta) => burst.notification(`item/${kind}/outputDelta`, { itemId, delta });
let log = '';
for (let index = 0; index < 1000; index++) {
  const delta = String(index).padStart(160, 'x');
  log += delta;
  write('commandExecution', 'shell', delta);
  write('fileChange', 'edit', 'y');
}
burst.notification('item/completed', { item: { type: 'fileChange', id: 'edit', status: 'completed' } });
burst.finish('aborted');
check('stdout bursts cross the renderer bridge as bounded snapshots and retain the terminal tail', () => {
  assert.deepEqual(burstEvents.map(e => e.item.id), ['shell', 'edit', 'edit', 'shell']);
  assert.equal(burstEvents[2].item.output, 'y'.repeat(1000));
  assert.equal(burstEvents[2].item.status, 'completed');
  const last = burstEvents[3].item;
  assert.equal(last.status, 'interrupted');
  assert.equal(last.output, log.slice(-100000));
  assert.equal(last.truncated, true);
});

start({ id: 'mcp-1', type: 'mcpToolCall', server: 'local', tool: 'lookup', arguments: { q: 'event' }, status: 'inProgress' });
emit('item/mcpToolCall/progress', { itemId: 'mcp-1', message: 'Reading the schema' });
check('tool progress updates the same call', () => assert.equal(latest('mcp-1').text, 'Reading the schema'));
complete({ id: 'mcp-1', type: 'mcpToolCall', server: 'local', tool: 'lookup', arguments: { q: 'event' }, status: 'completed', result: { content: [{ type: 'text', text: 'found' }] } });
check('tool results survive completion', () => assert.match(latest('mcp-1').output, /found/));
start({ id: 'file-1', type: 'fileChange', status: 'inProgress', changes: [] });
emit('item/fileChange/patchUpdated', { itemId: 'file-1', changes: [{ path: 'src/app.ts', kind: { type: 'update' }, diff: '-old\n+new' }] });
check('file changes retain the actual patch', () => assert.equal(latest('file-1').details.changes[0].diff, '-old\n+new'));
complete({ id: 'file-1', type: 'fileChange', status: 'completed', changes: [{ path: 'src/app.ts', kind: { type: 'update' }, diff: '-old\n+new' }] });
emit('turn/plan/updated', { explanation: 'The next steps', plan: [{ step: 'Inspect', status: 'completed' }, { step: 'Implement', status: 'inProgress' }] });
check('plan updates retain structured step statuses', () => assert.equal(latest('plan:turn-1').details.plan[1].status, 'inProgress'));
start({ id: 'plan-text', type: 'plan', text: '' });
emit('item/plan/delta', { itemId: 'plan-text', delta: 'draft' });
complete({ id: 'plan-text', type: 'plan', text: 'revised plan' });
check('completed plan text is authoritative', () => assert.equal(latest('plan-text').text, 'revised plan'));
start({ id: 'child-1', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child-thread'], status: 'inProgress', agentsStates: {} });
complete({ id: 'child-1', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child-thread'], status: 'completed', agentsStates: { 'child-thread': { status: 'running' } } });
check('sub-agent calls retain target and lifecycle data', () => assert.deepEqual(latest('child-1').details.receiverThreadIds, ['child-thread']));
emit('future/event', { value: 'forward compatible' });
check('unrecognized notifications remain inspectable', () => assert.ok(events.some((e) => e.type === 'activity' && e.item.kind === 'unknown' && e.item.details.value === 'forward compatible')));
emit('mcpServer/startupStatus/updated', { name: 'local-tools', status: 'starting' });
emit('mcpServer/startupStatus/updated', { name: 'local-tools', status: 'ready' });
check('tool-server startup updates share one stable status row', () => assert.equal(latest('mcp:local-tools').status, 'completed'));
emit('error', { willRetry: true, error: { message: 'reconnecting' } });
check('retry notifications do not end the run or lose their reason', () => assert.ok(events.some((e) => e.type === 'activity' && e.item.text === 'reconnecting' && e.item.details.willRetry)));

start({ id: 'partial-1', type: 'agentMessage', phase: 'partial_answer', text: '' });
emit('item/agentMessage/delta', { itemId: 'partial-1', delta: 'Initial finding.' });
complete({ id: 'partial-1', type: 'agentMessage', phase: 'partial_answer', text: 'Initial finding.' });
start({ id: 'answer-1', type: 'agentMessage', phase: 'final_answer', text: '' });
emit('item/agentMessage/delta', { itemId: 'answer-1', delta: 'An incorret ending.' });
complete({ id: 'answer-1', type: 'agentMessage', phase: 'final_answer', text: 'A corrected ending.' });
check('partial and final answers both persist in order, without commentary', () => assert.equal(run.final, 'Initial finding.\n\nA corrected ending.'));
check('a corrected authoritative answer emits a full replacement', () => assert.equal(events.findLast((e) => e.type === 'message_update').assistantMessageEvent.type, 'text_replace'));
const countBeforeDuplicate = events.filter((e) => e.type === 'message_update').length;
complete({ id: 'answer-1', type: 'agentMessage', phase: 'final_answer', text: 'A corrected ending.' });
check('duplicate completion does not duplicate answer text', () => assert.equal(events.filter((e) => e.type === 'message_update').length, countBeforeDuplicate));
emit('item/agentMessage/delta', { itemId: 'late-phase', delta: 'Temporary message' });
complete({ id: 'late-phase', type: 'agentMessage', phase: 'commentary', text: 'Temporary message' });
check('phase discovered at completion removes commentary from the answer', () => {
  assert.equal(run.text, 'Initial finding.\n\nA corrected ending.');
  assert.equal(latest('late-phase').kind, 'commentary');
});
emit('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [] } });
check('successful turn completion closes its status', () => assert.equal(latest('turn:turn-1').status, 'completed'));

start({ id: 'interrupted-command', type: 'commandExecution', command: 'long-running', status: 'inProgress' });
projector.finish('aborted');
check('cancellation preserves incomplete work instead of reporting success', () => assert.equal(latest('interrupted-command').status, 'interrupted'));
start({ id: 'failed-command', type: 'commandExecution', command: 'long-running', status: 'inProgress' });
projector.finish('error');
check('runtime failure marks outstanding work as failed', () => assert.equal(latest('failed-command').status, 'failed'));

// Exercise the runtime transport as well as its projector. An app-server stub
// deliberately splits a UTF-8 code point between stdout chunks.
const runtimePath = fileURLToPath(new URL('../runtime/agents/codex.cjs', import.meta.url));
const runtimeRequire = createRequire(runtimePath);
const localRoot = fileURLToPath(new URL('../local-tests/', import.meta.url));
mkdirSync(localRoot, { recursive: true });
const fixtureDir = mkdtempSync(path.join(localRoot, 'codex-stream-'));
const transportEvents = [];
let client;
let requestedSummary;
let requestedThread, requestedSandbox;
let holdForGuidance = false;
let guidanceInput;
let usageReads = 0, usageResult;
let directoryScans = 0;
const existingRoot = path.join(fixtureDir, 'external-project');
const internalRoot = path.join(fixtureDir, 'internal-document');
const sharedRoot = path.join(fixtureDir, 'Shared 资料');
let reportedSandbox = { type: 'workspaceWrite', writableRoots: [existingRoot], networkAccess: false };
const notify = (method, params) => client.stdout.emit('data', Buffer.from(JSON.stringify({ method, params: { threadId: 'transport-thread', turnId: 'transport-turn', ...params } }) + '\n'));
const spawn = () => {
  client = new EventEmitter();
  client.stdout = new EventEmitter();
  client.stderr = new EventEmitter();
  client.kill = () => client.emit('exit', 0);
  client.stdin = { write(line) {
    const request = JSON.parse(line);
    const answer = (result) => queueMicrotask(() => client.stdout.emit('data', Buffer.from(JSON.stringify({ id: request.id, result }) + '\n')));
    if (request.method === 'initialize') answer({});
    if (request.method === 'model/list') answer({ data: [{ id: 'fixture-model', model: 'fixture-model' }] });
    if (request.method === 'account/rateLimits/read') {
      usageReads++;
      if (usageResult) answer(usageResult);
      else queueMicrotask(() => client.stdout.emit('data', Buffer.from(JSON.stringify({ id: request.id, error: { message: 'private login error' } }) + '\n')));
    }
    if (request.method === 'thread/start') {
      if (!holdForGuidance) requestedThread = request.params;
      answer({ thread: { id: 'transport-thread', path: null }, sandbox: reportedSandbox });
    }
    if (request.method === 'turn/start') {
      if (!holdForGuidance) {
        requestedSummary = request.params.summary;
        requestedSandbox = request.params.sandboxPolicy;
      }
      answer({ turn: { id: 'transport-turn' } });
      if (holdForGuidance) return true;
      setImmediate(() => {
        notify('turn/started', { turn: { id: 'transport-turn', status: 'inProgress' } });
        notify('item/started', { item: { id: 'transport-message', type: 'agentMessage', phase: 'final_answer', text: '' } });
        const raw = Buffer.from(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'transport-thread', turnId: 'transport-turn', itemId: 'transport-message', delta: '中文输出' } }) + '\n');
        const split = raw.indexOf(Buffer.from('中')) + 1;
        client.stdout.emit('data', raw.subarray(0, split));
        client.stdout.emit('data', raw.subarray(split));
        notify('item/completed', { item: { id: 'transport-message', type: 'agentMessage', phase: 'final_answer', text: '中文输出' } });
        notify('turn/completed', { turn: { id: 'transport-turn', status: 'completed' } });
      });
    }
    if (request.method === 'turn/steer') {
      guidanceInput = request.params;
      answer({ turnId: 'transport-turn' });
    }
    return true;
  } };
  return client;
};
const loaded = { exports: {} };
vm.runInNewContext(readFileSync(runtimePath, 'utf8'), {
  module: loaded, exports: loaded.exports, Buffer, process, setTimeout, clearTimeout, setInterval, clearInterval,
  require(name) {
    if (name === 'node:child_process') return { spawn };
    if (name === './fs-diff.cjs') return { snapshotDir: async () => { directoryScans++; return null; } };
    if (name === './codex-launch.cjs') return { createCodexLaunchResolver: () => async () => ({ path: path.join(fixtureDir, 'codex.exe'), command: path.join(fixtureDir, 'codex.exe'), args: ['app-server'], env: {}, searched: [], failures: [] }) };
    return runtimeRequire(name);
  },
}, { filename: runtimePath });
const runtime = loaded.exports.createCodexRuntime();
async function runWithMode(mode, additionalDirectories = []) {
  const captured = [];
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('mock runtime did not complete')), 3000);
    runtime.run({ cwd: fixtureDir, prompt: 'transport test', codexWorkspace: { permissionMode: mode }, workspaceInstructions: 'Use AI/#17/Deliverables/',
      managedFileDirs: [internalRoot], additionalDirectories, model: { id: 'fixture-model' } }, ({ event }) => {
      captured.push(event);
      if (event.type === 'run_end') { clearTimeout(timeout); resolve(); }
    }).catch(reject);
  });
  return captured;
}
try {
  await runWithMode('auto', [sharedRoot, existingRoot]);
  assert.equal(requestedThread.approvalPolicy, 'on-request');
  assert.equal(requestedThread.approvalsReviewer, 'auto_review');
  assert.equal(requestedThread.sandbox, 'workspace-write');
  assert.ok(requestedThread.developerInstructions.includes(JSON.stringify(sharedRoot)));
  assert.ok(requestedThread.developerInstructions.includes('AI/#17/Deliverables/'));
  assert.doesNotMatch(requestedThread.developerInstructions, /Save requested deliverables there/);
  assert.deepEqual(requestedSandbox, { ...reportedSandbox, writableRoots: [existingRoot, internalRoot, sharedRoot] });
  const writable = reportedSandbox;
  reportedSandbox = { type: 'readOnly' };
  await runWithMode('native', [sharedRoot]);
  assert.equal(requestedSandbox, undefined, 'an added directory never upgrades a native read-only sandbox');
  reportedSandbox = writable;
  transportEvents.push(...await runWithMode('native'));
  assert.ok(!requestedThread.developerInstructions.includes(JSON.stringify(sharedRoot)), 'removed paths disappear from the next thread');
  assert.equal(directoryScans, 0, 'files changed outside the canvas are never scanned for attachments');
  holdForGuidance = true;
  const target = { projectId: 'original', nodeId: 'node', runId: 'canvas-run', versionKey: 'answer' };
  const scope = { canvasId: target.projectId, namespace: 'fixture' };
  let ready;
  const readyToGuide = new Promise(resolve => { ready = resolve; });
  const received = [];
  const runId = await runtime.run({ cwd: fixtureDir, prompt: 'before guidance', model: { id: 'fixture-model' },
    queueRun: target, canvasFileScope: scope }, ({ event }) => {
    received.push(event);
    if (event.type === 'session' && event.turnId) ready();
  });
  await readyToGuide;
  const appServer = client;
  const previousEvents = received.length;
  usageResult = {
    accountId: 'private account',
    rateLimits: { limitId: 'other', primary: { usedPercent: 0 } },
    rateLimitsByLimitId: { codex: {
      limitId: 'codex', planType: 'plus',
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1800000000 },
      secondary: { usedPercent: 101, windowDurationMins: 10080, resetsAt: null },
      credits: { hasCredits: true, balance: '7.50', unlimited: false },
    } },
  };
  const reads = await Promise.all([runtime.usage(), runtime.usage()]);
  check('concurrent subscription reads use the active runtime and return only the Codex balance', () => {
    assert.equal(usageReads, 1);
    assert.equal(client, appServer);
    assert.deepEqual(structuredClone(reads[0]), {
      planType: 'plus',
      windows: [
        { remainingPercent: 75, windowMinutes: 300, resetsAt: 1800000000 },
        { remainingPercent: 0, windowMinutes: 10080, resetsAt: null },
      ],
      credits: { balance: '7.50', unlimited: false },
    });
    assert.deepEqual(reads[0], reads[1]);
  });
  usageResult = { rateLimits: { primary: { usedPercent: 0 }, credits: { unlimited: true } } };
  const legacy = await runtime.usage();
  check('a single legacy window and unlimited credits require no assumed reset or duration', () => {
    assert.deepEqual(structuredClone(legacy), {
      planType: null, windows: [{ remainingPercent: 100, windowMinutes: null, resetsAt: null }],
      credits: { balance: null, unlimited: true },
    });
  });
  usageResult = { rateLimits: { primary: { usedPercent: null }, credits: { balance: null, unlimited: false } } };
  assert.equal(await runtime.usage(), null);
  usageResult = null;
  const unavailable = await runtime.usage();
  check('failed reads leave the running turn alone and never reuse a prior account balance', () => {
    assert.equal(unavailable, null);
    assert.equal(received.length, previousEvents);
  });
  assert.equal(runtime.guidanceScope(runId, { ...target, versionKey: 'other-answer' }), null);
  assert.deepEqual(runtime.guidanceScope(runId, target), scope);
  const start = runtime.prepareGuidance(runId, target, 'queue-request', '', [{ name: 'paper.pdf', path: internalRoot }]);
  const publish = await start();
  assert.equal(guidanceInput.expectedTurnId, 'transport-turn');
  assert.equal(guidanceInput.threadId, 'transport-thread');
  assert.match(guidanceInput.input[0].text, /paper\.pdf/);
  assert.ok(guidanceInput.input[0].text.includes(JSON.stringify(internalRoot)));
  assert.equal(received.filter(event => event.item?.requestId === 'queue-request').length, 0);
  publish();
  assert.equal(received.filter(event => event.item?.requestId === 'queue-request').length, 1);
  notify('turn/completed', { turn: { id: 'transport-turn', status: 'completed' } });
} finally {
  runtime.shutdown();
}
check('UTF-8 transport chunks never corrupt live Chinese text', () => {
  const streamed = transportEvents.filter((e) => e.type === 'message_update').map((e) => e.assistantMessageEvent.delta ?? '').join('');
  assert.equal(streamed, '中文输出');
  assert.equal(transportEvents.find((e) => e.type === 'run_end').text, '中文输出');
});
check('transport emits structured activity and exactly one terminal event', () => {
  assert.ok(transportEvents.some((e) => e.type === 'activity' && e.item.id === 'transport-message'));
  assert.equal(transportEvents.filter((e) => e.type === 'run_end').length, 1);
});
check('the runtime explicitly requests available public reasoning summaries', () => assert.equal(requestedSummary, 'auto'));
check('canvas sessions advertise the native inline preview format', () => assert.ok(requestedThread.developerInstructions.includes('\uE200visualize\uE202')));
check('native permissions retain cwd, approval defaults and existing writable roots when a canvas file is attached', () => {
  assert.equal(requestedThread.cwd, fixtureDir);
  assert.equal(requestedThread.approvalPolicy, undefined);
  assert.equal(requestedThread.sandbox, undefined);
  assert.deepEqual(requestedSandbox, { type: 'workspaceWrite', writableRoots: [existingRoot, internalRoot], networkAccess: false });
});
console.log(`\n${checks} Codex stream regressions passed.`);
