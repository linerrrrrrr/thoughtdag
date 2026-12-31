#!/usr/bin/env node
// Regression fixtures for public activity, delivery races, and terminal flushes.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chatStreamForwarder, imageEvents } from '../runtime/chat-media.mjs';
import { pixel as png } from './fixtures/chat-media.mjs';
import { splitToolOutput } from '../runtime/agents/codex-tool-activity.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'td-activity-'));
const uiStub = `export const useUiStore={getState:()=>({selectedModel:'codex/model',recallEnabled:false,memoryEnabled:!!globalThis.backgroundReads})}; export const toast=()=>{};`;
const stubs = {
  './context-builder': 'export const upstreamFingerprint=()=>"hash", upstreamParts=()=>[], recordParts=x=>x, recordsForAgent=x=>x, recordsWithTools=x=>x;',
  '../lib/context-bundle': 'export const sha256Hex=async()=>"hash", canonicalStringify=JSON.stringify;',
  '../lib/api': 'export const llmCallStream=(...args)=>globalThis.testStream(...args), declaresTools=()=>false;',
  '../lib/agents/harness-bridge': 'export const harnessOutbound=async(_id,model)=>isHarnessAgentModel(model)?globalThis.harnessRoute:undefined, markHarnessTurn=()=>{}, stampHarnessTurn=()=>{}, isHarnessAgentModel=model=>model==="harness/agent";',
  '../lib/agents/canvas-rules': 'export const canvasAgentRules=id=>globalThis.readRules(id);',
  '../lib/agents/agent-runtime': 'export const agentOutbound=async()=>undefined, adoptAgentTurn=async()=>false, deriveFollowupModel=d=>d?.model, isAgentModel=id=>id?.startsWith("codex/"), runtimeOf=id=>id?.split("/")[0];',
  '../utils': 'export const countTokens=x=>x.length, activeSummary=()=>"";',
  '../lib/ui-store': uiStub,
  '../lib/use-models': 'export const getCachedModels=()=>null, availableExecutionModels=()=>[], getModelsOnce=async()=>({models:[],default:"codex/model"}), reconcileModelId=x=>x, describeModel=x=>x;',
  '../lib/runtime-providers': 'export const contextLengthFor=()=>undefined;',
  '../lib/memory': 'export const memoryContextBlock=()=>null, judgeMemory=(_,answer)=>globalThis.backgroundReads?.push(["memory",answer]);',
  '../lib/recall': 'export const fetchRecallItems=async()=>({items:[],meta:{}}), recallContextBlock=()=>null;',
  '../lib/recall-cards': 'export const fillCards=()=>{};',
  '../lib/side-cards/turn': 'export const prepareCardTurn=()=>{throw new Error("Unexpected card request")};',
  '../lib/judge': 'export const judgeAvailable=()=>false, decideTakeaway=async()=>({});',
  '../lib/ladder': 'export const buildLadder=async(_,answer)=>{ globalThis.backgroundReads?.push(["summary",answer]); return null; }, ladderPreference=()=>undefined, inFlight=new Set(), levelText=()=>"";',
  '../lib/background-model': 'export const backgroundCall=async()=>({text:""}); export class BackgroundCallError extends Error{}',
  '../lib/ladder-context': 'export const ladderContextFor=()=>({});',
  '../i18n': 'export const t=x=>x, fmt=x=>x;',
  '../lib/agents/waiting': 'export const notifyWaiting=(request,nodeId)=>globalThis.notices.push([nodeId,request.id]);',
  '../lib/viewer': 'export const isViewerMode=false;',
  './projects': 'export const useProjects={getState:()=>({projects:globalThis.testProjects ?? [],activeId:"canvas"})};',
};

