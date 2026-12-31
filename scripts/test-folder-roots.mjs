// Called by test-browser-storage.mjs for both file and SQLite storage.
import assert from 'node:assert/strict';
import { link, mkdir, readFile, readdir, realpath, rename, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createManagedDocuments } from '../runtime/managed-documents.cjs';

export async function checkFolderRoots({ dataRoot, namespace, document, save }) {
  const sandbox = await realpath(path.dirname(dataRoot));
  const shared = path.join(sandbox, 'Shared ' + path.basename(dataRoot));
  const missing = shared + ' unavailable';
  const outside = shared + ' sibling';
  const canvasId = 'folder-canvas';
  const rootFile = 'notes.txt';
  const content = Buffer.from('root-level file').toString('base64');
  const persist = async agentDirectories => {
    const projects = [
      { id: canvasId, name: 'Folder canvas', agentDirectories, agentCwd: outside },
      { id: 'another-canvas', name: 'Other', agentDirectories: [shared] },
    ];
    assert.equal((await save({ activeId: canvasId, projects })).status, 200);
  };
  const api = async request => {
    const result = await document({ canvasId, ...request });
    assert.equal(result.status, 200);
    return result.data;
  };
  const list = async () => (await api({ op: 'treeRoots', agentDirectories: [outside] })).roots;
  await mkdir(shared);
  await mkdir(outside);
  const secret = path.join(outside, 'private.txt');
  await writeFile(secret, 'keep');
  await persist([shared, shared + path.sep, missing, 'relative', 123]);
  const roots = await list();
  const [, { id: rootId }, offline] = roots;
  assert.equal(roots[0].id, 'canvas');
  assert.match(rootId, /^[a-f0-9]{64}$/);
  assert.deepEqual(roots.map(r => r.path), [roots[0].path, shared, missing]);
  const folder = request => api({ rootId, ...request });
  const browse = (path = '') => folder({ op: 'treeBrowse', path });
  const denied = { treeError: 'denied' };
  assert.deepEqual(await browse(), { root: shared, entries: [] });
  assert.deepEqual(await api({ op: 'treeRoots', canvasId: 'removed-project' }), denied);
  assert.deepEqual(await api({ op: 'treeBrowse', canvasId: 'removed-project', rootId: 'canvas', path: '' }), denied);
  assert.deepEqual(await api({ op: 'treeBrowse', path: '' }), denied);
  assert.deepEqual(await folder({ op: 'treeBrowse', rootId: offline.id, path: '' }), { treeError: 'missing' });
  await assert.rejects(stat(missing), { code: 'ENOENT' });
  for (const override of [{ rootId: outside }, { rootId: '' }, { rootId: null }, { canvasId: 'another-canvas' }]) {
    assert.deepEqual(await folder({ op: 'treeBrowse', path: '', ...override }), denied);
  }
  for (const op of ['treeOpenRoot', 'treeBind', 'treeList', 'treeRestore', 'treeRelink', 'treeLayout', 'deleteCanvas', 'ensure']) {
    assert.deepEqual(await folder({ op }), denied);
    assert.deepEqual(await folder({ op, rootId: 'canvas' }), denied);
  }
  assert.deepEqual(await folder({ op: 'treeUpload', path: rootFile, base64: content }), { path: rootFile });
  assert.deepEqual(await folder({ op: 'treeUpload', path: rootFile, base64: content }), { treeError: 'exists' });
  assert.deepEqual(await folder({ op: 'treeMkdir', parent: '', name: 'sub' }), { path: 'sub' });
  assert.deepEqual((await api({ op: 'treeBrowse', path: '', rootId: 'canvas' })).entries, []);
  const rows = (await browse()).entries;
  assert.deepEqual(rows.map(r => r.path).sort(), [rootFile, 'sub']);
  const file = rows.find(r => r.path === rootFile);
  assert.ok(file.identity && file.size === 15 && !file.folder && file.modified > 0);
  assert.equal((await folder({ op: 'treeRead', path: rootFile })).base64, content);
  const transfer = { source: rootFile, destination: 'sub', expectedIdentity: file.identity };
  assert.deepEqual(await folder({ op: 'treeCopy', ...transfer }), { path: 'sub/' + rootFile });
  assert.deepEqual((await browse('sub')).entries.map(r => r.path), ['sub/' + rootFile]);
  const next = await folder({ op: 'treeRename', path: rootFile, name: 'changed.txt', expectedIdentity: file.identity });
  assert.equal(next.path, 'changed.txt');
  assert.equal((await folder({ ...transfer, op: 'treeMove', source: next.path })).path, 'sub/changed.txt');
  assert.equal((await folder({ ...transfer, op: 'treeMove', source: 'sub/changed.txt', destination: '' })).path, next.path);
  assert.deepEqual((await readdir(shared)).sort(), ['changed.txt', 'sub'], 'no bindings or lock files in the shared directory');
  // A managed rename still updates the original node's binding.
  const key = { nodeId: 'file-node', attachmentId: 'test', name: rootFile };
  await api({ ...key, op: 'ensure', base64: content });
  const [managed] = (await api({ op: 'treeBrowse', path: '', rootId: 'canvas' })).entries;
  await api({ op: 'treeRename', rootId: 'canvas', path: rootFile, name: 'managed.txt', expectedIdentity: managed.identity });
  assert.equal((await api({ ...key, op: 'read' })).relativePath, 'managed.txt');
  assert.equal(await readFile(path.join(shared, next.path), 'utf8'), 'root-level file');

  const junction = path.join(shared, 'alias');
  await symlink(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
  await link(secret, path.join(shared, 'hard.txt'));
  await mkdir(path.join(shared, '.thoughtdag'));
  await writeFile(path.join(shared, '.thoughtdag', 'private.txt'), 'hidden');
  assert.deepEqual((await browse()).entries.map(r => r.path).sort(), ['changed.txt', 'sub']);
  assert.equal((await folder({ op: 'treeInfo', path: '', details: true })).count, 2);
  assert.deepEqual(await browse('alias'), denied);
  await mkdir(path.join(shared, 'unsafe'));
  await symlink(outside, path.join(shared, 'unsafe', 'nested'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.ok((await folder({ op: 'treeCopy', source: 'unsafe', destination: 'sub',
    expectedIdentity: (await folder({ op: 'treeInfo', path: 'unsafe' })).identity })).treeError);
  assert.deepEqual(await readdir(path.join(shared, 'sub')), [rootFile]);
  for (const name of ['..', 'sub/..', 'C:/folder', 'sub\\..', outside, 'alias', '.thoughtdag', '.thoughtdag.', 'A:stream']) {
    assert.ok((await browse(name)).treeError);
    assert.ok((await folder({ op: 'treeMkdir', parent: name, name: 'blocked' })).treeError);
    assert.ok((await folder({ op: 'treeUpload', path: name + '/blocked', base64: content })).treeError);
    assert.ok((await folder({ ...transfer, source: next.path, op: 'treeMove', destination: name })).treeError);
  }
  for (const item of ['alias/private.txt', 'hard.txt', '.thoughtdag/private.txt', '../private.txt']) {
    assert.ok((await folder({ op: 'treeRead', path: item })).treeError);
    assert.ok((await folder({ op: 'treeInfo', path: item })).treeError);
  }
  assert.equal(await readFile(secret, 'utf8'), 'keep');
  assert.deepEqual(await readdir(outside), ['private.txt']);
  await persist([missing, shared, junction, sandbox, dataRoot]);
  const reordered = await list();
  assert.equal(reordered[2].id, rootId);
  assert.ok((await folder({ op: 'treeBrowse', rootId: reordered[3].id, path: '' })).treeError);
  const parent = reordered[4].id;
  assert.ok(!(await folder({ op: 'treeBrowse', rootId: parent, path: '' })).entries.some(e => e.path === path.basename(dataRoot)));
  assert.deepEqual(await folder({ op: 'treeBrowse', rootId: parent, path: path.basename(dataRoot) }), denied);
  assert.deepEqual(await folder({ op: 'treeBrowse', rootId: reordered[5].id, path: '' }), denied);

  // Mock OS handoff only. Never launch an app or touch the platform trash.
  const recycled = path.join(outside, 'recycled.txt');
  const opened = [];
  const services = createManagedDocuments(path.join(dataRoot, 'workspaces'), {
    trashItem: async file => {
      assert.equal(file, path.join(shared, next.path));
      await rename(file, recycled);
      return true;
    },
    openFile: async file => { opened.push(file); return true; },
  });
  const call = request => services({ namespace, canvasId, rootId, ...request }, [shared]);
  assert.deepEqual(await services({ namespace, canvasId, rootId, op: 'treeBrowse', path: '', directories: [shared] }), denied);
  assert.deepEqual(await call({ op: 'treeOpen', path: next.path, app: 'default' }), { ok: true });
  for (const ext of ['zip', 'exe', 'ps1', 'cmd', 'lnk', 'url', 'desktop']) {
    const name = 'blocked.' + ext;
    await writeFile(path.join(shared, name), '');
    assert.deepEqual(await call({ op: 'treeOpen', path: name, app: 'default' }), { treeError: 'openFailed' });
  }
  assert.deepEqual(await call({ op: 'treeOpen', path: next.path, app: 'choose' }), { treeError: 'openFailed' });
  assert.deepEqual(opened, [path.join(shared, next.path)]);
  for (const op of ['treeCopy', 'treeRename', 'treeDelete', 'treeMove', 'treeOpen']) {
    assert.ok((await call({ op, path: '', source: '', destination: 'sub', name: 'new', app: 'default' })).treeError);
  }
  const meta = await folder({ op: 'treeInfo', path: next.path });
  assert.deepEqual(await call({ op: 'treeDelete', path: next.path, expectedStamp: 'stale' }), { treeError: 'changed' });
  assert.deepEqual(await call({ op: 'treeDelete', path: next.path, expectedStamp: meta.stamp }), { ok: true });
  assert.equal(await readFile(recycled, 'utf8'), 'root-level file');
  await persist([missing]);
  assert.deepEqual(await browse(), denied);
  assert.deepEqual(await folder({ op: 'treeRead', path: 'sub/' + rootFile, agentDirectories: [shared] }), denied);
  assert.deepEqual(await folder({ op: 'treeMkdir', parent: '', name: 'revoked' }), denied);
  console.log('PASS scoped folder commands, storage isolation, root files, nesting, bindings, blocked links and live revocation');
}
