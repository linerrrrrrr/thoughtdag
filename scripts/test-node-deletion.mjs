// Exercise the graph rule without browser state or an execution host.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/lib/graph.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
});
const { branchDeletionScope } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const node = (id, stepKind) => ({ id, data: { stepKind } });
const edge = (source, target, data) => ({ source, target, data });
const scope = (root, nodes, edges) => {
  const { ids, retained } = branchDeletionScope(root, nodes, edges);
  return { ids: [...ids].sort(), retained };
};

test('a compaction note never owns the following conversation with another input', () => {
  const nodes = [node('note', 'markdown'), node('a'), node('b'), node('c')];
  const edges = [edge('note', 'b'), edge('a', 'b'), edge('b', 'c')];
  assert.deepEqual(scope('note', nodes, edges), { ids: ['note'], retained: 2 });
  assert.deepEqual(scope('b', nodes, edges), { ids: ['b', 'c'], retained: 0 });
});

test('internal merges are included once, external inputs protect all shared paths', () => {
  const nodes = [...'abcdefg'].map(id => node(id));
  const edges = [edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd'),
    edge('d', 'e'), edge('e', 'f'), edge('a', 'f'), edge('g', 'e')];
  const expected = { ids: ['a', 'b', 'c', 'd'], retained: 2 };
  assert.deepEqual(scope('a', nodes, edges), expected);
  assert.deepEqual(scope('a', nodes, edges.reverse()), expected);
});

test('references can protect a shared target but never expand a branch, associations have no effect', () => {
  const nodes = [...'abcde'].map(id => node(id));
  const ref = { isCrossLink: true }, link = { isAssociation: true };
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'd', ref), edge('b', 'e', link), edge('e', 'b', link)];
  assert.deepEqual(scope('a', nodes, edges), { ids: ['a', 'b', 'c'], retained: 0 });
  assert.deepEqual(scope('a', nodes, [...edges, edge('d', 'b', ref)]), { ids: ['a'], retained: 2 });
  assert.deepEqual(scope('a', nodes, [...edges, edge('a', 'c', ref)]), { ids: ['a', 'b', 'c'], retained: 0 });
});

test('frames and missing endpoints cannot bridge unrelated objects', () => {
  const nodes = [node('a'), node('b'), node('frame', 'frame')];
  const edges = [edge('a', 'frame'), edge('frame', 'b'), edge('a', 'missing'), edge('missing', 'b')];
  assert.deepEqual(scope('a', nodes, edges), { ids: ['a'], retained: 0 });
  for (const root of ['frame', 'missing']) assert.deepEqual(scope(root, nodes, edges), { ids: [], retained: 0 });
});

test('long chains, repeated edges and cycles terminate without recursive traversal', () => {
  const nodes = Array.from({ length: 12000 }, (_, i) => node(String(i)));
  const edges = nodes.slice(1).map(({ id }, i) => edge(String(i), id));
  edges.push(edges[0], edge('11999', '1'));
  assert.equal(branchDeletionScope('0', nodes, edges).ids.size, nodes.length);
});
