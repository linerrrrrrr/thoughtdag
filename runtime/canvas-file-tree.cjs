'use strict';
const fs = require('node:fs/promises');
const { constants, watch } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { withStorageLock } = require('./storage-lock.cjs');

const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const internal = name => name.toLowerCase() === '.thoughtdag' || name.startsWith('.write-') || name.startsWith('~$');
const keyOf = key => JSON.stringify([key.nodeId, key.attachmentId]);
const identity = stat => stat.ino ? [stat.dev, stat.ino, stat.birthtimeNs].join(':') : '';
const parentOf = rel => rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
const join = (parent, name) => parent ? parent + '/' + name : name;
const underneath = (rel, parent) => rel === parent || rel.startsWith(parent + '/');
const manifestStamp = stat => stat ? [stat.ino, stat.mtimeNs, stat.size].join('/') : '';

function fail(code) {
  throw Object.assign(new Error(code), { treeCode: code });
}

function relative(value, allowRoot = false) {
  if (value === '' && allowRoot) return '';
  if (typeof value !== 'string' || !value || value.length > 4096 || value.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\x00-\x1f\\<>:"|?*]/.test(part) || /[. ]$/.test(part)
    || part.length > 255 || reserved.test(part) || internal(part))) fail('invalid');
  return value;
}

async function statOrNull(file) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
}

// Only open branches are listed. An identity scan is built lazily when a known
// file disappears, once for the whole group of files moved in the same batch.
const views = new Map();
process.once('beforeExit', () => {
  for (const view of views.values()) view.watcher?.close();
  views.clear();
});
function diskView(root) {
  let view = views.get(root);
  if (view) { views.delete(root); views.set(root, view); return view; }
  view = { version: randomUUID(), folders: new Map(), identities: null, watcher: null, expires: 0, recent: new Set(), missing: new Set() };
  const invalidate = (event, name) => {
    view.version = randomUUID();
    view.identities = null;
    view.missing.clear();
    const rel = typeof name === 'string' ? name.split(path.sep).join('/') : '';
    if (event === 'rename' && rel) {
      view.recent.delete(rel); view.recent.add(rel);
      if (view.recent.size > 32) view.recent.delete(view.recent.values().next().value);
    }
    if (!rel) view.folders.clear();
    else {
      view.folders.delete(parentOf(rel));
      for (const dir of view.folders.keys()) if (underneath(dir, rel)) view.folders.delete(dir);
    }
  };
  view.invalidate = invalidate;
  let checkingRoot = false;
  const detach = () => {
    const watcher = view.watcher;
    view.watcher = null;
    watcher?.close();
    if (views.get(root) === view) views.delete(root);
  };
  // A removed watched directory on Windows may continue reporting rename
  // events until its handle closes. Check once per burst, including teardown.
  const onChange = (event, name) => {
    // Work files can change hundreds of times during a single agent turn.
    if (typeof name === 'string' && name.split(path.sep).some(internal)) return;
    invalidate(event, name);
    if (checkingRoot) return;
    checkingRoot = true;
    setTimeout(async () => {
      try { if (!(await fs.lstat(root)).isDirectory()) detach(); }
      catch { detach(); }
      finally { checkingRoot = false; }
    }, 25).unref();
  };
  try {
    view.watcher = watch(root, { recursive: true, persistent: false }, onChange);
    view.watcher.on('error', detach);
  } catch { /* Volumes without native notifications refresh on demand. */ }
  views.set(root, view);
  if (views.size > 12) {
    const first = views.keys().next().value;
    views.get(first).watcher?.close(); views.delete(first);
  }
  return view;
}

