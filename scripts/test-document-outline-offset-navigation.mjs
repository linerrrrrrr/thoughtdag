import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/document-anchor-offset.ts';
  export { projectedDocumentChapterOffset } from './src/lib/document-outline-navigation.ts';
  export { docxChapterAddress } from './src/lib/docx-ruler-navigation.ts';
  export { pdfDocumentTextLines, annotatePdfChapterText } from './src/lib/pdf-chapter-navigation.ts';
  export { documentChapterMarks } from './src/lib/overview-ruler.ts';
  export { documentOutlineSourceKey, documentChapterRanges } from './src/lib/document-outline.ts';
` }, bundle: true, platform: 'node', format: 'esm', write: false, define: { 'import.meta.env': '{}' }, loader: { '.css': 'text' } });
const { mapDocumentTextOffset, validDocumentTextOffset, projectedDocumentChapterOffset, docxChapterAddress,
  pdfDocumentTextLines, annotatePdfChapterText, documentChapterMarks, documentOutlineSourceKey, documentChapterRanges } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`,
);

const text = 'Opening narrative 😀. SECOND_UNIT has its own evidence. THIRD_UNIT concludes.';
const second = text.indexOf('SECOND_UNIT'), third = text.indexOf('THIRD_UNIT');
const file = { id: 'offset-docx', name: 'logical.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', content: 'SAVED', size: 5 };
file.documentOutline = { version: 1, sourceKey: documentOutlineSourceKey(file), updatedAt: '2026-01-01T00:00:00.000Z',
  blocks: [{ id: 'paragraph', nativeBlockId: 'native-paragraph', text }], chapters: [
    { id: 'parent', title: 'Generated parent label', kind: 'logical', depth: 1, startBlockId: 'paragraph', source: 'ai' },
    { id: 'child', title: 'Generated child label', kind: 'logical', depth: 2, startBlockId: 'paragraph', startOffset: second, source: 'ai' },
    { id: 'last', title: 'Generated final label', kind: 'logical', depth: 2, startBlockId: 'paragraph', startOffset: third, source: 'ai' },
  ] };
const marks = documentChapterMarks(file);
assert.equal(marks.length, 3);
assert.deepEqual(marks.map(mark => mark.documentAnchor.offset), [0, second, third]);
assert.ok(marks.every(mark => mark.documentAnchor.text === text && mark.documentAnchor.blockId === 'native-paragraph'
  && mark.documentAnchor.outlineBlockId === 'paragraph' && mark.documentAnchor.sourceKey === file.documentOutline.sourceKey));
assert.equal(documentChapterRanges(file.documentOutline)[1].text, text.slice(second, third).trim());

const instance = blocks => ({ activeEditor: { doc: { extract: async () => ({ blocks }) } } });
const signal = new AbortController().signal;
const live = instance([{ nodeId: 'native-paragraph', text }]);
const destination = await docxChapterAddress(live, file, marks[1], signal);
assert.equal(destination.range.start, second);
assert.equal(destination.range.end, second + 1);
assert.equal(destination.blockId, 'native-paragraph');
assert.equal(await docxChapterAddress(live, file, { ...marks[1], documentAnchor: { ...marks[1].documentAnchor, sourceKey: 'old-version' } }, signal), undefined);
assert.equal(await docxChapterAddress(instance([{ nodeId: 'native-paragraph', text: text.replace('evidence', 'different evidence') }]), file, marks[1], signal), undefined);

assert.equal(projectedDocumentChapterOffset(text, marks[1], file.documentOutline.sourceKey), second);
const frozen = `# Opening **narrative** 😀. SECOND_UNIT has its own evidence. THIRD_UNIT concludes.`;
assert.equal(projectedDocumentChapterOffset(frozen, marks[1], file.documentOutline.sourceKey), frozen.indexOf('SECOND_UNIT'));
const escapedFrozen = frozen.replaceAll('_', '\\_');
assert.equal(projectedDocumentChapterOffset(escapedFrozen, marks[1], file.documentOutline.sourceKey), escapedFrozen.indexOf('SECOND\\_UNIT'),
  'DOCX Markdown previews escape literal underscores without changing the original address');
