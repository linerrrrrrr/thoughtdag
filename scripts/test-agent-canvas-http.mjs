// Optional end-to-end test. Real Codex CLI and browser, local synthetic model
// endpoint, fresh credentials directory, no external requests or user data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { AGENT_API_PREFIX } from '../runtime/api-model-sources.mjs';

const project = fileURLToPath(new URL('../',import.meta.url));
const scratch = path.join(project,'local-tests');
const root = await mkdtemp(path.join(tmpdir(), 'td-live-bridge-'));
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
// The CLI requires a catalogued model for explicit Chat effort, even on loopback.
const id = process.env.THOUGHTDAG_TEST_CODEX_MODEL || 'gpt-5.5', agent = 'codex/codex/' + id, chat = 'codex-chat/' + id;
const fixture = 'Isolated agent verification step.';
const followUp = 'Follow up on the verified input.';
const chatAnswer = 'Chat received the verified answer.';
const failures = [], receipts = [], turns = [];
let browser, server, host, proxy, model, next = 0, childCalls = 0, chatCalls = 0;
async function jsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function failed(res, error) {
  failures.push(error.message);
  console.error(error.message);
  res.writeHead(400).end();
}
function complete(res, requestId, value) {
  const base = {id:'resp_' + requestId, model:id, object:'response', created_at:1234};
  const emit = frame => res.write('event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n');
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
  emit({type:'response.created',response:{...base,status:'in_progress',output:[]}});
  const text = typeof value === 'string';
  const item = text ? {type:'message',role:'assistant',id:'msg_' + requestId,content:[],status:'in_progress'}
    : {type:'function_call',id:'fc_' + requestId,call_id:'call_' + requestId,name:value.name,arguments:'',status:'in_progress'};
  emit({type:'response.output_item.added',output_index:0,item});
  if (text) {
    const part = {type:'output_text',text:'',annotations:[]};
    emit({type:'response.content_part.added',output_index:0,content_index:0,item_id:item.id,part});
    emit({type:'response.output_text.delta',output_index:0,content_index:0,item_id:item.id,delta:value});
    part.text = value;
    emit({type:'response.output_text.done',output_index:0,content_index:0,item_id:item.id,text:value});
    emit({type:'response.content_part.done',output_index:0,content_index:0,item_id:item.id,part});
    item.content.push(part);
  } else {
    item.arguments = JSON.stringify(value.args);
    emit({type:'response.function_call_arguments.delta',output_index:0,item_id:item.id,delta:item.arguments});
    emit({type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:item.arguments});
  }
  item.status = 'completed';
  emit({type:'response.output_item.done',output_index:0,item});
  emit({type:'response.completed',response:{...base,status:'completed',output:[item],
    usage:{input_tokens:12,output_tokens:4,total_tokens:16}}});
  res.end();
}
const operation = (action,args) => ({name:'canvas_call',args:{action,args}});
const parentScript = [
  () => ({name:'canvas_help',args:{action:'skill'}}),
  () => operation('canvas_create_draft',{kind:'agent',model:agent,effort:'high',side:'right',gap:80,question:fixture}),
  () => operation('canvas_generate',{nodeNumber:receipts[0].nodeNumber,mode:'send'}),
  () => operation('canvas_apply',{planId:receipts[1].planId}),
  () => operation('canvas_wait',{runId:receipts[2].runId}),
  () => operation('canvas_result',{nodeNumber:receipts[0].nodeNumber,runId:receipts[2].runId}),
  () => operation('canvas_continue',{nodeNumber:receipts[0].nodeNumber,kind:'chat',model:chat,effort:'low',
    question:followUp,side:'bottom'}),
  () => operation('canvas_generate',{nodeNumber:receipts[5].nodeNumber,mode:'send'}),
  () => operation('canvas_apply',{planId:receipts[6].planId}),
  () => operation('canvas_wait',{runId:receipts[7].runId}),
  () => operation('canvas_result',{nodeNumber:receipts[5].nodeNumber,runId:receipts[7].runId}),
  () => 'Verified both answers.',
];
async function respond(req,res) {
  assert.ok(req.url.endsWith('/responses'));
  assert.equal(req.headers.authorization,'Bearer synthetic-only');
  const { input, tools, reasoning } = await jsonBody(req);
  const messages = input.filter(i => i.type === 'message' && i.role === 'user');
  if (JSON.stringify(messages).includes(followUp)) {
    assert.ok(!tools?.some(t => t.name === 'canvas_help' || t.name === 'canvas_call'));
    assert.match(JSON.stringify(input), /Isolated agent result\./);
    assert.equal(reasoning.effort,'low');
    assert.equal(++chatCalls,1);
    return complete(res,'followup',chatAnswer);
  }
  assert.ok(tools.some(t => t.name === 'canvas_help') && tools.some(t => t.name === 'canvas_call'));
  if (JSON.stringify(messages).includes(fixture)) {
    assert.equal(reasoning.effort,'high');
    assert.equal(++childCalls,1);
    return complete(res,'child','Isolated agent result.');
  }
  const index = next++;
  assert.ok(index < parentScript.length,'Unexpected parent turn');
  const prior = input.filter(item => item.type === 'function_call_output').at(-1);
  if (index === 1) assert.match(JSON.stringify(prior),/thoughtdag-canvas/);
  if (index > 1) {
    assert.equal(receipts.length,index - 1);
    const result = receipts.at(-1);
    assert.ok(JSON.stringify(prior).includes(Object.keys(result)[0]));
  }
  if (index === 5) assert.equal(receipts[3].completed,true,JSON.stringify({turns,childCalls,status:receipts[3]}));
  if (index === 6) assert.equal(receipts[4].text,'Isolated agent result.');
  if (index === 10) assert.equal(receipts[8].completed,true,JSON.stringify(receipts[8]));
  if (index === 11) assert.equal(receipts[9].text,chatAnswer);
  complete(res,'parent_' + index,parentScript[index]());
}

