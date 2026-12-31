'use strict';

// A same-origin, loopback-only persistence endpoint for a locally hosted canvas.
// A data directory owns one canvas library across local hostnames and ports.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Worker } = require('node:worker_threads');
const { setTimeout: delay } = require('node:timers/promises');
const { storageLibrary, validId, failure } = require('./storage-library.cjs');
const { fileRecords } = require('./merge-legacy-storage.cjs');
const { withStorageLock } = require('./storage-lock.cjs');

const PREFIX = '/__thoughtdag_storage';
const MAX_REQUEST_BYTES = 256 * 1024 * 1024;
const MAX_VAULT_FILE_BYTES = 192 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function permitted(req, header = 'x-thoughtdag-storage') {
  if (!LOOPBACK.has(req.socket.remoteAddress) || req.headers[header] !== '1') return false;
  const host = String(req.headers.host || '');
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}` && origin !== `https://${host}`) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin';
}

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(payload));
}

async function bodyJson(req) {
  if (req.body !== undefined) return req.body;
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) throw new Error('Request is too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function validateKey(key) {
  if (typeof key !== 'string' || Buffer.byteLength(key) > 4096) throw failure(400, 'Invalid key');
}

function recordPath(base, key) {
  validateKey(key);
  const encoded = Buffer.from(key, 'utf8').toString('base64url') || '_';
  const chunks = encoded.match(/.{1,80}/g);
  const parts = chunks.map((part) => `k-${part}`);
  parts[parts.length - 1] += '.json';
  return path.join(base, ...parts);
}

