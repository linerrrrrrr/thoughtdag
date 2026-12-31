// Run the exact stdio adapter and extension that are supplied to CLI agents.
// The only responder is a synthetic in-memory canvas, never a user project.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createCanvasHost, fileOnly } from '../runtime/agents/canvas-host.cjs';
import { fileRules, fileChannel } from '../runtime/agents/canvas-files.cjs';
import registerPi from '../runtime/agents/pi-canvas.mjs';

for (const options of [{}, { explicitContextOnly:true, canvasTools:true },
  { codexChat:{}, canvasTools:true }, { canvasTools:true,codexWorkspace:{ explicitContextOnly:true } }]) {
  assert.equal(createCanvasHost(options, () => {}),undefined);
  if (options.canvasTools) assert.equal(fileOnly({ ...options, canvasTools: false, canvasFiles: true }), false);
}
assert.equal(fileOnly({ canvasFiles: true }), true);
assert.equal(fileOnly({ canvasTools: true, canvasFiles: true }), false);
const direct = fileChannel(() => assert.fail('file-only grants cannot invoke canvas actions'));
assert.equal((await direct.call({ mode: 'list' })).success, false);
direct.close();
let claude, pi, proc;
const events = [];
const answer = (host,other,ownerNumber,event) => {
  events.push(event);
  assert.equal(event.type,'canvas_tool_call');
  assert.equal(other.answer(event.id,{success:true,text:'wrong turn'}),false);
  if (event.tool === 'canvas_list_nodes') return;
  assert.equal(event.tool,'canvas_geometry');
  assert.equal(host.answer(event.id,{success:true,text:JSON.stringify({ownerNumber})}),true);
  assert.equal(host.answer(event.id,{success:true,text:'duplicate'}),false);
};
try {
  claude = createCanvasHost({canvasTools:true},event => answer(claude,pi,6,event));
  pi = createCanvasHost({canvasTools:true},event => answer(pi,claude,18,event));
  const flags = await claude.claudeOptions();
  assert.match(flags.at(-1), /mcp__thoughtdag__canvas_call/);
  const {command,args,env} = JSON.parse(flags[flags.indexOf('--mcp-config')+1]).mcpServers.thoughtdag;
  assert.equal(command,process.execPath);
  proc = spawn(command,args,{env:{...process.env,...env},windowsHide:true,stdio:['pipe','pipe','pipe']});
  const stdout = createInterface({input:proc.stdout});
  let id = 0;
  const send = async (method,params) => {
    const line = once(stdout,'line',{signal:AbortSignal.timeout(8000)});
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params}) + '\n');
    const result = JSON.parse((await line)[0]);
    assert.equal(result.id,id);
    return result;
  };
  const request = async (name,args) => (await send('tools/call',{name,arguments:args})).result;
  const init = (await send('initialize',{protocolVersion:'2025-06-18'})).result;
  assert.equal(init.protocolVersion,'2025-06-18');
  proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.deepEqual((await send('tools/list',{})).result.tools.map(t => t.name),['canvas_help','canvas_call']);
  assert.ok((await request('canvas_files', { action: 'roots' })).isError);
  assert.equal((await send('invalid',{})).error.code,-32601);
  assert.ok((await request('canvas_call',{ action:'canvas_geometry',args:{ confirmed:true } })).isError);
  assert.equal(events.length,0);
  const guide = (await request('canvas_help',{action:'skill'})).content[0].text;
  assert.match(guide,/name: thoughtdag-canvas/);
  assert.match(guide,/canvas_create_draft/);
  const registration = new Map();
  process.env.THOUGHTDAG_CANVAS_TURN = await pi.connect();
  registerPi({registerTool: t => registration.set(t.name,t)});
  assert.equal(process.env.THOUGHTDAG_CANVAS_TURN,undefined);
  assert.deepEqual([...registration.keys()],['canvas_help','canvas_call']);
  const commandArgs = { action:'canvas_geometry',args:{} };
  const [left,right] = await Promise.all([request('canvas_call',commandArgs), registration.get('canvas_call').execute('pi-id',commandArgs)]);
  assert.equal(JSON.parse(left.content[0].text).ownerNumber,6);
  assert.equal(JSON.parse(right.content[0].text).ownerNumber,18);
  assert.equal(events.length,2);
  assert.ok(events.some(e => e.callId === 'pi-id'));
  const held = pi.call('canvas_call',{action:'canvas_list_nodes',args:{}},'pending');
  assert.ok(pi.waiting);
  pi.close();
  assert.equal((await held).success,false);
  assert.equal(pi.waiting,false);
  assert.equal((await pi.call('canvas_help',{})).success,false);
  await assert.rejects(registration.get('canvas_call').execute('after-close',commandArgs),/unavailable/);
  claude.close();
  assert.equal((await request('canvas_call',commandArgs)).isError,true);
  assert.equal(events.length,3);
  const exit = once(proc,'exit',{signal:AbortSignal.timeout(5000)});
  proc.stdin.end();
  assert.equal((await exit)[0],0);
  console.log('PASS: MCP stdio, Pi registration, skill discovery, no cross-run replies, cancellation and revocation.');
} finally {
  claude?.close();
  pi?.close();
  if (proc?.exitCode === null) proc.kill();
}

const calls = [];
const combined = createCanvasHost({ canvasTools: true, canvasFiles: true, workspaceInstructions: fileRules }, event => {
  calls.push(event);
  combined.answer(event.id, { success: true, text: 'ok' });
});
try {
  const { tools, systemMessage } = combined.copilotOptions();
  assert.deepEqual(tools.definitions.map(tool => tool.name), ['canvas_help', 'canvas_call', 'canvas_files']);
  assert.ok(systemMessage.content.includes(fileRules));
  const tree = tools.definitions[1], files = tools.definitions[2];
  assert.equal((await tree.handler({ action: 'canvas_files', args: { mode: 'list' } })).resultType, 'success');
  assert.equal((await files.handler({ action: 'resolve', nodeNumber: 6 })).resultType, 'success');
  assert.equal((await files.handler({ mode: 'mkdir', name: 'invalid' })).resultType, 'failure');
  assert.equal((await tree.handler({ action: 'canvas_files', args: { action: 'publish' } })).resultType, 'failure');
  assert.deepEqual(calls.map(call => call.arguments), [{ mode: 'list' }, { action: 'resolve', nodeNumber: 6 }]);
  const registration = new Map();
  process.env.THOUGHTDAG_CANVAS_TURN = await combined.connect();
  registerPi({ registerTool: tool => registration.set(tool.name, tool) });
  assert.deepEqual([...registration.keys()], ['canvas_help', 'canvas_call', 'canvas_files']);
  await registration.get('canvas_files').execute('pi-roots', { action: 'roots' });
  assert.equal(calls.at(-1).arguments.action, 'roots');
  console.log('PASS: canvas actions and per-turn file grants coexist without crossing dispatch or approval scopes.');
} finally {
  combined.close();
}
