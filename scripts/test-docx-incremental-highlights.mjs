import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Schema } from '@tiptap/pm/model';

const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { createNativeDocxParagraphReader, readNativeDocxSelectionHasInk } from './src/lib/docx-highlight-reader.ts';
    export { createDocxHighlightIndex } from './src/lib/docx-live-highlights.ts';
    export { wordHighlightColor } from './src/lib/document-highlights.ts';
  ` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
});
const { createNativeDocxParagraphReader, readNativeDocxSelectionHasInk, createDocxHighlightIndex, wordHighlightColor } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

assert.equal(wordHighlightColor('yellow'), '#ffff00');
assert.equal(wordHighlightColor('darkCyan'), '#008080');
assert.equal(wordHighlightColor('5681B3'), '#5681b3');
assert.equal(wordHighlightColor(undefined, '5681B3'), '#5681b3');
assert.equal(wordHighlightColor('none', '5681B3'), undefined);
assert.equal(wordHighlightColor('var(--highlight-color)'), 'var(--highlight-color)', 'Existing custom CSS colors remain compatible');

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph*' },
    paragraph: { content: 'inline*', attrs: { paraId: {}, sdBlockId: {} } },
    run: { content: 'inline*', inline: true, group: 'inline', attrs: { runProperties: { default: null } } },
    text: { group: 'inline' },
    hardBreak: { inline: true, group: 'inline', leafText: () => '\n' },
    tab: { inline: true, group: 'inline', leafText: () => '\t' },
    field: { inline: true, group: 'inline', content: 'inline*' },
    dynamicField: { inline: true, group: 'inline', leafText: () => 'PAGE' },
  },
  marks: {
    runProperties: { attrs: { highlight: { default: null }, shading: { default: null } } },
    highlight: { attrs: { color: {} } },
    textStyle: { attrs: { highlight: { default: null }, backgroundColor: { default: null } } },
    trackDelete: {},
  },
});
let textVisits = 0;
const paragraph = (index, text = '普通中文 paragraph', marks = [], runProperties = null) => {
  const run = schema.nodes.run.create({ runProperties }, schema.text(text, marks));
  const node = schema.nodes.paragraph.create({ paraId: `p${index}`, sdBlockId: `native${index}` }, run);
  const child = node.child.bind(node);
  node.child = index => { textVisits++; return child(index); };
  return node;
};
const shade = { shading: { val: 'clear', fill: 'D8FA32' } };
const cleared = { highlight: { 'w:val': 'none' }, shading: { val: 'nil', fill: 'auto' } };
const selected = (id, end = 5) => ({ target: { segments: [{ blockId: id, range: { start: 0, end } }] } });
let version = 0;
let queries = [];
let paragraphs = Array.from({ length: 4000 }, (_, index) => paragraph(index));
const pm = {
  ui: { document: { getVersion: () => String(version) } },
  activeEditor: {
    state: { doc: schema.nodes.doc.create(null, paragraphs) },
    doc: { query: { match: async input => { queries.push(input); throw new Error('Plain paragraphs must not invoke a whole-document regex'); } } },
  },
};
const read = createNativeDocxParagraphReader(pm);
const first = await read();
assert.equal(first.length, 4000);
assert.equal(textVisits, 4000);
assert.equal(queries.length, 0);
const baseline = pm.activeEditor.state.doc;
paragraphs[2000] = paragraph(2000, '高亮中文 passage', [], shade);
pm.activeEditor.state.doc = schema.nodes.doc.create(null, paragraphs);
version++;
textVisits = 0;
const highlighted = await read();
assert.equal(textVisits, 1, 'A stroke in a 4,000-paragraph document reads only its changed text node');
assert.equal(queries.length, 0, 'An ordinary edit does not run native regex discovery');
assert.strictEqual(highlighted[0], first[0], 'Untouched paragraphs retain their parsed index');
assert.deepEqual(highlighted[2000].bands, [{ start: 0, end: 12, color: '#d8fa32' }]);
assert.equal(readNativeDocxSelectionHasInk(pm, selected('native2000')), true, 'Selection aliases resolve to the indexed paragraph');
assert.equal(readNativeDocxSelectionHasInk(pm, selected('native1999')), false, 'Erasing plain text is a no-op');
const markedDoc = pm.activeEditor.state.doc;
paragraphs[2000] = paragraph(2000, '高亮中文 passage', [], cleared);
pm.activeEditor.state.doc = schema.nodes.doc.create(null, paragraphs);
version++;
assert.equal((await read())[2000].bands.length, 0);
assert.equal(readNativeDocxSelectionHasInk(pm, selected('native2000')), false);
pm.activeEditor.state.doc = markedDoc;
version++;
textVisits = 0;
assert.equal((await read())[2000].bands[0].color, '#d8fa32', 'Undo restores the cached immutable highlighted paragraph');
assert.equal(textVisits, 0);
pm.activeEditor.state.doc = baseline;
version++;
assert.equal((await read())[2000].bands.length, 0);
pm.activeEditor.state.doc = schema.nodes.doc.create(null, paragraphs.slice(0, 2000));
version++;
assert.equal((await read()).length, 2000, 'Deleting paragraphs removes their cached index entries');

const special = schema.nodes.paragraph.create({ paraId: 'field', sdBlockId: 'nativeField' },
  [schema.nodes.run.create({ runProperties: { highlight: { 'w:val': '#FFFF00' }, shading: { fill: '00FF00' } } }, schema.text('before')),
    schema.nodes.hardBreak.create(), schema.nodes.tab.create(), schema.text('deleted', [schema.marks.trackDelete.create()]),
    schema.nodes.field.create(null, schema.text('after', [schema.marks.highlight.create({ color: '#00FFFF' })]))]);
pm.activeEditor.state.doc = schema.nodes.doc.create(null, [paragraph(1), special]);
version++;
const complexRead = createNativeDocxParagraphReader(pm);
const complex = await complexRead();
assert.equal(queries.length, 0, 'Inline containers, breaks and tabs use native visible coordinates without a regex');
assert.equal(complex[1].text, 'before  after');
assert.deepEqual(complex[1].bands, [{ start: 0, end: 6, color: '#ffff00' }, { start: 8, end: 13, color: '#00ffff' }]);
assert.equal(readNativeDocxSelectionHasInk(pm, { target: { segments: [{ blockId: 'nativeField', range: { start: 6, end: 8 } }] } }), false);
pm.activeEditor.state.doc = schema.nodes.doc.create(null, [paragraph(1, 'changed'), special]);
version++;
assert.strictEqual((await complexRead())[1], complex[1]);

const unsupported = schema.nodes.paragraph.create({ paraId: 'mixed', sdBlockId: 'nativeMixed' }, [
  schema.nodes.run.create({ runProperties: shade }, schema.text('before')),
  schema.text('after', [schema.marks.textStyle.create({ highlight: 'rebeccapurple' })]),
]);
const themed = paragraph('theme', 'theme', [schema.marks.highlight.create({ color: '#8EAADB' })],
  { shading: { themeFill: 'accent1', fill: '000000' } });
const breakInside = schema.nodes.paragraph.create({ paraId: 'breakInside', sdBlockId: 'nativeBreak' },
  schema.nodes.run.create({ runProperties: { highlight: '#ffff00' } },
    [schema.text('pre'), schema.nodes.hardBreak.create(), schema.text('post')]));
pm.activeEditor.state.doc = schema.nodes.doc.create(null, [unsupported, themed, breakInside]);
pm.activeEditor.doc.query.match = async input => {
  queries.push(input);
  return { total: 1, items: [{ matchKind: 'text', blocks: [{ blockId: 'mixed', runs: [
    { text: 'before', range: { start: 0, end: 6 }, styles: {} },
    { text: 'after', range: { start: 6, end: 11 }, styles: { highlight: '#663399' } },
  ] }] }] };
};
version++;
const partialRead = createNativeDocxParagraphReader(pm);
const partial = await partialRead();
assert.equal(queries.length, 1, 'Unresolved imported color uses one native read');
assert.deepEqual(partial[0].bands, [{ start: 0, end: 6, color: '#d8fa32' }, { start: 6, end: 11, color: '#663399' }],
  'A fallback with missing native highlight styles cannot erase known ink in the same paragraph');
assert.deepEqual(partial[1].bands, [{ start: 0, end: 5, color: '#8eaadb' }], 'Theme fills use the renderer-resolved mark');
assert.deepEqual(partial[2], { blockId: 'breakInside', text: 'pre post', bands: [{ start: 0, end: 8, color: '#ffff00' }] },
  'A line break inside a highlighted Word run preserves one continuous authored span');
pm.activeEditor.state.doc = schema.nodes.doc.create(null, [unsupported, themed, paragraph(1, 'changed')]);
version++;
assert.strictEqual((await partialRead())[0], partial[0]);
assert.equal(queries.length, 1, 'An unchanged complex import is not queried again after typing elsewhere');
const explicitClear = paragraph('clear', 'clear', [schema.marks.highlight.create({ color: '#ff0000' })],
  { highlight: { 'w:val': 'none' }, shading: { fill: '00FF00' } });
pm.activeEditor.state.doc = schema.nodes.doc.create(null, [explicitClear]);
version++;
assert.equal((await partialRead())[0].bands.length, 0, 'An explicit Word highlight clear takes precedence over shading and stale projections');

let pmNotify;
pm.ui.document.onChange = listener => { pmNotify = listener; return () => { pmNotify = undefined; }; };
pm.ui.document.getSnapshot = () => ({ dirty: true });
const aliasIndex = createDocxHighlightIndex(pm, { id: 'aliases', documentHighlights: [] });
const pmChange = nodes => {
  pm.activeEditor.state.doc = schema.nodes.doc.create(null, nodes);
  version++;
  pmNotify();
};
const yellow = { highlight: '#ffff00' };
pmChange([paragraph(1, 'first', [], yellow), paragraph(2, 'second', [], yellow)]);
aliasIndex.stroke({ target: { segments: [selected('native1', 5).target.segments[0], selected('native2', 6).target.segments[0]] } });
const cross = await aliasIndex.flush();
assert.deepEqual(cross.map(mark => mark.anchor.blockId), ['p1', 'p2']);
assert.ok(cross[0].strokeId && cross[0].strokeId === cross[1].strokeId, 'A cross-paragraph native selection retains one canonical stroke identity');
const joined = [paragraph(1, 'firstnext', [], yellow), paragraph(2, 'second', [], yellow)];
pmChange(joined);
aliasIndex.stroke({ target: { segments: [{ blockId: 'native1', range: { start: 5, end: 9 } }] } });
const adjacent = await aliasIndex.flush();
assert.deepEqual(adjacent.map(mark => mark.text), ['first', 'next', 'second']);
assert.equal(adjacent[0].id, cross[0].id);
assert.equal(adjacent[2].id, cross[1].id);
assert.equal(adjacent[1].strokeId, undefined, 'An adjacent same-color pen gesture remains independently addressable');
pmChange([schema.nodes.paragraph.create({ paraId: 'p1', sdBlockId: 'native1' }, [schema.text('first'),
  schema.nodes.run.create({ runProperties: yellow }, schema.text('next'))]), joined[1]]);
aliasIndex.stroke(selected('native1', 5), false);
assert.equal((await aliasIndex.flush()).length, 2);
pmChange(joined);
const restored = await aliasIndex.flush();
assert.deepEqual(restored.map(mark => [mark.id, mark.strokeId]), adjacent.map(mark => [mark.id, mark.strokeId]),
  'Undo restores canonical cross-paragraph and adjacent identities after erasure');
aliasIndex.dispose();

// Worker-backed editors expose no PM state. The native API supplies exact
// ink; known format strokes refresh only their selected paragraphs.
const item = (id, ink = null) => ({ matchKind: 'text', blocks: [{ blockId: id,
  runs: [{ text: 'passage', range: { start: 0, end: 7 }, styles: { highlight: ink } }] }] });
let items = Array.from({ length: 1200 }, (_, index) => item(`p${index}`));
let notify;
let holdQuery;
queries = [];
version = 0;
const worker = {
  ui: { document: {
    getVersion: () => String(version), getSnapshot: () => ({ dirty: version > 0 }),
    onChange: listener => { notify = listener; return () => { notify = undefined; }; },
  } },
  activeEditor: { state: null, doc: { query: { match: async input => {
    queries.push(input);
    const matches = input.within ? items.filter(item => item.blocks[0].blockId === input.within.nodeId) : items;
    const result = { items: matches, total: matches.length };
    return holdQuery ? holdQuery(result) : result;
  } } } },
};
const index = createDocxHighlightIndex(worker, { id: 'file', documentHighlights: [] });
const change = (id, color) => {
  items = items.map(entry => entry.blocks[0].blockId === id ? item(id, color) : entry);
  version++;
  notify();
};
change('p20', '#ffff00');
index.stroke(selected('p20', 7), true, String(version - 1));
const [mark] = await index.flush();
assert.equal(queries.length, 1, 'The first index reads all 1,200 paragraphs in one request, without offset pagination');
assert.equal(queries[0].offset, undefined);
assert.equal(queries[0].limit, undefined);
queries = [];
change('p30', '#ffff00');
index.stroke(selected('p30', 7), true, String(version - 1));
assert.equal((await index.flush()).length, 2);
assert.deepEqual(queries.map(query => query.within?.nodeId), ['p30']);
queries = [];
change('p20', null);
index.stroke(selected('p20', 7), false, String(version - 1));
assert.equal((await index.flush()).length, 1, 'Erasure updates the index without generating a new stroke identity');
assert.deepEqual(queries.map(query => query.within?.nodeId), ['p20']);
queries = [];
change('p20', '#ffff00');
const undo = await index.flush();
assert.equal(undo.find(item => item.anchor.blockId === 'p20').id, mark.id, 'Native undo recovers the original wire identity');
assert.equal(queries[0].within, undefined, 'Unattributed edits use a safe complete read');
queries = [];
change('p60', '#00ffff');
change('p70', '#00ffff');
index.stroke(selected('p70', 7), true, String(version - 1));
const mixed = await index.flush();
assert.equal(queries[0].within, undefined, 'A stroke cannot hide an unrelated edit arriving before it');
assert.ok(mixed.some(item => item.anchor.blockId === 'p60'));
let answer;
holdQuery = result => new Promise(resolve => { answer = () => resolve(result); });
change('p80', '#ff00ff');
index.stroke(selected('p80', 7), true, String(version - 1));
const stale = index.flush();
assert.equal(typeof answer, 'function');
change('p90', '#00ff00');
answer();
assert.equal(await stale, undefined, 'A worker reply from an older revision cannot settle the current index');
holdQuery = undefined;
queries = [];
assert.ok((await index.flush()).some(item => item.anchor.blockId === 'p90'));
assert.equal(queries[0].within, undefined, 'The next read includes the edit that raced the worker reply');
queries = [];
change('p100', '#00ffff');
index.stroke(selected('p80', 7), true, String(version));
assert.ok((await index.flush()).some(item => item.anchor.blockId === 'p100'));
assert.equal(queries[0].within, undefined, 'A successful no-op cannot attribute an earlier unknown edit to its own selected block');
index.dispose();

// Pending gestures have no published text anchor yet. Unknown edits must not
// interpret their old coordinates as cuts in the newly expanded color band.
items = [item('pending'), item('other')];
version = 0;
const pending = createDocxHighlightIndex(worker, { id: 'pending-file', documentHighlights: [] });
const pendingChange = text => {
  items[0] = { matchKind: 'text', blocks: [{ blockId: 'pending', runs: [
    { text, range: { start: 0, end: text.length }, styles: { highlight: '#ffff00' } },
  ] }] };
  version++;
  notify();
};
pendingChange('abcdefghij');
pending.stroke({ target: { segments: [{ blockId: 'pending', range: { start: 0, end: 5 } }] } }, true, String(version - 1));
pendingChange('abcdefghij');
pending.stroke({ target: { segments: [{ blockId: 'pending', range: { start: 5, end: 10 } }] } }, true, String(version - 1));
pendingChange('abXcdefghij');
change('other', '#00ffff');
pending.stroke(selected('other', 7), true, String(version - 1));
const unverified = await pending.flush();
assert.equal(unverified.filter(mark => mark.anchor.blockId === 'pending').length, 1,
  'Typing between pending strokes invalidates their stale cuts before a following known gesture');
assert.equal(unverified.find(mark => mark.anchor.blockId === 'pending').text, 'abXcdefghij');
pending.dispose();
console.log('PASS DOCX incremental indexing: 4,000 paragraphs/one changed run, native shading and aliases, erase/undo/delete, one-pass initial queries and safe unknown-edit fallback');
