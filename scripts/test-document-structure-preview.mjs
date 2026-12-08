import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/document-structure-preview.ts';
  export { documentChapterRanges, outlineText } from './src/lib/document-outline.ts';
` }, bundle: true, platform: 'node', format: 'esm', write: false });
const { documentStructurePreview: preview, documentChapterRanges, outlineText } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`,
);

const chapter = (id, startBlockId, title, depth = 1, extra = {}) => ({ id, startBlockId, title, depth, source: 'native', ...extra });
const freeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const structures = result => result.items.filter(item => item.kind === 'structure');
const snippets = result => result.items.filter(item => item.kind === 'text');
const assertSourcePositions = (result, source) => {
  let previousEnd = result.start;
  for (const item of result.items) {
    assert.ok(item.start >= result.start && item.end <= result.end);
    assert.ok(item.start >= previousEnd, 'Every source interval appears at most once, in source order');
    previousEnd = item.end;
    if (item.kind === 'text') {
      assert.equal(item.text, source.slice(item.start, item.end));
      for (const character of item.text) {
        assert.ok(character.length > 1 || character.charCodeAt(0) < 0xd800 || character.charCodeAt(0) > 0xdfff,
          'A snippet never contains half of a surrogate pair');
      }
    }
  }
};

const outline = freeze({ blocks: [
  { id: 'preface', text: '外部前言。' },
  { id: 'one', text: '# 第一章 方法', headingLevel: 1 },
  { id: 'body', text: '甲'.repeat(400) },
  { id: 'detail', text: '## 1.1 子节', headingLevel: 2 },
  { id: 'detail-body', text: '乙'.repeat(400) },
  { id: 'two', text: '第二章 结果', headingLevel: 1 },
  { id: 'two-body', text: '丙'.repeat(400) },
], chapters: [
  chapter('one', 'one', '第一章 方法'),
  chapter('detail', 'detail', '1.1 子节', 2, { source: 'ai', confidence: .6, enabled: false, hidden: true }),
  chapter('two', 'two', '第二章 结果'),
] });
const source = outlineText(outline);
const before = JSON.stringify(outline);
const rangesBefore = documentChapterRanges(outline);

const zero = preview(outline, { contextChars: 0 });
assert.deepEqual(zero.items.map(item => item.kind), ['structure', 'structure', 'structure']);
assert.deepEqual(structures(zero).map(item => item.chapterId), ['one', 'detail', 'two']);
assert.equal(zero.totalCharacters, [...source].length);
assert.equal(zero.shownCharacters, 0);
assert.equal(structures(zero)[1].enabled, false);
assert.equal(structures(zero)[1].hidden, true, 'Hidden and pending structure remains available for review');

const compact = preview(outline, { contextChars: 12 });
assertSourcePositions(compact, source);
assert.ok(compact.items.some(item => item.kind === 'gap'));
assert.ok(compact.shownCharacters <= 12 * 2 * outline.chapters.length);
assert.ok(snippets(compact).every(item => !item.text.includes('第一章 方法') && !item.text.includes('1.1 子节') && !item.text.includes('第二章 结果')),
  'Matching source headings are represented once by structure labels');

const topLevel = preview(outline, { contextChars: 12, depths: [1] });
assert.deepEqual(structures(topLevel).map(item => item.chapterId), ['one', 'two']);
assert.deepEqual(structures(topLevel).map(({ start, end }) => [start, end]),
  structures(compact).filter(item => item.depth === 1).map(({ start, end }) => [start, end]));
assert.deepEqual(preview(outline, { contextChars: 600, depths: [] }).items, []);
assertSourcePositions(topLevel, source);

const selectedRange = rangesBefore[0];
const selected = preview(outline, { contextChars: 600, range: { start: selectedRange.start, end: selectedRange.end } });
assert.deepEqual(structures(selected).map(item => item.chapterId), ['one', 'detail']);
assertSourcePositions(selected, source);
assert.ok(snippets(selected).every(item => !/前言|丙/.test(item.text)));
assert.deepEqual(documentChapterRanges(outline), rangesBefore, 'Preview scope and layer selection cannot change reference ranges');
assert.equal(JSON.stringify(outline), before, 'Frozen source blocks and chapter records are never mutated');

const short = { blocks: [{ id: 'a', text: 'A' }, { id: 'body', text: 'shared short body' }, { id: 'b', text: 'B' }, { id: 'tail', text: 'tail' }],
  chapters: [chapter('a', 'a', 'A'), chapter('b', 'b', 'B')] };
const shortText = outlineText(short);
const overlap = preview(short, { contextChars: 600 });
assertSourcePositions(overlap, shortText);
assert.ok(!overlap.items.some(item => item.kind === 'gap'));
assert.equal(snippets(overlap).filter(item => item.text.includes('shared short body')).length, 1);
assert.equal(snippets(overlap).map(item => item.text).join('').match(/shared short body/g).length, 1);

