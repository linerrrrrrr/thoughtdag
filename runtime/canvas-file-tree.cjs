'use strict';
const fs = require('node:fs/promises');
const { constants, watch } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { withStorageLock } = require('./storage-lock.cjs');

const reserved = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;
const internal = name => /^(?:\.thoughtdag$|\.write-|~\$)/i.test(name);
const keyOf = key => JSON.stringify([key.nodeId, key.attachmentId]);
const identity = stat => stat.ino ? [stat.dev, stat.ino, stat.birthtimeNs].join(':') : '';
const itemStamp = stat => [identity(stat), stat.mode, stat.size, stat.ctimeNs, stat.mtimeNs].join('/');
const copySuffix = rel => rel.match(/\.thoughtdag\.json$/i)?.[0];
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

function singleName(name) {
  if (relative(name).includes('/')) fail('invalid');
  return name;
}

function contains(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// An NTFS short name must not serve as an alternate spelling for a private
// path. Compare against the physical root, not its managed display link.
async function checkAlias(root, rel) {
  if (process.platform !== 'win32' || !rel.includes('~')) return;
  const actual = await fs.realpath(path.join(root, rel));
  if (path.relative(path.join(await fs.realpath(root), rel), actual)) fail('denied');
}

// Preview only raster files. An HTML document cannot opt into a broader
// file reader by naming an active document or a renamed non-image.
function rasterType(name, bytes) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if ((ext === '.jpg' || ext === '.jpeg') && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg';
  if (ext === '.gif' && /^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) return 'gif';
  if (ext === '.webp' && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function checkDestination(source, destination, stat) {
  relative(destination, true);
  if (stat.isDirectory() && underneath(destination.toLowerCase(), source.toLowerCase())) fail('invalid');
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
    this.protectedRoot = paths.protectedRoot;
    // A single directory request needs neither a recursive filesystem watcher
    // nor a cache that could outlive a revoked grant.
    this.view = this.meta ? diskView(this.root) : { folders: new Map(), invalidate() {} };
    this.dirty = false;
    // Some network volumes silently lose notifications. Periodically recheck
    // opened branches even if the native watcher still appears healthy.
    if (this.meta && Date.now() >= this.view.expires) {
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
    if (this.protectedRoot && contains(this.protectedRoot, dir)) fail('denied');
    await this.checkParents(this.root, dir, create);
    await checkAlias(this.root, rel);
    return dir;
  }
  async inspect(rel) {
    relative(rel);
    try { await this.directory(parentOf(rel)); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
    const stat = await statOrNull(path.join(this.root, rel));
    if (stat && !stat.isSymbolicLink()) await checkAlias(this.root, rel);
    return stat;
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
      delete other.deleted;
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
    if (stat?.isFile() && stat.nlink === 1n && identity(stat) === row.identity) {
      if (row.deleted) this.updateBinding(row, row.path, stat);
      return true;
    }
    // A deliberate deletion is different from an editor's atomic save.
    // Never silently connect a new namesake to a deleted document's nodes.
    if (row.deleted) return false;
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
  async attachmentFolder({ nodeId, nodeNumber }) {
    // Keep the original allocation across renumbering and manual file moves.
    // The display number is readable, but only the node ID establishes ownership.
    const rows = [...this.records.values()];
    const saved = rows.find(row => row.nodeId === nodeId && row.attachmentFolder);
    if (saved) return singleName(saved.attachmentFolder);
    const id = createHash('sha256').update(nodeId).digest('hex').slice(0, 12);
    const numbered = Number.isSafeInteger(nodeNumber) && nodeNumber > 0;
    const primary = numbered ? '#' + nodeNumber : 'Node-' + id;
    const fallback = numbered ? primary + '-' + id : primary + '-files';
    for (const name of [primary, fallback]) {
      const rel = join('Attachments', name);
      const occupied = await this.inspect(rel);
      if (occupied?.isSymbolicLink()) fail('denied');
      if (rows.some(row => row.attachmentFolder === name)) continue;
      // Imported layouts preserve paths but have no local allocation record.
      // Do not adopt an unrelated existing folder with the same display number.
      const bound = rows.filter(row => parentOf(row.path) === rel);
      if (!occupied && !bound.length) return name;
      if (occupied?.isDirectory() && bound.length && bound.every(row => row.nodeId === nodeId)) return name;
    }
    fail('exists');
  }
  async locate(key, legacy, initialize, matchesContent) {
    const id = keyOf(key);
    let row = this.records.get(id);
    if (!row) {
      let attachmentFolder;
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
            if (key.nodeId !== shared.nodeId) delete row.attachmentFolder;
            this.records.set(id, row);
            this.dirty = true;
            return { ...legacy, file: path.join(this.root, preferred), relativePath: preferred, row };
          }
        }
        // Old hosts omitted nodeNumber. New hosts send null for an unnumbered
        // node. Existing bindings, legacy files and explicitly chosen paths win.
        if (!key.treePath && key.nodeNumber !== undefined) {
          attachmentFolder = await this.attachmentFolder(key);
          await this.directory(join('Attachments', attachmentFolder), true);
        }
        await initialize();
      }
      const stat = await fs.lstat(legacy.file, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) fail('invalid');
      const preferred = key.treePath ? relative(key.treePath)
        : join(attachmentFolder ? join('Attachments', attachmentFolder) : '', relative(path.basename(legacy.file)));
      if (!attachmentFolder) await this.directory(parentOf(preferred), true);
      row = { nodeId: key.nodeId, attachmentId: key.attachmentId, path: await this.available(preferred),
        identity: identity(stat), pending: true, ...(attachmentFolder && { attachmentFolder }) };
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
  async item(rel, expected, properties = false) {
    // A shared repository may contain this installation's private library.
    // Navigation can reach its ancestors, but moving or trashing them would
    // also move the library and its authorization records.
    if (rel && this.protectedRoot) {
      const file = path.join(this.root, rel);
      if (contains(this.protectedRoot, file) || (!properties && contains(file, this.protectedRoot))) fail('denied');
    }
    const stat = rel === '' ? await statOrNull(await this.directory('')) : await this.inspect(rel);
    if (!stat || (expected !== undefined && (!expected || identity(stat) !== expected))) fail('changed');
    if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n)) fail('invalid');
    return stat;
  }
  async move(source, destination, expected, name = path.posix.basename(source)) {
    const stat = await this.item(source, expected);
    checkDestination(source, destination, stat);
    const target = join(destination, name);
    if (target === source) return { path: source, identity: identity(stat) };
    await this.directory(destination);
    const occupied = await this.inspect(target);
    const caseChange = source.toLowerCase() === target.toLowerCase();
    if (occupied && !(caseChange && identity(stat) && identity(occupied) === identity(stat))) fail('exists');
    if (stat.isFile() && path.extname(name).toLowerCase() !== path.extname(source).toLowerCase() &&
        [...this.records.values()].some(row => row.path === source && !row.deleted)) fail('extension');
    await fs.rename(path.join(this.root, source), path.join(this.root, target));
    for (const row of this.records.values()) if (!row.deleted && underneath(row.path, source)) {
      row.path = target + row.path.slice(source.length); this.dirty = true;
    }
    this.view.invalidate();
    return { path: target, identity: identity(stat) };
  }
  async copy(source, destination, expected) {
    const stat = await this.item(source, expected);
    checkDestination(source, destination, stat);
    const dir = await this.directory(destination);
    const preferred = join(destination, path.posix.basename(source));
    const target = await this.available(preferred, stat.isDirectory() ? '' : copySuffix(preferred));
    const from = path.join(this.root, source), to = path.join(this.root, target);
    if (stat.isFile()) {
      await fs.copyFile(from, to, constants.COPYFILE_EXCL);
    } else {
      // Publish a complete directory only. A copy has no node bindings and
      // must not include private working files or traverse filesystem links.
      const staging = await fs.mkdtemp(path.join(dir, '.write-'));
      try {
        const staged = path.join(staging, 'copy');
        await fs.cp(from, staged, { recursive: true, force: false, errorOnExist: true, filter: async file => {
          if (internal(path.basename(file))) return false;
          const rel = path.relative(this.root, file).split(path.sep).join('/');
          await this.item(rel);
          return true;
        } });
        if (await this.inspect(target)) fail('exists');
        await fs.rename(staged, to);
      } finally { await fs.rm(staging, { recursive: true, force: true }); }
    }
    this.view.invalidate();
    return { path: target };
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
    return { entries, bindings, root: this.display, version: revision, canChooseApp: process.platform === 'win32' };
  }
  async browse(rel) {
    const dir = await this.directory(rel);
    const items = await fs.readdir(dir, { withFileTypes: true });
    const entries = [];
    // Keep concurrent stat calls bounded even for large source directories.
    for (let i = 0; i < items.length; i += 32) {
      await Promise.all(items.slice(i, i + 32).map(async item => {
        if (!item.isDirectory() && !item.isFile()) return;
        const file = path.join(dir, item.name);
        if (this.protectedRoot && contains(this.protectedRoot, file)) return;
        const child = join(rel, item.name);
        try {
          relative(child);
          const stat = await statOrNull(file);
          if (!stat || !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))) return;
          entries.push({ path: child, folder: stat.isDirectory(), identity: identity(stat),
            modified: Number(stat.mtimeMs), ...(stat.isFile() && { size: Number(stat.size) }) });
        } catch (error) {
          if (!error.treeCode && !['EPERM', 'EACCES'].includes(error.code)) throw error;
        }
      }));
    }
    return { root: this.display, entries };
  }
  // Resolve all figures in one host call, anchored to the current binding,
  // never to a document-supplied base URL or an imported absolute path.
  async htmlImages(request, io) {
    const version = this.view.version;
    const row = this.records.get(keyOf(request));
    if (!row || row.pending || row.deleted || row.path !== request.path || row.revision !== request.revision ||
        !/\.x?html?$/i.test(row.path) || !Array.isArray(request.paths) || request.paths.length > 64) fail('invalid');
    const source = await this.inspect(row.path);
    if (!source?.isFile() || source.nlink !== 1n || identity(source) !== row.identity ||
        (await io.inspect(path.join(this.root, row.path))).revision !== row.revision) fail('changed');
    let remaining = 16 * 1024 * 1024;
    const images = [];
    for (const name of request.paths) {
      let uri = null;
      try {
        const rel = join(parentOf(row.path), relative(name));
        if (remaining && /\.(?:png|jpe?g|gif|webp)$/i.test(rel)) {
          const stat = await this.inspect(rel);
          if (stat?.isFile() && stat.nlink === 1n && stat.size <= remaining) {
            const { bytes } = await io.inspect(path.join(this.root, rel), true, remaining);
            remaining -= bytes.length;
            const type = rasterType(rel, bytes);
            if (type) uri = `data:image/${type};base64,${bytes.toString('base64')}`;
          }
        }
      } catch { /* A missing, locked or invalid image keeps its alternative text. */ }
      images.push(uri);
    }
    return { images, version };
  }
  async command(request, io) {
    const { op } = request;
    if (op === 'treeBrowse') return this.browse(request.path);
    if (op === 'treeOutput') {
      const { nodeNumber, type, publish } = request;
      if (request.rootId !== 'canvas' || !Number.isSafeInteger(nodeNumber) || nodeNumber < 1) fail('denied');
      const bucket = type === 'deliverable' ? 'Deliverables' : type === 'draft' ? 'Drafts' : type === 'script' ? 'Scripts' : null;
      if (!bucket || (publish && type !== 'deliverable')) fail('invalid');
      const folder = 'AI/#' + nodeNumber + '/' + bucket;
      const rel = join(folder, singleName(request.name));
      // Check the physical parents again, even when this workspace was
      // valid at launch. Never create a placeholder or rename on collision.
      await this.directory(folder);
      if (publish) {
        if (!(await this.item(rel)).isFile()) fail('invalid');
      } else if (await this.inspect(rel)) fail('exists');
      return { path: rel };
    }
    if (op === 'treeHtmlImages') return this.htmlImages(request, io);
    if (op === 'treeList') return this.snapshot(request);
    if (op === 'treeInfo') {
      const rel = relative(request.path, true), stat = await this.item(rel, undefined, true);
      const children = stat.isDirectory() && request.details
        ? (request.rootId === undefined ? await this.children(rel) : (await this.browse(rel)).entries) : null;
      return { path: path.join(this.display, rel), identity: identity(stat), stamp: itemStamp(stat),
        folder: stat.isDirectory(), created: Number(stat.birthtimeMs), modified: Number(stat.mtimeMs),
        ...(children && { count: children.length }), ...(stat.isFile() && { size: Number(stat.size) }) };
    }
    if (op === 'treeOpen') {
      const rel = relative(request.path);
      if (!(await this.item(rel)).isFile()) fail('invalid');
      if (!await io.openFile(path.join(this.root, rel), request.app)) fail('openFailed');
      return { ok: true };
    }
    if (op === 'treeDelete') {
      const rel = relative(request.path), stat = await this.item(rel);
      if (itemStamp(stat) !== request.expectedStamp) fail('changed');
      if (!await io.trashItem(path.join(this.root, rel), stat.isDirectory())) fail('trashFailed');
      for (const row of this.records.values()) if (underneath(row.path, rel)) {
        row.deleted = true;
        this.dirty = true;
      }
      this.view.invalidate();
      return { ok: true };
    }
    if (op === 'treeRename') {
      const source = relative(request.path);
      return this.move(source, parentOf(source), request.expectedIdentity, singleName(request.name));
    }
    if (op === 'treeCopy') return this.copy(relative(request.source), request.destination, request.expectedIdentity);
    if (op === 'treeMove') return this.move(relative(request.source), request.destination, request.expectedIdentity);
    if (op === 'treeMkdir') {
      const name = singleName(request.name);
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
      if (request.uniqueName) rel = await this.available(rel, copySuffix(rel));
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

async function runFolderCommand(request, paths, checkParents, io) {
  const { external, display, protectedRoot } = paths;
  if (protectedRoot && contains(protectedRoot, external)) fail('denied');
  return new CanvasFiles({ external, display, protectedRoot }, checkParents, new Map()).command(request, io);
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

module.exports = { withCanvasFiles, runFolderCommand, relative, parentOf, identity, keyOf, fail };
