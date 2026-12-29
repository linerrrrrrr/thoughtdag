import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Use the product backup, vault, thumbnail and disk-storage code. Substitute
// only the browser database, live stores and unrelated runtime integrations.
const fixtures = {
  'idb-keyval': `
    export const records = new Map(), reads = [], fault = {};
    export async function get(key) { reads.push(key); return structuredClone(records.get(key)); }
    export async function set(key, value) {
      if (fault.write && --fault.write === 0) throw Error('write failed');
      records.set(key, structuredClone(value));
    }
    export async function update(key, change) {
      records.set(key, structuredClone(change(structuredClone(records.get(key)))));
      if (fault.afterCommit) throw Error('lost acknowledgement');
    }
    export async function del(key) { records.delete(key); }
    export async function keys() { return [...records.keys()]; }`,
  store: `
    export const live = {};
    export const useStore = { getState: () => live };
    export const stripTransient = nodes => nodes.map(node => ({ ...node, selected: false }));`,
  projects: `
    export const catalog = { projects: [{ id: 'open' }, { id: 'closed' }], activeId: 'open' };
    export const useProjects = { getState: () => catalog };
    export const switchProject = () => { throw Error('Unexpected canvas switch'); };
    export const adoptImportedProject = switchProject, refreshProjectIndex = switchProject;
    export const projectStorageKey = id => 'thoughtdag:project:' + id;`,
  persistence: "export { get as readCanvasSnapshot } from 'idb-keyval';",
  i18n: '', 'ui-store': '', 'import-chat': '', 'canvas-files': '', 'sensitive-scan': '',
  'docx-export': '', 'office-index': '', 'office-blank': '',
  'use-models': '', host: '', 'canvas-html': '', adapters: '', 'codex-visual-host': '',
};
const { outputFiles } = await build({
  stdin: { contents: `
    export * from './lib/overview-canvases';
    export { visualSceneKey } from './lib/visual-frame';
    export { live } from './store';
    export { catalog } from './store/projects';
    export { records, reads, fault } from 'idb-keyval';`,
  resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent', loader: { '.css': 'text' },
  define: { 'import.meta.glob': 'packageGlob', 'import.meta.env': '{}' },
  plugins: [{ name: 'browser-fixtures', setup(builder) {
    builder.onResolve({ filter: /./ }, args => {
      const path = args.path.split('/').pop();
      if (Object.hasOwn(fixtures, path)) return { path, namespace: 'fixture' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: fixtures[args.path] }));
  } }],
});
const center = { x: 273, y: -8, zoom: .8 };
const node = (id, attachments = []) => ({ id, type: 'thought', position: { x: id === 'a' ? 0 : 640, y: 50 },
  data: { question: 'Text of ' + id, response: '', responses: [], attachments, highlights: [] } });
const graph = (attachments = []) => ({ nodes: [node('a', attachments), node('b')],
  edges: [{ id: 'a-b', source: 'a', target: 'b' }] });
const preset = { format: 'thoughtdag-overview', version: 1, id: 'overview.default', name: 'Published', graph: graph(), center };
const file = json => new File([JSON.stringify(json)], 'archive.thoughtdag.json');
const source = { name: 'Layout', scene: { graph: graph() } };
async function library(bundled) {
  const prefix = 'const pkg = ' + JSON.stringify(bundled) + '; const packageGlob = () => pkg ? { asset: async () => pkg } : {}';
  const code = prefix + ';\n' + outputFiles[0].text + '\n//# sourceURL=overview-canvases.mjs';
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + crypto.randomUUID());
}

test('empty libraries have no examples, and a removed legacy entry stays removed without losing its original', async () => {
  const lib = await library();
  assert.deepEqual(await lib.loadOverviewItems('Previous'), []);
  assert.equal(await lib.readDefaultOverviewScene(), undefined);
  assert.equal(lib.records.size, 0);
  const old = { graph: graph(), center };
  lib.records.set(lib.visualSceneKey, old);
  assert.deepEqual(await lib.readDefaultOverviewScene(), old);
  const items = await lib.loadOverviewItems('Previous');
  assert.deepEqual(items.map(item => item.name), ['Previous']);
  assert.deepEqual(await lib.readOverviewScene(items[0]), old);
  await lib.saveOverviewOrder(items, []);
  assert.deepEqual(await lib.loadOverviewItems('Previous'), []);
  assert.equal(await lib.readDefaultOverviewScene(), undefined);
  assert.deepEqual(lib.records.get(lib.visualSceneKey), old);
});