// The API process must enforce the same origin checks as a live development
// launch. Stage only source files. Never read a checkout's .env or MCP config.
async function prepareProxy() {
  await mkdir(scratch, { recursive: true });
  host = await mkdtemp(path.join(scratch, 'td-agent-host-'));
  await copyFile(path.join(project, 'server.mjs'), path.join(host, 'server.mjs'));
  await cp(path.join(project, 'runtime'), path.join(host, 'runtime'), { recursive: true });
  await cp(path.join(project, '.agents/skills/thoughtdag-canvas'), path.join(host, 'commands/thoughtdag-canvas'), { recursive: true });
}

async function startProxy(apiPort, front) {
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(apiPort), VITE_PORT: new URL(front).port,
    THOUGHTDAG_DISK_STORAGE: '1', THOUGHTDAG_HOME: path.join(host, 'local-data/data'), THOUGHTDAG_NATIVE_OFFICE: '0' };
  proxy = spawn(process.execPath, ['server.mjs'], { cwd: host, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  let output = '';
  for (const stream of [proxy.stdout, proxy.stderr]) stream.on('data', chunk => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Isolated proxy startup timed out. ' + output)), 45000);
    const fail = reason => { clearTimeout(timer); reject(new Error(String(reason) + ' ' + output)); };
    proxy.once('error', fail);
    proxy.once('exit', fail);
    proxy.stdout.on('data', () => {
      if (output.includes('running on http://localhost:' + apiPort)) { clearTimeout(timer); resolve(); }
    });
  });
}

