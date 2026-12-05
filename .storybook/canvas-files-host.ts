import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';

// Only the document service uses this workspace. Graphs and preferences keep
// using the workbench's per-tab sample storage.
const require = createRequire(import.meta.url);
const { permitted, bodyJson, send } = require('../runtime/browser-storage.cjs');
const { createManagedDocuments, ensureCanvasWorkspace } = require('../runtime/managed-documents.cjs');

export function workbenchCanvasFiles(): Plugin {
  function install(server: Pick<ViteDevServer, 'config' | 'middlewares'>) {
    const root = path.join(server.config.root, 'local-data', 'storybook', 'workspaces');
    const documentFile = createManagedDocuments(root);
    server.middlewares.use('/workbench-files', async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/') return next();
      if (!permitted(req, 'x-workbench-files') || (req.method === 'POST' && !req.headers.origin)) {
        return send(res, 403, { error: 'Local same-origin access required' });
      }
      if (req.method === 'GET') return send(res, 200, { service: 'thoughtdag-workbench-files' });
      if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return send(res, 405, { error: 'A JSON POST request is required' });
      }
      let request;
      try { request = await bodyJson(req); } catch { return send(res, 400, { error: 'Invalid file request' }); }
      if (typeof request?.op !== 'string') return send(res, 400, { error: 'Invalid file operation' });
      try {
        const result = request.op === 'canvasWorkspace'
          ? await ensureCanvasWorkspace(root, request.namespace, request.canvasId, request.canvasName, request.purpose)
          : await documentFile(request);
        return send(res, 200, result);
      } catch {
        return send(res, 500, { error: 'The sample canvas file operation failed' });
      }
    });
  }
  return { name: 'workbench-canvas-files', configureServer: install, configurePreviewServer: install };
}
