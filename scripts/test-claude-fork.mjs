// Exercise a real imported graph, agent dispatch and the Claude stream-json
// adapter together. Only the store/desktop environment and the CLI are fixtures.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const repo = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(os.tmpdir(), 'td-claude-fork-'));
const cwd = join(scratch, 'work');
const home = join(scratch, 'home');
const projectsDir = join(home, '.claude', 'projects');
const sessionDir = join(projectsDir, 'sample');
const originalId = randomUUID();
const sourceRel = 'sample/' + originalId + '.jsonl';
const sourceFile = join(sessionDir, originalId + '.jsonl');
const traceFile = join(scratch, 'trace.json');
const model = 'claude/claude-code/haiku';
const require = createRequire(import.meta.url);

async function bundleCanvas() {
  const outfile = join(scratch, 'canvas.mjs');
  const stubs = {
    '../../store': 'const store={getState:()=>globalThis.graph,setState:fn=>Object.assign(globalThis.graph,fn(globalThis.graph))}; export const getCanvasStore=()=>store;',
    '../../store/projects': 'export const useProjects={getState:()=>globalThis.projects};',
    '../canvas-workspace': 'export const ensureCanvasWorkspace=async()=>globalThis.workspace;',
    '../ui-store': 'export const useUiStore={getState:()=>({})},toast=()=>{};',
    '../../i18n': 'export const t=x=>x;',
    './node-file-context': 'export const agentFileContext=async()=>({note:"",targets:[]}),finishAgentFileEdits=async()=>{},showAgentFilePreview=()=>false;',
    '../node-files': 'export const groupNodeFileEdits=()=>{},nodeAttachmentBytes=async att=>att.content;',
    '../persistence': 'export const flushPendingWrites=async()=>{};',
    './canvas-node-tools': 'export const createCanvasNodeTools=()=>({});',
    './canvas-rules': 'export const canvasAgentRules=async()=>"AGENTS.md: include tests";',
    './harness-bridge': 'export const currentDshSession=()=>null;',
    '../adapters': 'export const anyRunnerSessionConversation=text=>globalThis.readConversation(text);',
    '../adapters/codex-appserver': 'export const appServerThreadConversation=()=>null;',
  };
  await build({
    stdin: { contents: "export { agentOutbound, previewAgentFollowup, agentCallStream, adoptAgentTurn } from './lib/agents/agent-runtime'; export { claudeCodeSessionConversation } from './lib/adapters/claude-code-session';", resolveDir: join(repo, 'src'), loader: 'ts' },
    outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'canvas-fixture', setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        const stub = args.importer.endsWith('agent-runtime.ts') || args.importer.endsWith('canvas-settings.ts') ? stubs[args.path] : undefined;
        if (stub) return { path: args.path, namespace: 'fixture', pluginData: stub };
        if (args.path === '../layout' || args.path === './layout') return { path: 'layout', namespace: 'fixture', pluginData: 'export const autoLayout=nodes=>nodes;' };
      });
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.pluginData }));
    } }],
  });
  return pathToFileURL(outfile);
}

