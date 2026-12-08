import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import managed from '../runtime/managed-documents.cjs';

const temporary = await mkdtemp(path.join(tmpdir(), 'td-file-tree-'));
const root = path.join(temporary, 'workspaces'), namespace = randomUUID(), canvasId = 'canvas';
const host = managed.createManagedDocuments(root);
const api = request => host({ canvasId, namespace, ...request });
const encoded = text => Buffer.from(text).toString('base64');
const hash = text => createHash('sha256').update(text).digest('hex');
const key = { nodeId: 'node1', attachmentId: 'att1', name: '报告.pdf' };
const key2 = { ...key, nodeId: 'node2' };
const paths = managed.canvasFilePaths(root, namespace, canvasId);
const absolute = rel => path.join(paths.external, rel);
const requestFromNewProcess = request => JSON.parse(execFileSync(process.execPath, ['-e',
  "const fs=require('node:fs');const [root,req]=JSON.parse(fs.readFileSync(0,'utf8'));require(process.argv[1]).createManagedDocuments(root)(req).then(r=>console.log(JSON.stringify(r)))",
  fileURLToPath(new URL('../runtime/managed-documents.cjs', import.meta.url)),
], { input: JSON.stringify([root, { namespace, canvasId, ...request }]), encoding: 'utf8', timeout: 10000 }));

