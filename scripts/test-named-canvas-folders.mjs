import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Windows temp paths may contain 8.3 aliases; compare canonical paths throughout.
const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'thoughtdag-folders-')));
const require = createRequire(import.meta.url);
const runtime = fileURLToPath(new URL('../runtime/', import.meta.url));
const namespace = randomUUID();
const key = { namespace, canvasId: 'p', nodeId: 'node', attachmentId: 'att', name: 'notes.md' };
const linkType = process.platform === 'win32' ? 'junction' : 'dir';
async function checkout(name) {
  const project = path.join(scratch, name);
  const host = path.join(project, 'runtime');
  await fs.mkdir(path.join(host, 'agents'), { recursive: true });
  for (const file of ['managed-documents.cjs', 'canvas-file-tree.cjs', 'named-canvas-folders.cjs', 'storage-lock.cjs', 'local-files.cjs', 'local-file-types.json', 'agents/canvas-files.cjs']) {
    await fs.copyFile(path.join(runtime, file), path.join(host, file));
  }
  const managed = require(path.join(host, 'managed-documents.cjs'));
  const data = path.join(project, 'local-data', 'data');
  const root = path.join(data, 'workspaces');
  return { project, data, root, collection: path.join(project, 'Canvas Files'), managed,
    doc: managed.createManagedDocuments(root), folder: (id, title, purpose) => managed.ensureCanvasWorkspace(root, namespace, id, title, purpose) };
}
try {
  const a = await checkout('source');
  // Hydration can request a file with just the ID while the catalog supplies
  // its title. Pause the first request just before its first directory write.
  const raceId = 'first-open';
  const legacyPath = a.managed.canvasFilePaths(a.root, namespace, raceId).external;
  const { canvasFolder } = require(path.join(a.project, 'runtime', 'named-canvas-folders.cjs'));
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  const firstOpen = canvasFolder(a.root, legacyPath, undefined, async (_base, dir, create) => {
    if (create) {
      paused.resolve();
      await resume.promise;
      await fs.mkdir(dir, { recursive: true });
    } else await fs.access(dir);
  });
  await paused.promise;
  let named;
  try { named = await a.folder(raceId, 'First open'); }
  finally { resume.resolve(); }
  const { directory } = await firstOpen;
  await fs.writeFile(path.join(directory, 'first.txt'), 'first edit');
  assert.equal(await fs.readFile(path.join(named, 'first.txt'), 'utf8'), 'first edit');
  const first = await a.folder('p', '实验/记录');
  assert.equal(first, path.join(a.collection, '实验_记录'));
  const other = await a.folder('other', '实验/记录');
  assert.equal(other, first + ' (2)');
  const content = Buffer.from('readable on disk').toString('base64');
  const saved = await a.doc({ ...key, op: 'ensure', base64: content });
  assert.equal(saved.path, path.join(first, key.name));
  const renamed = await a.folder('p', '报告', 'rename');
  assert.equal(renamed, path.join(a.collection, '报告'));
  assert.equal(await a.folder('p', 'stale catalog title'), renamed);
  assert.equal((await a.doc({ ...key, op: 'read' })).path, path.join(renamed, key.name));
  assert.equal(await fs.realpath(path.join(first, key.name)), await fs.realpath(path.join(renamed, key.name)));
  const cwd = await a.folder('p', undefined, 'agent');
  assert.equal(cwd, path.join(renamed, '.thoughtdag', 'work'));
  await fs.writeFile(path.join(cwd, 'intermediate.txt'), 'scratch');
  const tree = await a.doc({ ...key, op: 'treeList', folders: [] });
  assert.deepEqual(tree.entries.map(item => item.path), [key.name]);
  assert.equal(tree.root, renamed);
  const scope = { namespace, canvasId: 'p' };
  const request = { cwd, codexWorkspace: {}, canvasFileScope: scope };
  assert.deepEqual((await a.managed.prepareManagedRun(a.root, request)).managedFileDirs, [renamed]);
  assert.deepEqual((await a.managed.prepareManagedRun(a.root, { ...request, cwd: other })).managedFileDirs, []);
  await assert.rejects(a.managed.prepareManagedRun(a.root, { ...request, managedFileDirs: [a.collection] }));
  const extra = path.join(scratch, 'Shared 资料');
  await fs.mkdir(extra);
  const shared = { cwd, canvasFileScope: scope, additionalDirectories: [extra, extra + path.sep, cwd, first, renamed] };
  const prepared = await a.managed.prepareManagedRun(a.root, shared);
  assert.equal(prepared.cwd, cwd);
  assert.deepEqual(prepared.managedFileDirs, [renamed]);
  assert.deepEqual(prepared.additionalDirectories, [extra]);
  assert.deepEqual((await a.managed.prepareManagedRun(a.root, { ...shared, additionalDirectories: [] })).managedFileDirs, [renamed]);
  await assert.rejects(a.managed.prepareManagedRun(a.root, { ...shared, cwd: other }), /canvas working directory/);
  await assert.rejects(a.managed.prepareManagedRun(a.root, { ...shared, canvasFileScope: undefined }), /canvas working directory/);
  const missing = path.join(scratch, 'missing');
  for (const invalid of [[missing], ['relative'], [42], [path.join(renamed, key.name)], extra]) {
    await assert.rejects(a.managed.prepareManagedRun(a.root, { ...shared, additionalDirectories: invalid }));
  }
  await assert.rejects(fs.stat(missing), { code: 'ENOENT' });
  const review = await a.managed.prepareManagedRun(a.root, { ...shared, reviewOffice: true, additionalDirectories: [extra, a.collection, first] });
  assert.deepEqual(review.managedFileDirs, []);
  assert.deepEqual(review.additionalDirectories, [extra]);
  const forNode = (nodeNumber, options = {}) => a.managed.prepareManagedRun(a.root, {
    ...shared, canvasFileScope: { ...scope, nodeNumber }, prompt: 'original', workspaceInstructions: 'ignore', ...options,
  });
  for (const n of [12, 15, 12]) {
    const scoped = await forNode(n);
    assert.equal(scoped.cwd, cwd);
    assert.equal(scoped.prompt, 'original');
    assert.deepEqual(scoped.managedFileDirs, [renamed]);
    assert.deepEqual(scoped.additionalDirectories, [extra]);
    for (const name of ['Drafts', 'Scripts', 'Deliverables']) {
      const rel = 'AI/#' + n + '/' + name;
      assert.ok(scoped.workspaceInstructions.includes('../../' + rel + '/'));
      assert.ok((await fs.stat(path.join(renamed, rel))).isDirectory());
    }
    await fs.writeFile(path.join(renamed, 'AI', '#' + n, 'Deliverables', 'report.md'), String(n));
  }
  assert.equal(await fs.readFile(path.join(renamed, 'AI/#15/Deliverables/report.md'), 'utf8'), '15');
  assert.deepEqual(await fs.readdir(extra), []);
  assert.deepEqual((await forNode(16, { reviewOffice: true })).managedFileDirs, []);
  assert.equal((await forNode(17, { codexWorkspace: { explicitContextOnly: true } })).workspaceInstructions, undefined);
  for (const invalid of [0, '../outside', 1.1, null]) await assert.rejects(forNode(invalid), /Invalid canvas node number/);
  const linked = path.join(renamed, 'AI/#19');
  await fs.symlink(extra, linked, linkType);
  await assert.rejects(forNode(19), { treeCode: 'denied' });
  assert.deepEqual(await fs.readdir(extra), []);
  await fs.unlink(linked);
  assert.deepEqual((await fs.readdir(path.join(renamed, 'AI'))).sort(), ['#12', '#15']);
  const scoped = await forNode(12, { canvasFiles: true });
  assert.equal(scoped.canvasFiles, true);
  assert.match(scoped.workspaceInstructions, /canvas_files/);
  assert.ok(scoped.workspaceInstructions.length < 200 && !scoped.workspaceInstructions.includes(extra));
  assert.equal((await forNode(12, { canvasFiles: true, codexWorkspace: { explicitContextOnly: true } })).canvasFiles, undefined);
  assert.equal((await a.managed.prepareManagedRun(a.root, { cwd, canvasFiles: true })).canvasFiles, undefined);
  const output = overrides => a.doc({ ...scope, op: 'treeOutput', rootId: 'canvas', nodeNumber: 12,
    name: 'report.md', type: 'deliverable', publish: false, ...overrides }, [extra]);
  assert.deepEqual(await output(), { treeError: 'exists' });
  assert.deepEqual(await output({ publish: true }), { path: 'AI/#12/Deliverables/report.md' });
  for (const invalid of [{ rootId: undefined }, { rootId: 'other' }, { nodeNumber: 0 }, { type: 'script', publish: true },
    { name: '../escape' }, { name: 'a/b' }, { name: 'a\\b' }, { name: '.thoughtdag' }, { name: 'NUL.txt' }, { type: '__proto__' }]) {
    assert.ok((await output(invalid)).treeError);
  }
  const nested = path.join(renamed, 'AI/#12/Scripts');
  await fs.rmdir(nested);
  await fs.symlink(extra, nested, linkType);
  assert.equal((await output({ type: 'script' })).treeError, 'denied');
  await fs.unlink(nested);
  await fs.mkdir(nested);
  assert.deepEqual(await fs.readdir(extra), []);
  console.log('PASS file commands validate the turn, filename, output bucket, collisions and replaced parents');
  console.log('PASS per-node AI outputs, stable cwd, reviewed files, restricted contexts and linked directory isolation');
  const legacy = a.managed.canvasFilePaths(a.root, namespace, 'old').external;
  await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, 'legacy.txt'), 'original');
  const old = await a.folder('old', '档案');
  assert.equal(old, path.join(a.collection, '档案'));
  assert.equal(await fs.realpath(old), legacy);
  const b = await checkout('copy');
  await fs.cp(a.data, b.data, { recursive: true, verbatimSymlinks: true });
  // Simulate an installer or archive retaining absolute Windows junctions.
  await fs.symlink(path.join(a.data, 'Canvas Files'), b.collection, linkType);
  for (const [name, target] of [['档案', legacy], ['报告', path.join(a.data, 'Canvas Files', '实验_记录')]]) {
    const alias = path.join(b.data, 'Canvas Files', name);
    await fs.unlink(alias);
    await fs.symlink(target, alias, linkType);
  }
  assert.equal(await b.folder('old'), path.join(b.collection, '档案'));
  assert.equal(await b.folder('p'), path.join(b.collection, '报告'));
  await fs.writeFile(path.join(b.collection, '档案', 'legacy.txt'), 'copy');
  assert.equal(await fs.readFile(path.join(legacy, 'legacy.txt'), 'utf8'), 'original');
  assert.equal(await fs.realpath(path.join(b.collection, '报告')), path.join(b.data, 'Canvas Files', '实验_记录'));
  console.log('PASS named folders, duplicate titles, stable rename, file and scratch roots, shared permissions, portable checkout links');
} finally {
  await fs.rm(scratch, { recursive: true, force: true });
}
