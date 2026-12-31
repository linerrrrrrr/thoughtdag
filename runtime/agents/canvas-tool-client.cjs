'use strict';

const net = require('node:net');
const { canvasTools, toolsWithFiles, canvasToolInstructions } = require('./canvas-tools.cjs');

function takeClient() {
  const config = process.env.THOUGHTDAG_CANVAS_TURN;
  delete process.env.THOUGHTDAG_CANVAS_TURN;
  if (!config) return;
  const { pipe, token, files } = JSON.parse(config);
  const call = (name, args, id) => new Promise(resolve => {
    const socket = net.createConnection(pipe);
    const lost = () => {
      socket.destroy();
      resolve({ success: false, text: 'Canvas reply unavailable. Check the live state before attempting another write.' });
    };
    let buffer = '';
    socket.setEncoding('utf8');
    socket.once('error', lost);
    socket.once('close', lost);
    socket.once('connect', () => socket.write(JSON.stringify({ token, name, args, id }) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 32 * 1024 * 1024) return lost();
      if (!buffer.includes('\n')) return;
      try { resolve(JSON.parse(buffer)); } catch { return lost(); }
      socket.end();
    });
  });
  return { call, tools: files ? toolsWithFiles : canvasTools };
}

module.exports = { takeClient, canvasToolInstructions };
