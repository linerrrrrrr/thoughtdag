'use strict';
const { permitted } = require('./browser-storage.cjs');
const { ensureCanvasWorkspace } = require('./managed-documents.cjs');
const { createNodeRunner } = require('./node-runner.cjs');
const { validId } = require('./storage-library.cjs');

const MAX_BODY = 512 * 1024;
const kinds = new Set(['python', 'notebook-cell', 'cli']);

function send(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(data));
}

function createNodeRunHost(workspaceRoot, options) {
  const runner = createNodeRunner(options);
  let active = 0;
  async function handle(req, res, next) {
    if (req.url?.split('?')[0] !== '/__thoughtdag_run') return next();
    if (!permitted(req, 'x-thoughtdag-run') || (req.method === 'POST' && !req.headers.origin)) {
      return send(res, 403, { error: 'Local same-origin access required.' });
    }
    if (req.method === 'GET') return send(res, 200, { service: 'thoughtdag-local-runner', version: 1 });
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return send(res, 405, { error: 'A JSON POST request is required.' });
    }
    if (active >= 8) return send(res, 429, { error: 'Too many concurrent runs.' });
    active++;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return send(res, 413, { error: 'Code exceeds the request limit.' });
        chunks.push(chunk);
      }
      let request;
      try { request = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* rejected below */ }
      if (!request || !kinds.has(request.kind) || typeof request.source !== 'string' || !request.source.trim() ||
          typeof request.canvasId !== 'string' || !request.canvasId || request.canvasId.length > 512 ||
          !validId(request.namespace)) {
        return send(res, 400, { error: 'Invalid runnable node request.' });
      }
      const cwd = await ensureCanvasWorkspace(workspaceRoot, request.namespace, request.canvasId);
      const canvasKey = JSON.stringify([request.namespace, request.canvasId]);
      const result = await runner.run({ kind: request.kind, source: request.source, cwd, canvasKey, signal: controller.signal });
      send(res, 200, result);
    } catch (error) {
      send(res, 500, { error: error.message });
    } finally {
      active--;
    }
  }
  return { handle, close: runner.close };
}

module.exports = { createNodeRunHost };