async function atomicWrite(file, text) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = path.join(dir, `.write-${crypto.randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.rename(temporary, file);
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function listKeys(dir, prefixes = []) {
  const found = [];
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return found; throw err; }
  for (const entry of entries) {
    if (!entry.name.startsWith('k-')) continue;
    if (entry.isDirectory()) {
      found.push(...await listKeys(path.join(dir, entry.name), [...prefixes, entry.name.slice(2)]));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      const encoded = [...prefixes, entry.name.slice(2, -5)].join('');
      found.push(encoded === '_' ? '' : Buffer.from(encoded, 'base64url').toString('utf8'));
    }
  }
  return found;
}

function localStorageContext(dataRoot) {
  if (!dataRoot || !path.isAbsolute(dataRoot)) throw new Error('An absolute data root is required');
  return { root: path.join(dataRoot, 'browser-storage'), workspaceRoot: path.join(dataRoot, 'workspaces'),
    recordPath, listKeys, atomicWrite };
}

async function withLibrary(dataRoot, io, useDatabase, action, retryRecord = false) {
  // Replay only single-record requests, never a document edit, model turn,
  // workspace operation or migration. Reacquire the lock and recheck the
  // expected revision on each attempt so newer writes cannot be overwritten.
  const pauses = [30, 60, 120, 240, 480];
  for (let attempt = 0; ; attempt++) {
    try {
      return await withStorageLock(io.root, async () => {
        const database = useDatabase ? require('./project-database.cjs').openProjectDatabase(dataRoot) : null;
        try { return await action(storageLibrary({ ...io, database }), database); }
        finally { database?.close(); }
      });
    } catch (error) {
      // SQLite result codes BUSY and LOCKED, including extended codes.
      if (!useDatabase || !retryRecord || error.code !== 'ERR_SQLITE_ERROR' || ![5, 6].includes(error.errcode & 255)) throw error;
      if (attempt >= pauses.length) throw Object.assign(failure(503, 'Local storage is busy. Retry after other readers or writers finish.'), { issue: 'busy' });
      await delay(pauses[attempt]);
    }
  }
}

async function initializeProjectDatabase(dataRoot) {
  return withLibrary(dataRoot, localStorageContext(dataRoot), true, async (library, database) => {
    const { namespace } = await library.connect();
    return { namespace, records: database.count() };
  });
}

/** Return a Connect-compatible handler; requests outside PREFIX are untouched. */
// Large records are processed one at a time in disposable worker isolates.
// Ordinary requests and canvas interaction do not wait on JSON/base64 work
// on the host's event loop; the existing storage lock still protects writes.
let vaultIoQueue = Promise.resolve();
function queueVaultIo(options) {
  const next = vaultIoQueue.catch(() => undefined).then(() => new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'vault-io-worker.cjs'), {
      workerData: options, resourceLimits: { maxOldGenerationSizeMb: 768 },
    });
    let settled = false;
    worker.once('message', message => {
      settled = true;
      // Do not start the next large job while the previous isolate still
      // retains its temporary base64 strings.
      void worker.terminate().then(() => {
        if (message.error) reject(failure(message.error.status, message.error.message));
        else resolve(message.result);
      }, reject);
    });
    worker.once('error', error => { if (!settled) { settled = true; reject(error); } });
    worker.once('exit', code => { if (!settled) { settled = true; reject(new Error(`Vault worker exited (${code})`)); } });
  }));
  vaultIoQueue = next.then(() => undefined, () => undefined);
  return next;
}

function createBrowserStorage({ dataRoot, database: useDatabase = false, inlineVaultEnsure = false }) {
  const io = localStorageContext(dataRoot);
  const { workspaceRoot } = io;
  const { createManagedDocuments, ensureCanvasWorkspace } = require('./managed-documents.cjs');
  const documentFile = createManagedDocuments(workspaceRoot);
  const revision = raw => raw === null ? null : crypto.createHash('sha256').update(raw).digest('hex');

  async function operate(body, host, library, database) {
    const { op, namespace, space, key, value, origin } = body;
    const imports = ['beginImport', 'stageSet', 'stageGet', 'finishImport'];
    if (origin !== undefined || ['connect', 'open', 'canvasWorkspace', 'document', ...imports].includes(op)) {
      if (origin !== 'http://' + host && origin !== 'https://' + host) throw failure(403, 'Access denied');
    }
    if (op === 'connect') {
      const state = await library.connect();
      const alreadyMigrated = library.migrated(state, body);
      const confirmBrowserImport = !alreadyMigrated && !body.previousNamespace && (body.projectIds?.length > 0 || body.legacyGraph === true)
        && state.sources.some(source => source.origin === origin && !source.browserImport);
      return { namespace: state.namespace, alreadyMigrated, ...(confirmBrowserImport && { confirmBrowserImport: true }) };
    }
    if (['create', 'finish', 'list'].includes(op)) throw failure(409, 'Refresh to use the shared project storage');
    if (!imports.includes(op) && !validId(namespace)) throw failure(400, 'Invalid namespace');
    const state = await library.active();
    if (imports.includes(op)) return library.importing(state, body);
    if (namespace !== state.namespace) throw failure(409, 'Reconnect to the shared project storage');
    if (op === 'open') return { ok: true };
    const storedProject = async id => {
      const records = database?.records ?? fileRecords(io, namespace);
      const raw = await records.get('kv', 'thoughtdag:projects');
      const projects = raw && JSON.parse(raw).value?.projects;
      return Array.isArray(projects) ? projects.find(p => p.id === id) : undefined;
    };
    if (op === 'canvasWorkspace') {
      const title = body.purpose === 'rename' ? (await storedProject(body.canvasId))?.name : body.canvasName;
      return { dir: await ensureCanvasWorkspace(workspaceRoot, namespace, body.canvasId, title, body.purpose) };
    }
    if (op === 'document') {
      if (!['read', 'probe'].includes(body.request?.op) && body.protocol !== 3) throw failure(409, 'Refresh before modifying canvas documents');
      // Read the current grants under the same library lock as the operation.
      // Neither a node payload nor a previous listing conveys authority.
      if (body.request?.op === 'treeRoots' || body.request?.rootId !== undefined) {
        const project = await storedProject(body.request.canvasId);
        if (!project) return { treeError: 'denied' };
        return documentFile({ ...body.request, namespace, canvasName: project.name }, project.agentDirectories);
      }
      if (body.request?.op === 'ensureVault') {
        const { vaultKey, ...request } = body.request;
        validateKey(vaultKey);
        if (!/^(?:att-content:|att-docx-revision:|att-pdf-revision:).+/.test(vaultKey)) throw failure(400, 'Invalid document storage key');
        const records = database?.records ?? fileRecords(io, namespace);
        const raw = await records.get('kv', vaultKey);
        if (raw === null) throw failure(404, 'Stored document is missing');
        let stored;
        try { stored = JSON.parse(raw); } catch { throw failure(400, 'Invalid stored document'); }
        if (stored?.format !== 1 || typeof stored.value !== 'string' || !stored.value ||
            !Array.isArray(stored.special) || stored.special.length) throw failure(400, 'Invalid stored document');
        return documentFile({ ...request, op: 'ensure', base64: stored.value, namespace });
      }
      return documentFile({ ...body.request, namespace });
    }
    if (!['kv', 'settings'].includes(space)) throw failure(400, 'Invalid space');
    const records = database?.records ?? fileRecords(io, namespace);
    if (op === 'keys') return { keys: await records.keys(space) };
    validateKey(key);
    if (op === 'get') {
      const raw = await records.get(space, key);
      return raw === null ? { found: false } : { found: true, value: raw,
        ...(space === 'kv' && key.startsWith('thoughtdag:project:') && { revision: revision(raw) }) };
    }
    if (op === 'compareSet' && typeof value === 'string') {
      const current = await records.get(space, key);
      if (body.expectedRevision !== undefined) {
        const currentRevision = revision(current);
        if (value === current) return { applied: true, revision: currentRevision };
        if (body.expectedRevision !== currentRevision) return { applied: false, revision: currentRevision };
        await records.set(space, key, value);
        return { applied: true, revision: revision(value) };
      }
      if (body.expected !== current) return { applied: false, value: current };
      await records.set(space, key, value);
      return { applied: true };
    }
    if (op === 'set' || op === 'delete') {
      if (body.protocol !== 3) throw failure(409, 'Refresh before writing to shared project storage');
      if (op === 'delete') await records.delete(space, key);
      else if (typeof value === 'string') await records.set(space, key, value);
      else throw failure(400, 'Invalid value');
      return { ok: true };
    }
    throw failure(400, 'Invalid operation');
  }
  return async (req, res, next) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== PREFIX) return next();
    if (!permitted(req)) return send(res, 403, { error: 'Access denied' });
    if (req.method === 'GET') return send(res, 200, { service: 'thoughtdag-local-storage', version: 3,
      capabilities: { vaultFileEnsure: true, vaultBinaryIO: true },
      ...(useDatabase && { engine: 'sqlite' }) });
    if (req.method === 'POST' && req.headers['x-thoughtdag-vault-put'] === '1' &&
        String(req.headers['content-type'] || '').startsWith('application/octet-stream')) {
      const namespace = req.headers['x-thoughtdag-namespace'];
      const key = req.headers['x-thoughtdag-vault-key'];
      let file;
      try {
        if (!validId(namespace) || typeof key !== 'string' || !/^att-content:[a-f\d-]{36}$/i.test(key)) {
          throw failure(400, 'Invalid attachment address');
        }
        const dir = path.join(io.root, '.vault-io');
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        file = path.join(dir, crypto.randomUUID());
        const output = await fs.open(file, 'wx', 0o600);
        let size = 0;
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > MAX_VAULT_FILE_BYTES) throw failure(413, 'Document is too large');
            await output.writeFile(chunk);
          }
        } finally { await output.close(); }
        if (!size) throw failure(400, 'Invalid document size');
        await queueVaultIo({ dataRoot, useDatabase, operation: 'put', namespace, key, file });
        return send(res, 200, { ok: true });
      } catch (error) {
        if (!error.status) console.error('[thoughtdag] vault upload failed:', error.message);
        return send(res, error.status ?? 500, { error: error.status ? error.message : 'Local storage operation failed' });
      } finally { if (file) await fs.rm(file, { force: true }).catch(() => undefined); }
    }
    if (req.method !== 'POST' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
      return send(res, 405, { error: 'Unsupported request' });
    }
    try {
      const body = await bodyJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, 'Invalid request');
      if (req.headers.origin && body.origin !== undefined && body.origin !== req.headers.origin) throw failure(403, 'Access denied');
      if (req.headers['x-thoughtdag-vault-get'] === '1') {
        if (body.protocol !== 3 || body.op !== 'get' || body.space !== 'kv' || !validId(body.namespace) ||
            typeof body.key !== 'string' || !/^(?:att-content:|att-pdf-revision:).+/.test(body.key)) throw failure(400, 'Invalid attachment address');
        validateKey(body.key);
        const dir = path.join(io.root, '.vault-io');
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, crypto.randomUUID());
        try {
          const result = await queueVaultIo({ dataRoot, useDatabase, operation: 'get', namespace: body.namespace, key: body.key, file });
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(result.size),
            'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          await pipeline(createReadStream(file), res);
        } finally { await fs.rm(file, { force: true }).catch(() => undefined); }
        return;
      }
      if (!inlineVaultEnsure && req.headers['x-thoughtdag-vault-ensure'] === '1' &&
          body.op === 'document' && body.request?.op === 'ensureVault') {
        const result = await queueVaultIo({ dataRoot, useDatabase, operation: 'ensure', body, host: req.headers.host });
        res.writeHead(result.status, result.headers);
        return res.end(result.payload);
      }
      const result = await withLibrary(dataRoot, io, useDatabase, (library, database) =>
        operate(body, req.headers.host, library, database),
        ['keys', 'get', 'compareSet', 'set', 'delete'].includes(body.op));
      return send(res, 200, result);
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      if (!error.status) console.error('[thoughtdag] local storage operation failed:', error.message);
      // Expose only a small recovery category. Paths and the underlying system
      // error never belong in a browser message.
      const code = error.code === 'ERR_SQLITE_ERROR' ? error.errcode & 255 : 0;
      const issue = error.code === 'ENOSPC' || code === 13 ? 'full'
        : ['EACCES', 'EPERM', 'EROFS'].includes(error.code) || code === 8 ? 'access'
          : error.issue === 'busy' ? 'busy' : undefined;
      return send(res, error.status ?? 500, { error: error.status ? error.message : 'Local storage operation failed', issue });
    }
  };
}

module.exports = { createBrowserStorage, initializeProjectDatabase, localStorageContext, withLibrary, permitted, bodyJson, send };
