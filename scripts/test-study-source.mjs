import assert from 'node:assert/strict';
import { build } from 'esbuild';

const result = await build({
  entryPoints: ['src/lib/study-source.ts'], bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
});
const { buildStudySource, studyAttachmentText } =
  await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));

const pdf = { id: 'a', name: 'test.pdf', type: 'application/pdf', size: 10, content: 'JVBERi0x', numPages: 3 };
assert.equal(studyAttachmentText(pdf), '');
assert.equal(studyAttachmentText({ ...pdf, extractedText: 'old', editedText: '' }), '');
assert.equal(studyAttachmentText({ ...pdf, isExtracting: true, extractedText: 'old' }), '');
assert.equal(studyAttachmentText({ ...pdf, type: 'text/html', content: '<script>x()</script>' }), '');
assert.equal(studyAttachmentText({ ...pdf, type: 'text/plain', name: 'x.txt', content: 'source' }), 'source');
assert.equal(studyAttachmentText({ ...pdf, contentInVault: true, editedText: 'revised' }), 'revised');
assert.deepEqual(buildStudySource(' \n\n ').sections, []);

const raw = buildStudySource('A\n\n\n\nC', pdf);
assert.deepEqual(raw.sections.map(s => [s.text, s.page]), [['A', 1], ['C', 3]]);
assert.deepEqual(raw.missingPages, [2]);
assert.equal(raw.sections[0].contextAfter, undefined);
assert.equal(raw.sections[1].contextBefore, undefined);
assert.equal(buildStudySource('A\n\nC', pdf).sections[0].page, undefined);
assert.equal(buildStudySource('A\n\nB\n\nC', { ...pdf, editedText: 'A\n\nB\n\nC' }).sections[0].page, undefined);
const ocr = buildStudySource('<!-- tdag-page:1 -->\n\nA\n<!-- tdag-page:2 -->\n*第 2 页识别失败*\n<!-- tdag-page:3 -->C', pdf);
assert.deepEqual(ocr.sections.map(s => s.page), [1, 3]);
assert.deepEqual(ocr.missingPages, [2]);
assert.equal(ocr.revision, raw.revision);
assert.equal(buildStudySource('<!-- tdag-page:1 -->*page 1 could not be recognized*', pdf).sections.length, 0);
assert.deepEqual(buildStudySource('<!-- tdag-page:2 -->\nMiddle', pdf).missingPages, [1, 3]);
const headers = buildStudySource([
  '<!-- tdag-page:1 -->\n\n  1  \n\nRandom variables\nThe probability of\n— 1 —',
  '<!-- tdag-page:2 -->\n 第 2 页 \n\n  an event lies in [0, 1].\nPage 2 of 3',
  '<!-- tdag-page:3 -->\n\n  — 3 — \n',
].join('\n'), pdf);
assert.deepEqual(headers.missingPages, [3]);
assert.equal(headers.sections[0].title, 'Random variables');
assert.equal(headers.sections[1].title, 'an event lies in [0, 1].');
assert.equal(headers.sections[0].contextAfter, 'an event lies in [0, 1].');
assert.equal(headers.sections[1].contextBefore, 'Random variables\nThe probability of');
assert.ok(headers.sections[1].text.startsWith('第 2 页'));
assert.equal(buildStudySource('<!-- tdag-page:99 -->x', pdf).sections[0].page, undefined);

const md = '# Theory\n## Example\nOne\n\n~~~py\n# no heading\n~~~\n\n## Example\nTwo';
const book = buildStudySource(md);
assert.equal(book.sections.length, 2);
assert.equal(book.sections[0].mark.chapter.start, md.indexOf('## Example'));
assert.equal(book.sections[1].mark.occurrence, 1);
assert.equal(book.sections.map(s => s.text).join('\n\n'), md);
assert.equal(book.revision, buildStudySource(md).revision);
const changed = buildStudySource('# Preface\nNew\n' + md.replace('Two', 'A new explanation'));
assert.notEqual(changed.revision, book.revision);
assert.equal(changed.sections[1].id, book.sections[0].id);
assert.notEqual(changed.sections[2].id, book.sections[1].id);
const repeat = buildStudySource('# Repeat\nBody\n# Repeat\nBody');
assert.notEqual(repeat.sections[0].id, repeat.sections[1].id);

const docx = { id: 'doc', name: 'book.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  contentInVault: true, content: '', editedText: 'Topic A\nfirst\nTopic B\nsecond',
  docxChapters: ['Topic A', 'Topic B'].map((text, i) => ({ id: 'h' + i, text, depth: 1, fraction: i / 2 })) };
const native = buildStudySource(studyAttachmentText(docx), docx);
assert.deepEqual(native.sections.map(s => [s.title, s.mark.documentMarkId]), [['Topic A', 'h0'], ['Topic B', 'h1']]);
assert.equal(native.sections[1].text, 'Topic B\nsecond');
assert.equal(buildStudySource('第一章 概率\n样本空间\n第二章 分布\n二项分布').sections.length, 2);

const long = 'x'.repeat(5999) + '🌏' + '测量'.repeat(3001) + '。' + 'end'.repeat(3000);
const parts = buildStudySource(long).sections;
assert.ok(parts.every(s => s.text.length <= 6000 && s.text.isWellFormed() && s.title.isWellFormed()));
assert.ok(parts.slice(1).every(s => s.contextBefore.length <= 320 && s.contextBefore.isWellFormed()));
assert.ok(parts.slice(0, -1).every(s => s.contextAfter.length <= 320 && s.contextAfter.isWellFormed()));
assert.equal(parts.map(s => s.text).join(''), long);
assert.ok(!buildStudySource('diagram ![sample](data:image/png;base64,SGVsbG8=)').sections[0].text.includes('SGVsbG8'));
console.log('Study source checks passed');
