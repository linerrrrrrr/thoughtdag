'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { withCanvasFiles } = require('./canvas-file-tree.cjs');
const { withStorageLock } = require('./storage-lock.cjs');
const { createLocalFiles, openCanvasFile, trashCanvasItem } = require('./local-files.cjs');
const { canvasFolder } = require('./named-canvas-folders.cjs');

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const MAX_FILE = 192 * 1024 * 1024;
const PREVIEW_LIMIT = 256 * 1024;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const NAMESPACE = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

function identifier(value) {
  if (typeof value !== 'string' || !value || value.length > 512) throw new Error('Invalid document identifier');
  return digest(value).slice(0, 32);
}

function canvasDirectoryName(canvasId, canvasHash) {
  return /^[\w-][\w.-]{0,79}$/.test(canvasId) && !canvasId.endsWith('.') && !RESERVED.test(canvasId)
    ? canvasId : 'canvas-' + canvasHash;
}

// A merged canvas keeps using its existing files. The unified index can give
// two previously independent canvases different IDs without moving either folder.
async function readCanvasFileOrigins(root, namespace) {
  if (typeof namespace !== 'string' || !NAMESPACE.test(namespace)) throw new Error('Invalid workspace namespace');
  const file = path.join(path.dirname(root), 'browser-storage', namespace, 'canvas-files.json');
  let rows;
  try { rows = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return new Map(); throw error; }
  if (!Array.isArray(rows)) throw new Error('Invalid canvas file locations');
  const origins = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || [row.external, row.documents].some(ref =>
      ref !== undefined && (!ref || !NAMESPACE.test(ref.namespace) || typeof ref.canvasId !== 'string'))) throw new Error('Invalid canvas file location');
    origins.set(row.id, row);
  }
  return origins;
}

function canvasFilePaths(root, namespace, canvasId) {
  if (!path.isAbsolute(root) || typeof namespace !== 'string' || !NAMESPACE.test(namespace)) throw new Error('Invalid workspace location');
  const hash = identifier(canvasId);
  const name = canvasDirectoryName(canvasId, hash);
  return {
    external: path.join(root, namespace, name, 'external'),
    documents: path.join(root, name, '.thoughtdag', 'documents', digest(namespace + '/' + hash).slice(0, 24)),
  };
}

async function ensurePhysicalWorkspace(root, namespace, canvasId) {
  const dir = canvasFilePaths(root, namespace, canvasId).external;
  await checkParents(path.dirname(root), dir, true);
  return dir;
}

async function workspaceFolder(root, namespace, canvasId, canvasName, rename) {
  const origin = (await readCanvasFileOrigins(root, namespace)).get(canvasId)?.external;
  const legacy = canvasFilePaths(root, origin?.namespace ?? namespace, origin?.canvasId ?? canvasId).external;
  return canvasFolder(root, legacy, canvasName, checkParents, rename);
}

async function ensureCanvasWorkspace(root, namespace, canvasId, canvasName, purpose) {
  const folder = await workspaceFolder(root, namespace, canvasId, canvasName, purpose === 'rename');
  if (purpose !== 'agent') return folder.display;
  await checkParents(folder.directory, path.join(folder.directory, '.thoughtdag', 'work'), true);
  return path.join(folder.display, '.thoughtdag', 'work');
}

function location(root, scope, key) {
  const { canvasId, nodeId, attachmentId, name } = key;
  if (typeof name !== 'string' || !name || name.length > 1024) throw new Error('Invalid document name');
  let filename = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '') || 'document';
  if (RESERVED.test(filename)) filename = '_' + filename;
  if (filename.length > 120) filename = filename.slice(0, 96) + path.extname(filename).slice(0, 24);
  const dir = path.join(canvasFilePaths(root, scope, canvasId).documents, identifier(nodeId), identifier(attachmentId));
  return { dir, file: path.join(dir, filename), preview: path.join(dir, '.preview.json') };
}

// User-selected directories are a separate authority from managed document
// paths. Validate them on each run without creating missing folders or
// persisting them in a native agent's settings.
async function additionalWorkspaces(paths, canvas, cwd, reviewOffice) {
  const roots = [];
  const primary = await fs.realpath(canvas);
  const seen = [primary, await fs.realpath(cwd)];
  const contains = (root, dir) => {
    const part = path.relative(root, dir);
    return !path.isAbsolute(part) && part !== '..' && !part.startsWith('..' + path.sep);
  };
  for (const dir of paths) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || /[\x00-\x1f]/.test(dir)
      || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(dir))) {
      throw new Error('Invalid additional working directory');
    }
    const absolute = path.resolve(dir);
    const real = await fs.realpath(absolute);
    if (!(await fs.stat(real)).isDirectory()) throw new Error('Not a working directory: ' + dir);
    if (seen.some(previous => !path.relative(previous, real))) continue;
    // An ancestor or alias must not bypass the in-app Office review boundary.
    if (reviewOffice && (contains(real, primary) || contains(primary, real))) continue;
    seen.push(real);
    roots.push(absolute);
  }
  return roots;
}

