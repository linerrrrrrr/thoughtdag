import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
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
  assert.equal((await api({ op: 'ensure', ...key2, nodeNumber: 2, base64: encoded('independent file') })).path,
    other.path, 'existing root bindings stay put after a client upgrade');

  const numbered = request => api({ canvasId: 'attachments', ...request });
  const upload = (nodeId, nodeNumber, extra) => numbered({ op: 'ensure', nodeId, nodeNumber,
    attachmentId: 'document', name: key.name, base64: encoded('shared original'), ...extra });
  const [left, right] = await Promise.all([upload('left', 12), upload('right', 13)]);
  assert.equal(left.relativePath, 'Attachments/#12/' + key.name);
  assert.equal(right.relativePath, 'Attachments/#13/' + key.name);
  assert.equal((await upload('left', 12)).path, left.path, 'reopening the same attachment never makes a second file');
  const leftChange = await numbered({ op: 'write', nodeId: 'left', attachmentId: 'document', name: key.name,
    expectedRevision: left.revision, base64: encoded('independent edit') });
  assert.notEqual(leftChange.revision, right.revision);
  assert.equal(await readFile(right.path, 'utf8'), 'shared original');
  const sibling = await upload('left', 99, { attachmentId: 'sibling', name: 'notes.txt' });
  assert.equal(sibling.relativePath, 'Attachments/#12/notes.txt');
  const collision = await upload('other-node', 12);
  assert.match(collision.relativePath, /^Attachments\/#12-[\da-f]{12}\/报告\.pdf$/);
  assert.equal((await upload('other-node', 14, { attachmentId: 'second', name: 'another.pdf' })).relativePath,
    path.posix.dirname(collision.relativePath) + '/another.pdf');
  const anonymous = await upload('..\\external', null);
  assert.match(anonymous.relativePath, /^Attachments\/Node-[\da-f]{12}\/报告\.pdf$/);
  const manual = await upload('manual', 20, { treePath: 'Chosen/record.pdf' });
  assert.equal(manual.relativePath, 'Chosen/record.pdf');
  assert.equal((await upload('another-view', 21, { treePath: manual.relativePath })).path, manual.path);
  await numbered({ op: 'treeMove', source: left.relativePath, destination: 'Chosen' });
  assert.equal((await upload('left', 12)).relativePath, 'Chosen/' + key.name);
  assert.equal((await upload('left', 12, { attachmentId: 'new', name: 'extra.txt' })).relativePath, 'Attachments/#12/extra.txt');
  await numbered({ op: 'treeMkdir', parent: 'Attachments', name: '#22' });
  assert.match((await upload('new-node', 22)).relativePath, /^Attachments\/#22-[\da-f]{12}\/报告\.pdf$/);
  const assigned = await numbered({ op: 'treeList', folders: [] });
  assert.ok(assigned.entries.every(item => item.folder), 'automatic attachments leave the canvas root free of loose files');
  const blocked = path.join(temporary, 'blocked-attachment-target');
  await mkdir(blocked);
  const junction = path.join(assigned.root, 'Attachments', '#23');
  await symlink(blocked, junction, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(upload('blocked', 23), { treeCode: 'denied' });
  await assert.rejects(readFile(path.join(blocked, key.name)), { code: 'ENOENT' });
  await rm(junction);
  assert.equal((await upload('blocked', 23)).relativePath, 'Attachments/#23/' + key.name);
  console.log('PASS independent numbered attachments, stable fallback directories, preserved manual and legacy locations, blocked junctions');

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
  const opened = [], trashed = [], bin = path.join(temporary, 'trash');
  await mkdir(bin);
  const menuHost = managed.createManagedDocuments(root, {
    openFile: async (file, app) => { opened.push([file, app]); return true; },
    trashItem: async (file, directory) => {
      if (path.basename(file) === 'locked.txt') return false;
      assert.ok(file.startsWith(paths.external + path.sep));
      const recycled = path.join(bin, String(trashed.length));
      await rename(file, recycled);
      trashed.push({ file, directory, recycled });
      return true;
    },
  });
  const menu = request => menuHost({ canvasId, namespace, ...request });
  const info = path => menu({ op: 'treeInfo', path, details: true });
  const trash = async path => menu({ op: 'treeDelete', path, expectedStamp: (await info(path)).stamp });
  await api({ op: 'treeRestore', folders: ['Files/Empty', 'Files/Notes', 'Destination'] });
  const memo = { nodeId: 'memo', attachmentId: 'data', name: '资料.md', treePath: 'Files/Notes/资料.md' };
  const memoFile = await api({ op: 'ensure', ...memo, base64: encoded('sample') });
  const second = { ...memo, nodeId: 'second' };
  await api({ op: 'treeBind', ...second, path: memo.treePath, revision: memoFile.revision });
  const meta = await info(memo.treePath);
  assert.equal(meta.path, memoFile.path);
  assert.equal(meta.size, 6);
  assert.ok(meta.modified > 0 && meta.created > 0 && !meta.folder);
  assert.equal((await info('Files')).count, 2);
  assert.equal((await info('')).path, paths.external);
  for (const app of ['choose', 'default']) {
    assert.deepEqual(await menu({ op: 'treeOpen', path: memo.treePath, app }), { ok: true });
    assert.deepEqual(opened.at(-1), [memoFile.path, app]);
  }
  for (const name of ['../x', 'nested/name.md', 'sub\\file', '.thoughtdag', 'NUL', 'a.', '']) {
    assert.deepEqual(await menu({ op: 'treeRename', path: memo.treePath, name, expectedIdentity: meta.identity }), { treeError: 'invalid' });
  }
  assert.deepEqual(await menu({ op: 'treeRename', path: memo.treePath, name: '资料.xlsx', expectedIdentity: meta.identity }), { treeError: 'extension' });
  const renamed = await menu({ op: 'treeRename', path: memo.treePath, name: '计划.md', expectedIdentity: meta.identity });
  assert.equal(renamed.path, 'Files/Notes/计划.md');
  assert.equal(renamed.identity, meta.identity);
  const folderInfo = await info('Files');
  const changedCase = await menu({ op: 'treeRename', path: 'Files', name: 'files', expectedIdentity: folderInfo.identity });
  assert.equal(changedCase.path, 'files');
  for (const item of [memo, second]) assert.equal((await api({ op: 'read', ...item })).relativePath, 'files/Notes/计划.md');
  const clone = await menu({ op: 'treeCopy', source: 'files', destination: '', expectedIdentity: folderInfo.identity });
  assert.equal(clone.path, 'files (2)');
  assert.equal(await readFile(absolute('files (2)/Notes/计划.md'), 'utf8'), 'sample');
  assert.ok((await api({ op: 'treeLayout' })).folders.includes('files (2)/Empty'));
  assert.ok(!(await api({ op: 'treeLayout' })).bindings.some(b => b.path.startsWith('files (2)/')));
  const paste = { op: 'treeCopy', source: 'files/Notes/计划.md', destination: 'Destination', expectedIdentity: meta.identity };
  assert.equal((await menu(paste)).path, 'Destination/计划.md');
  assert.equal((await menu(paste)).path, 'Destination/计划 (2).md');
  assert.deepEqual(await menu({ op: 'treeRename', path: 'Destination/计划.md', name: '计划 (2).md',
    expectedIdentity: (await info('Destination/计划.md')).identity }), { treeError: 'exists' });
  assert.deepEqual(await menu({ ...paste, source: 'files', destination: 'files/Notes', expectedIdentity: folderInfo.identity }), { treeError: 'invalid' });
  for (const op of ['treeCopy', 'treeMove']) assert.deepEqual(await menu({ ...paste, op, expectedIdentity: 'stale' }), { treeError: 'changed' });
  await writeFile(absolute('locked.txt'), 'keep');
  assert.deepEqual(await trash('locked.txt'), { treeError: 'trashFailed' });
  assert.equal(await readFile(absolute('locked.txt'), 'utf8'), 'keep');
  const previous = await info('locked.txt');
  await writeFile(previous.path, 'edited after confirmation');
  assert.deepEqual(await menu({ op: 'treeDelete', path: 'locked.txt', expectedStamp: previous.stamp }), { treeError: 'changed' });
  for (const path of ['', '..', 'a/../b', '.thoughtdag', '.thoughtdag/work', '.write-ignored']) {
    for (const op of ['treeOpen', 'treeRename', 'treeDelete', 'treeCopy', 'treeMove']) {
      assert.ok((await menu({ op, path, source: path, destination: 'Destination', name: 'new' })).treeError);
    }
  }
  assert.equal(trashed.length, 0);
  assert.equal(opened.length, 2);
  assert.deepEqual(await trash('files'), { ok: true });
  assert.equal(trashed[0].directory, true);
  assert.equal(await readFile(path.join(trashed[0].recycled, 'Notes', '计划.md'), 'utf8'), 'sample');
  await mkdir(absolute('files/Notes'), { recursive: true });
  await writeFile(absolute('files/Notes/计划.md'), 'unrelated');
  for (const item of [memo, second]) {
    assert.deepEqual(await api({ ...item, op: 'ensure', base64: encoded('cached') }), { missing: true, registered: true });
  }
  await rename(absolute('files'), absolute('unrelated'));
  await rename(trashed[0].recycled, trashed[0].file);
  assert.equal((await api({ op: 'read', ...memo })).base64, encoded('sample'));
  assert.deepEqual(await trash('files/Notes/计划.md'), { ok: true });
  assert.equal(trashed[1].directory, false);
  assert.deepEqual(await api({ op: 'read', ...second }), { missing: true, registered: true });
  await api({ op: 'treeRelink', ...second, path: 'Destination/计划.md' });
  assert.equal((await api({ op: 'read', ...memo })).relativePath, 'Destination/计划.md');
  console.log('PASS menu properties, rename, independent recursive copies, trash, cancellation guards, restored identities and shared-node repair');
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
    for (const op of ['treeInfo', 'treeOpen', 'treeRename', 'treeCopy', 'treeDelete']) {
      assert.ok((await menu({ op, path: name, source: name, destination: '', name: 'blocked' })).treeError, op + ' must reject ' + name);
    }
    assert.ok((await api({ op: 'treeBind', ...unsafe })).treeError, `treeBind must reject ${name}`);
    assert.ok(!(await api({ op: 'treeList', folders: [] })).bindings.some(row => row.nodeId === unsafe.nodeId));
  }
  const page = '<img src="figure.png">';
  const report = { nodeId: 'report', attachmentId: 'report-html', path: 'Papers/report.html', revision: hash(page) };
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  await writeFile(absolute(report.path), page);
  await writeFile(absolute('Papers/figure.png'), png);
  await writeFile(absolute('Papers/invalid.png'), '<svg></svg>');
  await writeFile(absolute('escape.png'), png);
  await writeFile(path.join(outside, 'linked.png'), png);
  try { await link(path.join(outside, 'linked.png'), absolute('Papers/linked.png')); }
  catch (error) {
    if (!['EACCES', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes(error.code)) throw error;
    console.log(`SKIP unsupported filesystem link: linked.png (${error.code})`);
  }
  assert.deepEqual(await api({ ...report, op: 'treeBind' }), { ok: true });
  const figures = { ...report, op: 'treeHtmlImages', paths: ['figure.png', 'invalid.png', '../escape.png',
    '.thoughtdag/hidden.png', 'linked.png', 'missing.png', 'file:///outside.png', '/absolute.png'] };
  const assets = await api(figures);
  assert.deepEqual(assets.images, ['data:image/png;base64,' + png.toString('base64'), ...Array(7).fill(null)]);
  const signatures = [['chart.JPEG', 'jpeg', 'ffd8ff'], ['animation.gif', 'gif', '474946383961'], ['a.webp', 'webp', '524946460000000057454250']];
  for (const [name, , signature] of signatures) await writeFile(absolute('Papers/' + name), Buffer.from(signature, 'hex'));
  const formats = await api({ ...figures, paths: signatures.map(([name]) => name) });
  assert.deepEqual(formats.images, signatures.map(([, type, signature]) =>
    'data:image/' + type + ';base64,' + Buffer.from(signature, 'hex').toString('base64')));
  await writeFile(absolute('Papers/large.png'), png);
  await truncate(absolute('Papers/large.png'), 16 * 1024 * 1024);
  const limited = await api({ ...figures, paths: ['figure.png', 'large.png', 'animation.gif'] });
  assert.deepEqual(limited.images, [assets.images[0], null, formats.images[1]]);
  assert.ok((await api({ ...figures, paths: Array(65).fill('figure.png') })).treeError);
  assert.ok((await api({ ...figures, nodeId: 'unbound' })).treeError);
  assert.ok((await api({ ...figures, path: 'elsewhere.html' })).treeError);
  await writeFile(absolute(report.path), 'changed');
  assert.deepEqual(await api(figures), { treeError: 'changed' });
  console.log('PASS local HTML figures require the current binding, a safe relative path and raster data');
  await api({ op: 'deleteCanvas' });
  assert.deepEqual(await readFile(absolute('replacement.bin')), binary);
  console.log('PASS canvas file migration, name collisions, undo, offline folder relocation, shared-node save conflicts and relink, stale binding rejection, portable references, layout and link isolation');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
