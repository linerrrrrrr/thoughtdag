import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { initializeProjectDatabase, localStorageContext, withLibrary } from '../../runtime/browser-storage.cjs';
import { fileRecords } from '../../runtime/merge-legacy-storage.cjs';
import { decodeStoredValue, encodeStoredValue } from '../../src/lib/disk-storage.ts';
import { visualSceneKey } from '../../src/lib/visual-frame.ts';
import { createSceneStore } from './scene-store.mjs';
import { researchMaterials } from './research-materials.mjs';

async function fixture(t, database = true) {
  const parent = resolve(tmpdir());
  const dataRoot = await mkdtemp(join(parent, 'thoughtdag-scene-'));
  assert.equal(dirname(resolve(dataRoot)), parent);
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const io = localStorageContext(dataRoot);
  if (database) await initializeProjectDatabase(dataRoot);
  else await withLibrary(dataRoot, io, false, library => library.connect());
  const builtInPath = join(dataRoot, 'overview.default.json');
  const store = createSceneStore({ dataRoot, database, builtInPath });
  const app = action => withLibrary(dataRoot, io, database, async (library, db) =>
    action(db?.records ?? fileRecords(io, (await library.active()).namespace)));
  return { store, app, builtInPath };
}

test('the demo shares the app scene and rejects stale saves', async t => {
  const { app, store } = await fixture(t);
  const empty = await store.read();
  assert.equal(empty.scene, null);
  const scene = {
    graph: { nodes: [{ id: 'chat', position: { x: 10, y: 20 }, data: { question: 'sample' } }], edges: [] },
    center: { x: 0, y: 0, zoom: 1 },
  };
  const { revision } = await store.save(scene, empty.revision);
  assert.deepEqual(await store.read(), { scene, revision });
  const raw = await app(records => records.get('kv', visualSceneKey));
  assert.deepEqual(decodeStoredValue(raw), scene);

  const edited = { ...scene, center: { x: 5, y: 10, zoom: 0.75 } };
  await app(records => records.set('kv', visualSceneKey, encodeStoredValue(edited)));
  const observed = await store.version();
  assert.notEqual(observed, revision);
  const latest = await store.read();
  assert.deepEqual(latest.scene, edited);
  assert.equal(observed, latest.revision);
  assert.notEqual(latest.revision, revision);
  await assert.rejects(() => store.save(scene, revision), { status: 409 });
  assert.deepEqual(await store.read(), latest);
});

test('published research stays readable offline after saving the demo scene', async t => {
  const { store } = await fixture(t);
  const nodes = Object.entries(researchMaterials()).map(([id, data], i) => ({
    id, data, position: { x: i * 1000, y: 0 },
  }));
  await store.save({ graph: { nodes, edges: [] } }, (await store.read()).revision);
  const { scene } = await store.read();
  const materials = Object.fromEntries(scene.graph.nodes.map(n => [n.id, n.data]));
  const report = materials.html.attachments[0];
  assert.equal(report.type, 'text/html');
  assert.equal(report.size, Buffer.byteLength(report.content));
  assert.match(materials.web.linkUrl, /^https:\/\/[^/]+\/.*context-repair-pilot-v2\/zh\/$/);
  for (const [html, text, chart] of [
    [report.content, report.extractedText, materials.composition.attachments[0]],
    [materials.web.linkSnapshotHtml, materials.web.question, materials.strategies.attachments[0]],
  ]) {
    assert.ok(html.includes('<style>') && html.includes('data:image/png;base64,' + chart.content));
    assert.doesNotMatch(html, /<img [^>]*src="(?!data:)|<link rel="stylesheet"/);
    assert.ok(text.length > 1000 && !text.includes('base64,'));
  }
  assert.ok(JSON.parse(materials.results.attachments[0].content).runners.codex.turns > 0);
  assert.match(materials.benchmark.question, /^# ThoughtDAG Context Intervention Benchmark/);
});

const indexKey = 'thoughtdag:overview-canvases:v1';
const copyKey = id => 'thoughtdag:overview-canvas:v1:' + id;
const graph = { nodes: [{ id: 'node', position: { x: 12, y: 24 }, data: { question: 'test' } }], edges: [] };
const centered = { graph, center: { x: 100, y: 30, zoom: 0.75 } };

for (const database of [true, false]) {
  test('first overview follows reorder and never writes through to an unrelated source: ' +
    (database ? 'SQLite' : 'files'), async t => {
    const { store, app } = await fixture(t, database);
    const put = (key, value) => app(records => records.set('kv', key, encodeStoredValue(value)));
    const order = (...ids) => put(indexKey, { items: ids.map(id => ({ id })) });
    const a = randomUUID(), b = randomUUID();
    await put(visualSceneKey, centered);
    const legacy = await store.read();
    await put(copyKey(a), { graph });
    await put(copyKey(b), centered);
    await order(a, b, 'legacy');
    assert.notEqual(await store.version(), legacy.revision);
    const first = await store.read();
    assert.deepEqual(first.scene, { graph });
    await assert.rejects(() => store.save(centered, first.revision), { status: 409 });
    await put(copyKey(b), { ...centered, center: { x: 0, y: 0, zoom: 1 } });
    assert.equal(await store.version(), first.revision);
    await order(b, a);
    assert.notEqual(await store.version(), first.revision);
    assert.equal((await store.read()).scene.center.zoom, 1);
    await put(copyKey(b), centered);
    assert.notEqual(await store.version(), legacy.revision);
    assert.deepEqual((await store.read()).scene, centered);
    await order('legacy', a);
    assert.deepEqual(await store.read(), legacy);
    await order();
    const empty = await store.read();
    assert.equal(empty.scene, null);
    await assert.rejects(() => store.save(centered, empty.revision), { status: 409 });
    assert.deepEqual(decodeStoredValue(await app(records => records.get('kv', visualSceneKey))), centered);
    await order(randomUUID());
    await assert.rejects(() => store.read(), /找不到概览画布/);
    await put(copyKey(a), { graph, center: { x: 0, y: 0, zoom: 0 } });
    await order(a);
    await assert.rejects(() => store.read(), /数据无效/);
  });
}

test('optional packaged overview respects its position, legacy precedence and removal', async t => {
  const { store, app, builtInPath } = await fixture(t);
  const put = (key, value) => app(records => records.set('kv', key, encodeStoredValue(value)));
  const preset = { id: 'overview.default' };
  const pkg = { ...centered, ...preset, format: 'thoughtdag-overview', version: 1, name: 'test' };
  const empty = await store.read();
  await writeFile(builtInPath, JSON.stringify(pkg));
  assert.notEqual(await store.version(), empty.revision);
  const builtIn = await store.read();
  assert.deepEqual(builtIn.scene, centered);
  assert.deepEqual(await createSceneStore({ builtInPath }).read(), builtIn);
  await assert.rejects(() => store.save(centered, builtIn.revision), { status: 409 });
  await put(visualSceneKey, { graph });
  assert.deepEqual((await store.read()).scene, { graph });
  await put(indexKey, { items: [] });
  assert.deepEqual(await store.read(), builtIn);
  await put(indexKey, { items: [], builtInSeen: true });
  assert.equal((await store.read()).scene, null);
  await put(indexKey, { items: [preset, { id: 'legacy' }], builtInSeen: true });
  assert.deepEqual(await store.read(), builtIn);
  await rm(builtInPath);
  assert.notEqual(await store.version(), builtIn.revision);
  assert.deepEqual((await store.read()).scene, { graph });
});
