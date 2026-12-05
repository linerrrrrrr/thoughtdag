'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { withStorageLock } = require('./storage-lock.cjs');

function collectionRoot(workspaces) {
  return path.join(path.dirname(workspaces), 'Canvas Files');
}

function folderName(title) {
  let truncated = '';
  for (const character of title.normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim()) {
    if (Buffer.byteLength(truncated + character) > 160) break;
    truncated += character;
  }
  const name = truncated.replace(/^[. ]+|[. ]+$/g, '') || 'Canvas';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? '_' + name : name;
}

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function linkedTo(link, directory) {
  const info = await stat(link);
  return info?.isSymbolicLink() && path.relative(directory, path.resolve(path.dirname(link), await fs.readlink(link))) === '';
}

async function linkDirectory(directory, link) {
  try { await fs.symlink(path.relative(path.dirname(link), directory), link, 'dir'); }
  catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
    await fs.symlink(directory, link, 'junction');
  }
}

async function visibleCollection(root, collection, registry) {
  const project = path.resolve(__dirname, '..');
  if (path.relative(path.join(project, 'local-data', 'data', 'workspaces'), root)) return collection;
  const visible = path.join(project, 'Canvas Files');
  if (await linkedTo(visible, collection)) return visible;
  // A copied Windows junction can still point back into the original
  // checkout. Replace only the exact link destination previously installed.
  const receipt = path.join(registry, 'checkout-link.txt');
  let previous;
  try { previous = await fs.readFile(receipt, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous && await linkedTo(visible, previous)) await fs.unlink(visible);
  try { await linkDirectory(collection, visible); }
  catch (error) {
    if (error.code === 'EEXIST') return await linkedTo(visible, collection) ? visible : collection;
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error.code)) return collection;
    throw error;
  }
  await fs.writeFile(receipt, collection, { mode: 0o600 });
  return visible;
}

function folderRecord(root, legacy) {
  const id = createHash('sha256').update(path.relative(root, legacy).split(path.sep).join('/')).digest('hex');
  return path.join(root, '.canvas-folders', id + '.json');
}

// Original paths stay usable by running editors. New workspaces are ordinary
// directories. An old workspace gets a directory link in the same collection.
async function canvasFolder(root, legacy, title, checkParents, rename = false) {
  const collection = collectionRoot(root);
  const entry = folderRecord(root, legacy);
  const registry = path.dirname(entry);
  const actual = (directory, display = directory) => ({ directory, display });
  async function saved() {
    if (!await stat(registry)) return null;
    await checkParents(root, registry, false);
    const info = await stat(entry);
    if (!info) return null;
    if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid canvas folder record');
    const record = JSON.parse(await fs.readFile(entry, 'utf8'));
    if (typeof record.legacy !== 'boolean' || !Array.isArray(record.aliases) ||
      [record.name, record.active, ...record.aliases].some(name => typeof name !== 'string' || name.length > 180 || !name
        || /[\x00-\x1f<>:"/\\|?*]/.test(name) || /^[. ]|[. ]$/.test(name)) ||
      (record.active !== record.name && !record.aliases.includes(record.active))) throw new Error('Invalid named canvas folder');
    return record;
  }
  async function write(record) {
    const temp = path.join(registry, '.write-' + randomUUID());
    try {
      await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, entry);
    } finally { await fs.rm(temp, { force: true }); }
  }
  const directoryFor = record => record.legacy ? legacy : path.join(collection, record.name);
  async function result(record) {
    const directory = directoryFor(record);
    await checkParents(record.legacy ? root : collection, directory, false);
    const visible = path.join(await visibleCollection(root, collection, registry), record.active);
    return actual(directory, visible);
  }
  async function allocate(base, target) {
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : base + ' (' + n + ')';
      const folder = path.join(collection, name);
      try {
        if (target) {
          if (path.relative(folder, target) && !await linkedTo(folder, target)) await linkDirectory(target, folder);
        } else await fs.mkdir(folder, { mode: 0o700 });
        return name;
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  }
  const existing = await saved();
  const hasTitle = typeof title === 'string' && Boolean(title.trim());
  if (existing && await stat(collection)) {
    await checkParents(path.dirname(collection), collection, false);
    const directory = directoryFor(existing);
    if ((!rename || existing.title === title) && !path.relative(existing.target, directory)
      && ((!existing.legacy && existing.active === existing.name) || await linkedTo(path.join(collection, existing.active), directory))) {
      return result(existing);
    }
  } else if (!existing && !hasTitle && await stat(legacy)) {
    // A subsequent title adopts this existing directory in place.
    await checkParents(path.dirname(root), legacy, false);
    return actual(legacy);
  }
  await checkParents(path.dirname(root), registry, true);
  return withStorageLock(registry, async () => {
    let record = await saved();
    if (!record && !hasTitle) {
      await checkParents(path.dirname(root), legacy, true);
      return actual(legacy);
    }
    await checkParents(path.dirname(collection), collection, true);
    try {
      if (!record) {
        const old = Boolean(await stat(legacy));
        if (old) await checkParents(root, legacy, false);
        const name = await allocate(folderName(title), old ? legacy : null);
        record = { name, active: name, title, legacy: old, aliases: [], target: old ? legacy : path.join(collection, name) };
      }
      const directory = directoryFor(record);
      await checkParents(record.legacy ? root : collection, directory, false);
      for (const name of [...(record.legacy ? [record.name] : []), ...record.aliases]) {
        const link = path.join(collection, name);
        if (await linkedTo(link, directory)) continue;
        if (await linkedTo(link, record.target)) await fs.unlink(link);
        const repaired = await allocate(name, directory);
        if (record.active === name) record.active = repaired;
        if (record.name === name) record.name = repaired;
        record.aliases = record.aliases.map(alias => alias === name ? repaired : alias);
      }
      record.target = directory;
      if (rename && hasTitle && record.title !== title) {
        const name = await allocate(folderName(title), directory);
        if (name !== record.name && !record.aliases.includes(name)) record.aliases.push(name);
        record.active = name;
        record.title = title;
      }
      await write(record);
      return result(record);
    } catch (error) {
      if (['EPERM', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error.code) && (record || await stat(legacy))) {
        const directory = record ? directoryFor(record) : legacy;
        await checkParents(record && !record.legacy ? collection : root, directory, false);
        return actual(directory);
      }
      throw error;
    }
  });
}

module.exports = { canvasFolder, collectionRoot, folderRecord };