let runtime;
try {
  mkdirSync(cwd);
  mkdirSync(sessionDir, { recursive: true });
  const sourceRows = [
    ['user', 'A'], ['assistant', 'a'], ['user', 'B'], ['assistant', 'b'],
    ['assistant', [{ type: 'tool_use', id: 'fixture-read', name: 'Read', input: { file_path: 'sample.txt' } }]],
    ['user', [{ type: 'tool_result', tool_use_id: 'fixture-read', content: 'file contents' }]],
    ['user', '<task-notification>Fixture task done</task-notification>'],
    ['user', 'C'], ['assistant', 'c'],
  ].map(([type, content]) => ({ uuid: randomUUID(), type, sessionId: originalId, cwd, message: { content } }));
  sourceRows.forEach((row, i) => { row.parentUuid = sourceRows[i - 1]?.uuid || null; });
  const transcript = sourceRows.map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(sourceFile, transcript);
  const cutoff = sourceRows[6].uuid;
  const canvasModule = await bundleCanvas();
  const executable = fileURLToPath(new URL('./fixtures/claude-fork-cli.cjs', import.meta.url));
  const where = require('../runtime/agents/where.cjs');
  const spawn = childProcess.spawn;
  mock.method(os, 'homedir', () => home);
  mock.method(where, 'createLocator', () => async () => ({ path: executable }));
  mock.method(where, 'childEnv', () => ({ ...process.env, HOME: home, USERPROFILE: home,
    TRACE_FILE: traceFile, SESSION_DIR: sessionDir }));
  mock.method(childProcess, 'spawn', (command, args, options) => {
    assert.equal(command, executable, 'Only the stand-in CLI may be launched');
    return spawn(process.execPath, [executable, ...args], { ...options, windowsHide: true });
  });
  runtime = require('../runtime/agents/claude.cjs').createClaudeRuntime();
  const requests = [];
  let deliver;
  let reads = 0;
  let listed = [sourceRel];
  globalThis.workspace = cwd;
  globalThis.localStorage = { getItem: key => key === 'thoughtdag:managed-document-namespace' ? '11111111-1111-4111-8111-111111111111' : null };
  globalThis.projects = { activeId: 'canvas', projects: [{ id: 'canvas' }] };
  globalThis.window = {
    addEventListener() {}, dispatchEvent() {}, location: { origin: 'http://localhost' },
    desktopAgents: {
      workspace: async () => cwd,
      onEvent: listener => { deliver = listener; },
      run: request => { requests.push(request); return runtime.run(request, deliver); },
    },
    desktopSessions: {
      roots: async () => [{ key: 'claude-projects', path: projectsDir }],
      list: async () => listed.map(rel => ({ rel })),
      read: async (key, rel) => {
        assert.equal(key, 'claude-projects');
        assert.ok(listed.includes(rel), 'Only fixture transcripts can be read');
        reads++;
        return readFileSync(join(projectsDir, rel), 'utf8');
      },
    },
  };
  const { agentOutbound, previewAgentFollowup, agentCallStream, adoptAgentTurn, claudeCodeSessionConversation } = await import(canvasModule);
  globalThis.readConversation = claudeCodeSessionConversation;
  const imported = claudeCodeSessionConversation(transcript).build();
  const [a, b, c] = imported.nodes;
  assert.deepEqual(b.data.importSource.itemIds, sourceRows.slice(2, 7).map(row => row.uuid));
  const next = { id: 'next', data: { question: 'follow up', response: '' } };
  const link = { source: b.id, target: next.id };
  globalThis.graph = { nodes: [...imported.nodes, next], edges: [...imported.edges, link] };
  const route = () => agentOutbound(model, next.id);
  const fresh = { cwd };
  assert.ok(b.data.excludedAttachmentIds.length > 0);
  assert.deepEqual(await route(), fresh, 'A native fork would restore the disabled tool record');
  b.data.excludedAttachmentIds = [];
  const branch = await route();
  assert.equal(branch.forkEntryId, cutoff, 'Use the last entry of the selected turn');
  assert.equal(resolve(branch.sessionPath), sourceFile);
  assert.equal(branch.continue, true);
  assert.deepEqual(await previewAgentFollowup(b.id, model), branch);
  const parentWire = graph.edges.find(e => e.target === b.id);
  async function checkWiring() {
    parentWire.source = c.id;
    assert.deepEqual(await route(), fresh, 'Reconnecting B to another Claude turn must not silently use A');
    graph.edges = graph.edges.filter(edge => edge !== parentWire);
    assert.deepEqual(await route(), fresh, 'A disconnected source prefix no longer matches its transcript');
    parentWire.source = a.id;
    graph.edges.push(parentWire);
  }
  await checkWiring();
  // Saved before parent UUIDs and trailing tool results were retained.
  const origins = imported.nodes.map(n => n.data.importSource);
  for (const n of imported.nodes) {
    const { parentItemId, ...legacy } = n.data.importSource;
    n.data.importSource = legacy;
  }
  b.data.importSource.itemIds = sourceRows.slice(2, 5).map(row => row.uuid);
  const oldIds = [...b.data.importSource.itemIds];
  const beforeReads = reads;
  assert.equal((await route()).forkEntryId, cutoff, 'Find the real cutoff for legacy turns from the original log');
  assert.equal(reads - beforeReads, 1, 'Shared legacy ancestry reads its transcript once per route');
  assert.deepEqual(b.data.importSource.itemIds, oldIds, 'Inspecting a legacy canvas is read-only');
  await checkWiring();
  listed = [];
  assert.deepEqual(await route(), fresh, 'Missing transcript on an old canvas starts fresh');
  listed = [sourceRel];
  imported.nodes.forEach((n, i) => { n.data.importSource = origins[i]; });

  for (const [target, key, value] of [
    [a.data, 'response', 'edited ancestor'],
    [b.data, 'isLoading', true],
    [next.data, 'attachments', [{ id: 'extra' }]],
    [b.data.importSource, 'subagent', { agent: 'Explore', of: a.id }],
    [b.data.importSource, 'itemIds', []],
    [b.data.importSource, 'runner', 'pi'],
  ]) {
    const before = target[key];
    target[key] = value;
    assert.deepEqual(await route(), fresh, 'Fresh compiled context for ' + key);
    target[key] = before;
  }
  const other = join(scratch, 'elsewhere');
  projects.projects[0].agentCwd = other;
  assert.deepEqual(await route(), branch, 'Legacy cwd cannot redirect an in-workspace continuation');
  delete projects.projects[0].agentCwd;
  globalThis.workspace = other;
  assert.deepEqual(await route(), { cwd: other }, 'A transcript from another folder cannot redirect the canvas');
  globalThis.workspace = cwd;
  graph.edges.push({ source: c.id, target: next.id });
  assert.deepEqual(await route(), fresh, 'Two context parents start fresh');
  graph.edges.pop();
  link.data = { isCrossLink: true };
  assert.deepEqual(await route(), fresh, 'A reference is not a follow-up');
  delete link.data;
  listed = ['sample/' + originalId + '/subagents/agent-child.jsonl'];
  assert.deepEqual(await route(), fresh, 'A directory containing the source ID is not the source file');
  listed = [sourceRel];
  assert.deepEqual(await agentOutbound('pi/fixture/model', next.id), fresh);
  assert.deepEqual(await agentOutbound('codex/codex/model', next.id), fresh);
  link.source = c.id;
  assert.equal((await route()).forkEntryId, sourceRows.at(-1).uuid, 'An imported tail keeps its source file read-only');
  link.source = b.id;
  console.log('PASS imported transcript, last message anchor, preview and context fallbacks');

  b.data.approvals = [{ outcome: 'allowed-session', rule: 'claude:source-only' }];
  const sessions = [];
  const media = [];
  const approvals = [];
  const send = (selectedRoute, question, nodeId = next.id) => agentCallStream([
    { role: 'assistant', content: 'already in native history' }, { role: 'user', content: question },
  ], () => {}, undefined, undefined, {
    onAgentSession: s => sessions.push(s),
    onAgentActivity: event => media.push(event),
    onApproval: req => {
      approvals.push(req);
      runtime.answer(req.channel.runId, req.id, { confirmed: true });
    },
  }, model, selectedRoute, nodeId);
  assert.equal(await send(branch, 'follow up'), 'done');
  assert.deepEqual(media.map(event => [event.id, event.sourceType]), [['plot', 'imageView']]);
  assert.ok(media[0].images[0].dataUrl.length > 6000, 'a typed tool image must survive the text preview limit');
  assert.equal(media[0].images[0].path, undefined, 'an inline read result cannot authorize a second file read');
  let trace = JSON.parse(readFileSync(traceFile));
  const option = name => trace.args[trace.args.indexOf(name) + 1];
  assert.equal(option('--resume'), originalId);
  assert.equal(option('--resume-session-at'), cutoff);
  assert.ok(trace.args.includes('--fork-session'));
  assert.equal(trace.prompt, 'follow up', 'CLI receives just the new question');
  assert.equal(requests.at(-1).allowRules, undefined, 'A new native session gets no standing permissions from its parent');
  const fork = sessions.at(-1);
  const forkId = fork.sessionId;
  assert.ok(forkId && forkId !== originalId);
  const forkFile = join(sessionDir, forkId + '.jsonl');
  assert.equal(fork.forked, true);
  assert.equal(resolve(fork.sessionFile), forkFile);
  assert.equal(readFileSync(sourceFile, 'utf8'), transcript);
  console.log('PASS fork flags, native prompt, new session identity and permission isolation');

  projects.projects[0].agentRulesNodeId = 'canvas-rules';
  assert.equal(await send(branch, 'follow up'), 'done');
  const withRules = JSON.parse(readFileSync(traceFile));
  assert.ok(withRules.args.includes('--fork-session'));
  assert.equal(withRules.prompt, 'AGENTS.md: include tests\n\n---\n\nfollow up');
  assert.equal(next.data.question, 'follow up');
  const ruledFork = sessions.at(-1);
  listed.push('sample/' + ruledFork.sessionId + '.jsonl');
  const originalNodes = graph.nodes;
  graph.nodes = graph.nodes.map(node => node === next ? { ...next, data: { ...next.data, response: 'done', agentSession: ruledFork } } : node);
  assert.equal(await adoptAgentTurn(next.id, ruledFork, next.data.question), true);
  const adopted = graph.nodes.find(node => node.id === next.id);
  assert.deepEqual(adopted.data.source, { question: 'follow up', response: 'done' });
  assert.equal((await previewAgentFollowup(next.id, model)).sessionId, ruledFork.sessionId);
  delete adopted.data.importSource.parentItemId;
  assert.equal((await previewAgentFollowup(next.id, model)).sessionId, ruledFork.sessionId, 'legacy anchors recover from the matching transport prompt');
  graph.nodes = originalNodes;
  delete projects.projects[0].agentRulesNodeId;

  const forkTurn = claudeCodeSessionConversation(readFileSync(forkFile, 'utf8')).build().nodes.at(-1);
  Object.assign(next.data, forkTurn.data, { agentSession: fork,
    approvals: [{ outcome: 'allowed-session', rule: 'claude:[{"toolName":"Fixture"}]' }] });
  const priorTail = next.data.importSource.itemIds.at(-1);
  assert.deepEqual(await route(), fresh, 'Re-answering this node cannot reuse the imported branch');
  const child = { id: 'later', data: { question: 'continue', response: '' } };
  graph.nodes.push(child);
  graph.edges.push({ source: next.id, target: child.id });
  listed.push('sample/' + forkId + '.jsonl');
  const continued = await agentOutbound(model, child.id);
  assert.equal(continued.continue, true);
  assert.equal(continued.expectedTailEntryId, priorTail);
  assert.equal(continued.forkEntryId, undefined);
  assert.equal(resolve(continued.sessionPath), forkFile);
  assert.equal(await send(continued, 'check permission', child.id), 'done');
  trace = JSON.parse(readFileSync(traceFile));
  assert.equal(option('--resume'), forkId);
  assert.ok(!trace.args.includes('--resume-session-at') && !trace.args.includes('--fork-session'));
  assert.equal(sessions.at(-1).sessionId, forkId);
  assert.ok(!sessions.at(-1).forked);
  assert.equal(approvals.length, 0, 'An unchanged native session can reuse its own approval');
  assert.equal(readFileSync(sourceFile, 'utf8'), transcript);
  // The same route has now gone stale, just as if another window had
  // continued the file between preview and dispatch.
  const advanced = readFileSync(forkFile, 'utf8');
  assert.equal(await send(continued, 'check permission', child.id), 'done');
  trace = JSON.parse(readFileSync(traceFile));
  assert.equal(option('--resume'), forkId);
  assert.equal(option('--resume-session-at'), priorTail);
  assert.ok(trace.args.includes('--fork-session'));
  assert.ok(sessions.at(-1).forked && sessions.at(-1).sessionId !== forkId);
  assert.equal(approvals.length, 1, 'A host-detected fork must ask again');
  assert.equal(readFileSync(forkFile, 'utf8'), advanced, 'The newer turns stay on the original branch');
  console.log('PASS native continuation and safe fork after the source transcript advanced');

  // The first continuation already holds this session, but the transcript
  // on disk still ends at the expected UUID when the competing run arrives.
  const anchor = JSON.parse(advanced.trim().split('\n').at(-1)).uuid;
  const current = { ...continued, expectedTailEntryId: anchor };
  const sibling = { id: 'competing', data: { question: 'check permission', response: '' } };
  graph.nodes.push(sibling);
  graph.edges.push({ source: next.id, target: sibling.id });
  const first = send(current, 'hold', child.id);
  try {
    const deadline = Date.now() + 5000;
    while (!existsSync(traceFile + '.ready') && Date.now() < deadline) await delay(10);
    assert.ok(existsSync(traceFile + '.ready'), 'First continuation did not start');
    assert.equal(await send(current, 'check permission', sibling.id), 'done');
    trace = JSON.parse(readFileSync(traceFile));
    assert.equal(option('--resume-session-at'), anchor);
    assert.ok(trace.args.includes('--fork-session'));
    assert.equal(approvals.length, 2);
  } finally {
    writeFileSync(traceFile + '.release', '');
    await first;
  }
  console.log('PASS concurrent continuations receive distinct sessions and approval scopes');
  await assert.rejects(send(branch, 'missing', child.id), /No message found for the requested entry/);
  await assert.rejects(send(branch, 'unsupported', child.id), /unknown option '--resume-session-at'/);
  console.log('PASS continuing the branch, preserving the original transcript and reporting CLI errors');
} finally {
  runtime?.shutdown();
  mock.restoreAll();
  if (dirname(resolve(scratch)) !== resolve(os.tmpdir()) || !basename(scratch).startsWith('td-claude-fork-')) throw new Error('Unexpected fixture directory');
  rmSync(scratch, { recursive: true, force: true });
}