const renamed = { blocks: [{ id: 'body', text: 'Summary begins with the original body and must survive.' }],
  chapters: [chapter('label', 'body', 'Summary', 1, { source: 'manual' })] };
const renamedView = preview(renamed, { contextChars: 600 });
assert.equal(structures(renamedView)[0].end, structures(renamedView)[0].start);
assert.equal(snippets(renamedView)[0].text, renamed.blocks[0].text, 'A renamed label cannot consume a matching paragraph prefix');
const logical = { ...renamed, chapters: [{ ...renamed.chapters[0], title: renamed.blocks[0].text, source: 'ai', kind: 'logical' }] };
assert.equal(snippets(preview(logical, { contextChars: 600 }))[0].text, renamed.blocks[0].text,
  'Explicit logical labels never consume source paragraphs');

const wrapped = { blocks: [{ id: 'one', text: 'Chapter One', page: 1 }, { id: 'two', text: 'Methods', page: 1 }, { id: 'body', text: 'Evidence', page: 1 }],
  chapters: [chapter('wrapped', 'one', 'Chapter One Methods', 1, { source: 'ai' })] };
const wrappedText = outlineText(wrapped);
const wrappedView = preview(wrapped, { contextChars: 600 });
assert.equal(structures(wrappedView)[0].end, wrappedText.indexOf('\n\nEvidence'));
assert.equal(snippets(wrappedView)[0].text.trim(), 'Evidence');
assertSourcePositions(wrappedView, wrappedText);
const crossPage = { ...wrapped, blocks: wrapped.blocks.map((block, index) => ({ ...block, page: index ? 2 : 1 })) };
assert.equal(structures(preview(crossPage, { contextChars: 0 }))[0].end, 0, 'A source heading match cannot join different PDF pages');
const competing = { ...wrapped, chapters: [...wrapped.chapters, chapter('child', 'two', 'Methods', 2)] };
assert.equal(structures(preview(competing, { contextChars: 0 }))[0].end, 0);
assert.equal(structures(preview(competing, { contextChars: 0, depths: [1] }))[0].end, 0,
  'Filtering another depth cannot change an existing source-heading span');

const unicode = { blocks: [{ id: 'before', text: '😀😀😀😀' }, { id: 'h', text: '标题' }, { id: 'after', text: '🚀🚀🚀🚀' }],
  chapters: [chapter('h', 'h', '标题')] };
const unicodeText = outlineText(unicode);
const unicodeView = preview(unicode, { contextChars: 3 });
assertSourcePositions(unicodeView, unicodeText);
assert.ok(snippets(unicodeView).every(item => [...item.text].length <= 3));
const clippedUnicode = preview(unicode, { contextChars: 600, range: { start: 1, end: unicodeText.length - 1 } });
assertSourcePositions(clippedUnicode, unicodeText);
assert.equal(clippedUnicode.start, 2);
assert.equal(clippedUnicode.end, unicodeText.length - 2);

const offset = { blocks: [{ id: 'inline', text: 'prefix\nHeading' }],
  chapters: [chapter('inline', 'inline', 'Heading', 1, { source: 'ai', startOffset: 7 })] };
const offsetView = preview(offset, { contextChars: 600 });
assert.equal(structures(offsetView)[0].start, 7);
assert.equal(structures(offsetView)[0].end, offset.blocks[0].text.length);
assert.equal(snippets(offsetView)[0].text, 'prefix\n');
assertSourcePositions(offsetView, outlineText(offset));

const long = { blocks: [{ id: 'head', text: 'Long document' }, { id: 'body', text: '证'.repeat(1_000_000) }, { id: 'tail', text: 'Conclusion' }],
  chapters: [chapter('head', 'head', 'Long document'), chapter('tail', 'tail', 'Conclusion')] };
const longView = preview(long, { contextChars: 600 });
assert.ok(longView.items.length < 12, 'A long body creates a few excerpt/gap entries, not one DOM item per paragraph or character');
assert.ok(longView.shownCharacters <= 600 * 2 * long.chapters.length);
assert.ok(snippets(longView).map(item => item.text).join('').length < 2500);
assert.ok(longView.shownCharacters > preview(long, { contextChars: 300 }).shownCharacters, 'Context values above 300 are supported');
assertSourcePositions(longView, outlineText(long));
assert.deepEqual(preview({ blocks: [], chapters: [] }, { contextChars: 600 }).items, []);
assert.deepEqual(preview(outline, { contextChars: 600, depths: [9] }).items, []);

console.log('PASS structure preview: zero/full/depth scopes, merged windows, original anchors, renamed/logical labels, PDF wrapping, Unicode, immutable references, and bounded long-document output');