try {
  // Upgrade in place, even if the old disk version is newer than the vault.
  const legacy = path.join(paths.documents, hash(key.nodeId).slice(0, 32), hash(key.attachmentId).slice(0, 32));
  await mkdir(legacy, { recursive: true });
  await writeFile(path.join(legacy, key.name), 'saved in an external editor');
  const first = await api({ op: 'ensure', ...key, base64: encoded('stale vault bytes') });
  assert.equal(first.base64, encoded('saved in an external editor'));
  assert.equal(first.relativePath, key.name);
  await assert.rejects(readFile(path.join(legacy, key.name)), { code: 'ENOENT' });
  assert.equal(await readFile(first.path, 'utf8'), 'saved in an external editor');
  const other = await api({ op: 'ensure', ...key2, base64: encoded('independent file') });
  assert.equal(other.relativePath, '报告 (2).pdf');
  assert.notEqual(other.previewPath, first.previewPath);

  await api({ op: 'treeRestore', folders: ['Working', 'Papers/Empty'] });
  let tree = await api({ op: 'treeList', folders: [] });
  assert.deepEqual(new Set(tree.entries.map(e => e.path)), new Set(['Working', 'Papers', key.name, other.relativePath]));
  assert.deepEqual(await api({ op: 'treeList', folders: [], version: tree.version }), { unchanged: true });
  const moved = await api({ op: 'treeMove', source: key.name, destination: 'Working' });
  assert.equal(moved.path, 'Working/' + key.name);
  assert.deepEqual((await api({ op: 'probe', items: [{ ...key, canvasId, knownPath: key.name, knownRevision: first.revision }] }))[0].relocated, true);
  await api({ op: 'treeMove', source: moved.path, destination: '', expectedIdentity: moved.identity });
  assert.equal((await api({ op: 'read', ...key })).path, first.path);
  await api({ op: 'treeMove', source: key.name, destination: 'Working' });
  await api({ op: 'treeMove', source: other.relativePath, destination: 'Working' });
  assert.deepEqual(await api({ op: 'treeMove', source: 'Papers', destination: 'Papers/Empty' }), { treeError: 'invalid' });
  const folder = await api({ op: 'treeMove', source: 'Working', destination: 'Papers' });
  await rename(absolute(folder.path), absolute('Moved offline'));
  const reopened = requestFromNewProcess({ op: 'read', ...key, knownRevision: first.revision });
  assert.equal(reopened.relativePath, 'Moved offline/' + key.name);
  assert.equal(reopened.base64, undefined);
  assert.equal(reopened.previewPath, first.previewPath);

  // An editor may replace the file atomically at its current path.
  await writeFile(reopened.path + '.tmp', 'saved again');
  await rename(reopened.path + '.tmp', reopened.path);
  const saved = await api({ op: 'read', ...key });
  assert.equal(saved.base64, encoded('saved again'));
  await api({ op: 'read', ...key2 });
  // Copying to another folder and removing originals discards their file IDs.
  for (const name of [key.name, other.relativePath]) {
    await copyFile(absolute('Moved offline/' + name), absolute('Papers/' + name));
    await rm(absolute('Moved offline/' + name));
  }
  await copyFile(absolute('Papers/' + key.name), absolute(key.name));
  assert.deepEqual(await api({ op: 'ensure', ...key, base64: first.base64 }), { missing: true, registered: true });
  await assert.rejects(readFile(reopened.path), { code: 'ENOENT' });
  tree = await api({ op: 'treeList', folders: ['Papers'] });
  assert.ok(tree.bindings.every(b => b.missing));
  await api({ op: 'treeRelink', ...key, path: 'Papers/' + key.name });
  assert.equal((await api({ op: 'read', ...key2 })).relativePath, 'Papers/' + other.relativePath);
  assert.equal((await api({ op: 'read', ...key })).revision, saved.revision);
  assert.deepEqual(await api({ op: 'treeMove', source: key.name, destination: 'Papers' }), { treeError: 'exists' });

  const binary = Buffer.from([0, 255, 8, 31]);
  await api({ op: 'treeUpload', path: 'Papers/data.bin', base64: binary.toString('base64') });
  const data = await api({ op: 'treeRead', path: 'Papers/data.bin' });
  assert.equal(data.base64, binary.toString('base64'));
  // A file can change while the renderer parses it. Never bind stale bytes
  // to a newly published node, and leave no binding behind on rejection.
  const changing = { nodeId: 'changed-before-bind', attachmentId: 'changed', path: 'Papers/changing.bin' };
  await api({ op: 'treeUpload', path: changing.path, base64: data.base64 });
  const beforeChange = await api({ op: 'treeRead', path: changing.path });
  await writeFile(absolute(changing.path), 'new contents');
  assert.deepEqual(await api({ op: 'treeBind', ...changing, revision: beforeChange.revision }), { treeError: 'changed' });
  assert.ok(!(await api({ op: 'treeLayout' })).bindings.some(row => row.nodeId === changing.nodeId));
  const afterChange = await api({ op: 'treeRead', path: changing.path });
  assert.deepEqual(await api({ op: 'treeBind', ...changing, revision: afterChange.revision }), { ok: true });
  assert.equal((await api({ op: 'read', ...changing, name: 'changing.bin' })).base64, encoded('new contents'));
  const binding = { nodeId: 'generic', attachmentId: 'binary', path: 'Papers/data.bin' };
  assert.deepEqual(await api({ op: 'treeBind', ...binding, revision: data.revision }), { ok: true });
  const alias = { ...binding, nodeId: 'another-view', attachmentId: 'another-attachment' };
  assert.deepEqual(await api({ op: 'treeBind', ...alias, revision: data.revision }), { ok: true });
  const readAlias = await api({ op: 'read', ...alias, name: 'data.bin' });
  assert.equal(readAlias.path, absolute(binding.path));
  const race = await Promise.all([binding, alias].map((key, i) => api({
    ...key, name: 'data.bin', op: 'write', expectedRevision: data.revision, base64: encoded('editor ' + i),
  })));
  const winner = race.findIndex(result => !result.conflict);
  assert.equal(race.filter(result => result.conflict).length, 1);
  // The winning atomic save replaced the file's identity. A move before
  // the losing view polls must still be followed after restarting.
  await rename(readAlias.path, absolute('moved.bin'));
  const staleView = winner === 0 ? alias : binding;
  const reopenedAlias = requestFromNewProcess({ op: 'read', ...staleView, name: 'data.bin' });
  assert.equal(reopenedAlias.relativePath, 'moved.bin');
  assert.equal(reopenedAlias.base64, encoded('editor ' + winner));
  assert.equal((await api({ op: 'read', ...binding, name: 'data.bin' })).revision, race[winner].revision);
  await writeFile(absolute('replacement.bin'), binary);
  await rm(reopenedAlias.path);
  assert.deepEqual(await api({ op: 'treeRelink', ...binding, path: 'replacement.bin' }), { ok: true });
  assert.equal(requestFromNewProcess({ op: 'read', ...alias, name: 'data.bin' }).relativePath, 'replacement.bin');
  assert.equal((await api({ op: 'read', ...binding, name: 'data.bin' })).base64, data.base64);
  const layout = await api({ op: 'treeLayout' });
  assert.ok(layout.folders.includes('Papers/Empty'));
  assert.equal(layout.bindings.filter(b => b.path === 'replacement.bin').length, 2);
  const imported = await api({ canvasId: 'imported', op: 'ensure', ...key, treePath: 'Papers/' + key.name, base64: saved.base64 });
  assert.equal(imported.relativePath, 'Papers/' + key.name);
  assert.notEqual(imported.path, saved.path);
  const restored = { canvasId: 'imported', op: 'ensure', ...alias, name: key.name, treePath: imported.relativePath };
  assert.equal((await api({ ...restored, base64: saved.base64 })).path, imported.path);
  const diverged = await api({ ...restored, nodeId: 'different-bytes', base64: encoded('another saved version') });
  assert.notEqual(diverged.path, imported.path);
  assert.equal(await readFile(diverged.path, 'utf8'), 'another saved version');
  await api({ canvasId: 'imported', op: 'treeUpload', path: 'loose.txt', base64: saved.base64 });
  const loose = await api({ ...restored, nodeId: 'loose-name', treePath: 'loose.txt', base64: saved.base64 });
  assert.equal(loose.relativePath, 'loose (2).txt');
  const copy = { op: 'treeUpload', path: 'canvas.thoughtdag.json', uniqueName: true };
  const copies = await Promise.all(['first', 'second'].map(text => api({ ...copy, base64: encoded(text) })));
  assert.deepEqual(new Set(copies.map(result => result.path)), new Set([copy.path, 'canvas (2).thoughtdag.json']));
  assert.deepEqual(await Promise.all(copies.map(result => readFile(absolute(result.path), 'utf8'))), ['first', 'second']);
  for (const bad of ['../escape', 'C:/escape', 'a\\b', 'NUL', '.thoughtdag', 'a/./b']) {
    assert.deepEqual(await api({ op: 'treeRead', path: bad }), { treeError: 'invalid' });
  }
  // Agent-created links must not import bytes from outside the canvas folder.
  // Some Windows installations cannot create symlinks without extra privileges.
  const outside = path.join(temporary, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'private.txt'), 'outside the canvas');
  const unsafeRevision = hash('outside the canvas');
  for (const [name, create] of [
    ['linked-file.txt', () => symlink(path.join(outside, 'private.txt'), absolute('linked-file.txt'), 'file')],
    ['linked-directory/private.txt', () => symlink(outside, absolute('linked-directory'), 'dir')],
    ['hardlinked-file.txt', () => link(path.join(outside, 'private.txt'), absolute('hardlinked-file.txt'))],
  ]) {
    try { await create(); }
    catch (error) {
      if (['EACCES', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes(error.code)) {
        console.log(`SKIP unsupported filesystem link: ${name} (${error.code})`);
        continue;
      }
      throw error;
    }
    const unsafe = { path: name, nodeId: 'unsafe-' + name, attachmentId: 'unsafe', revision: unsafeRevision };
    assert.ok((await api({ op: 'treeRead', path: name })).treeError, `treeRead must reject ${name}`);
    assert.ok((await api({ op: 'treeBind', ...unsafe })).treeError, `treeBind must reject ${name}`);
    assert.ok(!(await api({ op: 'treeList', folders: [] })).bindings.some(row => row.nodeId === unsafe.nodeId));
  }
  await api({ op: 'deleteCanvas' });
  assert.deepEqual(await readFile(absolute('replacement.bin')), binary);
  console.log('PASS canvas file migration, name collisions, undo, offline folder relocation, shared-node save conflicts and relink, stale binding rejection, portable references, layout and link isolation');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
