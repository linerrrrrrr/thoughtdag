import test from 'node:test';
import assert from 'node:assert/strict';
import type { ThoughtEdge, ThoughtNode } from '../src/types.ts';
import { foldedMindMapIds, layoutMindMap, mindMapBranchIds, mindMapRootId } from '../src/lib/mind-map-layout.ts';

function topic(id: string, width = 200, height = 52, folded = false): ThoughtNode {
  return {
    id, position: { x: 100, y: 30 }, width, height, type: 'thought',
    data: { stepKind: 'markdown', mindMap: { color: '#003399', folded } },
  } as ThoughtNode;
}
function edge(source: string, target: string, topicLink = true): ThoughtEdge {
  return { id: source + '-' + target, source, target, data: { isAssociation: true, mindMap: topicLink } };
}
const centerY = (node: ThoughtNode) => node.position.y + node.height! / 2;
const links = [edge('a','b'), edge('a','c'), edge('b','d'), edge('b','e')];

test('layout from a descendant anchors the root and spaces variable subtrees around their centers', () => {
  const nodes = [topic('a', 240, 66), topic('b', 180, 120), topic('c', 210), topic('d', 100, 56), topic('e', 255, 100)];
  const before = structuredClone(nodes);
  const result = layoutMindMap(nodes, links, 'd');
  const [a, b, c, d, e] = result;
  assert.equal(a, nodes[0]);
  assert.equal(b.position.x, a.position.x + 240 + 200);
  assert.equal(d.position.x, b.position.x + 180 + 110);
  assert.equal(e.position.y - d.position.y - 56, 45);
  assert.equal(c.position.y - e.position.y - 100, 45);
  assert.equal(centerY(a), (d.position.y + c.position.y + 52) / 2);
  assert.equal(centerY(b), (d.position.y + e.position.y + 100) / 2);
  assert.deepEqual(nodes, before);
  assert.deepEqual(layoutMindMap(result, links, 'e'), result);
});

test('a spacing preset belongs to one root and applies to future descendants', () => {
  const nodes = ['a','b','c','d','e','other'].map(id => topic(id));
  nodes[0].data.mindMap!.spacing = 'compact';
  const [a,b,,d,e,other] = layoutMindMap(nodes, links, 'e');
  assert.equal(b.position.x - a.position.x - a.width!, 128);
  assert.equal(d.position.x - b.position.x - b.width!, 80);
  assert.equal(e.position.y - d.position.y - d.height!, 36);
  assert.equal(other, nodes[5]);
});

test('explicit left and balanced layouts persist and never split a branch', () => {
  const nodes = ['a','b','c','d','e'].map(id => topic(id));
  const left = layoutMindMap(nodes, links, 'b', 'left');
  assert.equal(left[1].position.x, -300);
  assert.equal(left[3].position.x, -610);
  assert.equal(left[0].data.mindMap?.layout, 'left');
  assert.deepEqual(layoutMindMap(left, links, 'e'), left);
  const both = layoutMindMap(left, links, 'e', 'both');
  assert.deepEqual(both.slice(1).map(n => n.data.mindMap?.side), ['right','left','right','right']);
  assert.equal(centerY(both[1]), centerY(both[2]));
  assert.equal(centerY(both[1]), centerY(both[0]));
});

test('hidden branches follow layout changes without moving unrelated objects', () => {
  const other = topic('doc');
  delete other.data.mindMap;
  const nodes = [topic('a'), topic('b', 210, 60, true), topic('c'), topic('d'), topic('e'), other, topic('another')];
  const edges = [...links, edge('b','doc'), edge('b','another',false), edge('other','a',false)];
  assert.deepEqual(foldedMindMapIds(nodes, edges), new Set(['d','e']));
  const result = layoutMindMap(nodes, edges, 'a');
  assert.equal(result[2].position.y - result[4].position.y - 52, 45);
  const left = layoutMindMap(result, edges, 'a', 'left');
  assert(left[3].position.x < left[1].position.x && left[1].position.x < left[0].position.x);
  assert.equal(left[3].data.mindMap?.side, 'left');
  for (const i of [5,6]) assert.equal(result[i], nodes[i]);
  nodes[0].data.mindMap!.folded = true;
  assert.deepEqual(foldedMindMapIds(nodes, edges), new Set(['b','c','d','e']));
  assert.equal(mindMapRootId(edges, 'd'), 'a');
  assert.deepEqual(mindMapBranchIds(links, 'b'), new Set(['b','d','e']));
});

test('missing and invalid dimensions use measured values or a finite fallback', () => {
  const a = topic('a', Number.NaN, 0);
  a.measured = { width: 260 };
  const b = topic('b', -10, Infinity);
  assert.deepEqual(layoutMindMap([a,b], links, 'a')[1].position, { x: 560, y: 30 });
  assert.deepEqual(layoutMindMap([a,b], links, 'a', 'left')[1].position, { x: -300, y: 30 });
});

test('cycles, dangling edges, duplicate links and unrelated associations cannot trap traversal', () => {
  const nodes = [topic('a', 210, 60, true), topic('b'), topic('c')];
  const edges = [edge('x','a'), edge('a','a'), edge('a','b'), edge('a','b'), edge('b','a'), edge('b','c',false)];
  assert.deepEqual(mindMapBranchIds(edges, 'a'), new Set(['a','b']));
  assert.equal(mindMapRootId(edges.slice(1), 'b'), 'b');
  assert.deepEqual(foldedMindMapIds(nodes, edges), new Set());
  assert.equal(layoutMindMap(nodes, edges, 'a'), nodes);
  assert.equal(layoutMindMap(nodes, edges, 'missing'), nodes);
});

test('a deep chain does not use the call stack', () => {
  const count = 12000;
  const nodes = Array.from({ length: count }, (_, i) => topic(String(i)));
  const edges = nodes.slice(1).map((node, i) => edge(String(i), node.id));
  const result = layoutMindMap(nodes, edges, String(count - 1));
  assert.equal(result.at(-1)!.position.x, 500 + (count - 2) * 310);
});