test('a bundled overview is available by default and preserves existing custom order and removals', async () => {
  const lib = await library(preset);
  assert.deepEqual((await lib.readDefaultOverviewScene()).center, center);
  const initial = await lib.loadOverviewItems('Legacy');
  assert.deepEqual(initial.map(i => i.name), ['Published']);
  (await lib.readOverviewScene(initial[0])).graph.nodes[0].position.x = 100;
  assert.equal((await lib.readDefaultOverviewScene()).graph.nodes[0].position.x, 0);
  await lib.saveOverviewOrder(initial, []);
  assert.deepEqual(await lib.loadOverviewItems('Legacy'), []);
  assert.equal(await lib.readDefaultOverviewScene(), undefined);
  const prior = await library(preset);
  prior.records.set(prior.visualSceneKey, { graph: graph(), center });
  const items = await prior.loadOverviewItems('Legacy');
  assert.deepEqual(items.map(i => i.name), ['Legacy', 'Published']);
  await prior.saveOverviewOrder(items, [...items].reverse());
  assert.deepEqual((await prior.loadOverviewItems('Legacy')).map(i => i.name), ['Published', 'Legacy']);
  const withoutAsset = await library();
  for (const [key, value] of prior.records) withoutAsset.records.set(key, structuredClone(value));
  assert.deepEqual((await withoutAsset.readDefaultOverviewScene()).graph, graph());
  assert.deepEqual((await withoutAsset.loadOverviewItems('Legacy')).map(i => i.name), ['Legacy']);
});

test('copies use a lightweight catalog, independent keys and unique names, with persistent order and undo', async () => {
  const lib = await library();
  const items = await lib.appendOverviewCopies([], [source, source], '（副本）');
  assert.deepEqual(items.map(i => i.name), ['Layout（副本）', 'Layout（副本） (2)']);
  assert.notEqual(items[0].id, items[1].id);
  assert.equal(items[0].preview.edgeCount, 1);
  assert.equal(items[0].preview.wires.length, 1);
  assert.ok(!JSON.stringify(lib.records.get(lib.overviewIndexKey)).includes('Text of a'));
  lib.reads.length = 0;
  assert.deepEqual(await lib.loadOverviewItems('Legacy'), items);
  assert.deepEqual(lib.reads, [lib.overviewIndexKey]);
  const other = await lib.readOverviewFile(file(preset));
  const added = await lib.appendOverviewCopies(items, [other], ' (Copy)');
  assert.equal(added[2].name, 'Published (Copy)');
  const ordered = [added[2], added[0], added[1]];
  await lib.saveOverviewOrder(added, ordered);
  assert.deepEqual((await lib.readDefaultOverviewScene()).center, center);
  await lib.saveOverviewOrder(ordered, items);
  assert.ok(!lib.records.has(lib.overviewSceneKey(added[2].id)));
  assert.deepEqual(await lib.readDefaultOverviewScene(), source.scene);
  await assert.rejects(lib.saveOverviewOrder(items, [items[0], items[0]]), lib.OverviewConflictError);
});

test('competing writes, failed staging, and lost commit acknowledgements never delete a referenced copy', async () => {
  const lib = await library();
  lib.fault.write = 2;
  await assert.rejects(lib.appendOverviewCopies([], [source, source], ' (Copy)'), /write failed/);
  assert.equal(lib.records.size, 0);
  const results = await Promise.allSettled([1, 2].map(() => lib.appendOverviewCopies([], [source], ' (Copy)')));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(results.find(r => r.status === 'rejected').reason instanceof lib.OverviewConflictError);
  const items = await lib.loadOverviewItems('Legacy');
  assert.equal(lib.records.size, 2);
  const more = await lib.appendOverviewCopies(items, [source], ' (Copy)');
  await assert.rejects(lib.saveOverviewOrder(items, []), lib.OverviewConflictError);
  assert.deepEqual(await lib.loadOverviewItems('Legacy'), more);
  lib.fault.afterCommit = true;
  await assert.rejects(lib.appendOverviewCopies(more, [source], ' (Copy)'), /lost acknowledgement/);
  const latest = await lib.loadOverviewItems('Legacy');
  assert.equal(latest.length, 3);
  for (const item of latest) assert.deepEqual(await lib.readOverviewScene(item), source.scene);
});