async function intercept(route, url, api, origin, baseURL) {
  assert.equal(url.origin, api);
  const headers = { 'access-control-allow-origin': origin };
  const name = url.pathname.slice('/api/agents/'.length);
  if (name === 'available') return route.fulfill({ headers, json: { codex: 'fixture' } });
  if (name === 'models') {
    return route.fulfill({ headers, json: url.searchParams.get('runtime') !== 'codex' ? { installed: false, models: [] } : {
      installed:true,localChat:true,default:'codex/' + id,
      models:[{provider:'codex',id,name:'Fixture',efforts:['low','medium','high'],defaultEffort:'medium'}],
    } });
  }
  // Only substitute the model endpoint. Forward runs, approvals, tool replies,
  // workspace, history and the event stream through the real local proxy.
  if (name === 'run') {
    const request = route.request().postDataJSON();
    assert.equal(request.runtime,'codex');
    if (request.codexChat) {
      assert.ok(!request.canvasTools && !request.cwd);
      assert.equal(request.model.provider,'codex-chat');
      assert.equal(request.codexChat.effort,'low');
      assert.ok(request.codexChat.messages.some(m => m.role === 'assistant' && m.content.includes('Isolated agent result.')));
      turns.push(request.codexChat.effort);
    } else {
      assert.equal(request.canvasTools,true);
      assert.ok(path.resolve(request.cwd).startsWith(host + path.sep));
      turns.push(request.effort);
      request.model = { id, provider: AGENT_API_PREFIX + 'local' };
      request.apiConnection = { id:'local', protocol:'responses', baseURL, apiKey:'synthetic-only',
        model:{ id, efforts:['low','medium','high'] } };
    }
    return route.continue({ postData: JSON.stringify(request) });
  }
  if (name === 'answer') {
    const { response } = route.request().postDataJSON();
    assert.equal(response.success,true,response.text?.slice(0,200));
    receipts.push(JSON.parse(response.text));
  }
  return route.continue();
}

