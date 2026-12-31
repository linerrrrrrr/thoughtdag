#!/usr/bin/env node
// Isolated integration checks: source routing, native resume, controls and transport.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'td-codex-workflow-'));
const storeStub = `export const useStore = {getState:()=>globalThis.graph,setState:p=>Object.assign(globalThis.graph,typeof p==='function'?p(globalThis.graph):p)};
  export const getCanvasStore=id=>globalThis.sessions?.get(id) ?? useStore;`;
const projectsStub = `export const useProjects={getState:()=>globalThis.projects,setState:p=>Object.assign(globalThis.projects,typeof p==='function'?p(globalThis.projects):p)};
  export const editProjectAgentSettings=async(id, edit)=>{const p=globalThis.projects.projects.find(p=>p.id===id);Object.assign(p,edit(p));};`;

try {
  const outfile = join(temp, 'workflow.mjs');
  await build({
    stdin: { contents: `export * from './lib/agents/agent-runtime'; export * from './lib/agents/http-bridge';
      export * from './lib/agents/canvas-settings'; export * from './lib/question-draft'; export * from './store/slices/llm';`, resolveDir: join(root, 'src'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'isolated-state', setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        let contents;
        // Mirror Vite's URL imports without loading a browser-only renderer in Node.
        if (args.path.endsWith('?url')) contents = 'export default ' + JSON.stringify(args.path.slice(0, -4));
        if (args.importer.endsWith('agent-runtime.ts') || args.importer.endsWith('canvas-settings.ts')) {
          if (args.path === '../../store') contents = storeStub;
          if (args.path === '../../store/projects') contents = projectsStub;
          if (args.path === '../canvas-workspace') contents = 'export const ensureCanvasWorkspace=(...args)=>globalThis.canvasWorkspace(...args);';
          if (args.path === '../ui-store') contents = `export const useUiStore={getState:()=>globalThis.ui}; export const toast=(...args)=>globalThis.notices.push(args);`;
          if (args.path === '../../i18n') contents = 'export const t=x=>x;';
          if (args.path === '../adapters') contents = `export const anyRunnerSessionConversation=async()=>globalThis.conversation;`;
          if (args.path === '../adapters/codex-appserver') contents = `export const appServerThreadConversation=()=>globalThis.conversation;`;
          if (args.path === './node-file-context') contents = `export const agentFileContext=async()=>({note:'',targets:[]}),finishAgentFileEdits=async()=>{},showAgentFilePreview=()=>false;`;
          if (args.path === '../node-files') contents = 'export const groupNodeFileEdits=()=>{},nodeAttachmentBytes=async att=>att.content;';
          if (args.path === '../persistence') contents = 'export const flushPendingWrites=async()=>{};';
          if (args.path === './canvas-node-tools') contents = 'export const createCanvasNodeTools=(_canvas,_node,question,messages)=>{globalThis.toolInput={question,messages};return {grantReferences(){}}};';
          if (args.path === './canvas-rules') contents = 'export const canvasAgentRules=id=>globalThis.readRules(id);';
          if (args.path === './harness-bridge') contents = `export const currentDshSession=()=>null;`;
        }
        if (args.importer.endsWith('http-bridge.ts') && args.path === '../embedded') contents = 'export const IN_HARNESS=false, IN_HARNESS_FRAME=false;';
        if (args.importer.endsWith('question-draft.ts')) {
          if (args.path === '../store') contents = storeStub;
          if (args.path === './ui-store') contents = `export const useUiStore={getState:()=>globalThis.ui};`;
        }
        if (args.importer.endsWith('llm.ts')) {
          if (args.path === '../prompt-queues') contents = 'export const pauseOwnerQueues=()=>{};';
          if (args.path === '../streaming') contents = `export const activeAbortControllers=new Map();
            export const runNodeGeneration=async(_set,_get,nodeId,request)=>globalThis.generated.push({nodeId,request});`;
          if (args.path === '../../lib/ui-store') contents = `export const useUiStore={getState:()=>globalThis.ui},toast=()=>{},recallSnapshot=()=>({recall:false});`;
          if (args.path === '../../lib/stale-judge') contents = 'export const shownStaleIds=()=>new Set();';
          if (args.path === '../../i18n') contents = 'export const t=x=>x,fmt=x=>x;';
        }
        if (args.importer.endsWith('condense-guard.ts')) {
          if (args.path === './ui-store') contents = `export const useUiStore={getState:()=>globalThis.ui},toast=()=>{};`;
          if (args.path === '../i18n') contents = 'export const t=x=>x;';
        }
        if (args.importer.endsWith('context-builder.ts') && args.path === '../lib/attachments') {
          contents = 'export const attachmentFingerprint=a=>a.id;';
        }
        if (contents) return { path: `${args.importer}:${args.path}`, namespace: 'test-state', pluginData: contents };
      });
      b.onLoad({ filter: /.*/, namespace: 'test-state' }, args => ({ contents: args.pluginData, loader: 'js' }));
    } }],
  });
  globalThis.ui = { condenseRun: { status: 'idle' }, selectedModel: 'api/global' };
  globalThis.notices = [];
  globalThis.graph = { nodes: [], edges: [] };
  globalThis.projects = { activeId: 'canvas', projects: [{ id: 'canvas' }] };
  globalThis.localStorage = { getItem: key => key === 'thoughtdag:managed-document-namespace' ? '11111111-1111-4111-8111-111111111111' : null };
  globalThis.window = { dispatchEvent() {}, addEventListener() {}, location: { origin: 'http://localhost' } };
  const { deriveFollowupModel, agentOutbound, previewAgentFollowup, sessionAllowRules, agentCallStream,
    canSteerAgentNode, steerAgentNode, sendPromptGuidance, requestAgentStop, adoptAgentTurn, installAgentsHttpBridge,
    createQuestionDraft, createLlmSlice, agentDirectories, agentPermission, addAgentDirectory, removeAgentDirectory, setGuardMode } = await import(pathToFileURL(outfile));
  const sid = '11111111-1111-4111-8111-111111111111';
  const source = (id, cwd = 'D:\\source') => ({ id, data: { question: `q-${id}`, response: `a-${id}`, responses: [`a-${id}`], responseIndex: 0,
    importSource: { runner: 'codex', sessionId: sid, itemIds: [id], cwd }, source: { question: `q-${id}`, response: `a-${id}` }, isLoading: false } });
  const workspace = 'D:\\Canvas Files\\Notes\\.thoughtdag\\work';
  const otherWorkspace = 'D:\\Canvas Files\\Research\\.thoughtdag\\work';
  globalThis.canvasWorkspace = async (id, purpose) => {
    assert.equal(purpose, 'agent', 'All local runtimes must use the work directory');
    return id === 'canvas' ? workspace : id === 'another' ? otherWorkspace : null;
  };
  let deliver;
  const sent = [], aborted = [], steered = [];
  window.desktopAgents = {
    models: async () => ({ installed: true, models: [{ provider: 'codex', id: 'native-model', name: 'native' }], default: 'codex/native-model' }),
    workspace: async () => { throw new Error('Codex must not use a legacy agent folder'); },
    guardWrite: async () => true,
    writeMaterials: async () => ({ dir: null, written: [] }),
    onEvent: cb => { deliver = cb; },
    abort: async id => { aborted.push(id); return true; },
    steer: async (id, prompt) => { steered.push([id, prompt]); return true; },
    run: async req => {
      sent.push(req);
      const runId = `run-${sent.length}`;
      deliver({ runId, event: { type: 'session', sessionId: sid, sessionFile: null, cwd: req.cwd } });
      deliver({ runId, event: { type: 'fs_changes', added: ['external.txt'] } });
      if (!req.prompt.endsWith('wait')) deliver({ runId, event: { type: 'run_end', how: 'end', text: 'completed' } });
      return runId;
    },
  };
  const parent = source('parent');
  assert.equal(deriveFollowupModel(parent.data, 'api/chat'), 'codex/codex/default', 'Codex imports cannot silently become API chats');
  assert.equal(deriveFollowupModel({ ...parent.data, model: 'api/chosen' }, 'codex/codex/native-model'), 'api/chosen', 'an explicit user model pin wins');
  assert.equal(deriveFollowupModel(parent.data, 'codex/codex/chosen'), 'codex/codex/chosen');
  assert.equal(deriveFollowupModel({ question: 'ordinary' }, 'api/global'), undefined, 'ordinary questions retain global selection');

  // A continuation is a new empty node; it performs no transport work until
  // that node is explicitly sent after creation by a wire drag.
  let historyWrites = 0;
  globalThis.generated = [];
  const setGraph = patch => Object.assign(graph, typeof patch === 'function' ? patch(graph) : patch);
  Object.assign(graph, createLlmSlice(setGraph, () => graph, {}), { pushHistory: () => { historyWrites++; }, logEvent() {} });
  parent.position = { x: 100, y: 100 }; parent.height = 700; parent.width = 520;
  Object.assign(parent.data, { detailLevel: 'full', isCollapsed: false, layoutDirection: 'vertical', edgeRouteDefault: 'curve', attachments: [], highlights: [], roleMode: 'inherit' });
  parent.selected = true;
  graph.nodes = [parent]; graph.edges = [];
  const draftId = createQuestionDraft({ parentId: 'parent', position: { x: 600, y: 250 } });
  const draft = graph.nodes.find(node => node.id === draftId);
  assert.ok(draft);
  assert.equal(draft.width, parent.width, 'the new draft takes its source width');
  assert.equal(graph.nodes[0].width, 520, 'creating a follow-up preserves the parent width');
  assert.equal(draft.data.question, ''); assert.equal(draft.data.response, '');
  assert.equal(draft.data.isLoading, false); assert.equal(draft.data.isEditing, true);
  assert.equal(draft.data.questionEditor, 'canvas');
  assert.equal(draft.data.model, 'codex/codex/default');
  assert.equal(draft.data.layoutDirection, 'vertical'); assert.equal(draft.data.edgeRouteDefault, 'curve');
  assert.deepEqual(draft.position, { x: 600, y: 250 });
  assert.deepEqual(graph.selectedNodeIds, [draftId]); assert.equal(graph.nodes[0].selected, false);
  assert.equal(historyWrites, 2); assert.equal(generated.length, 0); assert.equal(sent.length, 0);
  assert.equal((await agentOutbound(draft.data.model, draftId)).continue, undefined, 'legacy imported provenance alone does not resume a session');
  parent.data.agentSession = { runtime: 'codex', sessionId: sid, sessionFile: null, cwd: 'D:\\source' };
  assert.deepEqual(await agentOutbound(draft.data.model, draftId), { cwd: workspace }, 'imported sessions cannot redirect Codex to the source directory');
  parent.data.agentSession.cwd = workspace;
  assert.deepEqual(await agentOutbound(draft.data.model, draftId), { cwd: workspace, sessionId: sid, sessionPath: sid, continue: true });
  parent.data.isLoading = true;
  assert.equal((await agentOutbound(draft.data.model, draftId)).continue, undefined, 'an active source turn is not resumed');
  parent.data.isLoading = false;
  graph.edges[0].selected = true;
  draft.width = 902;
  const branchId = createQuestionDraft({ parentId: 'parent', editor: 'panel' });
  const branch = graph.nodes.find(node => node.id === branchId);
  assert.equal(branch.width, parent.width, 'another branch width does not affect the new continuation');
  assert.equal(branch.data.questionEditor, 'panel');
  assert.deepEqual(graph.edges.at(-1).data, {});
  assert.equal(graph.edges.some(edge => edge.selected), false, 'creating a draft clears edge selection too');
  // A passage is ordinary visible question content, sent with this turn.
  const passageQuestion = '> SELECTED_PASSAGE\n\nExplain the selection';
  await graph.editQuestion(branchId, passageQuestion);
  assert.equal(generated.length, 1);
  assert.equal(generated[0].nodeId, branchId, 'sending the draft fills that node without creating another turn');
  assert.equal(graph.nodes.length, 3);
  assert.ok(generated[0].request.messages.some(message => message.content.includes('SELECTED_PASSAGE')), 'the selected passage reaches the generated request');
  assert.equal(generated[0].request.messages.at(-1).content, passageQuestion);
  ui.condenseRun.status = 'building';
  assert.equal(createQuestionDraft({ parentId: 'parent' }), null, 'the graph build lock blocks draft creation');
  ui.condenseRun.status = 'idle';
  assert.equal(createQuestionDraft({ parentId: 'missing' }), null);
  assert.equal(graph.nodes.length, 3);

  const child = { id: 'child', data: { question: 'follow', response: '', responses: [], responseIndex: -1, isLoading: true } };
  graph.nodes = [parent, source('other', 'C:\\elsewhere'), child];
  graph.edges = [{ source: 'parent', target: 'child' }];
  const resumed = await agentOutbound('codex/codex/default', 'child');
  assert.deepEqual(resumed, { cwd: workspace, sessionId: sid, sessionPath: sid, continue: true });
  child.data.responses = ['previous child answer'];
  assert.deepEqual(await agentOutbound('codex/codex/default', 'child'), { cwd: workspace },
    'Only the first send of a child may continue its parent session');
  child.data.responses = [];
  graph.edges[0].data = { isAssociation: true };
  assert.deepEqual(await agentOutbound('codex/codex/default', 'child'), { cwd: workspace });
  delete graph.edges[0].data;
  graph.edges.push({ source: 'other', target: 'child', data: { isAssociation: true } });
  assert.deepEqual(await agentOutbound('codex/codex/default', 'child'), resumed);
  graph.edges[1].target = 'parent';
  assert.deepEqual(await agentOutbound('codex/codex/default', 'child'), { cwd: workspace }, 'native history may contain a converted ancestor');
  graph.edges.pop();
  Object.assign(parent.data, { rolePrompt: 'Retired upstream role', roleMode: 'set-next' });
  Object.assign(child.data, { rolePrompt: 'Retired child role', roleMode: 'reset', roleSourceNodeId: 'parent' });
  assert.deepEqual(await agentOutbound('codex/codex/default', 'child'), resumed, 'legacy roles cannot force a compiled branch');
  delete parent.data.rolePrompt; delete parent.data.roleMode;
  delete child.data.rolePrompt; delete child.data.roleMode; delete child.data.roleSourceNodeId;
  assert.deepEqual(await previewAgentFollowup('parent', 'codex/codex/default'), resumed);
  assert.equal((await previewAgentFollowup('parent', 'codex/codex/default', { hasAttachments: true })).continue, undefined);
  assert.equal((await previewAgentFollowup('parent', 'codex/codex/default', { hasReferences: true })).continue, undefined);
  parent.data.agentSession.cwd = workspace.replaceAll('\\', '/').toUpperCase() + '/';
  assert.equal((await agentOutbound('codex/native-model', 'child')).continue, true, 'Windows separators/case do not break native resume');
  projects.projects[0].agentCwd = 'D:\\different';
  assert.deepEqual(await agentOutbound('codex/native-model', 'child'), resumed, 'previously selected paths do not override the canvas folder');
  assert.equal((await agentOutbound('pi/native-model', 'child')).cwd, workspace, 'legacy working directories cannot redirect Pi');
  projects.activeId = 'another';
  assert.deepEqual(await agentOutbound('codex/native-model', 'child'), { cwd: otherWorkspace }, 'another canvas cannot resume this workspace session');
  projects.activeId = 'canvas';
  delete projects.projects[0].agentCwd;
  assert.equal((await previewAgentFollowup('parent', 'codex/codex/default', { hasContextChanges: true })).continue, undefined, 'changed context starts a fresh compiled request');
  parent.data.response = 'edited answer';
  assert.equal((await agentOutbound('codex/native-model', 'child')).continue, undefined, 'edited context must actually reach the agent');
  parent.data.response = parent.data.source.response;
  graph.nodes.push({ id: 'rules', data: { importSource: { sessionId: 'unrelated' }, approvals: [{ outcome: 'allowed-session', rule: 'codex:danger' }] } });
  parent.data.approvals = [{ outcome: 'allowed-session', rule: 'codex:read' }];
  assert.deepEqual(sessionAllowRules('codex', resumed, graph.nodes), ['codex:read']);
  assert.deepEqual(sessionAllowRules('codex', { cwd: resumed.cwd }, graph.nodes), [], 'fresh branches inherit no session-wide authorizations');

  const callbackModels = [];
  const messages = [{ role: 'assistant', content: 'history should stay native' }, { role: 'user', content: 'next' }];
  assert.equal(await agentCallStream(messages, () => {}, undefined, undefined,
    { onRerouted: (_from, to) => callbackModels.push(to), onAgentChanges: () => assert.fail('Legacy host directory scans must not attach external files') }, 'codex/codex/default', resumed, 'child'), 'completed');
  assert.equal(sent[0].prompt, 'next');
  assert.equal(sent[0].sessionPath, undefined, 'legacy route alone cannot prove a native history prefix');
  assert.equal(sent[0].codexHistory.items[0].role, 'assistant');
  assert.equal(sent[0].codexHistory.items[0].content[0].text, 'history should stay native');
  assert.equal(sent[0].allowRules, undefined, 'fresh materialization inherits no previous session permission');
  assert.deepEqual(callbackModels, ['codex/codex/native-model'], 'provenance records the actual configured model');
  await agentCallStream(messages, () => {}, undefined, undefined, undefined, 'codex/native-model', { cwd: 'D:\\source' }, 'child');
  assert.equal(sent[1].prompt, 'next', 'native current input never concatenates previous messages');
  assert.equal(sent[1].cwd, workspace, 'even a stale explicit route cannot change the dispatched Codex directory');
  assert.deepEqual(sent[1].codexHistory.items, sent[0].codexHistory.items);
  assert.equal(sent[1].sessionPath, undefined);

  const preCancelled = new AbortController(); preCancelled.abort();
  const beforeCancel = sent.length;
  await assert.rejects(agentCallStream(messages, () => {}, preCancelled.signal, undefined, undefined, 'codex/native-model', resumed, 'child'), e => e.name === 'AbortError');
  assert.equal(sent.length, beforeCancel, 'an already stopped request never dispatches');
  assert.equal(sent[0].nativePermissions, true, 'a canvas without a permission override uses the native runtime settings');
  assert.deepEqual(sent[0].additionalDirectories, [], 'imported directories are not automatically granted');
  assert.equal(sent[0].codexWorkspace.permissionMode, 'native');
  projects.projects[0].agentGuard = { mode: 'ask', allow: [] };
  window.desktopAgents.guardWrite = async () => { throw new Error('Codex must not write canvas configuration into its working directory'); };
  for (const id of [null, 'unavailable']) {
    projects.activeId = id;
    assert.equal(await agentOutbound('codex/native-model', 'child'), undefined);
    await assert.rejects(agentCallStream(messages, () => {}, undefined, undefined, undefined, 'codex/native-model', resumed, 'child'), /No working directory/);
    assert.equal(sent.length, beforeCancel, 'a missing canvas folder blocks the run even when a route is supplied');
  }
  projects.activeId = 'canvas';

  const controller = new AbortController();
  const waitUntil = async (ready) => { const deadline = Date.now() + 2000; while (!ready() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5)); };
  const approvalRequests = [];
  const running = agentCallStream([{ role: 'user', content: 'wait' }], () => {}, controller.signal, undefined,
    { onApproval: request => approvalRequests.push(request) }, 'codex/native-model', resumed, 'child');
  await waitUntil(() => canSteerAgentNode('child'));
  assert.equal(canSteerAgentNode('child'), true);
  assert.equal(sent.at(-1).codexWorkspace.permissionMode, 'ask', 'canvas approval settings go directly to the native runtime');
  deliver({ runId: 'run-3', event: { type: 'question', id: 'approval-fixture', kind: 'confirm', title: 'command needs approval', message: 'npm test', reason: 'Need to run the tests.', rule: 'codex:cmd:npm test' } });
  assert.equal(approvalRequests[0].toolName, 'codex');
  assert.equal(approvalRequests[0].query, 'npm test');
  assert.equal(approvalRequests[0].reason, 'Need to run the tests.');
  assert.equal(approvalRequests[0].channel.runId, 'run-3');
  await steerAgentNode('child', '  focus on tests  ');
  assert.equal(child.data.question, 'follow', 'state updates do not mutate previous node objects');
  assert.equal(graph.nodes.find(n => n.id === 'child').data.question, 'follow\n\nfocus on tests');
  assert.deepEqual(steered.at(-1), ['run-3', 'focus on tests']);
  window.desktopAgents.steer = async () => { throw new Error('not active'); };
  await assert.rejects(steerAgentNode('child', 'retain this draft'), /not active/);
  assert.equal(graph.nodes.find(n => n.id === 'child').data.question.includes('retain this draft'), false);
  controller.abort();
  await assert.rejects(running, e => e.name === 'AbortError');
  assert.deepEqual(aborted, ['run-3']);
  assert.equal(canSteerAgentNode('child'), false);
  window.desktopAgents.abort = async () => false;
  const stopRetry = agentCallStream([{ role: 'user', content: 'wait' }], () => {}, undefined, undefined, undefined, 'codex/native-model', resumed, 'child');
  await waitUntil(() => canSteerAgentNode('child'));
  assert.equal(requestAgentStop('child'), true);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(canSteerAgentNode('child'), true, 'a rejected stop retains the active control handle');
  assert.equal(notices.at(-1)[1], 'agent.stopFailed');
  window.desktopAgents.abort = async () => true;
  assert.equal(requestAgentStop('child'), true, 'Stop can be retried without a new AbortController');
  await assert.rejects(stopRetry, e => e.name === 'AbortError');

  // A native Windows rollout must be adopted even if root and file casing
  // and separators differ. The augmented question remains the user's work.
  window.desktopSessions = { roots: async () => [{ key: 'codex-sessions', path: 'C:\\Users\\A\\.codex\\sessions' }], read: async (_root, rel) => {
    assert.equal(rel, '2026/rollout.jsonl'); return 'session contents';
  } };
  globalThis.conversation = { sessionId: sid, build: () => ({ nodes: [source('native')], edges: [] }) };
  assert.equal(await adoptAgentTurn('child', { runtime: 'codex', sessionId: sid, sessionFile: 'c:/users/a/.codex/sessions/2026/rollout.jsonl', cwd: 'D:\\source' }, 'follow\n\nfocus on tests'), true);
  assert.equal(graph.nodes.find(n => n.id === 'child').data.question, 'follow\n\nfocus on tests');
  window.desktopSessions.codexThreadRead = async id => { assert.equal(id, sid); return { id: sid, turns: [] }; };
  assert.equal(await adoptAgentTurn('child', { runtime: 'codex', sessionId: sid, sessionFile: null, cwd: 'D:\\source' }, 'follow\n\nfocus on tests'), true, 'a native thread without a rollout uses thread/read');
  // The same request on five ruler wires must identify five different subjects,
  // even when the upstream answer explicitly recommends starting with the first.
  const subjects = ['未来分量分类', '未来分量回归', '斜率方向分类', '斜率回归', '斜率与加速度联合回归'];
  const highlights = subjects.map((text, index) => ({ id: 'topic-' + index, text }));
  const table = subjects.map((text, index) => '| 0' + (index + 1) + ' | ' + text + ' |').join('\n');
  const response = '| ID | Task |\n|---|---|\n' + table + '\n\nStart with 01 未来分量分类 and defer the rest.';
  graph.nodes = [{ ...parent, data: { ...parent.data, response, responses: [response], highlights, highlightMode: 'tag' } }];
  graph.edges = [];
  const fingerprints = new Set();
  for (const [index, mark] of highlights.entries()) {
    const sourceHandle = 'ruler/text//' + mark.id + '/0';
    const id = createQuestionDraft({ parentId: parent.id, sourceHandle, position: { x: 800, y: index * 600 } });
    const prompt = '执行设计';
    await graph.editQuestion(id, prompt);
    const { request } = generated.at(-1);
    assert.equal(request.messages.at(-2).canvasSource.highlightHandle, sourceHandle);
    await agentCallStream(request.messages, () => {}, undefined, undefined, undefined, 'codex/native-model', undefined, id);
    const payload = sent.at(-1);
    assert.equal(payload.prompt, prompt);
    const focus = payload.codexHistory.items.at(-1);
    assert.equal(focus.role, 'user');
    assert.match(focus.content[0].text, /^\[Branch focus\]/);
    assert.equal(JSON.parse(focus.content[0].text.split('\n').at(-1)).selected, mark.text);
    assert.ok(payload.codexHistory.items.some(item => item.role === 'assistant' && item.content[0].text.includes('Start with 01')));
    fingerprints.add(payload.codexHistory.fingerprint);
    const target = graph.nodes.find(n => n.id === id);
    Object.assign(target.data, { isLoading: false, response: 'OLD_ANSWER', responses: ['OLD_ANSWER'],
      responseIndex: 0, highlightPrompts: ['OLD_FOCUS'], agentSession: { runtime: 'codex', sessionId: sid } });
    await graph.editQuestion(id, prompt);
    const repeated = generated.at(-1).request;
    assert.notEqual(repeated, request);
    await agentCallStream(repeated.messages, () => {}, undefined, undefined, undefined, 'codex/native-model', undefined, id);
    assert.deepEqual(sent.at(-1).codexHistory.items, payload.codexHistory.items);
    assert.equal(sent.at(-1).codexHistory.base, undefined);
    assert.doesNotMatch(JSON.stringify(sent.at(-1)), /OLD_ANSWER|OLD_FOCUS/);
  }
  assert.equal(fingerprints.size, 5);
  console.log('PASS five highlight branches carry distinct targets through draft creation, submission and Codex history');

  graph.nodes = [{ ...source('fresh'), data: { ...source('fresh').data, importSource: undefined, source: undefined,
    agentSession: { runtime: 'codex', sessionId: sid, sessionFile: null, cwd: workspace } } }];
  graph.edges = [];
  assert.equal((await previewAgentFollowup('fresh', 'codex/codex/default')).continue, true, 'acknowledged sessions remain usable before a rollout is available');

  const project = projects.projects[0];
  project.agentGuard = { mode: 'auto', allow: ['D:/private'] };
  project.agentCwd = 'D:/legacy';
  assert.equal(agentPermission(project, 'codex'), 'auto');
  assert.equal(agentPermission(project, 'pi'), 'ask', 'Pi keeps asking for unsupported legacy auto mode');
  assert.deepEqual(agentDirectories(project), [], 'legacy selections and Pi location grants do not authorize all runtimes');
  assert.equal(await addAgentDirectory('canvas', 'relative'), 'invalid');
  assert.equal(await addAgentDirectory('canvas', workspace), 'duplicate');
  assert.equal(await addAgentDirectory('canvas', 'D:/Canvas Files/Notes/'), 'duplicate');
  assert.equal(await addAgentDirectory('canvas', '"D:\\Additional Files"'), 'added');
  assert.equal(await addAgentDirectory('canvas', 'd:/additional files/'), 'duplicate');
  assert.equal(await addAgentDirectory('canvas', 'D:/Other'), 'added');
  const folders = ['D:\\Additional Files', 'D:/Other'];
  await removeAgentDirectory('canvas', workspace);
  assert.deepEqual(agentDirectories(project), folders);
  const shared = { ...project.agentWorkspaceRevisions };
  await setGuardMode('native', 'codex', 'canvas');
  await setGuardMode('allow', 'claude-code', 'canvas');
  await setGuardMode('auto', 'pi', 'canvas');
  assert.notEqual(project.agentWorkspaceRevisions.codex, shared.codex);
  assert.equal(project.agentWorkspaceRevisions.pi, shared.pi);
  assert.equal((await previewAgentFollowup('fresh', 'codex/codex/default')).continue, undefined, 'a new workspace cannot resume old permissions');
  const guardWrites = [];
  window.desktopAgents.guardWrite = async (cwd, config) => { guardWrites.push({ cwd, config }); return true; };
  for (const [model, mode] of [['codex/native-model', 'native'], ['pi/provider/model', 'ask'], ['claude/provider/model', 'allow']]) {
    await agentCallStream(messages, () => {}, undefined, undefined, undefined, model, resumed);
    const request = sent.at(-1);
    assert.equal(request.cwd, workspace);
    assert.equal(request.canvasFileScope.canvasId, 'canvas');
    assert.deepEqual(request.additionalDirectories, folders);
    assert.equal(request.permissionMode, mode);
    assert.equal(request.nativePermissions, mode === 'native');
    assert.equal(request.sessionPath, undefined, 'a stale route is rejected at dispatch');
  }
  assert.deepEqual(guardWrites, [{ cwd: workspace, config: { mode: 'ask', allow: ['D:/private'] } }], 'only Pi owns live location approvals');

  // Rules are scoped to an explicitly bound canvas node, even with multiple
  // shared working directories. The rule text itself grants no node access.
  project.agentRulesNodeId = 'rules';
  graph.nodes.find(node => node.id === 'fresh').data.nodeNumber = 12;
  const rule = 'Canvas AGENTS.md\nCheck #42 before editing.';
  graph.nodes.push({ id: 'unanswered', data: { question: 'next', response: '', responses: [] } });
  const withRules = (model, route, callbacks, target = 'fresh') =>
    agentCallStream(messages, () => {}, undefined, undefined, callbacks, model, route, target);
  let reads = 0;
  globalThis.readRules = async id => { assert.equal(id, 'canvas'); reads++; return rule; };
  await agentCallStream(messages, () => {}, undefined, undefined, undefined, 'codex/native-model', undefined);
  const bare = sent.at(-1);
  assert.equal(reads, 0, 'non-node calls do not read canvas rules');
  let dispatch;
  await withRules('codex/native-model', undefined, { onDispatch: payload => { dispatch = payload; } });
  const ruled = sent.at(-1);
  assert.equal(ruled.canvasFileScope.nodeNumber, 12);
  assert.equal(bare.canvasFileScope.nodeNumber, undefined);
  assert.equal(ruled.instructions, rule);
  assert.deepEqual(ruled.additionalDirectories, folders);
  assert.equal(ruled.cwd, workspace);
  assert.equal(ruled.prompt, 'next');
  assert.deepEqual(ruled.codexHistory.items, bare.codexHistory.items);
  assert.notEqual(ruled.codexHistory.fingerprint, bare.codexHistory.fingerprint);
  assert.deepEqual(dispatch.messages, [{ role: 'system', content: rule }, ...messages]);
  assert.deepEqual(globalThis.toolInput, { question: 'q-fresh', messages });
  assert.equal(messages.length, 2, 'the question and caller-owned messages are unchanged');
  const wire = { role: 'user', content: 'prior saved version', canvasSource: { layer: 'material', nodeId: 'rules', part: 'question' } };
  const other = { ...wire, content: 'separate notes', canvasSource: { ...wire.canvasSource, nodeId: 'notes' } };
  await agentCallStream([wire, other, ...messages], () => {}, undefined, [], { onDispatch: p => { dispatch = p; } }, 'codex/native-model', undefined, 'fresh');
  assert.deepEqual(dispatch.messages, [{ role: 'system', content: rule }, other, ...messages]);
  assert.deepEqual(globalThis.toolInput.messages, [wire, other, ...messages]);
  for (const [model, runtime] of [['pi/provider/model', 'pi'], ['claude/provider/model', 'claude-code']]) {
    await withRules(model);
    const fresh = sent.at(-1);
    assert.equal(fresh.canvasFileScope.nodeNumber, 12);
    assert.ok(fresh.prompt.includes('history should stay native'));
    assert.equal(fresh.prompt.split(rule).length, 2, 'fresh requests receive the rules once');
    assert.ok(fresh.prompt.endsWith('\n\n---\n\nnext'));
    const route = { ...resumed, workspaceRevision: project.agentWorkspaceRevisions[runtime] };
    await withRules(model, route);
    assert.equal(sent.at(-1).sessionPath, undefined, 'An answered target rejects even a supplied continuation route');
    assert.equal(sent.at(-1).prompt, fresh.prompt, 'Answering again recompiles the same upstream context');
    await withRules(model, route, undefined, 'unanswered');
    assert.equal(sent.at(-1).sessionPath, resumed.sessionPath);
    assert.equal(sent.at(-1).prompt, rule + '\n\n---\n\nnext', 'resumed text sessions refresh rules without replaying history');
    assert.deepEqual(sent.at(-1).additionalDirectories, folders);
  }
  // Text sessions record the transport prefix in their native transcript.
  // Only the matching prompt may be adopted as the original canvas question.
  const originalQuestion = 'First section\n\n---\n\nSecond section';
  graph.nodes[0].data.question = originalQuestion;
  const piSession = {};
  const piCallbacks = { onAgentSession: session => Object.assign(piSession, session) };
  await agentCallStream([{ role: 'user', content: originalQuestion }], () => {}, undefined, undefined, piCallbacks, 'pi/provider/model', undefined, 'fresh');
  assert.match(piSession.canvasRulesPromptHash, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(piSession).includes('AGENTS.md'));
  piSession.sessionFile = 'D:/pi/fixture.jsonl';
  window.desktopSessions = { roots: async () => [{ key: 'pi-sessions', path: 'D:/pi' }], read: async () => 'fixture' };
  const piTurn = (question, response) => ({ data: {
    question, response, source: { question, response }, importSource: { runner: 'pi', sessionId: sid, itemIds: [response] },
  } });
  const sameSuffix = piTurn('unrelated\n\n---\n\n' + originalQuestion, 'unrelated');
  const piTurns = [piTurn(sent.at(-1).prompt, 'answer'), sameSuffix];
  piTurns[0].data.reasoningTokens = [42];
  Object.assign(graph.nodes[0].data, { isLoading: true, responses: ['Old version'], responseIndex: 0, reasoningTokens: [17] });
  globalThis.conversation = { sessionId: sid, build: () => ({ nodes: piTurns, edges: [] }) };
  assert.equal(await adoptAgentTurn('fresh', piSession, originalQuestion), true);
  assert.deepEqual(graph.nodes[0].data.reasoningTokens, [17, 42]);
  graph.nodes[0].data.isLoading = false;
  assert.deepEqual(graph.nodes[0].data.source, { question: originalQuestion, response: 'answer' });
  assert.equal(graph.nodes[0].data.question, originalQuestion);
  assert.ok(piTurns[0].data.source.question.includes(rule), 'the native transcript is unchanged');
  globalThis.readRules = async () => '';
  await withRules('pi/provider/model', undefined, piCallbacks);
  assert.equal(piSession.canvasRulesPromptHash, undefined, 'a later turn without rules clears the old marker on merge');
  piSession.sessionFile = 'D:/pi/fixture.jsonl';
  assert.equal(await adoptAgentTurn('fresh', piSession, originalQuestion), true);
  assert.deepEqual(graph.nodes[0].data.source, sameSuffix.data.source, 'ordinary source messages retain their original text');
  await withRules('codex/native-model');
  assert.equal(sent.at(-1).codexHistory.fingerprint, bare.codexHistory.fingerprint);
  const beforeRuleErrors = sent.length;
  const ruleNode = { id: 'rules', data: { stepKind: 'markdown', question: rule } };
  graph.nodes.push(ruleNode);
  globalThis.readRules = async () => rule;
  const writeGuard = window.desktopAgents.guardWrite;
  window.desktopAgents.guardWrite = async () => { ruleNode.data.archived = true; return true; };
  await assert.rejects(withRules('pi/provider/model'), error => error.name === 'AbortError');
  window.desktopAgents.guardWrite = writeGuard;
  graph.nodes.pop();
  globalThis.readRules = async () => { throw new Error('Rule file unavailable'); };
  await assert.rejects(withRules('codex/native-model'), /Rule file unavailable/);
  globalThis.readRules = async () => { project.agentRulesAttachmentId = 'replacement'; return rule; };
  await assert.rejects(withRules('codex/native-model'), error => error.name === 'AbortError');
  delete project.agentRulesAttachmentId;
  globalThis.readRules = async () => { project.agentRulesNodeId = 'different'; return rule; };
  await assert.rejects(withRules('codex/native-model'), error => error.name === 'AbortError');
  globalThis.readRules = async () => { projects.activeId = 'another'; return rule; };
  await assert.rejects(withRules('codex/native-model'), error => error.name === 'AbortError');
  assert.equal(sent.length, beforeRuleErrors, 'unreadable rules and stale canvas bindings cannot dispatch');
  projects.activeId = 'canvas';
  delete project.agentRulesNodeId;
  console.log('PASS canvas rules, history identity, continuation, tool scope and canvas isolation');

  await removeAgentDirectory('canvas', 'd:/OTHER');
  assert.deepEqual(agentDirectories(project), [folders[0]]);
  assert.notEqual(project.agentWorkspaceRevisions.pi, shared.pi);
  projects.projects.push({ id: 'another' });
  projects.activeId = 'another';
  assert.equal(await addAgentDirectory('canvas', 'D:/late-pick'), 'unavailable');
  await setGuardMode('allow', 'codex', 'canvas');
  assert.equal(agentPermission(projects.projects[1], 'codex'), 'native');
  await agentCallStream(messages, () => {}, undefined, undefined, undefined, 'pi/provider/model', resumed);
  assert.equal(sent.at(-1).cwd, otherWorkspace);
  assert.deepEqual(sent.at(-1).additionalDirectories, []);
  assert.equal(sent.at(-1).permissionMode, 'native');

  // A copied graph may reuse every node id. Dispatch, steering, queue
  // guidance and stop still address the original native turn.
  globalThis.sessions = new Map(['canvas', 'another'].map(id => {
    const state = { nodes: [{ id: 'copy', data: { question: id, isLoading: true, attachments: [] } }], edges: [] };
    return [id, { getState: () => state, setState: update => Object.assign(state, update(state)) }];
  }));
  const runIn = id => agentCallStream([{ role: 'user', content: 'wait' }], () => {}, undefined, undefined,
    { queueRun: { projectId: id, nodeId: 'copy', runId: 'queue-' + id, versionKey: 'v' } }, 'codex/native-model', undefined, 'copy');
  const first = runIn('canvas');
  await waitUntil(() => canSteerAgentNode('copy', 'canvas'));
  const firstId = 'run-' + sent.length;
  assert.equal(sent.at(-1).cwd, workspace);
  assert.equal(sent.at(-1).canvasFileScope.canvasId, 'canvas');
  assert.equal(canSteerAgentNode('copy'), false);
  const second = runIn('another');
  await waitUntil(() => canSteerAgentNode('copy'));
  const secondId = 'run-' + sent.length;
  assert.equal(sent.at(-1).cwd, otherWorkspace);
  window.desktopAgents.steer = async (id, text) => { steered.push([id, text]); return true; };
  await steerAgentNode('copy', 'only on the first', 'canvas');
  assert.deepEqual(steered.at(-1), [firstId, 'only on the first']);
  assert.equal(sessions.get('canvas').getState().nodes[0].data.question, 'canvas\n\nonly on the first');
  assert.equal(sessions.get('another').getState().nodes[0].data.question, 'another');
  window.desktopAgents.guidanceSend = async request => request;
  const target = { projectId: 'canvas', nodeId: 'copy', runId: 'queue-canvas', versionKey: 'v' };
  assert.equal((await sendPromptGuidance({ requestId: 'guide', target }, 'next', [], () => true)).nativeRunId, firstId);
  window.desktopAgents.abort = async id => { aborted.push(id); return true; };
  assert.equal(requestAgentStop('copy'), true);
  await assert.rejects(second, e => e.name === 'AbortError');
  assert.equal(aborted.at(-1), secondId);
  assert.equal(canSteerAgentNode('copy', 'canvas'), true);
  deliver({ runId: firstId, event: { type: 'run_end', how: 'end', text: 'first finished' } });
  assert.equal(await first, 'first finished');
  delete globalThis.sessions;
  console.log('PASS copied node identities isolate dispatch, guidance, steer, stop and completion across canvases');

  // HTTP controls preserve server error details, and file links use the same host.
  delete window.desktopAgents;
  globalThis.fetch = async (url, init) => ({ ok: !url.endsWith('/steer'), status: 409, json: async () => init?.method === 'POST' ? { error: 'turn already finished' } : { codex: 'available' } });
  assert.equal(await installAgentsHttpBridge('/api'), true);
  assert.equal(typeof window.desktopLocal.open, 'function');
  await assert.rejects(window.desktopAgents.steer('run', 'hello'), /turn already finished/);
  delete window.desktopAgents;
  assert.equal(await installAgentsHttpBridge('https://remote.invalid/api'), true);
  assert.equal(await addAgentDirectory('another', 'D:/private'), 'unavailable');
  await assert.rejects(window.desktopAgents.run({ additionalDirectories: ['D:/private'] }), /local or same-origin/);
  console.log('PASS: Codex source model, node cwd/native resume, explicit context branches, session permissions, actual model provenance, early/active stop, accepted/rejected steering, Windows adoption, HTTP diagnostics and file bridge.');
} finally {
  if (dirname(resolve(temp)) !== resolve(tmpdir()) || !basename(temp).startsWith('td-codex-workflow-')) throw new Error('Unexpected test cleanup path');
  rmSync(temp, { recursive: true, force: true });
}