try {
  const bundle = join(temp, 'activity.mjs');
  await build({
    stdin: { contents: `export * from './lib/agent-activity'; export * from './lib/codex-visuals'; export {captureImportedCodexVisuals} from './lib/codex-visual-host'; export {agentCallStream} from './lib/agents/agent-runtime'; export {installAgentsHttpBridge} from './lib/agents/http-bridge'; export {runNodeGeneration} from './store/streaming'; export {visibleHighlights} from './lib/highlight-match';
      export {chatStream} from './lib/chat-stream'; export {mediaAfterResponseEdit} from './lib/answer-assets';
      export {activityWithoutMediaData} from './lib/activity-media';`, resolveDir: join(root, 'src'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
    define: { 'import.meta.env.VITE_API_BASE': '""', 'import.meta.env.DEV': 'false' },
    plugins: [{ name: 'isolated-host', setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        let contents;
        if (args.importer.endsWith('streaming.ts')) contents = stubs[args.path];
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../ui-store') contents = uiStub;
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../../i18n') contents = 'export const t=x=>x;';
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../../store') contents = 'const store={getState:()=>({nodes:[]}),setState:()=>{}};export const getCanvasStore=()=>store;';
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../../store/projects') contents = stubs['./projects'];
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../canvas-workspace') contents = 'export const ensureCanvasWorkspace=async()=>"/fixture/canvas/external";';
        if (args.importer.endsWith('agent-runtime.ts') && args.path === './node-file-context') contents = 'export const agentFileContext=async()=>({note:"", targets:[]}), finishAgentFileEdits=async()=>{}, showAgentFilePreview=()=>false;';
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../node-files') contents = 'export const groupNodeFileEdits=()=>{}; export const nodeAttachmentBytes=async()=>"";';
        if (args.importer.endsWith('agent-runtime.ts') && args.path === '../persistence') contents = 'export const flushPendingWrites=async()=>{};';
        if (args.importer.endsWith('agent-runtime.ts') && args.path === './canvas-node-tools') contents = 'export const createCanvasNodeTools=()=>({grantReferences(){}});';
        if (args.importer.endsWith('codex-history.ts') && args.path === '../context-bundle') contents = stubs['../lib/context-bundle'];
        if (args.importer.endsWith('agent-runtime.ts') && args.kind === 'dynamic-import' && !contents) contents = 'export const unused=true;';
        if (args.importer.endsWith('http-bridge.ts') && args.path === '../embedded') contents = 'export const IN_HARNESS=false, IN_HARNESS_FRAME=false;';
        if (contents) return { path: args.importer + ':' + args.path, namespace: 'host-stub', pluginData: contents };
      });
      b.onLoad({ filter: /.*/, namespace: 'host-stub' }, (args) => ({ contents: args.pluginData, loader: 'js' }));
    } }],
  });
  globalThis.window = { location: { origin: 'http://localhost' }, setTimeout, addEventListener() {}, dispatchEvent() {} };
  globalThis.localStorage = { getItem: key => key === 'thoughtdag:managed-document-namespace' ? '11111111-1111-4111-8111-111111111111' : null };
  const { activeAgentActivity, originalQuestionBeforeInstructions, upsertAgentActivity, settleAgentActivity, recoverInterruptedAgentRun, agentCallStream, installAgentsHttpBridge, runNodeGeneration, visibleHighlights, captureImportedCodexVisuals, activeCodexVisuals } = await import(pathToFileURL(bundle));
  const item = (id, extra = {}) => ({ id, kind: 'command', status: 'running', command: 'npm run build', startedAt: 100, ...extra });
  const ordered = upsertAgentActivity(upsertAgentActivity([], item('a')), item('b'));
  assert.deepEqual(upsertAgentActivity(ordered, item('a', { output: 'ready', status: 'completed' })).map(x => x.id), ['a', 'b']);
  assert.equal(ordered[0].output, undefined, 'snapshot updates are immutable');
  assert.equal(settleAgentActivity(ordered, 'interrupted', 200)[0].status, 'interrupted');
  assert.deepEqual(activeAgentActivity({ responseIndex: 1, agentActivities: [[item('old')], [item('new')]] }).map(x => x.id), ['new']);
  const instructions = [item('u1', { kind: 'user', status: 'completed', text: 'First inspect the tests.' }),
    item('between', { kind: 'commentary', status: 'completed', text: 'Reading tests.' }),
    item('u2', { kind: 'user', status: 'completed', text: 'Keep **compatibility**.\nDo not deploy.' })];
  const canonicalQuestion = 'Fix the issue.\n\nFirst inspect the tests.\n\nKeep **compatibility**.\nDo not deploy.';
  assert.equal(originalQuestionBeforeInstructions(canonicalQuestion, instructions), 'Fix the issue.', 'supplementary instructions display only at their activity positions');
  assert.equal(originalQuestionBeforeInstructions('Original\n\nFirst inspect the tests.', [instructions[0]]), 'Original');
  assert.equal(originalQuestionBeforeInstructions(canonicalQuestion, []), canonicalQuestion, 'no activity never changes question presentation');
  assert.equal(originalQuestionBeforeInstructions(`${canonicalQuestion}\nEdited`, instructions), `${canonicalQuestion}\nEdited`, 'an edited suffix stays intact');
  assert.equal(originalQuestionBeforeInstructions('Fix the issue.\nFirst inspect the tests.', [instructions[0]]), 'Fix the issue.\nFirst inspect the tests.', 'matching is exact, including separators');
  assert.equal(originalQuestionBeforeInstructions('First inspect the tests.\n\nFix the issue.', [instructions[0]]), 'First inspect the tests.\n\nFix the issue.', 'an instruction in the middle or start is not removed');
  assert.equal(originalQuestionBeforeInstructions('\n\nFirst inspect the tests.', [instructions[0]]), '\n\nFirst inspect the tests.', 'the entire question is never erased');
  assert.equal(originalQuestionBeforeInstructions('Original\n\nFirst inspect the tests.', [item('pending', { kind: 'user', text: 'First inspect the tests.' })]), 'Original\n\nFirst inspect the tests.', 'unconfirmed user items cannot hide question text');
  assert.equal(canonicalQuestion, 'Fix the issue.\n\nFirst inspect the tests.\n\nKeep **compatibility**.\nDo not deploy.', 'canonical context remains unchanged');

  let deliver;
  window.desktopAgents = {
    onEvent: cb => { deliver = cb; }, guardWrite: async () => true, abort: async () => true,
    run: async req => {
      const runId = req.prompt;
      const emit = event => deliver({ runId, event });
      if (runId === 'overflow') {
        for (let i = 0; i < 2002; i++) emit({ type: 'activity', item: item(String(i)) });
        return runId;
      }
      emit({ type: 'activity', item: item(runId, { kind: 'commentary', text: 'Checking the parser.' }) });
      emit({ type: 'tool_execution_start', toolCallId: 'legacy', toolName: 'shell', args: { command: 'echo' } });
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'draft' } });
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_replace', text: `answer ${runId}` } });
      emit({ type: 'run_end', text: `answer ${runId}`, how: runId === 'stop' ? 'interrupted' : 'end' });
      return runId;
    },
  };
  const records = new Map();
  const invoke = name => {
    const seen = { activity: [], chunks: [], legacy: [] }; records.set(name, seen);
    return agentCallStream([{ role: 'user', content: name }], (_chunk, text) => seen.chunks.push(text), undefined, undefined,
      { onAgentActivity: entry => seen.activity.push(entry), onAgentTool: entry => seen.legacy.push(entry) }, 'codex/model', { cwd: root });
  };
  assert.deepEqual(await Promise.all([invoke('one'), invoke('two')]), ['answer one', 'answer two']);
  assert.equal(records.get('one').activity[0].id, 'one', 'early events route only to their own run');
  assert.equal(records.get('two').activity[0].id, 'two');
  assert.deepEqual(records.get('one').chunks, ['draft', 'answer one']);
  assert.equal(records.get('one').legacy.length, 0, 'Codex activity is not duplicated as legacy trace');
  await assert.rejects(invoke('stop'), error => error.name === 'AbortError');
  await assert.rejects(invoke('overflow'), /buffer overflowed/);

  const stateFor = () => ({ nodes: [{ id: 'n', data: { question: 'q', response: '', responses: [], responseIndex: -1, isLoading: true, attachments: [], recall: false } }], edges: [], logEvent() {}, settleNode() {}, setSummary() {}, setLadder() {} });
  async function generate(stream, initial = stateFor(), opts = {}, onStart) {
    globalThis.testStream = (...args) => {
      if (onStart) state = onStart(state);
      return stream(...args);
    };
    let state = initial;
    await runNodeGeneration(patch => { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; }, () => state, 'n', { question: 'q', messages: [{ role: 'user', content: 'q' }], ...opts });
    return () => state.nodes[0].data;
  }
  globalThis.notices = [];
  {
    const { chatStream, mediaAfterResponseEdit, activityWithoutMediaData } = await import(pathToFileURL(bundle));
    const file = { mediaType: 'image/png', base64: png.split(',')[1] };
    const forwarded = [];
    const forward = chatStreamForwarder(frame => forwarded.push(frame));
    await forward([{ type: 'reasoning-delta', text: 'Checking' }, { type: 'reasoning-file', file },
      { type: 'text-delta', text: 'Before' }, { type: 'file', file },
      { type: 'file', file: { ...file, mediaType: 'image/svg+xml' } },
      { type: 'text-delta', text: 'After' }], text => forwarded.push({ text }));
    assert.deepEqual(forwarded, [{ reasoning: 'Checking' }, { reasoningImage: png }, { text: 'Before' }, { image: png }, { text: 'After' }]);
    await assert.rejects(forward([{ type: 'error', error: new Error('provider disconnected') }], () => {}), /disconnected/);
    const message = { type: 'image_url', image_url: { url: png } };
    for (const [content, fields, error] of [
      [[message], { tool_calls: [{}] }], [[message], { role: 'user' }], [[message], {}, { message: 'provider error' }],
      [[message, { type: 'unknown' }], {}], [[{ type: 'text', text: 17 }, message], {}],
    ]) {
      const event = { choices: [{ delta: { content, ...fields } }], error };
      const rejection = { type: 'error', error: { name: 'AI_TypeValidationError', value: event } };
      const parts = ReadableStream.from([{ type: 'raw', rawValue: event }, rejection]).pipeThrough(imageEvents());
      assert.deepEqual(await Array.fromAsync(parts), [rejection], 'Never swallow malformed messages, tools or gateway errors');
    }
    assert.deepEqual(splitToolOutput([message]).images, [{ dataUrl: png }]);
    const nativeBlock = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: file.base64 } };
    const imageParts = [message, nativeBlock, { type: 'output_image', b64_json: file.base64 }];
    const normalized = chatStream(() => {}, { onMedia: () => {} });
    normalized.push({ content: imageParts });
    assert.equal(normalized.text.match(/tdag-figure/g)?.length, 3);
    assert.deepEqual(splitToolOutput(imageParts).images, imageParts.map(() => ({ dataUrl: png })));
    await forward([{ type: 'file', file: { mediaType: 'application/pdf', get base64() {
      throw new Error('Do not read the contents of a non-image file');
    } } }], () => {});
    const many = chatStream(() => {}, { onMedia: () => {} });
    many.push({ images: Array(100).fill(png) });
    assert.equal(many.text.match(/tdag-figure/g).length, 64);
    const tools = [];
    const bridge = chatStream(() => {}, { onAgentActivity: item => tools.push(item) });
    bridge.toolImages({ id: 'view', name: 'view_image', images: [png, 'file:///not-read.png', 'https://private.invalid'] });
    bridge.toolImages({ id: 'bad', name: 'view', images: [{ path: 'file:///not-read.png' }] });
    assert.equal(bridge.text, '');
    assert.equal(tools.length, 1);
    assert.equal(tools[0].sourceType, 'imageView');
    assert.deepEqual(tools[0].images, [{ dataUrl: png }]);
    const direct = [];
    const stream = chatStream(() => {}, { onMedia: snapshot => direct.push(snapshot) });
    for (const image of ['file:///example.png', 'https://example.org/no.png', 'data:image/svg+xml;base64,PHN2Zy8+',
      'data:image/png;base64,AAAAAAAAAAAAAAAA', png + 'A'.repeat(8 * 1024 * 1024)]) stream.push({ image });
    assert.equal(stream.answered, false);
    stream.push({ content: [{ type: 'text', text: 'A' }, message, { type: 'output_text', text: 'B' }], images: [message] });
    assert.deepEqual(direct, [{ figures: [png] }, { figures: [png, png] }], 'each snapshot keeps its original order');
    assert.equal(stream.text.trim(), 'A\n\n![](#tdag-figure-1)\n\nB\n\n![](#tdag-figure-2)');
    const initial = stateFor();
    Object.assign(initial.nodes[0].data, { responseIndex: 0, responses: ['Old'], response: 'Old',
      responseMedia: [{ figures: ['old'] }], liveResponseMedia: { figures: ['stale'] } });
    const final = await generate(async (_messages, onChunk, _signal, _images, cb) => {
      const reply = chatStream(onChunk, cb);
      forwarded.forEach(reply.push);
      cb.onRunCompleted();
      return reply.text;
    }, initial, { versionMode: 'append' });
    const data = final();
    assert.deepEqual(data.responseMedia, [{ figures: ['old'] }, { reasoningFigures: [png], figures: [png] }]);
    assert.equal(data.liveResponseMedia, undefined);
    assert.equal(data.response, 'Before\n\n![](#tdag-figure-1)\n\nAfter');
    assert.equal(data.reasonings[1].trim(), 'Checking\n\n![](#tdag-figure-1)');
    assert.deepEqual(mediaAfterResponseEdit(data, 'After')[1], { figures: [null], reasoningFigures: [png] });
    const interrupted = recoverInterruptedAgentRun({ ...data, isLoading: true, response: 'Partial',
      liveResponseMedia: { figures: [png] } }, 'stopped');
    assert.equal(interrupted.responseIndex, 2);
    assert.deepEqual(interrupted.responseMedia[2], { figures: [png] });
    assert.equal(interrupted.liveResponseMedia, undefined);
    assert.doesNotMatch(JSON.stringify({ ...interrupted, ...activityWithoutMediaData(interrupted) }), /base64/);
    const embedded = 'Before ![test](' + png + ') after';
    const slim = activityWithoutMediaData({ ...data, question: embedded, questions: [embedded], response: embedded, responses: [embedded],
      todo: { turns: [{ versions: [{ question: embedded, answer: embedded }] }] },
      promptGuidance: [{ text: embedded, attachments: [{ content: png }] }],
      source: { question: embedded, response: embedded }, reasoning: embedded, reasonings: [null, embedded],
      agentActivity: [{ kind: 'message', text: embedded }, { kind: 'tool', output: embedded }] });
    assert.doesNotMatch(JSON.stringify(slim), /base64|iVBOR/);
    assert.equal(slim.response, 'Before ![test](#image) after');
    assert.equal(slim.questions[0], slim.response);
    assert.equal(slim.promptGuidance[0].text, slim.response);
    const longAnswer = embedded + ' Meaningful text.'.repeat(40);
    globalThis.backgroundReads = [];
    const original = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
      callbacks.onRunCompleted();
      return longAnswer;
    });
    assert.equal(original().response, longAnswer);
    assert.deepEqual(globalThis.backgroundReads.map(([name]) => name).sort(), ['memory', 'summary']);
    for (const [, text] of globalThis.backgroundReads) assert.equal(text, longAnswer.replace(png, '#image'));
    delete globalThis.backgroundReads;
    for (const [sourceType, status, successful] of [
      ['imageGeneration', 'completed', true], ['imageView', 'completed', false], ['imageGeneration', 'failed', false],
    ]) {
      const only = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
        callbacks.onAgentActivity(item('picture', { kind: 'tool', status, sourceType, images: [{ dataUrl: png }] }));
        callbacks.onRunCompleted();
        return '';
      });
      assert.equal(!!only().generationFailed, !successful, sourceType + ' ' + status);
      assert.equal(only().agentActivities[0][0].images[0].dataUrl, png);
      assert.ok(only().response.length && !only().response.includes('base64'));
    }
    console.log('PASS proxy, direct, and tool images are bounded, versioned, and separate from prompts, edits and search records');
  }
  const rulesProject = { id: 'canvas', agentRulesNodeId: 'rules' };
  globalThis.testProjects = [rulesProject];
  globalThis.readRules = async id => id + ' AGENTS.md rules';
  const generateWithModel = (model, stream) => {
    const initial = stateFor();
    initial.nodes[0].data.model = model;
    return generate(stream, initial);
  };
  for (const route of [{}, { session: 'continued' }, { forkSession: 'fork', forkAnchor: 'turn' }]) {
    globalThis.harnessRoute = { ...route };
    let received;
    const result = await generateWithModel('harness/agent', async (messages, _chunk, _signal, _images, callbacks, _prefs, _model, request) => {
      received = { messages, request };
      callbacks.onRunCompleted();
      return 'answer';
    });
    assert.deepEqual(received.messages, [{ role: 'system', content: 'canvas AGENTS.md rules' }, { role: 'user', content: 'q' }]);
    assert.equal(received.request.extraContext, route.session || route.forkSession ? 'canvas AGENTS.md rules' : undefined);
    assert.equal(result().question, 'q');
  }
  globalThis.readRules = async () => { throw new Error('Unreadable rules'); };
  let dispatched = false;
  const ruleFailure = await generateWithModel('harness/agent', async () => { dispatched = true; });
  assert.equal(dispatched, false);
  assert.equal(ruleFailure().generationFailed, true, 'rule errors use normal generation failure handling');
  globalThis.readRules = async () => { rulesProject.agentRulesNodeId = 'replacement'; return 'stale'; };
  await generateWithModel('harness/agent', async () => { dispatched = true; });
  assert.equal(dispatched, false, 'changing the binding during the read cancels the pending request');
  globalThis.readRules = async () => 'pending';
  await generateWithModel('harness/agent', async (messages, _chunk, _signal, _images, callbacks) => {
    rulesProject.agentRulesAttachmentId = 'other-file';
    callbacks.onDispatch({ messages, images: [], model: 'harness/agent', toolPrefs: {}, lane: 'proxy' });
    dispatched = true;
    return 'answer';
  });
  assert.equal(dispatched, false, 'a change during image preparation also cancels dispatch');
  globalThis.readRules = async () => { throw new Error('Ordinary API questions must not load canvas rules'); };
  let apiMessages;
  await generateWithModel('api/model', async messages => { apiMessages = messages; return 'answer'; });
  assert.deepEqual(apiMessages, [{ role: 'user', content: 'q' }], 'plain API questions never load canvas rules');
  delete globalThis.testProjects;
  delete globalThis.harnessRoute;
  delete globalThis.readRules;
  console.log('PASS harness rules on fresh, continued and forked turns, failure handling and API isolation');
  const retry = stateFor();
  retry.nodes[0].data.pendingApprovals = [{ id: 'q1', name: 'old run' }];
  const decisions = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
    callbacks.onApproval({ id: 'q1', kind: 'confirm', name: 'new run' });
    callbacks.onApproval({ id: 'q1', kind: 'confirm', name: 'duplicate' });
    callbacks.onApproval({ id: 'q2', kind: 'form' });
    callbacks.onApprovalDecided({ id: 'q1', outcome: 'rejected' });
    callbacks.onApprovalDecided({ id: 'rule', outcome: 'allowed-session', auto: true });
    throw new DOMException('Stopped', 'AbortError');
  }, retry);
  assert.deepEqual(globalThis.notices, [['n', 'q1'], ['n', 'q2']]);
  assert.equal(decisions().approvals[0].name, 'new run');
  assert.equal(decisions().pendingApprovals, undefined);
  console.log('PASS fresh approvals only, no duplicate or automatic alerts, cleared on stop');
  const failed = await generate(async (_messages, chunk, _signal, _images, callbacks) => {
    chunk('A', 'A');
    callbacks.onAgentActivity(item('cmd'));
    callbacks.onAgentActivity(item('cmd', { output: 'last output' }));
    chunk('B', 'AB');
    throw new Error('transport lost');
  });
  assert.equal(failed().response, 'AB', 'error flush retains the last buffered text');
  assert.equal(failed().agentActivities[0][0].output, 'last output');
  assert.equal(failed().agentActivities[0][0].status, 'failed');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(failed().agentActivity, undefined, 'no late timer restores live activity after completion');
  const stopped = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
    callbacks.onAgentActivity(item('cmd', { output: 'partial' }));
    throw new DOMException('Stopped', 'AbortError');
  });
  assert.equal(stopped().agentActivities[0][0].status, 'interrupted');
  assert.equal(stopped().generationFailed, undefined);
  const stoppedSearch = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
    callbacks.onToolCall('arxiv_search', 'example query');
    throw new DOMException('Stopped', 'AbortError');
  });
  assert.deepEqual(stoppedSearch().responses, ['node.stoppedPlaceholder'], 'stopping a search never saves its query as an answer');
  assert.equal(stoppedSearch().toolProgress, undefined);
  const failedGateway = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
    callbacks.onGatewaySearch();
    throw new Error('transport lost');
  });
  assert.deepEqual(failedGateway().responses, ['node.failedPlaceholder']);
  assert.equal(failedGateway().toolProgress, undefined);
  const literalAnswer = '🔍 example query…';
  const completedSearch = await generate(async (_messages, chunk, _signal, _images, callbacks) => {
    callbacks.onToolCall('web_search', 'example query');
    chunk(literalAnswer, literalAnswer);
    callbacks.onGatewaySearch();
    callbacks.onRunCompleted();
    return literalAnswer;
  });
  assert.deepEqual(completedSearch().responses, [literalAnswer], 'an answer resembling an old status line stays verbatim');
  assert.ok(Number.isFinite(completedSearch().responseDurationsMs[0]) && completedSearch().responseDurationsMs[0] >= 0);
  assert.equal(completedSearch().toolProgress, undefined);
  const rerun = stateFor();
  Object.assign(rerun.nodes[0].data, { response: 'old answer', responses: ['old answer'], responseIndex: 0 });
  const rerunStopped = await generate(async () => { throw new DOMException('Stopped', 'AbortError'); }, rerun);
  assert.deepEqual(rerunStopped().responses, ['old answer', 'node.stoppedPlaceholder'], 'a cancelled rerun preserves the prior version without claiming it as new output');
  for (const mode of ['append', 'replace', 'interrupted']) {
    const initial = stateFor();
    const data = initial.nodes[0].data;
    const guide = (id, versionKey) => ({ id, text: 'Check ' + id, target: { versionKey }, attachments: [] });
    const mark = id => ({ id, text: 'Check ' + id, source: 'question', guidanceId: id });
    Object.assign(data, { question: canonicalQuestion, questions: [canonicalQuestion], agentActivities: [instructions],
      responses: ['Earlier answer'], response: 'Earlier answer', responseIndex: 0, summaryTopics: ['old'],
      promptVersions: ['previous-version'], promptGuidance: [guide('before', 'previous-version')], highlightPrompts: ['first instruction'],
      highlights: [mark('before'), { id: 'legacy', text: 'compatibility', source: 'question' }] });
    const runs = [];
    initial.nodes.push({ id: 'child', data: { question: 'Next', response: '' } });
    initial.edges.push({ id: 'next', source: 'n', target: 'child' });
    initial.rerunNode = id => runs.push(id);
    let successes = 0;
    const final = await generate(async (_messages, _chunk, _signal, _images, cb) => {
      if (mode !== 'interrupted') cb.onRunCompleted();
      return 'New answer';
    }, initial, { versionMode: mode === 'append' ? mode : 'replace', highlightPrompt: 'next instruction', onSuccess: () => successes++ }, state => {
      const current = state.nodes[0].data;
      assert.ok(current.livePromptVersion);
      const updated = { ...current, promptGuidance: [...current.promptGuidance, guide('live', current.livePromptVersion)],
        highlights: [...current.highlights, mark('live')] };
      return { ...state, nodes: [{ ...state.nodes[0], data: updated }, ...state.nodes.slice(1)] };
    });
    const keepOld = mode !== 'replace';
    assert.deepEqual(final().promptVersions.slice(0, -1), keepOld ? ['previous-version'] : []);
    assert.deepEqual(final().highlightPrompts, keepOld ? ['first instruction', 'next instruction'] : ['next instruction']);
    assert.equal(final().liveHighlightPrompt, undefined);
    assert.deepEqual(final().summaryTopics, keepOld ? ['old', undefined] : [undefined]);
    assert.deepEqual(final().highlights.map(item => item.guidanceId), keepOld ? ['before', 'activity:u2', 'live'] : ['live']);
    assert.deepEqual(visibleHighlights(final()).map(item => item.id), ['live']);
    assert.equal(successes, mode === 'interrupted' ? 0 : 1);
    assert.deepEqual(runs, [], 'finishing a turn must not send a downstream question');
  }
  console.log('PASS instruction and legacy marks survive append, replacement and interruption in the owning versions only');
  const history = stateFor();
  Object.assign(history.nodes[0].data, { response: 'earlier', responses: ['earlier'], responseIndex: 0, agentActivities: [[item('earlier', { status: 'completed' })]] });
  history.nodes[0].data.responseDurationsMs = [1368000];
  const liveRerun = { ...history.nodes[0].data, restreaming: true, liveHighlightPrompt: 'resume selection',
    agentActivity: [item('rerun-note', { kind: 'commentary', text: 'Checking' })] };
  const recovered = recoverInterruptedAgentRun(liveRerun, 'stopped', 300);
  assert.deepEqual(recovered.responses, ['earlier', 'stopped']);
  assert.deepEqual(recovered.highlightPrompts, [null, 'resume selection']);
  assert.equal(recovered.responseIndex, 1);
  assert.deepEqual(recovered.responseDurationsMs, [1368000, undefined], 'a missing turn clock never borrows the previous version');
  assert.equal(activeAgentActivity(recovered)[0].id, 'rerun-note');
  assert.equal(activeAgentActivity(recovered)[0].status, 'interrupted');
  assert.equal(activeAgentActivity({ ...recovered, responseIndex: 0 })[0].id, 'earlier');
  assert.equal(recoverInterruptedAgentRun(recovered, 'stopped'), recovered, 'recovery does not append twice');
  assert.equal(liveRerun.isLoading, true, 'storage snapshots do not stop the live run');
  assert.equal(liveRerun.agentActivity[0].status, 'running');
  const recoveredPartial = recoverInterruptedAgentRun({ ...liveRerun, restreaming: undefined, response: 'actual partial' }, 'stopped', 300);
  assert.equal(recoveredPartial.responses[1], 'actual partial');
  const apiRerun = { ...liveRerun, agentActivity: [], livePromptVersion: 'next',
    promptVersions: ['previous'], summary: 'Previous result', references: [{ url: 'https://example.org' }],
    promptGuidance: [{ id: 'prior', target: { versionKey: 'previous' }, text: 'old instruction' },
      { id: 'active', target: { versionKey: 'next' }, text: 'live instruction' }],
    highlights: ['prior', 'active'].map(guidanceId => ({ id: guidanceId, source: 'question', guidanceId, text: 'instruction' })) };
  const interrupted = recoverInterruptedAgentRun({ ...apiRerun, restreaming: undefined, response: 'partial' }, 'stopped', 300);
  assert.deepEqual(interrupted.responses, ['earlier', 'partial']);
  assert.deepEqual(interrupted.interruptedResponses, [false, true]);
  assert.deepEqual(interrupted.promptVersions, ['previous', 'next']);
  assert.deepEqual(interrupted.summaries, ['Previous result', undefined]);
  assert.equal(interrupted.summary, undefined);
  assert.equal(interrupted.references, undefined);
  assert.deepEqual(interrupted.priorReferences, [apiRerun.references]);
  assert.deepEqual(visibleHighlights(interrupted).map(mark => mark.id), ['active']);
  assert.deepEqual(visibleHighlights({ ...interrupted, responseIndex: 0 }).map(mark => mark.id), ['prior']);
  const marked = recoverInterruptedAgentRun({ ...apiRerun, restreaming: false, response: 'partial',
    highlights: [...apiRerun.highlights, { id: 'old-answer', text: 'earlier' }, { id: 'still-there', text: 'ar' }] }, 'stopped', 300);
  assert.deepEqual(visibleHighlights(marked).map(mark => mark.id), ['active', 'still-there']);
  assert.deepEqual(visibleHighlights({ ...marked, responseIndex: 0, response: 'earlier' }).map(mark => mark.id), ['prior', 'old-answer', 'still-there']);
  assert.equal(interrupted.livePromptVersion, undefined);
  assert.equal(recoverInterruptedAgentRun(interrupted, 'stopped'), interrupted);
  assert.deepEqual(recoverInterruptedAgentRun(apiRerun, 'stopped').responses, ['earlier', 'stopped']);
  const reserved = { ...apiRerun, livePromptVersion: undefined };
  assert.equal(recoverInterruptedAgentRun(reserved, 'stopped'), reserved);
  const complete = await generate(async (_messages, _chunk, _signal, _images, callbacks) => {
    callbacks.onAgentActivity(item('new'));
    callbacks.onRunCompleted();
    return 'new answer';
  }, history, { versionMode: 'append' });
  assert.deepEqual(complete().agentActivities.map(entries => entries[0].id), ['earlier', 'new']);
  assert.equal(complete().responseDurationsMs[0], 1368000);
  assert.ok(Number.isFinite(complete().responseDurationsMs[1]) && complete().responseDurationsMs[1] >= 0);
  assert.equal(activeAgentActivity(complete())[0].status, 'completed');
  const empty = await generate(async (_messages, _chunk, _signal, _images, callbacks) => { callbacks.onAgentActivity(item('only-tool', { status: 'completed' })); return ''; });
  assert.equal(empty().agentActivities[0][0].id, 'only-tool', 'tool-only runs retain their activity');

  const previewPath = 'D:/fixture/preview.html';
  const marker = '\uE200visualize\uE202' + JSON.stringify({ path: previewPath }) + '\uE201';
  const sessionId = '00000000-1111-2222-3333-444444444444';
  let original = '<input type="range" value="1">';
  let reads = 0;
  window.desktopLocal = { codexVisual: async request => {
    assert.deepEqual(request, { threadId: sessionId, path: previewPath });
    reads++;
    return original;
  } };
  const visualStream = async (_messages, _chunk, _signal, _images, callbacks) => {
    callbacks.onAgentSession({ runtime: 'codex', sessionId, cwd: 'D:/fixture' });
    callbacks.onRunCompleted();
    return 'Preview\n\n' + marker;
  };
  const v1 = (await generate(visualStream))();
  original = '<input type="range" value="2">';
  const previous = stateFor();
  previous.nodes[0].data = { ...v1, isLoading: true };
  const v2 = (await generate(visualStream, previous, { versionMode: 'append' }))();
  assert.match(v2.codexVisuals[0][0].html, /value="1"/);
  assert.match(activeCodexVisuals(v2)[0].html, /value="2"/);
  assert.deepEqual(v2.responses, [v1.response, v1.response], 'native answer references stay intact');
  const oldImport = { id: 'import', data: { ...v1, codexThreadIds: undefined, codexVisuals: undefined,
    agentSession: undefined, importSource: { runner: 'codex', sessionId, itemIds: [] }, source: { question: 'q', response: v1.response } } };
  const captured = await captureImportedCodexVisuals([oldImport]);
  assert.deepEqual(captured[0].data.codexVisuals, [[{ path: previewPath, html: original }]]);
  assert.equal(oldImport.data.codexVisuals, undefined, 'hydration does not mutate existing snapshots');
  original = null;
  const reopened = JSON.parse(JSON.stringify(captured));
  assert.equal(await captureImportedCodexVisuals(reopened), reopened);
  assert.equal(reads, 3, 'a saved answer opens without contacting its original source');
  delete window.desktopLocal;
  console.log('PASS: native HTML captured on generation and import, distinct revisions preserved, source-free reload.');

  delete window.desktopAgents;
  let source;
  const posted = [];
  globalThis.EventSource = class {
    readyState = 0;
    constructor() { source = this; }
    close() { this.readyState = 2; }
  };
  globalThis.fetch = async (url, opts) => {
    if (opts?.method !== 'POST') return { ok: true, json: async () => ({ codex: 'available' }) };
    posted.push(url);
    return { ok: true, json: async () => url.endsWith('/run') ? { runId: 'http' } : { ok: true } };
  };
  await installAgentsHttpBridge('/api');
  const events = [];
  window.desktopAgents.onEvent(event => events.push(event));
  const starting = window.desktopAgents.run({ prompt: 'hello' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(posted.length, 0, 'run must wait until SSE is listening');
  source.readyState = 1; source.onopen();
  assert.equal(await starting, 'http');
  source.readyState = 0; source.onerror();
  assert.equal(events[0].event.type, 'run_error', 'a disconnected non-replayable stream cannot silently finish');
  assert.ok(posted.some(url => url.endsWith('/abort')));
  console.log('PASS: activity snapshots, concurrent early delivery, replacement text, error/abort flush, version history, tool-only turns, SSE readiness and disconnect.');
} finally {
  if (dirname(resolve(temp)) !== resolve(tmpdir()) || !basename(temp).startsWith('td-activity-')) throw new Error('Unexpected test cleanup path');
  rmSync(temp, { recursive: true, force: true });
}