/** Keep the canvas working directory fixed across runtimes. Preserve the
 * original directory rules for requests from older clients. */
async function prepareManagedRun(root, request) {
  if (request.managedFileDirs != null && !Array.isArray(request.managedFileDirs)) throw new Error('Invalid canvas file directories');
  if (request.additionalDirectories !== undefined && !Array.isArray(request.additionalDirectories)) throw new Error('Invalid additional working directories');
  const canvasRun = request.additionalDirectories !== undefined || request.codexWorkspace;
  const dirs = new Set(request.managedFileDirs ?? []);
  let folder;
  let fixed = false;
  if (request.canvasFileScope && (dirs.size || canvasRun)) {
    const { namespace, canvasId } = request.canvasFileScope;
    folder = await workspaceFolder(root, namespace, canvasId);
    if (canvasRun && typeof request.cwd === 'string' && path.isAbsolute(request.cwd)
      && !path.relative(request.cwd, path.join(folder.display, '.thoughtdag', 'work'))) {
      await checkParents(folder.directory, path.join(folder.directory, '.thoughtdag', 'work'), false);
      fixed = true;
      // Office edits use the in-app review API. Do not widen a sandboxed
      // turn's write access to the complete folder for these requests.
      if (!request.reviewOffice) dirs.add(folder.display);
    }
  }
  if (request.additionalDirectories !== undefined && !fixed) throw new Error('The canvas working directory has changed');
  for (const dir of dirs) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Invalid canvas file directory');
    const rel = folder && [folder.display, folder.directory].map(base => path.relative(base, dir))
      .find(part => !path.isAbsolute(part) && part !== '..' && !part.startsWith('..' + path.sep));
    if (folder && rel !== undefined) {
      await checkParents(folder.directory, path.join(folder.directory, rel), false);
      continue;
    }
    const parts = path.relative(root, dir).split(path.sep);
    if (parts.length !== 6 || !/^[\w-][\w.-]{0,79}$/.test(parts[0]) || parts[1] !== '.thoughtdag' || parts[2] !== 'documents'
      || !/^[a-f0-9]{24}$/.test(parts[3]) || !parts.slice(4).every(id => /^[a-f0-9]{32}$/.test(id))) throw new Error('Invalid canvas file directory');
    await checkParents(root, dir, false);
  }
  return {
    ...request, managedFileDirs: [...dirs].map(dir => path.resolve(dir)),
    ...(request.additionalDirectories?.length && {
      additionalDirectories: await additionalWorkspaces(request.additionalDirectories, folder.display, request.cwd, request.reviewOffice),
    }),
  };
}

// Each parent must be an actual directory. An agent may replace an item in
// its workspace with a link; that must never turn an import into an external reference.
async function checkParents(root, dir, create) {
  const relative = path.relative(root, dir);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Invalid managed document directory');
  if (create) await fs.mkdir(root, { recursive: true, mode: 0o700 });
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (create) {
      try { await fs.mkdir(current, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!(await fs.lstat(current)).isDirectory()) throw new Error('Invalid managed document directory');
  }
}

async function fileStat(file, limit = MAX_FILE) {
  const stat = await fs.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(limit)) throw new Error('Invalid managed document file');
  return stat;
}

function stamp(stat) {
  return [stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/');
}

function decode(base64) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_FILE / 3) * 4 ||
      base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(base64)) throw new Error('Invalid file contents');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64) throw new Error('Invalid file contents');
  return bytes;
}

async function readPreview(file, revision) {
  try {
    await fileStat(file, PREVIEW_LIMIT);
    const content = JSON.parse(await fs.readFile(file, 'utf8'));
    if (content.baseRevision === revision && typeof content.before === 'string' && typeof content.after === 'string') {
      return { baseRevision: revision, before: content.before, after: content.after };
    }
  } catch { /* A preview is optional and may still be in the process of being written. */ }
}