assert.equal(projectedDocumentChapterOffset(frozen, marks[1], 'old-version'), undefined);
assert.equal(mapDocumentTextOffset('A **bold** passage', 'A bold passage', 'A **'.length), 2);
assert.equal(mapDocumentTextOffset('A **bold** passage', 'A bold passage', 3), undefined, 'The middle of an opening bold delimiter is not visible text');
assert.equal(mapDocumentTextOffset('A **bold** passage', 'A bold passage', 9), undefined, 'The middle of a closing bold delimiter is not visible text');
assert.equal(mapDocumentTextOffset('SECOND_UNIT', 'SECOND\\_UNIT', 6), 6, 'Escaped punctuation addresses the whole original escape token');
assert.equal(mapDocumentTextOffset('A \\ B', 'A \\\\ B', 2), 2, 'A literal backslash maps to the start of its Markdown escape');
assert.equal(mapDocumentTextOffset('A \\\\ B', 'A \\ B', 3), undefined, 'The interior of an escape is not a rendered source boundary');
assert.equal(mapDocumentTextOffset('A &amp; B', 'A & B', 8), 4);
assert.equal(mapDocumentTextOffset('A [label](https://invalid.example) B', 'A label B', 15), undefined,
  'Offsets inside an invisible link destination do not become text positions');
const emoji = text.indexOf('😀');
assert.equal(mapDocumentTextOffset(text, text, emoji), emoji);
assert.equal(validDocumentTextOffset(text, emoji + 1), false);
assert.equal(mapDocumentTextOffset(text, text, emoji + 1), undefined);

const duplicate = { ...marks[1], documentAnchor: { ...marks[1].documentAnchor, blockId: undefined, occurrences: 2, occurrence: 1 } };
const repeated = `${text}\n\n${text}`;
assert.equal(projectedDocumentChapterOffset(repeated, duplicate, file.documentOutline.sourceKey), undefined,
  'A nonzero offset never uses a duplicate ordinal without contextual identity');
assert.equal(await docxChapterAddress(instance([{ nodeId: 'a', text }, { nodeId: 'b', text }]), file, duplicate, signal), undefined);
const identified = { ...duplicate, documentAnchor: { ...duplicate.documentAnchor, blockId: 'b' } };
assert.equal((await docxChapterAddress(instance([{ nodeId: 'a', text }, { nodeId: 'b', text }]), file, identified, signal)).blockId, 'b');
const contextual = { ...duplicate, documentAnchor: { ...duplicate.documentAnchor, prefix: 'Unique before', suffix: 'Unique after' } };
const projection = `Other before\n\n${text}\n\nOther after\n\nUnique before\n\n${text}\n\nUnique after`;
assert.equal(projectedDocumentChapterOffset(projection, contextual, file.documentOutline.sourceKey), projection.lastIndexOf(text) + second);
const stopped = new AbortController(); stopped.abort();
assert.equal(await docxChapterAddress(live, file, marks[1], stopped.signal), undefined);

const item = (str, x, y, hasEOL = false) => ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 6,
  height: 10, hasEOL, fontName: 'fixture', dir: 'ltr' });
const items = [{ type: 'beginMarkedContent', id: 'tag' }, item('', 10, 900), item('Alpha', 10, 900), item('Beta', 50, 900, true),
  { type: 'endMarkedContent' }, item('Next line', 10, 850, true)];
const lines = pdfDocumentTextLines(items, { height: 1000, convertToViewportPoint: (x, y) => [x, 1000 - y] });
assert.deepEqual(lines.map(line => line.text), ['Alpha Beta', 'Next line']);
assert.deepEqual(lines[0].parts.map(part => part.index), [0, 1, 2], 'Empty str consumes a TextLayer index; markedContent does not');
assert.equal(lines[0].parts[2].start, 6, 'A geometric word gap belongs to the saved source line');
const spans = Array.from({ length: 4 }, () => ({ dataset: {} }));
annotatePdfChapterText(spans, lines);
assert.equal(spans[2].dataset.pdfSourceStart, '6');
assert.equal(spans[3].dataset.pdfSourceLine, '1');

console.log('PASS paragraph-offset navigation: native DOCX, frozen Markdown projection, source versions, generated labels, emoji, duplicate safety, cancellation, and PDF text-item indices');
