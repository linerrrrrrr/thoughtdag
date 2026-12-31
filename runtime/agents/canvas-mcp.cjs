'use strict';

// Private stdio MCP adapter for one Claude Code invocation.
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const { takeClient, canvasToolInstructions } = require('./canvas-tool-client.cjs');
const client = takeClient();
if (!client) process.exit(1);
const prefix = randomUUID();
const respond = (id, response) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\n');
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', async line => {
  let message;
  try { message = JSON.parse(line); } catch { return respond(null, { error: { code: -32700, message: 'Invalid JSON' } }); }
  if (!message || message.id === undefined) return;
  const { id, method, params } = message;
  try {
    if (method === 'initialize') {
      const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
      return respond(id, { result: {
        protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions.at(-1),
        capabilities: { tools: {} }, serverInfo: { name: 'thoughtdag', version: '1.0.0' }, instructions: canvasToolInstructions,
      } });
    }
    if (method === 'ping') return respond(id, { result: {} });
    if (method === 'tools/list') {
      const tools = client.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
      return respond(id, { result: { tools } });
    }
    if (method === 'tools/call') {
      const result = await client.call(params?.name, params?.arguments ?? {}, prefix + ':' + id);
      return respond(id, { result: { content: [{ type: 'text', text: result.text }], isError: !result.success } });
    }
    respond(id, { error: { code: -32601, message: 'Unsupported method' } });
  } catch {
    respond(id, { error: { code: -32603, message: 'Canvas unavailable. Verify whether any change was applied.' } });
  }
});
lines.once('close', () => process.exit(0));