class CanvasFiles {
  constructor(paths, checkParents, records) {
    this.root = paths.external;
    this.display = paths.display ?? this.root;
    this.meta = paths.documents;
    this.checkParents = checkParents;
    this.records = records;
    this.view = diskView(this.root);
    this.dirty = false;
    // Some network volumes silently lose notifications. Periodically recheck
    // opened branches even if the native watcher still appears healthy.
    if (Date.now() >= this.view.expires) {
      this.view.invalidate();
      this.view.expires = Date.now() + (this.view.watcher ? 60000 : 1500);
    }
  }
  async save() {
    if (!this.dirty) return;
    const target = path.join(this.meta, 'file-tree.json');
    const temp = path.join(this.meta, '.write-' + randomUUID());
    try {
      await fs.writeFile(temp, JSON.stringify([...this.records.values()]), { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, target);
    } finally { await fs.rm(temp, { force: true }); }
    this.dirty = false;
    this.view.version = randomUUID();
  }
  async directory(rel, create = false) {
    const dir = path.join(this.root, relative(rel, true));
    await this.checkParents(this.root, dir, create);
    return dir;
  }
  async inspect(rel) {
    relative(rel);
    try { await this.directory(parentOf(rel)); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
    return statOrNull(path.join(this.root, rel));
  }
  async children(rel) {
    const cached = this.view.folders.get(rel);
    if (cached) return cached;
    const dir = await this.directory(rel);
    const version = this.view.version;
    const items = (await fs.readdir(dir, { withFileTypes: true }))
      .filter(item => !internal(item.name) && (item.isDirectory() || item.isFile()))
      .map(item => ({ path: join(rel, item.name), folder: item.isDirectory() }));
    if (this.view.version === version) this.view.folders.set(rel, items);
    return items;
  }
  async identities() {
    if (this.view.identities) return this.view.identities;
    const version = this.view.version;
    const index = new Map();
    const dirs = [''];
    for (let i = 0; i < dirs.length; i++) {
      let entries;
      try { entries = await this.children(dirs[i]); }
      catch (error) { if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) continue; throw error; }
      for (const entry of entries) {
        if (entry.folder) { dirs.push(entry.path); continue; }
        const stat = await statOrNull(path.join(this.root, entry.path));
        if (!stat?.isFile() || stat.nlink !== 1n) continue;
        const id = identity(stat);
        if (id) index.set(id, index.has(id) ? null : entry.path);
      }
    }
    if (this.view.version === version) this.view.identities = index;
    return index;
  }
  updateBinding(row, rel, stat, revision) {
    const previousPath = row.path, previousIdentity = row.identity;
    const nextIdentity = identity(stat);
    for (const other of this.records.values()) {
      if (other.pending || other.path !== previousPath || other.identity !== previousIdentity) continue;
      other.path = rel;
      other.identity = nextIdentity;
      if (revision !== undefined) other.revision = revision;
    }
    this.dirty = true;
  }
  // The first binding survives node removal, path changes and atomic saves.
  // Do not use the filename or a content digest as the edit-session identity.
  officeOrigin(row) {
    if (!/\.(docx|xlsx|pptx)$/i.test(row.path)) return {};
    for (const other of this.records.values()) {
      if (!other.pending && row.path === other.path && row.identity === other.identity) {
        return { officeNodeId: other.nodeId, officeFileId: other.attachmentId };
      }
    }
    return {};
  }
  async follow(row) {
    const stat = await this.inspect(row.path);
    if (stat?.isFile() && stat.nlink === 1n && identity(stat) === row.identity) return true;
    const miss = keyOf(row) + '/' + row.path;
    if (!stat && this.view.missing.has(miss)) return false;
    const version = this.view.version;
    if (row.identity && !stat) {
      // A notification usually names the new file or its moved parent folder.
      // Verify its identity before accepting the hint. Offline moves fall back to the index.
      const parts = row.path.split('/');
      for (const recent of [...this.view.recent].reverse()) {
        try { relative(recent); } catch { continue; }
        for (let i = parts.length; i > 0; i--) {
          const candidate = i === parts.length ? recent : join(recent, parts.slice(i).join('/'));
          if (candidate === row.path) continue;
          let actual;
          try { actual = await this.inspect(candidate); } catch { continue; }
          if (actual?.isFile() && actual.nlink === 1n && identity(actual) === row.identity) {
            this.updateBinding(row, candidate, actual); return true;
          }
        }
      }
    }
    const relocated = row.identity && (await this.identities()).get(row.identity);
    if (relocated) {
      const actual = await this.inspect(relocated);
      if (actual?.isFile() && actual.nlink === 1n && identity(actual) === row.identity) {
        this.updateBinding(row, relocated, actual); return true;
      }
    }
    // Office editors commonly replace the file at the same path on save.
    if (stat?.isFile() && stat.nlink === 1n) {
      this.updateBinding(row, row.path, stat); return true;
    }
    if (!stat && this.view.version === version) this.view.missing.add(miss);
    return false;
  }
  async available(preferred, ext = path.posix.extname(preferred)) {
    const stem = preferred.slice(0, preferred.length - ext.length);
    let rel = preferred;
    const claimed = new Set([...this.records.values()].map(r => r.path.toLowerCase()));
    for (let i = 2; claimed.has(rel.toLowerCase()) || await this.inspect(rel); i++) rel = stem + ' (' + i + ')' + ext;
    return rel;
  }
  async locate(key, legacy, initialize, matchesContent) {
    const id = keyOf(key);
    let row = this.records.get(id);
    if (!row) {
      if (!await statOrNull(legacy.file)) {
        if (!initialize) return null;
        if (key.treePath && matchesContent) {
          // Portable backups record the same relative path for views of one
          // file. Only reuse a bound file when its bytes match the import.
          // A loose file or a different saved version keeps its own name.
          const preferred = relative(key.treePath);
          const shared = [...this.records.values()].find(other => !other.pending && other.path === preferred);
          if (shared && await this.follow(shared) && shared.path === preferred &&
              await matchesContent(path.join(this.root, preferred))) {
            row = { ...shared, nodeId: key.nodeId, attachmentId: key.attachmentId };
            this.records.set(id, row);
            this.dirty = true;
            return { ...legacy, file: path.join(this.root, preferred), relativePath: preferred, row };
          }
        }
        await initialize();
      }
      const stat = await fs.lstat(legacy.file, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) fail('invalid');
      const preferred = key.treePath ? relative(key.treePath) : relative(path.basename(legacy.file));
      await this.directory(parentOf(preferred), true);
      row = { nodeId: key.nodeId, attachmentId: key.attachmentId, path: await this.available(preferred),
        identity: identity(stat), pending: true };
      this.records.set(id, row); this.dirty = true;
      // Persist the intent before the move. The file number identifies either
      // side after a process exit between the rename and the final commit.
      await this.save();
    }
    if (row.pending) {
      const old = await statOrNull(legacy.file);
      if (old?.isFile() && identity(old) === row.identity) {
        if (await this.inspect(row.path)) {
          row.path = await this.available(row.path); this.dirty = true; await this.save();
        }
        await fs.rename(legacy.file, path.join(this.root, row.path));
        this.view.invalidate();
      }
      delete row.pending; this.dirty = true;
    }
    if (!await this.follow(row)) return { missing: true, registered: true };
    return { ...legacy, file: path.join(this.root, row.path), relativePath: row.path, row };
  }
  async move(source, destination, expected) {
    const stat = await this.inspect(source);
    if (!stat || (!stat.isFile() && !stat.isDirectory()) || (expected && identity(stat) !== expected)) fail('changed');
    const target = join(relative(destination, true), path.posix.basename(source));
    if (target === source) return { path: source, identity: identity(stat) };
    if (stat.isDirectory() && underneath(destination, source)) fail('invalid');
    await this.directory(destination);
    if (await this.inspect(target)) fail('exists');
    await fs.rename(path.join(this.root, source), path.join(this.root, target));
    for (const row of this.records.values()) if (underneath(row.path, source)) {
      row.path = target + row.path.slice(source.length); this.dirty = true;
    }
    this.view.invalidate();
    return { path: target, identity: identity(stat) };
  }
  async snapshot(request) {
    const revision = this.view.version;
    if (request.version === revision) return { unchanged: true };
    if (!Array.isArray(request.folders) || request.folders.length > 4096) fail('invalid');
    const entries = [];
    for (const rel of new Set(['', ...request.folders])) {
      try { for (const child of await this.children(relative(rel, true))) entries.push(child); }
      catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
    }
    const bindings = [];
    for (const row of this.records.values()) {
      const present = !row.pending && await this.follow(row);
      bindings.push({ nodeId: row.nodeId, attachmentId: row.attachmentId, path: row.path, missing: !present });
    }
    return { entries, bindings, root: this.display, version: revision };
  }
  async command(request, io) {
    const { op } = request;
    if (op === 'treeList') return this.snapshot(request);
    if (op === 'treeMove') return this.move(relative(request.source), request.destination, request.expectedIdentity);
    if (op === 'treeMkdir') {
      const name = relative(request.name);
      if (name.includes('/')) fail('invalid');
      const dir = await this.directory(request.parent);
      await fs.mkdir(path.join(dir, name));
      this.view.invalidate();
      return { path: join(request.parent, name) };
    }
    if (op === 'treeLayout') {
      const folders = [''];
      for (let i = 0; i < folders.length; i++) {
        for (const item of await this.children(folders[i])) if (item.folder) folders.push(item.path);
      }
      const bindings = [];
      for (const row of this.records.values()) {
        await this.follow(row);
        bindings.push({ nodeId: row.nodeId, attachmentId: row.attachmentId, path: row.path });
      }
      return { folders: folders.slice(1), bindings };
    }
    if (op === 'treeRestore') {
      if (!Array.isArray(request.folders) || request.folders.length > 10000) fail('invalid');
      const folders = request.folders.map(rel => relative(rel));
      for (const folder of folders) await this.directory(folder, true);
      this.view.invalidate();
      return { ok: true };
    }
    let rel = relative(request.path);
    if (op === 'treeUpload') {
      if (request.uniqueName) {
        const suffix = rel.match(/\.(?:thoughtdag|paradigm)\.json$/i)?.[0];
        rel = await this.available(rel, suffix);
      }
      const bytes = io.decode(request.base64);
      const dir = await this.directory(parentOf(rel));
      const staging = path.join(dir, '.write-' + randomUUID());
      const target = path.join(this.root, rel);
      try {
        await fs.writeFile(staging, bytes, { flag: 'wx', mode: 0o600 });
        try { await fs.link(staging, target); }
        catch (error) {
          if (!['ENOTSUP', 'ENOSYS', 'EPERM', 'EINVAL'].includes(error.code)) throw error;
          await fs.copyFile(staging, target, constants.COPYFILE_EXCL);
        }
      } finally { await fs.rm(staging, { force: true }); }
      this.view.invalidate(); return { path: rel };
    }
    const stat = await this.inspect(rel);
    if (!stat?.isFile() || stat.nlink !== 1n) fail('missing');
    const absolute = path.join(this.root, rel);
    if (op === 'treeRead') {
      const data = await io.inspect(absolute, true);
      return { base64: data.bytes.toString('base64'), revision: data.revision };
    }
    if (op !== 'treeBind' && op !== 'treeRelink') fail('invalid');
    if (![request.nodeId, request.attachmentId].every(id => typeof id === 'string' && id.length && id.length <= 512)) fail('invalid');
    const row = this.records.get(keyOf(request));
    if (op === 'treeBind') {
      if (row || (await io.inspect(absolute)).revision !== request.revision) fail('changed');
      // A replaced or moved file can be rebound before the next polling pass.
      if (/\.(docx|xlsx|pptx)$/i.test(rel)) {
        const fileIdentity = identity(stat);
        for (const other of this.records.values()) {
          if (!other.pending && (other.path === rel || (fileIdentity && other.identity === fileIdentity))) await this.follow(other);
        }
      }
      this.records.set(keyOf(request), { nodeId: request.nodeId, attachmentId: request.attachmentId,
        path: rel, identity: identity(stat), revision: request.revision });
    } else {
      if (!row || await this.follow(row)) fail('changed');
      const oldDir = parentOf(row.path);
      // Relinking a file also repairs its other node views when the reader
      // picks a replacement with a different filename or revised bytes.
      this.updateBinding(row, rel, stat);
      // Repair siblings only when their exact saved bytes corroborate the new directory.
      for (const other of this.records.values()) {
        if (other === row || !other.revision || parentOf(other.path) !== oldDir || await this.follow(other)) continue;
        const candidate = join(parentOf(rel), path.posix.basename(other.path));
        const candidateStat = await this.inspect(candidate);
        if (candidateStat?.isFile() && candidateStat.nlink === 1n &&
            (await io.inspect(path.join(this.root, candidate))).revision === other.revision) {
          this.updateBinding(other, candidate, candidateStat);
        }
      }
    }
    this.dirty = true;
    return { ok: true, ...this.officeOrigin(this.records.get(keyOf(request))) };
  }
}

async function withCanvasFiles(workspaceRoot, paths, checkParents, action, knownVersion) {
  const manifest = path.join(paths.documents, 'file-tree.json');
  const cached = views.get(paths.external);
  if (knownVersion && cached?.version === knownVersion && cached.display === paths.display && Date.now() < cached.expires) {
    const stat = await statOrNull(manifest);
    if (cached.manifestStamp === manifestStamp(stat)) return { unchanged: true };
  }
  await checkParents(workspaceRoot, paths.documents, true);
  const lock = paths.documents + '.index-lock';
  await checkParents(workspaceRoot, lock, true);
  return withStorageLock(lock, async () => {
    let rows = [];
    const stat = await statOrNull(manifest);
    if (stat) {
      if (!stat.isFile() || stat.nlink !== 1n) fail('invalid');
      rows = JSON.parse(await fs.readFile(manifest, 'utf8'));
    }
    const files = new CanvasFiles(paths, checkParents, new Map(rows.map(row => [keyOf(row), row])));
    const stamp = manifestStamp(stat);
    if (files.view.manifestStamp !== stamp || files.view.display !== paths.display) {
      files.view.manifestStamp = stamp;
      files.view.display = paths.display;
      files.view.version = randomUUID();
    }
    try { return await action(files); } finally { await files.save(); }
  });
}

module.exports = { withCanvasFiles, relative, parentOf, identity, keyOf, fail };
