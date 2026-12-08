import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/lib/document-outline-boundaries.ts'], bundle: true,
  platform: 'node', format: 'esm', write: false });
const { documentOutlineBoundaries, documentOutlineTextWindows, splitDocumentOutlineWindow } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const paragraph = '我们先说明问题。随后比较两个方案，确认它们各自的证据；最后给出结论。';
const blocks = [{ id: 'native-paragraph', text: paragraph, nativeBlockId: 'P-1', page: 7 }];
const before = JSON.stringify(blocks);
const boundaries = documentOutlineBoundaries(blocks);
assert.deepEqual(boundaries.map(boundary => boundary.offset), [0,
  paragraph.indexOf('随后'), paragraph.indexOf('确认'), paragraph.indexOf('最后')]);
assert.ok(boundaries.every(boundary => boundary.blockId === 'native-paragraph'));
assert.equal(new Set(boundaries.map(boundary => boundary.id)).size, boundaries.length);
assert.equal(JSON.stringify(blocks), before, 'Enumerating boundaries does not rewrite source blocks or native IDs');
assert.deepEqual(documentOutlineBoundaries([{ id: 'blank', text: '\n   ' }]), []);

const english = 'At 12:30, use version 3.14 from https://example.com/file.docx. Then compare results; finally decide.';
const englishOffsets = documentOutlineBoundaries([{ id: 'english', text: english }]).map(boundary => boundary.offset);
assert.ok(englishOffsets.includes(english.indexOf('Then')) && englishOffsets.includes(english.indexOf('finally')));
for (const fragment of ['30', '14', '//example', 'com/', 'docx']) assert.ok(!englishOffsets.includes(english.indexOf(fragment)),
  'Numbers and URL/file-name punctuation do not become false source boundaries: ' + fragment);
const quoted = '第一句。”\r\n第二句！』第三句。';
assert.deepEqual(documentOutlineBoundaries([{ id: 'quoted', text: quoted }]).map(boundary => boundary.offset),
  [0, quoted.indexOf('第二'), quoted.indexOf('第三')]);

const longText = '这是连续的无标题正文😀'.repeat(1_500);
const longBlock = { id: 'long-native', text: longText, nativeBlockId: 'P-LONG', page: 3, headingLevel: 2 };
const windows = documentOutlineTextWindows([longBlock], 1_000);
assert.ok(windows.length > 12, 'A long paragraph has multiple complete transport windows');
assert.equal(windows.map(window => window.text).join(''), longText);
assert.equal(windows[0].startOffset, 0);
assert.equal(windows.at(-1).endOffset, longText.length);
const allBoundaries = documentOutlineBoundaries([longBlock]);
assert.deepEqual(windows.flatMap(window => window.boundaries), allBoundaries,
  'Every available boundary belongs to exactly one window');
for (const [index, window] of windows.entries()) {
  assert.equal(window.text, longText.slice(window.startOffset, window.endOffset));
  assert.equal(window.blockId, longBlock.id);
  assert.equal(window.page, 3);
  assert.equal(window.headingLevel, index === 0 ? 2 : undefined);
  assert.ok(window.text.length <= 1_000);
  assert.equal(window.text.isWellFormed(), true);
  if (index) assert.equal(windows[index - 1].endOffset, window.startOffset);
  for (const boundary of window.boundaries) {
    assert.ok(boundary.offset >= window.startOffset && boundary.offset < window.endOffset);
    assert.equal(longText.slice(0, boundary.offset).isWellFormed(), true);
  }
}

const words = 'many ordinary words remain together without punctuation '.repeat(100);
for (const boundary of documentOutlineBoundaries([{ id: 'words', text: words }]).slice(1)) {
  assert.match(words[boundary.offset - 1], /\s/, 'Fallbacks prefer complete words');
}
const emoji = '😀a😅b';
const tiny = documentOutlineTextWindows([{ id: 'emoji', text: emoji }], 2);
assert.equal(tiny.map(window => window.text).join(''), emoji);
assert.ok(tiny.every(window => window.text.isWellFormed() && window.text.length <= 2));
assert.throws(() => documentOutlineTextWindows(blocks, 1), RangeError);
assert.throws(() => documentOutlineTextWindows(blocks, Infinity), RangeError);
assert.equal(splitDocumentOutlineWindow(windows[0], 2_000), undefined);

const reordered = documentOutlineBoundaries([{ id: 'before', text: 'Earlier.' }, ...blocks]);
assert.deepEqual(reordered.filter(boundary => boundary.blockId === blocks[0].id).map(({ blockId, offset }) => ({ blockId, offset })),
  boundaries.map(({ blockId, offset }) => ({ blockId, offset })), 'Request-local IDs never replace durable block/offset coordinates');

console.log('PASS outline boundaries: clauses, Unicode, immutable native blocks, and complete long-paragraph windows');