// The dev server, desktop shell and local server may share one data root.
// Serialize app commits across processes. Ordinary file readers see the
// completed file in one rename; they never have to participate in the lock.
async function lockDocument(dir) {
  const file = path.join(dir, '.commit.lock');
  for (let attempt = 0; attempt < 120; attempt++) {
    let handle;
    try { handle = await fs.open(file, 'wx', 0o600); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (handle) {
      try { await handle.writeFile(String(process.pid)); }
      catch (error) { await handle.close(); await fs.unlink(file); throw error; }
      return async () => { await handle.close(); await fs.unlink(file); };
    }
    try {
      const owner = Number(await fs.readFile(file, 'utf8'));
      if (Number.isSafeInteger(owner) && owner > 0) {
        try { process.kill(owner, 0); }
        catch (error) { if (error.code === 'ESRCH') await fs.unlink(file); }
      } else if (Date.now() - (await fs.stat(file)).mtimeMs > 60_000) {
        await fs.unlink(file);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(25);
  }
  throw new Error('Document is busy');
}

function createManagedDocuments(workspaceRoot, {
  openFolder = createLocalFiles().open, openFile = openCanvasFile, trashItem = trashCanvasItem,
} = {}) {
  if (!path.isAbsolute(workspaceRoot)) throw new Error('An absolute workspace root is required');
  const cache = new Map();
  async function inspect(file, includeBytes = false, limit = MAX_FILE) {
    const stat = await fileStat(file, limit);
    const fingerprint = stamp(stat);
    const cached = cache.get(file);
    if (cached?.stamp === fingerprint && !includeBytes) return cached;
    const handle = await fs.open(file, 'r');
    let bytes;
    try {
      if (stamp(await handle.stat({ bigint: true })) !== fingerprint) throw new Error('Document changed while opening');
      bytes = await handle.readFile();
      if (stamp(await handle.stat({ bigint: true })) !== fingerprint) throw new Error('Document changed while reading');
    } finally { await handle.close(); }
    const info = { stamp: fingerprint, revision: digest(bytes) };
    if (cache.size >= 4096) cache.delete(cache.keys().next().value);
    cache.set(file, info);
    return { ...info, bytes };
  }

  async function operate(loc, request) {
    const { dir, file, preview } = loc;
    const { op, base64, expectedRevision, knownRevision } = request;
    const meta = { path: file, previewPath: preview, ...(loc.relativePath && { relativePath: loc.relativePath }) };
    let current;
    try { current = await inspect(file); }
    catch (err) {
      if (err.code === 'ENOENT' && op === 'read') return { missing: true };
      if (err.code !== 'ENOENT' || op !== 'ensure') throw err;
    }
    const response = async (withContent) => {
      const snapshot = withContent ? await inspect(file, true) : current;
      return { ...meta, revision: snapshot.revision, ...(withContent && { base64: snapshot.bytes.toString('base64') }) };
    };
    if (op === 'read') return response(knownRevision !== current.revision);
    if (op === 'clearPreview') {
      if (await readPreview(preview, expectedRevision)) await fs.rm(preview, { force: true });
      return { ...meta, revision: current.revision };
    }
    const bytes = decode(base64);
    const revision = digest(bytes);
    if (op === 'ensure' && current) return response(current.revision !== revision);
    if (op !== 'write' && op !== 'ensure') throw new Error('Unknown document operation');
    if (op === 'write' && current.revision === revision) return { ...meta, revision };
    if (op === 'write' && current.revision !== expectedRevision) return { ...meta, revision: current.revision, conflict: true };
    const temp = path.join(dir, '.write-' + randomUUID());
    try {
      await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
      const release = await lockDocument(dir);
      try {
        try { current = await inspect(file); }
        catch (error) {
          if (error.code !== 'ENOENT' || op !== 'ensure') throw error;
          current = undefined;
        }
        if (op === 'ensure' && current) return response(current.revision !== revision);
        if (op === 'write' && current.revision === revision) return { ...meta, revision };
        if (op === 'write' && current.revision !== expectedRevision) return { ...meta, revision: current.revision, conflict: true };
        await fs.rename(temp, file);
      } finally { await release(); }
      return { ...meta, revision };
    } finally { await fs.rm(temp, { force: true }); }
  }

  return async (request) => {
    const scope = request?.namespace;
    if (!NAMESPACE.test(scope || '')) throw new Error('Invalid document namespace');
    if (request.op === 'treeOpenRoot') {
      // Resolve the same physical folder as the tree on its owning host.
      const dir = await ensureCanvasWorkspace(workspaceRoot, scope, request.canvasId, request.canvasName);
      return (await openFolder(dir)).ok ? { ok: true } : { treeError: 'openFailed' };
    }
    const origins = await readCanvasFileOrigins(workspaceRoot, scope);
    const locate = key => {
      const origin = origins.get(key.canvasId)?.documents;
      return origin ? location(workspaceRoot, origin.namespace, { ...key, canvasId: origin.canvasId }) : location(workspaceRoot, scope, key);
    };
    const pathsFor = async canvasId => {
      const origin = origins.get(canvasId);
      const legacy = canvasFilePaths(workspaceRoot, origin?.external?.namespace ?? scope, origin?.external?.canvasId ?? canvasId).external;
      const folder = await canvasFolder(workspaceRoot, legacy, request.canvasName, checkParents);
      return {
        external: folder.directory, display: folder.display,
        documents: canvasFilePaths(workspaceRoot, origin?.documents?.namespace ?? scope, origin?.documents?.canvasId ?? canvasId).documents,
      };
    };
    const useFiles = async (canvasId, action, version) => withCanvasFiles(workspaceRoot, await pathsFor(canvasId), checkParents, action, version);
    if (typeof request.op === 'string' && request.op.startsWith('tree')) {
      try {
        return await useFiles(request.canvasId, files => files.command(request, { inspect, decode, openFile, trashItem }),
          request.op === 'treeList' || request.op === 'treeHtmlImages' ? request.version : undefined);
      }
      catch (error) {
        const codes = { EEXIST: 'exists', ENOTEMPTY: 'exists', EACCES: 'busy', EBUSY: 'busy', EPERM: 'busy', ENOENT: 'missing' };
        return { treeError: error.treeCode ?? codes[error.code] ?? 'failed' };
      }
    }
    if (request.op === 'deleteCanvas') {
      const loc = locate({ canvasId: request.canvasId, nodeId: '_', attachmentId: '_', name: '_' });
      const canvasDir = path.dirname(path.dirname(loc.dir));
      try { await checkParents(workspaceRoot, canvasDir, false); }
      catch (error) { if (error.code === 'ENOENT') return { removed: true }; throw error; }
      const lock = canvasDir + '.index-lock';
      await checkParents(workspaceRoot, lock, true);
      await withStorageLock(lock, () => fs.rm(canvasDir, { recursive: true, force: true }));
      return { removed: true };
    }
    if (request.op === 'probe') {
      if (!Array.isArray(request.items) || request.items.length > 256) throw new Error('Invalid document probe');
      const changes = [];
      for (const canvasId of new Set(request.items.map(item => item.canvasId))) {
        await useFiles(canvasId, async files => {
          for (const key of request.items.filter(item => item.canvasId === canvasId)) {
            try {
              const legacy = locate(key);
              await checkParents(workspaceRoot, legacy.dir, false);
              const loc = await files.locate(key, legacy);
              if (!loc || loc.missing) continue;
              const { revision } = await inspect(loc.file);
              const changed = revision !== key.knownRevision;
              const preview = await readPreview(loc.preview, revision);
              const relocated = key.knownPath !== undefined && key.knownPath !== loc.relativePath;
              if (changed || preview || relocated) changes.push({ nodeId: key.nodeId, attachmentId: key.attachmentId, revision, changed, preview, relocated });
            } catch { /* Editors may temporarily lock or rename a file. Retry on the next pass. */ }
          }
        });
      }
      return changes;
    }
    if (!['ensure', 'read', 'write', 'clearPreview'].includes(request.op)) throw new Error('Unknown document operation');
    return useFiles(request.canvasId, async files => {
      const legacy = locate(request);
      await checkParents(workspaceRoot, legacy.dir, true);
      const initialize = request.op === 'ensure' ? () => operate(legacy, request) : undefined;
      const matchesContent = async file => (await inspect(file)).revision === digest(decode(request.base64));
      const loc = await files.locate(request, legacy, initialize, matchesContent);
      if (!loc || loc.missing) return loc ?? { missing: true };
      const response = await operate(loc, request);
      if (response.revision && !response.conflict && loc.row.revision !== response.revision) {
        files.updateBinding(loc.row, loc.relativePath, await fileStat(loc.file), response.revision);
      }
      return { ...response, path: path.join(files.display, loc.relativePath), ...files.officeOrigin(loc.row) };
    });
  };
}

module.exports = { createManagedDocuments, prepareManagedRun, ensureCanvasWorkspace, ensurePhysicalWorkspace, canvasFilePaths, readCanvasFileOrigins };
