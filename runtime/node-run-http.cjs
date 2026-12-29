'use strict';
const { permitted } = require('./browser-storage.cjs');
const { ensureCanvasWorkspace } = require('./managed-documents.cjs');
const { createNodeRunService } = require('./node-run-service.cjs');
const { pythonCommand } = require('./node-runner.cjs');
const { probePython, diagnoseSyntax } = require('./python-environment.cjs');
const { validId } = require('./storage-library.cjs');

const MAX_BODY = 512 * 1024;
const kinds = new Set(['python', 'notebook-cell', 'cli']);
const failure = (status, message) => Object.assign(new Error(message), { status });

function send(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(data));
}

async function body(req) {
  if (req.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > MAX_BODY) throw failure(413, 'Code exceeds the request limit.');
    return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw failure(413, 'Code exceeds the request limit.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw failure(400, 'Invalid JSON request.'); }
}

function createNodeRunHost(workspaceRoot, options = {}) {
  const service = createNodeRunService(options);
  let legacyActive = 0;
  let language;
  const languageService = () => {
    if (!language) language = require('./python-language.cjs').createPythonLanguageService();
    return language;
  };
  function scope(request) {
    if (!validId(request.namespace) || typeof request.canvasId !== 'string' || !request.canvasId || request.canvasId.length > 512) {
      throw failure(400, 'Invalid canvas execution scope.');
    }
    return JSON.stringify([request.namespace, request.canvasId]);
  }
  async function runRequest(request) {
    const canvasKey = scope(request);
    if (!kinds.has(request.kind) || typeof request.source !== 'string' || !request.source.trim() ||
        request.nodeId !== undefined && (typeof request.nodeId !== 'string' || request.nodeId.length > 512) ||
        request.clientRequestId !== undefined && (typeof request.clientRequestId !== 'string' || !request.clientRequestId || request.clientRequestId.length > 128) ||
        request.environment !== undefined && (!request.environment || typeof request.environment !== 'object' || Array.isArray(request.environment))) {
      throw failure(400, 'Invalid runnable node request.');
    }
    const cwd = await ensureCanvasWorkspace(workspaceRoot, request.namespace, request.canvasId);
    return { ...request, canvasKey, cwd };
  }
  async function handle(req, res, next) {
    if (req.url?.split('?')[0] !== '/__thoughtdag_run') return next();
    if (!permitted(req, 'x-thoughtdag-run') || (req.method === 'POST' && !req.headers.origin)) {
      return send(res, 403, { error: 'Local same-origin access required.' });
    }
    // Keep the original probe contract for older clients and static exports.
    if (req.method === 'GET') return send(res, 200, { service: 'thoughtdag-local-runner', version: 1 });
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return send(res, 405, { error: 'A JSON POST request is required.' });
    }
    try {
      const request = await body(req);
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw failure(400, 'Invalid request.');
      if (!request.op) {
        // Compatibility for older local clients. New clients use host-owned run
        // identifiers and explicit interrupt; their HTTP lifecycle never owns a run.
        if (legacyActive >= 8) throw failure(429, 'Too many concurrent runs.');
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        legacyActive++;
        try {
          const input = await runRequest(request);
          return send(res, 200, await service.runner.run({ ...input, signal: controller.signal }));
        } finally { legacyActive--; res.off('close', abort); }
      }
      if (request.op === 'environments') return send(res, 200, { local: await probePython(request.pythonPath), connections: service.jupyter.connections() });
      if (request.op === 'connections') return send(res, 200, { connections: service.jupyter.connections() });
      if (request.op === 'connect') return send(res, 200, await service.jupyter.connect(request));
      if (request.op === 'disconnect') return send(res, 200, service.disconnect(request.connectionId));
      if (request.op === 'kernels') return send(res, 200, await service.jupyter.list(request.connectionId));
      if (request.op === 'kernelAttach') return send(res, 200, await service.jupyter.kernelAttach(request));
      if (request.op === 'kernelStart') return send(res, 200, await service.jupyter.start(request));
      if (request.op === 'kernelRestart') {
        const input = request.connectionId ? request : { ...request, canvasKey: scope(request) };
        return send(res, 200, await service.restart(input));
      }
      if (request.op === 'start') return send(res, 202, service.start(await runRequest(request)));
      if (request.op === 'status') return send(res, 200, service.status(request.runId));
      if (request.op === 'interrupt') return send(res, 200, await service.interrupt(request.runId));
      if (request.op === 'runs') {
        scope(request);
        return send(res, 200, service.runs(request));
      }
      if (request.op === 'diagnose' || request.op === 'complete') {
        scope(request);
        if (typeof request.source !== 'string') throw failure(400, 'Expected Python source.');
        if (request.op === 'complete' && (!Number.isInteger(request.line) || request.line < 1 || !Number.isInteger(request.column) || request.column < 1)) {
          throw failure(400, 'Expected a one-based cursor position.');
        }
        const cwd = await ensureCanvasWorkspace(workspaceRoot, request.namespace, request.canvasId);
        const { command: pythonPath } = await pythonCommand(request.pythonPath);
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        const input = { source: request.source, pythonPath, cwd, documentId: request.documentId || request.nodeId,
          line: request.line, column: request.column, signal: controller.signal };
        try {
          try { return send(res, 200, await languageService()[request.op](input)); }
          catch (error) {
            if (request.op !== 'diagnose' || controller.signal.aborted) throw error;
            return send(res, 200, { ...await diagnoseSyntax(input), degraded: true, warning: 'Static type analysis is unavailable; only syntax was checked.' });
          }
        } finally { res.off('close', abort); }
      }
      throw failure(400, 'Unknown execution operation.');
    } catch (error) {
      send(res, error.status || 500, { error: service.jupyter.sanitize ? service.jupyter.sanitize(error.message) : error.message,
        ...(error.reason && { reason: error.reason }) });
    }
  }
  return { handle, close: async () => { await Promise.all([service.close(), language?.close()]); } };
}

module.exports = { createNodeRunHost };