test('live and closed projects are captured without switching, including the original and saved file revision', async () => {
  const lib = await library();
  const document = { id: 'doc', name: 'file.docx', type: 'application/octet-stream', size: 42,
    content: '', contentInVault: true, editedDocxRevision: 'saved' };
  lib.records.set('att-content:doc', 'original');
  lib.records.set('att-docx-revision:saved', 'revision');
  Object.assign(lib.live, graph([document]));
  lib.records.set('thoughtdag:project:closed', JSON.stringify({ state: graph() }));
  const before = structuredClone([lib.catalog, lib.live, lib.records]);
  const live = await lib.readOverviewProject({ id: 'open' });
  const copied = live.graph.nodes[0].data.attachments[0];
  assert.equal(copied.content, 'original');
  assert.equal(copied.editedDocxContent, 'revision');
  assert.ok(!copied.contentInVault);
  assert.equal((await lib.readOverviewProject({ id: 'closed' })).graph.nodes.length, 2);
  assert.deepEqual([lib.catalog, lib.live, lib.records], before);
  lib.records.delete('att-docx-revision:saved');
  await assert.rejects(lib.readOverviewProject({ id: 'open' }), { code: 'incomplete' });
  lib.catalog.switching = true;
  await assert.rejects(lib.readOverviewProject({ id: 'open' }), lib.OverviewConflictError);
});

test('files require an actual graph and embedded attachments, without consulting local vault records', async () => {
  const lib = await library();
  const fileData = { id: 'a', name: 'paper.pdf', type: 'application/pdf', size: 3, content: 'YWJj' };
  const parsed = await lib.readOverviewFile(file({ version: 1, ...graph([fileData]), projectId: 'private', events: [{}] }));
  assert.equal(parsed.name, 'archive');
  assert.equal(parsed.scene.graph.projectId, undefined);
  assert.equal(parsed.scene.graph.events, undefined);
  const old = await lib.readOverviewFile(file({ nodes: [{ id: 'q', position: { x: 1, y: 2 },
    data: { question: 'Question', response: 'Answer' } }], edges: [] }));
  assert.deepEqual(old.scene.graph.nodes[0].data.responses, ['Answer']);
  const broken = graph();
  broken.edges[0].target = 'unknown';
  for (const value of [null, {}, broken, { nodes: [], edges: [] }, { ...graph(), version: 123 },
    { ...graph(), format: 'thoughtdag-manifest' }, { ...graph(), record: 'thoughtdag-canvas-record' },
    { ...preset, center: { x: 0, y: 0, zoom: 0 } }, { ...preset, version: 2 },
    { nodes: [node('a'), node('a')], edges: [] }, graph([{ ...fileData, treePath: '../local' }])]) {
    await assert.rejects(lib.readOverviewFile(file(value)), lib.OverviewSourceError);
  }
  for (const reference of [{ contentInVault: true }, { contentVaultId: 'secret' }, { pdfFileRevision: 'secret' },
    { editedDocxRevision: 'secret' }, { videoChunks: ['secret'] }, { content: '' }]) {
    await assert.rejects(lib.readOverviewFile(file(graph([{ ...fileData, ...reference }]))), { code: 'incomplete' });
  }
  const hidden = { ...fileData, contentInVault: true };
  const withGuidance = graph();
  withGuidance.nodes[0].data.promptGuidance = [{ attachments: [hidden] }];
  await assert.rejects(lib.readOverviewFile(file(withGuidance)), { code: 'incomplete' });
  const withQueue = { ...graph(), promptQueues: { queues: [], resources: { example: hidden } } };
  await assert.rejects(lib.readOverviewFile(file(withQueue)), { code: 'incomplete' });
  assert.deepEqual(lib.reads, []);
  assert.equal(lib.records.size, 0);
});