try {
  // Playwright manages its own temporary profile. Start the browser before
  // replacing the application data environment required by Windows Edge.
  browser = await chromium.launch({executablePath,headless:true});
  // Limit the entire test process to isolated local configuration before the
  // agent host is imported. No installed model accounts or login files.
  for (const key of Object.keys(process.env)) {
    if (!/^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|WINDIR|PROGRAMFILES.*|TEMP|TMP|USER|USERNAME|SYSTEMDRIVE|LANG|LC_ALL|SHELL|CODEX_APP_RUNTIME_CLI_PATH)$/i.test(key)) delete process.env[key];
  }
  await mkdir(path.join(root,'.codex'));
  Object.assign(process.env,{HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,CODEX_HOME:path.join(root,'.codex'),
    XDG_CONFIG_HOME:root,THOUGHTDAG_HOME:root,THOUGHTDAG_DISK_STORAGE:'0',TD_AGENT_IDLE_MS:'30000',
    NO_PROXY:'127.0.0.1,localhost',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  const {FILE_ROOTS} = await import('../runtime/sessions-fs.cjs');
  assert.equal(path.resolve(FILE_ROOTS['codex-sessions']),path.resolve(root,'.codex','sessions'));
  assert.ok(Object.values(FILE_ROOTS).every(dir => path.resolve(dir).startsWith(root + path.sep)));
  model = createServer((req,res) => respond(req,res).catch(error => failed(res,error)));
  model.listen(0,'127.0.0.1');
  await once(model,'listening');
  const baseURL = 'http://127.0.0.1:' + model.address().port + '/v1';
  process.env.TD_TEST_CHAT_TOKEN = 'synthetic-only';
  await writeFile(path.join(root,'.codex','config.toml'),[
    'model_provider="loopback"', 'cli_auth_credentials_store="ephemeral"',
    '[model_providers.loopback]', 'name="Isolated test"', 'base_url="' + baseURL + '"',
    'env_key="TD_TEST_CHAT_TOKEN"', 'wire_api="responses"', 'requires_openai_auth=false', 'supports_websockets=false',
  ].join('\n'));
  await prepareProxy();
  const probe = createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const api = 'http://127.0.0.1:' + port;
  const dataRoot = path.join(host,'local-data/data');
  process.env.THOUGHTDAG_HOME = dataRoot;
  // Both processes must derive the visible Canvas Files path from the same checkout.
  const { default: storage } = await import(pathToFileURL(path.join(host,'runtime/browser-storage.cjs')).href);
  server = await createTestServer({ logLevel:'error', server:{hmr:false,watch:null},
    define:{'import.meta.env.VITE_API_BASE':JSON.stringify(api),__THOUGHTDAG_DISK_STORAGE_REQUIRED__:'true'},
    plugins:[{ name:'test-canvas-storage', configureServer(vite) {
      vite.middlewares.use(storage.createBrowserStorage({dataRoot, database:true}));
    } }] });
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  await startProxy(port, origin);
  const local = await fetch(origin + '/__thoughtdag_storage', {headers:{'x-thoughtdag-storage':'1'}});
  assert.equal((await local.json()).engine, 'sqlite');
  // An unsupported verb checks origin validation without changing a deployment.
  const officeStatus = async source => {
    const res = await fetch(api + '/api/office/deployment', {
      method:'PUT', headers:{origin:source,'x-thoughtdag-office':'1'},
    });
    await res.text();
    return res.status;
  };
  assert.equal(await officeStatus(origin),405);
  assert.equal(await officeStatus('http://127.0.0.1:5173'),403);
  const page = await browser.newPage({viewport:{width:1440,height:940}});
  page.on('pageerror',error => failures.push(error.message));
  page.on('console',msg => { if (msg.text().includes('turn not adopted')) console.warn(msg.text()); });
  await page.route('**/*',async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'api.github.com') return route.fulfill({json:url.pathname.endsWith('/releases') ? [] : {}});
    if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return route.abort();
    if (url.pathname.startsWith('/api/agents/')) {
      try { return await intercept(route, url, api, origin, baseURL); }
      catch (error) { failures.push(error.message); console.error(error); return route.abort(); }
    }
    if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/roots')) {
      return route.fulfill({json:{models:[],providers:[],sessions:[],topics:[]},headers:{'access-control-allow-origin':origin}});
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded','yes');
    localStorage.setItem('thoughtdag.tutorialDone','1');
  });
  await page.goto(origin,{waitUntil:'domcontentloaded',timeout:90000});
  const ready = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.desktopAgents
    && window.__rf && window.__projects?.getState().activeId,undefined,{timeout:60000});
  await ready();
  await page.evaluate(async modelId => {
    const {buildQuestionDraft} = await import('/src/lib/question-draft.ts');
    const {ensureAgentsFresh} = await import('/src/lib/use-models.ts');
    const {generateId} = await import('/src/utils.ts');
    const store = window.__store;
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    await ensureAgentsFresh();
    // Simulate a visible #6 and two hidden side-chat turns, including the
    // owner of the live Agent call. Its output must return to the main canvas.
    const nodes = [], edges = [];
    for (let i = 0; i < 3; i++) {
      const {node, edge} = buildQuestionDraft({ nodes }, { parentId:nodes.at(-1)?.id,
        position:i ? {x:-9000,y:-9000} : {x:100,y:160} },generateId());
      Object.assign(node,{selected:false,hidden:i>0,height:460});
      Object.assign(node.data,{isEditing:false,questionEditor:undefined,sideChatMember:i>0,
        ...(i<2 && {question:'Parent '+i,response:'Evidence '+i,responses:['Evidence '+i],responseIndex:0})});
      nodes.push(node);
      if (edge) edges.push({...edge,hidden:true,data:{sideDock:i===1 ? 'root' : 'turn'}});
    }
    store.setState({nodes:[],edges:[],lastNodeNumber:5});
    store.setState({nodes,edges});
    store.getState().pushHistory();
    window.testDone = false;
    void store.getState().editQuestion(nodes.at(-1).id,'Next to #6 create a visible Agent, send a question, follow up in Chat and verify both answers.',{model:modelId})
      .finally(() => {window.testDone = true;});
  },agent);
  await page.waitForFunction(() => window.testDone || window.__ui.getState().confirmRequest,undefined,{timeout:65000});
  const early = await page.evaluate(() => window.testDone && window.__store.getState().nodes.map(n => n.data.response.slice(0,220)));
  if (early) assert.fail(JSON.stringify({early,failures,turns,toasts:await page.evaluate(() => window.__ui.getState().toasts.map(t=>t.message))}));
  const confirm = page.locator('[role="alertdialog"]');
  assert.match(await confirm.innerText(),/high/);
  await confirm.locator('button').last().click();
  await page.waitForFunction(() => window.testDone || window.__ui.getState().confirmRequest?.message.includes('low'),undefined,{timeout:80000});
  assert.equal(await page.evaluate(() => window.testDone),false,JSON.stringify(failures));
  assert.match(await confirm.innerText(),/low/);
  await confirm.locator('button').last().click();
  await page.waitForFunction(() => window.testDone,undefined,{timeout:80000});
  if (failures.length) console.error(await page.evaluate(() => window.__store.getState().nodes
    .map(n => [n.data.nodeNumber,n.data.generationFailed,n.data.response.slice(0,250)])));
  assert.deepEqual(failures,[]);
  assert.equal(next,parentScript.length);
  assert.equal(childCalls,1);
  assert.equal(chatCalls,1);
  assert.equal(receipts.length,10);
  assert.equal(turns.length,3);
  const check = async () => {
    const scene = await page.evaluate(() => {
      const state = window.__store.getState();
      const nodes = state.nodes.filter(n=>!n.hidden), edges = state.edges.filter(e=>!e.hidden);
      return {nodes:nodes.map(n => ({question:n.data.question,answer:n.data.response,model:n.data.model,adopted:n.data.importSource?.runner,
        effort:n.data.agentOptions?.effort,draft:n.data.initialDraftText,number:n.data.nodeNumber,x:n.position.x,y:n.position.y})),
        connected:edges.some(e => e.source === nodes[1]?.id && e.target === nodes[2]?.id)};
    });
    assert.deepEqual(scene.nodes.map(n=>n.number),[6,9,10]);
    assert.ok(scene.nodes[1].x > scene.nodes[0].x && scene.nodes[1].y >= 0);
    assert.ok(scene.nodes[2].y > scene.nodes[1].y);
    assert.equal(scene.nodes[1].model,agent);
    assert.equal(scene.nodes[1].effort,'high');
    assert.equal(scene.nodes[1].answer,'Isolated agent result.');
    assert.equal(scene.nodes[1].adopted,'codex');
    assert.equal(scene.nodes[1].number,receipts[0].nodeNumber);
    assert.equal(scene.nodes[2].model,chat);
    assert.equal(scene.nodes[2].effort,'low');
    assert.equal(scene.nodes[2].question,followUp);
    assert.equal(scene.nodes[2].answer,chatAnswer);
    assert.equal(scene.nodes[2].number,receipts[5].nodeNumber);
    assert.equal(scene.connected,true);
  };
  await check();
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushLocalSaves());
  assert.ok(existsSync(path.join(dataRoot,'thoughtdag.sqlite')));
  await page.reload({waitUntil:'domcontentloaded'});
  await ready();
  await check();
  console.log('PASS: real Codex CLI, separate local proxy, two approvals, #6 side chat to visible #9 Agent and #10 Chat, inherited answer and SQLite reload.');
} finally {
  await browser?.close();
  if (proxy?.pid && proxy.exitCode === null && proxy.signalCode === null) {
    const stopped = once(proxy,'exit');
    proxy.kill();
    await stopped;
  }
  model?.closeAllConnections();
  model?.close();
  await server?.close();
  if (host && path.dirname(host) === scratch) await rm(host,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
