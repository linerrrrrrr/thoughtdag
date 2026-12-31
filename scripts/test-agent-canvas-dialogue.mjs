// A docked Agent controls the real canvas, persistence and stream handlers.
// Only the model host is simulated. All test data lives in a temporary root.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import canvas from '../runtime/agents/canvas-tools.cjs';

const root = await mkdtemp(path.join(tmpdir(), 'td-canvas-dialogue-'));
process.env.THOUGHTDAG_HOME = root;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
const agent = 'codex/codex/fixture';
const chat = 'codex-chat/fixture';
const requests = [], errors = [], external = [];
let browser, server;
try {
  server = await createTestServer({ logLevel: 'error', server: { hmr: false } });
  await server.listen();
  const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'api.github.com' && url.pathname.startsWith('/repos/chenxiachan/thoughtdag') &&
        route.request().method() === 'GET') return route.fulfill({ json: url.pathname.endsWith('/releases') ? [] : { stargazers_count: 1 } });
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      if (url.protocol.startsWith('http')) external.push(url.hostname);
      return route.abort();
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    return route.continue();
  });
  await page.exposeFunction('dispatchFixture', req => {
    if (req.cwd) assert.ok(path.resolve(req.cwd).startsWith(root + path.sep));
    requests.push(req);
    return 'run-' + requests.length;
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.answers = {};
    window.desktopAgents = {
      models: async which => which === 'codex' ? { installed: true, localChat: true, default: 'codex/fixture',
        models: [{ provider: 'codex', id: 'fixture', name: 'Fixture', efforts: ['low','medium','high'], defaultEffort: 'medium', supportsFast: true }] }
        : { installed: false, models: [] },
      run: window.dispatchFixture, onEvent: fn => { window.emit = fn; },
      answer: async (run, id, reply) => { window.answers[id] = reply; return true; },
      abort: async runId => { window.emit({ runId, event: { type: 'run_end', how: 'aborted' } }); return true; },
    };
    window.atNumber = number => window.__store.getState().nodes.find(n => n.data.nodeNumber === number);
  });
  const ready = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() &&
    window.__rf && window.__projects?.getState().activeId, undefined, { timeout: 90000 });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded', timeout: 90000 });
  await ready();
  await page.evaluate(async model => {
    const { buildQuestionDraft } = await import('/src/lib/question-draft.ts');
    const { ensureAgentsFresh } = await import('/src/lib/use-models.ts');
    const { generateId } = await import('/src/utils.ts');
    const store = window.__store;
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    await ensureAgentsFresh();
    const nodes = [], edges = [];
    for (let i = 0; i < 3; i++) {
      const draft = buildQuestionDraft({ nodes }, { parentId: nodes.at(-1)?.id,
        position: i ? { x: -9000, y: -9000 } : { x: 100, y: 160 } }, generateId());
      const node = draft.node;
      node.selected = false;
      node.height = 460;
      node.hidden = i > 0;
      Object.assign(node.data, { isEditing: false, questionEditor: undefined, sideChatMember: i > 0,
        ...(i < 2 && { question: 'Parent ' + i, response: 'Evidence ' + i, responses: ['Evidence ' + i], responseIndex: 0 }) });
      nodes.push(node);
      if (draft.edge) edges.push({ ...draft.edge, hidden: true, data: { sideDock: i === 1 ? 'root' : 'turn' } });
    }
    store.setState({ nodes: [], edges: [], lastNodeNumber: 5 });
    store.setState({ nodes, edges });
    store.getState().pushHistory();
    window.mainTurn = store.getState().editQuestion(nodes.at(-1).id, '在 #6 旁边创建独立对话', { model });
  },agent);
  async function until(n) {
    const deadline = Date.now() + 12000;
    while (requests.length < n && Date.now() < deadline) await new Promise(r => setTimeout(r, 30));
    assert.equal(requests.length,n,'Expected model dispatch ' + n);
    return requests.at(-1);
  }
  const emit = (n,event) => page.evaluate(payload => window.emit(payload), { runId: 'run-' + n, event });
  const finish = (n,text) => emit(n,{ type: 'run_end', how: 'end', text });
  assert.equal((await until(1)).canvasTools,true);
  const at = number => page.evaluate(n => window.atNumber(n),number);
  const dialog = page.locator('[role="alertdialog"]');
  let count = 0;
  async function call(action,args = {},review,owner = 1) {
    const id = 'tool-' + ++count;
    const resolved = canvas.resolveCanvasCall('canvas_call',{ action,args });
    await emit(owner,{ type: 'canvas_tool_call', id, callId: id, ...resolved });
    if (review) {
      await page.waitForFunction(id => window.__ui.getState().confirmRequest || window.answers[id],id,{ timeout: 8000 });
      if (await page.evaluate(() => !!window.__ui.getState().confirmRequest)) {
        await dialog.waitFor({timeout: 3000});
        if (typeof review === 'function') await review();
        if (review === 'escape') await page.keyboard.press('Escape');
        else await dialog.locator('button').last().click();
      }
    }
    await page.waitForFunction(id => window.answers[id],id,{timeout: 28000});
    const receipt = await page.evaluate(id => window.answers[id],id);
    if (!receipt.success) throw new Error(action + ' ' + receipt.text);
    return JSON.parse(receipt.text);
  }
  async function apply(action,args,review = true) {
    const preview = await call(action,args);
    assert.ok(preview.planId, JSON.stringify(preview));
    const saved = await call('canvas_apply',{ planId: preview.planId },preview.humanReview && review);
    assert.equal(saved.applied,true);
    return saved;
  }
  const scene = await call('canvas_geometry');
  assert.equal(scene.ownerNumber,6);
  assert.equal(scene.fromSideChat,true);
  assert.deepEqual(scene.nodes.map(n => n.nodeNumber),[6]);
  const initialModel = await page.evaluate(() => window.__ui.getState().selectedModel);
  for (const [kind,id] of [['agent',agent],['chat',chat]]) {
    const list = await call('canvas_models',{kind});
    const choice = list.options.find(item => item.id === id);
    assert.deepEqual(choice?.efforts,['low','medium','high']);
    assert.equal(choice.defaultEffort,'medium');
    assert.equal(choice.kind,kind);
    assert.equal(choice.supportsFast,kind === 'agent');
  }
  await assert.rejects(call('canvas_create_draft',{ kind: 'agent', effort: 'unknown' }),/Unsupported/);
  await assert.rejects(call('canvas_create_draft',{ kind: 'agent', model: chat }),/unavailable/);
  await assert.rejects(call('canvas_create_draft',{ kind: 'chat', model: chat, x: 0 }),/together/);
  const first = await call('canvas_create_draft',{ kind: 'chat', model: chat, effort: 'low', question: 'Compare two inputs' });
  assert.equal(first.nodeNumber,9);
  assert.equal(first.visible,true);
  assert.equal((await call('canvas_text',{nodeNumber:first.nodeNumber,part:'draft'})).text,'Compare two inputs');
  assert.equal(first.anchorNumber,6);
  assert.equal(first.reserved.y,160);
  assert.ok(first.reserved.x >= scene.nodes[0].right);
  assert.deepEqual((await call('canvas_relations',{nodeNumber:9})).edges,[]);
  const pin = await apply('canvas_model',{nodeNumber:9, effort:'high'});
  assert.equal(pin.model,chat);
  assert.equal(pin.effort,'high');
  assert.equal((await at(9)).data.agentOptions.effort,'high');
  assert.equal(await page.evaluate(() => window.__ui.getState().selectedModel),initialModel);
  await apply('canvas_edges',{changes:[{ from:6,to:9,mode:'add',relation:'continue' }]});
  assert.equal((await call('canvas_relations',{nodeNumber:9})).edges[0].source,6);
  assert.equal(requests.length,1);
  const one = await apply('canvas_generate',{nodeNumber:9,mode:'send'});
  assert.equal(one.requested,true,JSON.stringify(one));
  const firstChat = await until(2);
  assert.equal(firstChat.codexChat.effort,'high');
  assert.equal(firstChat.canvasTools,undefined);
  assert.match(JSON.stringify(firstChat.codexChat.messages),/Evidence 0/);
  assert.doesNotMatch(JSON.stringify(firstChat.codexChat.messages),/Evidence 1/);
  const pause = await call('canvas_wait',{runId:one.runId,timeoutMs:40});
  assert.equal(pause.timedOut,true);
  assert.equal(pause.rows[0].status,'running');
  // Simulate the intermediate store notification between stream completion
  // and publication of the final version by the real HTTP adapter.
  const settling = call('canvas_wait',{runId:one.runId,timeoutMs:400});
  const waitingId = 'tool-' + count;
  await page.waitForTimeout(75);
  await page.evaluate(() => {
    const store = window.__store;
    const nodes = store.getState().nodes;
    store.setState({nodes:nodes.map(n => n.data.nodeNumber === 9
      ? {...n,data:{...n.data,isLoading:false,livePromptVersion:undefined,promptLatestRun:undefined}} : n)});
    store.setState({nodes});
  });
  assert.equal((await settling).timedOut,true,waitingId + ' must wait for a settled result');
  await finish(2,'The first answer.');
  const done = await call('canvas_wait',{runId:one.runId});
  assert.ok(done.completed,JSON.stringify(done));
  assert.equal((await call('canvas_result',{nodeNumber:9,runId:one.runId,limit:3})).text,'The');
  assert.equal((await call('canvas_result',{nodeNumber:9,runId:one.runId,offset:4})).text,'first answer.');
  console.log('PASS: side-chat surface, real Chat, model settings, existing-node connection, scope, timed wait and answer.');
  const child = await call('canvas_continue',{nodeNumber:9,question:'Verify this answer',kind:'agent',model:agent,effort:'low',fast:true,x:900,y:1160});
  assert.equal(child.nodeNumber,10);
  assert.equal(child.sent,false);
  const two = await apply('canvas_generate',{nodeNumber:10,mode:'send'});
  const agentRequest = await until(3);
  assert.equal(agentRequest.canvasTools,true);
  assert.equal(agentRequest.effort,'low');
  assert.equal(agentRequest.fast,true);
  assert.match(JSON.stringify(agentRequest.codexHistory),/The first answer/);
  assert.equal((await call('canvas_geometry',{},false,3)).ownerNumber,10);
  await emit(3,{type:'question',id:'needs-permission',kind:'confirm',title:'Fixture approval'});
  assert.equal((await call('canvas_wait',{runId:two.runId})).awaitingApproval,true);
  await emit(3,{type:'question_answered',id:'needs-permission',outcome:'rejected'});
  await finish(3,'Reviewed answer.');
  assert.equal((await call('canvas_wait',{runId:two.runId})).completed,true);
  const followUp = await call('canvas_continue',{nodeNumber:10,question:'Final note'});
  assert.equal(followUp.model,agent);
  assert.equal(followUp.effort,'low');
  assert.equal(followUp.fast,true);
  await apply('canvas_model',{nodeNumber:11,kind:'chat',model:chat,effort:'medium'});
  const resized = await apply('canvas_transform',{changes:[{target:11,x:1020,y:1900,width:600,height:550}]});
  assert.equal(resized.geometry[0].width,600);
  assert.equal(resized.geometry[0].height,(await at(11)).height);
  const three = await apply('canvas_generate',{nodeNumber:11,mode:'send'});
  const lastChat = await until(4);
  assert.equal(lastChat.codexChat.effort,'medium');
  assert.match(JSON.stringify(lastChat.codexChat.messages),/Reviewed answer/);
  await finish(4,'Final note.');
  assert.equal((await call('canvas_wait',{runId:three.runId})).completed,true);
  assert.equal((await at(10)).data.response,'Reviewed answer.');
  assert.equal((await at(9)).data.responses.length,1);
  const moved = await apply('canvas_transform',{changes:[{target:11,dx:40,dy:-50,height:310}]});
  assert.equal(moved.geometry[0].x,1060);
  assert.equal(moved.geometry[0].y,1850);
  const lastHeight = (await at(11)).height;
  assert.equal(moved.geometry[0].height,lastHeight);
  assert.ok(lastHeight > 0);
  console.log('PASS: Chat → Agent → Chat, inherited settings, nested tool scope, pending approval and exact coordinates.');
  const make = (name,effort = 'low') => ({ key:name,kind:'chat',model:chat,effort,text:'Task ' + name });
  const wire = (from,to,relation = 'continue') => ({from,to,relation});
  const group = await apply('canvas_build',{nodes:[make('left'),make('right'),make('join','high')],
    edges:[wire('left','join'),wire('right','join','reference')]});
  const [left,right,join] = group.created.map(n => n.nodeNumber);
  assert.equal((await call('canvas_text',{nodeNumber:join,part:'draft'})).text,'Task join');
  await assert.rejects(call('canvas_generate',{nodeNumber:join,mode:'send'}), /unsent|input.*running/);
  assert.equal(requests.length,4);
  const batch = await apply('canvas_dispatch',{nodeNumbers:[join,right,left],concurrency:2});
  assert.equal(batch.requested,true,JSON.stringify(batch));
  await until(6);
  assert.equal(batch.rows[0].status,'pending');
  assert.equal((await at(join)).data.isLoading,false);
  await finish(5,'First branch');
  await page.waitForFunction(n => !window.atNumber(n).data.isLoading,
    requests[4].codexChat.messages.at(-1).content.includes('right') ? right : left);
  assert.equal(requests.length,6);
  await finish(6,'Second branch');
  const merge = await until(7);
  assert.equal(merge.codexChat.effort,'high');
  assert.match(JSON.stringify(merge.codexChat.messages),/First branch/);
  assert.match(JSON.stringify(merge.codexChat.messages),/Second branch/);
  await finish(7,'Both are present.');
  const all = await call('canvas_wait',{runId:batch.runId});
  assert.ok(all.completed,JSON.stringify(all));
  assert.equal((await call('canvas_result',{runId:batch.runId,nodeNumber:join})).text,'Both are present.');
  await page.evaluate(n => window.__store.getState().editResponse(window.atNumber(n).id,'New private text'),join);
  await assert.rejects(call('canvas_result',{runId:batch.runId,nodeNumber:join}),/unchanged/);
  await assert.rejects(call('canvas_text',{nodeNumber:join,part:'answer'}),/unavailable/);
  const failedGroup = await apply('canvas_build',{nodes:[make('failed'),make('skip')],edges:[wire('failed','skip')]});
  const pair = failedGroup.created.map(n => n.nodeNumber);
  const failed = await apply('canvas_dispatch',{nodeNumbers:pair});
  await until(8);
  await emit(8,{type:'run_error',message:'Simulated failure'});
  const settled = await call('canvas_wait',{runId:failed.runId});
  assert.deepEqual(settled.rows.map(row => row.status),['failed','skipped']);
  await assert.rejects(call('canvas_continue',{nodeNumber:pair[0],question:'Must not run'}),/finished/);
  await assert.rejects(call('canvas_generate',{nodeNumber:pair[1],mode:'send'}),/failed|unfinished/);
  await assert.rejects(call('canvas_dispatch',{nodeNumbers:[pair[1]]}),/failed|unfinished/);
  assert.equal((await at(pair[1])).data.initialDraftText,'Task skip');
  assert.equal(requests.length,8);
  const cancelGroup = await apply('canvas_build',{nodes:[make('stop'),make('later')],edges:[wire('stop','later')]});
  const numbers = cancelGroup.created.map(n => n.nodeNumber);
  await assert.rejects(apply('canvas_dispatch',{nodeNumbers:numbers},'escape'),/Cancelled/);
  assert.equal(requests.length,8);
  const stop = await apply('canvas_dispatch',{nodeNumbers:numbers});
  await until(9);
  await apply('canvas_cancel',{runId:stop.runId});
  const stopped = await call('canvas_wait',{runId:stop.runId});
  assert.deepEqual(stopped.rows.map(row => row.status),['interrupted','skipped']);
  assert.equal(requests.length,9);
  const changed = await apply('canvas_build',{nodes:[make('check'),make('changed')],edges:[wire('check','changed')]});
  const guarded = changed.created.map(n => n.nodeNumber);
  const concurrent = await apply('canvas_dispatch',{nodeNumbers:guarded});
  await until(10);
  await page.evaluate(number => {
    const store = window.__store;
    store.setState({ nodes:store.getState().nodes.map(n => n.data.nodeNumber !== number ? n
      : { ...n, data:{ ...n.data, initialDraftText:'User changed this during the preceding run' } }) });
  },guarded[1]);
  await finish(10,'Input complete.');
  const retained = await call('canvas_wait',{runId:concurrent.runId});
  assert.deepEqual(retained.rows.map(row => row.status),['completed','skipped']);
  assert.equal(retained.rows[1].reason,'draft_or_context_changed');
  await assert.rejects(call('canvas_text',{nodeNumber:guarded[1],part:'draft'}),/unavailable/);
  assert.equal(requests.length,10);
  console.log('PASS: paired parallel inputs, dependency ordering, user cancellation, stop, stale drafts and changed answer isolation.');
  const validated = guarded[0];
  const replay = await apply('canvas_generate',{nodeNumber:validated,mode:'replay'});
  await until(11);
  await finish(11,'Second version');
  const replayResult = await call('canvas_wait',{runId:replay.runId});
  assert.equal(replayResult.rows[0].version,2,JSON.stringify(replayResult));
  assert.equal((await at(validated)).data.responses[0],'Input complete.');
  assert.equal((await call('canvas_result',{runId:replay.runId,nodeNumber:validated})).text,'Second version');
  const ask = await apply('canvas_generate',{nodeNumber:validated,mode:'ask',question:'Updated question'});
  const edited = await until(12);
  assert.equal(edited.codexChat.messages.at(-1).content,'Updated question');
  await finish(12,'Edited answer');
  assert.equal((await call('canvas_wait',{runId:ask.runId})).rows[0].version,3);
  const sibling = await apply('canvas_generate',{nodeNumber:validated,mode:'regenerate'});
  assert.equal(sibling.created.length,1,JSON.stringify(sibling));
  assert.notEqual(sibling.created[0],validated);
  await until(13);
  await finish(13,'Sibling answer');
  const regenerated = await call('canvas_wait',{runId:sibling.runId});
  assert.equal(regenerated.completed,true,JSON.stringify(regenerated));
  assert.equal((await call('canvas_result',{runId:sibling.runId,nodeNumber:sibling.created[0]})).text,'Sibling answer');
  assert.equal((await at(validated)).data.response,'Edited answer');
  console.log('PASS: version replay, edited question, regenerated sibling and version-specific result.');
  await finish(1,'Done');
  await page.evaluate(async () => {
    await window.mainTurn;
    const { flushPendingWrites } = await import('/src/lib/persistence.ts');
    await flushPendingWrites();
  });
  await page.reload({ waitUntil:'domcontentloaded' });
  await ready();
  assert.equal((await at(11)).data.response,'Final note.');
  assert.equal((await at(11)).data.model,chat);
  assert.equal((await at(11)).data.agentOptions.effort,'medium');
  assert.deepEqual((await at(11)).position,{ x:1060,y:1850 });
  assert.equal((await at(11)).width,600);
  assert.equal((await at(11)).height,lastHeight);
  assert.equal((await at(11)).hidden ?? false,false);
  assert.equal((await at(10)).data.model,agent);
  assert.equal((await at(10)).data.agentOptions.fast,true);
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);
  console.log('PASS: saved visible nodes, geometry, models, effort, answers and no external calls.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(root,{ recursive:true,force:true,maxRetries:5,retryDelay:100 });
}
