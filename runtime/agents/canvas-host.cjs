'use strict';

// One Agent turn owns its endpoint and its pending answers. No browser URL,
// permanent registration, workspace file or service credential is involved.
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { canvasTools, toolsWithFiles, allowsCanvasTools, canvasToolInstructions, resolveCanvasCall } = require('./canvas-tools.cjs');

const unavailable = { success: false, text: 'This canvas turn is no longer available.' };

function fileOnly(req) {
  return allowsCanvasTools(req) && req.canvasFiles === true && req.canvasTools !== true;
}

function createCanvasHost(req, emit) {
  if (!allowsCanvasTools(req) || req.canvasTools !== true) return;
  const files = req.canvasFiles === true;
  const tools = files ? toolsWithFiles : canvasTools;
  const prompt = [canvasToolInstructions, req.workspaceInstructions].filter(Boolean).join('\n\n');
  const pending = new Map(), sockets = new Set();
  const token = randomUUID();
  let closed = false, server, directory;

  function answer(id, response) {
    const resolve = pending.get(id);
    if (!resolve || closed) return false;
    pending.delete(id);
    resolve(typeof response?.success === 'boolean' && typeof response.text === 'string' ? response : unavailable);
    return true;
  }

  async function call(name, args, callId) {
    if (closed) return unavailable;
    let operation;
    try { operation = resolveCanvasCall(name, args, files); }
    catch (err) { return { success: false, text: err.message }; }
    if (operation.help !== undefined) return { success: true, text: typeof operation.help === 'string' ? operation.help : JSON.stringify(operation.help) };
    const id = 'canvas-' + randomUUID();
    return new Promise(resolve => {
      pending.set(id, resolve);
      emit({ type: 'canvas_tool_call', id, callId: typeof callId === 'string' && callId || id, ...operation });
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const resolve of pending.values()) resolve(unavailable);
    pending.clear();
    for (const socket of sockets) socket.destroy();
    if (server?.listening) server.close();
    if (directory) {
      try { fs.rmdirSync(directory); } catch { /* Socket cleanup can complete asynchronously. */ }
    }
  }

  // CLI adapters connect once per call. A bounded, newline-delimited JSON
  // request has no routing fields for choosing another canvas or another run.
  async function connect() {
    if (closed || server) throw new Error('Canvas bridge unavailable.');
    const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\thoughtdag-' + randomUUID()
      : path.join(directory = fs.mkdtempSync(path.join(os.tmpdir(), 'td-tools-')), 'run.sock');
    server = net.createServer(socket => {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => sockets.delete(socket));
      socket.setEncoding('utf8');
      socket.setTimeout(15000, () => socket.destroy());
      let received = false, buffer = '';
      socket.on('data', chunk => {
        if (received) return socket.destroy();
        buffer += chunk;
        if (buffer.length > 8 * 1024 * 1024) return socket.destroy();
        if (!buffer.includes('\n')) return;
        received = true;
        socket.setTimeout(0);
        let message;
        try { message = JSON.parse(buffer); } catch { return socket.destroy(); }
        if (!message || message.token !== token || closed) return socket.destroy();
        call(message.name, message.args, message.id)
          .then(reply => { if (!socket.destroyed) socket.end(JSON.stringify(reply) + '\n'); })
          .catch(() => socket.destroy());
      });
    });
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(pipe, resolve);
      });
      server.unref();
      if (closed) {
        server.close();
        throw new Error('Canvas bridge closed during startup.');
      }
      return JSON.stringify({ pipe, token, files });
    } catch (err) { close(); throw err; }
  }

  function copilotOptions() {
    const definitions = tools.map(({ name, description, inputSchema }) => ({
      name, description, parameters: inputSchema, defer: 'never',
      async handler(args, invocation) {
        const reply = await call(name, args, invocation?.toolCallId);
        return { resultType: reply.success ? 'success' : 'failure', textResultForLlm: reply.text, skipLargeOutputProcessing: true };
      },
    }));
    return { tools: { definitions }, systemMessage: { mode: 'append', content: prompt } };
  }

  async function claudeOptions() {
    const endpoint = await connect();
    const config = { mcpServers: { thoughtdag: {
      type: 'stdio', command: process.execPath, args: [path.join(__dirname, 'canvas-mcp.cjs')],
      env: { ELECTRON_RUN_AS_NODE: '1', THOUGHTDAG_CANVAS_TURN: endpoint },
    } } };
    const instructions = prompt.replaceAll('canvas_files', 'mcp__thoughtdag__canvas_files').replaceAll('canvas_help', 'mcp__thoughtdag__canvas_help')
      .replaceAll('canvas_call', 'mcp__thoughtdag__canvas_call');
    return ['--mcp-config', JSON.stringify(config), '--append-system-prompt', instructions];
  }

  return { answer, call, connect, copilotOptions, claudeOptions, close,
    get waiting() { return pending.size > 0; } };
}
module.exports = { createCanvasHost, fileOnly };
