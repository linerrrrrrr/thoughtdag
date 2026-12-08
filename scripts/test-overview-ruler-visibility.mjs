import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { overviewRulerVisibility } from './src/lib/overview-ruler-visibility.ts';
  export { overviewRulerMarks } from './src/lib/overview-ruler.ts';
` }, bundle: true,
  platform: 'node', format: 'esm', define: { 'import.meta.env': '{}' }, loader: { '.css': 'text' }, write: false });
const { overviewRulerVisibility, overviewRulerMarks } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const base = { question: '', response: '', attachments: [], highlights: [] };
const node = (id, data = {}, options = {}) => ({ id, data: { ...base, ...data }, ...options });
const edge = (id, source, target, handle = 'continue', options = {}) => ({ id, source, target, sourceHandle: handle, ...options });
const chapterHandle = 'ruler/chapter/file/attachment/chapter-one';
const secondChapter = 'ruler/chapter/file/attachment/chapter-two';
const highlightHandle = 'ruler/mark/file/highlight';
const ids = set => [...set].sort();

const nodes = [node('source'), node('child'), node('grandchild'), node('other')];
const edges = [edge('chapter', 'source', 'child', chapterHandle), edge('continue', 'child', 'grandchild')];
assert.deepEqual(ids(overviewRulerVisibility(nodes, edges).hiddenNodeIds), [],
  'Missing or stale chapter data alone never folds an existing branch');
const folded = [{ ...nodes[0], data: { ...nodes[0].data, overviewRulerHidden: true } }, ...nodes.slice(1)];
const snapshot = JSON.stringify({ nodes: folded, edges });
let result = overviewRulerVisibility(folded, edges);
assert.deepEqual(ids(result.hiddenNodeIds), ['child', 'grandchild']);
assert.deepEqual(ids(result.hiddenEdgeIds), ['chapter', 'continue']);
assert.equal(JSON.stringify({ nodes: folded, edges }), snapshot, 'Folding is a projection and never mutates the saved graph');
assert.deepEqual(ids(overviewRulerVisibility(nodes, edges).hiddenNodeIds), [], 'Reopening restores the original branch without reconstructing any data');

const sharedEdges = [...edges, edge('independent', 'other', 'child')];
result = overviewRulerVisibility(folded, sharedEdges);
assert.deepEqual(ids(result.hiddenNodeIds), []);
assert.deepEqual(ids(result.hiddenEdgeIds), ['chapter'], 'A closed attachment edge stays hidden while its shared target and continuation remain');
result = overviewRulerVisibility(folded, [...edges, edge('independent', 'other', 'grandchild')]);
assert.deepEqual(ids(result.hiddenNodeIds), ['child']);
assert.deepEqual(ids(result.hiddenEdgeIds), ['chapter', 'continue']);
result = overviewRulerVisibility(folded.map(item => item.id === 'other' ? { ...item, hidden: true } : item), sharedEdges);
assert.deepEqual(ids(result.hiddenNodeIds), ['child', 'grandchild'], 'A previously hidden source does not keep a folded branch alive');
result = overviewRulerVisibility(folded, [...edges, edge('independent-hidden', 'other', 'child', 'continue', { hidden: true })]);
assert.deepEqual(ids(result.hiddenNodeIds), ['child', 'grandchild'], 'A hidden edge does not provide a visible alternative path');

const mixedNodes = [node('source', { overviewChaptersHidden: true }), node('chapter-child'), node('highlight-child'), node('regular-child')];
const mixedEdges = [edge('chapter-edge', 'source', 'chapter-child', chapterHandle),
  edge('highlight-edge', 'source', 'highlight-child', highlightHandle), edge('regular-edge', 'source', 'regular-child')];
assert.deepEqual(ids(overviewRulerVisibility(mixedNodes, mixedEdges).hiddenNodeIds), ['chapter-child']);
assert.deepEqual(ids(overviewRulerVisibility([node('source', { overviewHighlightsHidden: true }), ...mixedNodes.slice(1)], mixedEdges).hiddenNodeIds), ['highlight-child']);
assert.deepEqual(ids(overviewRulerVisibility([node('source', { overviewRulerHidden: true }), ...mixedNodes.slice(1)], mixedEdges).hiddenNodeIds), ['chapter-child', 'highlight-child'],
  'Closing the complete ruler leaves ordinary node connections alone');

const individual = node('source', { attachments: [{ id: 'file', documentOutline: { chapters: [{ id: 'chapter-one', hidden: true }] } }] });
const individualEdges = [mixedEdges[0], edge('chapter-two-edge', 'source', 'highlight-child', secondChapter), mixedEdges[2]];
assert.deepEqual(ids(overviewRulerVisibility([individual, ...mixedNodes.slice(1)], individualEdges).hiddenNodeIds), ['chapter-child'],
  'The per-chapter switch folds only its own attached branch');
assert.deepEqual(ids(overviewRulerVisibility([individual, ...mixedNodes.slice(1)],
  [{ ...mixedEdges[0], sourceHandle: 'out-right', data: { chapterHandle } }, ...individualEdges.slice(1)]).hiddenNodeIds), ['chapter-child'],
  'Stored chapter provenance survives geometry fallback to a regular port');
assert.deepEqual(ids(overviewRulerVisibility([node('source', { attachments: [{ id: 'file', documentOutline: { chapters: [{ id: 'chapter-one', enabled: false }] } }] }),
  ...mixedNodes.slice(1)], individualEdges).hiddenNodeIds), [], 'An unconfirmed candidate is not an explicit branch-folding preference');

const levelData = { ...base, stepKind: 'markdown', question: '# Parent\n\nParent evidence.\n\n## Detail\n\nDetail evidence.\n\n### Deep\n\nDeep evidence.' };
const levelHandles = overviewRulerMarks(levelData).map(mark => mark.id);
const levelNodes = [node('levels', levelData), node('depth-1'), node('depth-2'), node('depth-3'), node('deep-tail'), node('ink'), node('outside')];
const levelEdges = [edge('depth-edge-1', 'levels', 'depth-1', levelHandles[0]), edge('depth-edge-2', 'levels', 'depth-2', levelHandles[1]),
  edge('depth-edge-3', 'levels', 'depth-3', levelHandles[2]), edge('deep-tail', 'depth-3', 'deep-tail'),
  edge('ink', 'levels', 'ink', highlightHandle)];
const selectLevels = levels => [node('levels', { ...levelData, overviewChapterLevels: levels }), ...levelNodes.slice(1)];
assert.deepEqual(ids(overviewRulerVisibility(levelNodes, levelEdges).hiddenNodeIds), [], 'Absent level selection preserves every branch');
assert.deepEqual(ids(overviewRulerVisibility(selectLevels([1, 2, 3, 4, 5, 6, 7, 8, 9]), levelEdges).hiddenNodeIds), []);
result = overviewRulerVisibility(selectLevels([1, 3]), levelEdges);
assert.deepEqual(ids(result.hiddenNodeIds), ['depth-2'], 'Nonconsecutive levels can remain visible independently');
assert.deepEqual(ids(result.hiddenEdgeIds), ['depth-edge-2']);
assert.deepEqual(ids(overviewRulerVisibility(selectLevels([2]), levelEdges).hiddenNodeIds), ['deep-tail', 'depth-1', 'depth-3'],
  'Filtering a level folds its exclusive descendants without folding separately wired levels');
assert.deepEqual(ids(overviewRulerVisibility(selectLevels([]), levelEdges).hiddenNodeIds), ['deep-tail', 'depth-1', 'depth-2', 'depth-3'],
  'No selected levels explicitly folds all structure branches, leaving highlights independent');
assert.deepEqual(ids(overviewRulerVisibility(selectLevels([1, 2]), [...levelEdges, edge('shared', 'outside', 'depth-3')]).hiddenNodeIds), [],
  'An outside incoming path preserves a target and continuation shared with a filtered level');
assert.deepEqual(ids(overviewRulerVisibility(selectLevels([1, 3]), levelEdges.map(item => item.id === 'depth-edge-2'
  ? { ...item, sourceHandle: 'out-right', data: { chapterHandle: item.sourceHandle } } : item)).hiddenNodeIds), ['depth-2'],
  'Level folding follows the saved chapter provenance after geometry falls back to a node port');
const levelSnapshot = JSON.stringify({ nodes: levelNodes, edges: levelEdges });
overviewRulerVisibility(selectLevels([]), levelEdges);
assert.equal(JSON.stringify({ nodes: levelNodes, edges: levelEdges }), levelSnapshot, 'Level folding keeps the original graph untouched');
assert.deepEqual(ids(overviewRulerVisibility(selectLevels(undefined), levelEdges).hiddenNodeIds), [], 'Restoring the default reveals the same existing nodes and edges');
assert.deepEqual(ids(overviewRulerVisibility([node('source', { overviewChapterLevels: [2] }), ...nodes.slice(1)], edges).hiddenNodeIds), [],
  'A subset never guesses the depth of a missing or stale chapter handle');
assert.deepEqual(ids(overviewRulerVisibility([node('source', { overviewChapterLevels: [] }), ...nodes.slice(1)], edges).hiddenNodeIds), ['child', 'grandchild'],
  'An explicitly empty selection closes every chapter handle even without a current source index');

const cycleEdges = [...edges, edge('back', 'grandchild', 'child')];
result = overviewRulerVisibility(folded, cycleEdges);
assert.deepEqual(ids(result.hiddenNodeIds), ['child', 'grandchild'], 'A cycle without an outside open path is folded as a whole');
assert.deepEqual(ids(overviewRulerVisibility(folded, [...cycleEdges, edge('outside', 'other', 'grandchild')]).hiddenNodeIds), [],
  'A shared incoming edge keeps the entire reachable cycle available');
result = overviewRulerVisibility(folded, [...edges, edge('back-to-source', 'grandchild', 'source')]);
assert.deepEqual(ids(result.hiddenNodeIds), ['child', 'grandchild'], 'A back edge never hides the ruler source or its independent siblings');
assert.ok(!result.hiddenNodeIds.has('source'));
const twoSources = [node('a', { overviewRulerHidden: true }), node('b', { overviewChaptersHidden: true }), node('shared'), node('tail')];
result = overviewRulerVisibility(twoSources, [edge('a-shared', 'a', 'shared', chapterHandle), edge('b-shared', 'b', 'shared', chapterHandle), edge('tail', 'shared', 'tail')]);
assert.deepEqual(ids(result.hiddenNodeIds), ['shared', 'tail'], 'Two simultaneously closed incoming branches do not rescue one another');
assert.deepEqual(ids(result.hiddenEdgeIds), ['a-shared', 'b-shared', 'tail']);
assert.deepEqual(ids(overviewRulerVisibility([twoSources[0], node('b'), ...twoSources.slice(2)],
  [edge('a-shared', 'a', 'shared', chapterHandle), edge('b-shared', 'b', 'shared', chapterHandle)]).hiddenNodeIds), [],
  'Reopening either incoming ruler reveals a shared target');

const nested = [node('outer', { overviewRulerHidden: true }), node('inner', { overviewRulerHidden: true }), node('leaf'), node('ordinary-leaf')];
const nestedEdges = [edge('outer-inner', 'outer', 'inner', chapterHandle), edge('inner-leaf', 'inner', 'leaf', chapterHandle),
  edge('ordinary-leaf', 'inner', 'ordinary-leaf')];
result = overviewRulerVisibility(nested, nestedEdges);
assert.deepEqual(ids(result.hiddenNodeIds), ['inner', 'leaf', 'ordinary-leaf'], 'An inner fold control still belongs to the outer attached branch');
assert.deepEqual(ids(overviewRulerVisibility([...nested].reverse(), [...nestedEdges].reverse()).hiddenNodeIds), ids(result.hiddenNodeIds),
  'Nested ownership does not depend on node or edge storage order');
result = overviewRulerVisibility([node('outer'), ...nested.slice(1)], nestedEdges);
assert.deepEqual(ids(result.hiddenNodeIds), ['leaf'], 'Reopening the outer branch restores its inner control while retaining the inner fold');
result = overviewRulerVisibility([node('outer', { overviewRulerHidden: true }), node('inner', { overviewRulerHidden: true })],
  [edge('forward', 'outer', 'inner', chapterHandle), edge('back', 'inner', 'outer', chapterHandle)]);
assert.deepEqual(ids(result.hiddenNodeIds), [], 'Mutually dependent fold controls remain reachable in their shared cycle');

const deepNodes = [node('source', { overviewRulerHidden: true }), ...Array.from({ length: 5000 }, (_, index) => node(`n${index}`))];
const deepEdges = [edge('start', 'source', 'n0', chapterHandle), ...Array.from({ length: 4999 }, (_, index) => edge(`e${index}`, `n${index}`, `n${index + 1}`))];
assert.equal(overviewRulerVisibility(deepNodes, deepEdges).hiddenNodeIds.size, 5000, 'Long branches use an iterative traversal without stack overflow');
assert.equal(overviewRulerVisibility(deepNodes.map(item => item.id === 'n2499'
  ? { ...item, data: { ...item.data, overviewRulerHidden: true } } : item),
deepEdges.map(item => item.source === 'n2499' ? { ...item, sourceHandle: chapterHandle } : item)).hiddenNodeIds.size, 5000,
'Long nested branches also use iterative component discovery');
console.log('PASS ruler branch visibility: explicit controls, shared targets, restoration, independent links, stale handles, cycles, and long chains');
