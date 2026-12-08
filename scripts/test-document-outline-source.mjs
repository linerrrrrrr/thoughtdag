import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

globalThis.DOMParser = DOMParser;
globalThis.__outlineTestZip = JSZip;
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/lib/document-outline-source.ts';
    export { outlineText, documentChapterRanges } from './src/lib/document-outline.ts';
    export { markdownChapterMarks } from './src/lib/ruler-chapters.ts';
  ` },
  bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
  plugins: [{ name: 'saved-document-inputs', setup(builder) {
    builder.onResolve({ filter: /^(?:\.\/attachment-vault|\.\/attachments|jszip)$/ }, args => {
      if (!args.importer.endsWith('/document-outline-source.ts')) return;
      return { path: args.path, namespace: 'saved-document-inputs' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'saved-document-inputs' }, args => ({ contents: args.path === 'jszip'
      ? 'export default globalThis.__outlineTestZip;'
      : args.path === './attachments'
        ? 'export async function openPdf() { throw new Error("Unexpected PDF byte read"); }'
        : `export async function loadDocumentContent(a) { return a.editedDocxContent ?? a.content; }
           export async function loadNodePdfFile(a) { return a.pdfFileContent ?? a.content; }` }));
  } }],
});
const { parseDocxOutlineXml, parseTextOutline, parsePdfTextOutline, readPdfOutlineDocument,
  extractDocumentOutline, outlineText, documentChapterRanges, markdownChapterMarks } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const para = 'http://schemas.microsoft.com/office/word/2010/wordml';
const xml = body => `<w:document xmlns:w="${word}" xmlns:w14="${para}"><w:body>${body}</w:body></w:document>`;
const p = (text, properties = '', id = '') => `<w:p${id ? ` w14:paraId="${id}"` : ''}><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const style = (id, properties) => `<w:style w:type="paragraph" w:styleId="${id}">${properties}</w:style>`;
const styles = `<w:styles xmlns:w="${word}">
  ${style('Heading1', '<w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}
  ${style('CustomChapter', '<w:basedOn w:val="Heading1"/>')}
  ${style('CustomSection', '<w:name w:val="Custom"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr>')}
  ${style('Chinese', '<w:name w:val="标题 2"/>')}
  ${style('TOC1', '<w:name w:val="toc 1"/><w:basedOn w:val="Heading1"/>')}
  ${style('LoopA', '<w:basedOn w:val="LoopB"/>')}
  ${style('LoopB', '<w:basedOn w:val="LoopA"/>')}
</w:styles>`;
const properties = id => `<w:pStyle w:val="${id}"/>`;
const body = [
  p('Contents entry', properties('TOC1')),
  p('First chapter', properties('CustomChapter'), 'A1'),
  p('First body'),
  p('First section', properties('CustomSection'), 'A2'),
  '<w:tbl><w:tr><w:tc>' + p('Table text') + '</w:tc></w:tr></w:tbl>',
  p('Second section', properties('Chinese')),
  p('Explicit body', properties('Heading1') + '<w:outlineLvl w:val="9"/>'),
  p('Deep heading', '<w:outlineLvl w:val="8"/>'),
  p('Loop body', properties('LoopA')),
  '<w:del>' + p('Deleted chapter', properties('Heading1')) + '</w:del>',
  p('Second chapter', properties('Heading1'), 'B1'),
].join('');
const parsed = parseDocxOutlineXml(xml(body), styles);
assert.deepEqual(parsed.chapters.map(chapter => [chapter.title, chapter.depth]), [
  ['First chapter', 1], ['First section', 2], ['Second section', 2], ['Deep heading', 9], ['Second chapter', 1],
], 'Inherited, localized and explicit headings work; contents, body overrides and deleted text do not become chapters');
assert.equal(parsed.blocks.find(block => block.text === 'First chapter').nativeBlockId, 'A1');
assert.ok(parsed.blocks.some(block => block.text === 'Table text'), 'Table content remains part of chapter references');
assert.ok(!parsed.blocks.some(block => block.text.includes('Deleted')));
assert.ok(parsed.blocks.some(block => block.text === 'Loop body'), 'A cycle in basedOn never hangs or discards the paragraph');
const strictXml = xml(body).replaceAll(word, 'http://purl.oclc.org/ooxml/wordprocessingml/main');
assert.deepEqual(parseDocxOutlineXml(strictXml, styles.replaceAll(word, 'http://purl.oclc.org/ooxml/wordprocessingml/main')).chapters,
  parsed.chapters, 'Strict OOXML uses the same heading rules');

const duplicate = parseDocxOutlineXml(xml(p('One', properties('Heading1'), 'same') + p('Two', properties('Heading2'), 'same')));
assert.equal(new Set(duplicate.blocks.map(block => block.id)).size, 2);
assert.ok(duplicate.blocks.every(block => !block.nativeBlockId), 'Ambiguous paragraph IDs are not used as native addresses');
const before = parseDocxOutlineXml(xml(p('Chapter', properties('Heading1')) + p('Paragraph')));
const after = parseDocxOutlineXml(xml(p('Inserted paragraph') + p('Chapter', properties('Heading1')) + p('Paragraph')));
assert.equal(after.blocks[1].id, before.blocks[0].id, 'Inserting unrelated paragraphs preserves content-based identities');
assert.equal(after.chapters[0].id, before.chapters[0].id);

const markdown = '# Chapter\n\nBody **emphasis**.\n\n## Detail\n\n```md\n# Example\n```\n\n> # Quoted\n\n#\n\n# Last\n\nLast body.';
const md = parseTextOutline(markdown, { markdown: true });
assert.deepEqual(md.chapters.map(chapter => chapter.title), ['Chapter', 'Detail', 'Last']);
assert.ok(md.blocks.some(block => block.text === 'Body **emphasis**.'), 'Reference text preserves original Markdown');
const legacyMarkdown = { id: 'markdown-file', name: 'chapters.md', type: 'text/markdown', size: 100,
  content: '# Parent One\n\n## Shared title\n\nFirst body\n\n# Parent Two\n\n## Shared title\n\nSecond body' };
const managedMarkdown = await extractDocumentOutline(legacyMarkdown);
const legacyHandles = markdownChapterMarks(legacyMarkdown.content, 'attachment', legacyMarkdown.id).map(mark => mark.id);
assert.deepEqual(managedMarkdown.chapters.map(chapter =>
  `ruler/chapter/${encodeURIComponent(legacyMarkdown.id)}/attachment/${encodeURIComponent(chapter.id)}`), legacyHandles,
  'First chapter management preserves existing Markdown reference handles, including repeated sections under different parents');
const txt = parseTextOutline('Chapter one\nBody\n\nChapter two\nBody');
assert.equal(txt.blocks.length, 4);
assert.equal(txt.chapters.length, 0, 'Plain text remains available for AI without invented native headings');
assert.equal(new Set(txt.blocks.map(block => block.id)).size, 4);

const ocr = parsePdfTextOutline('<!-- tdag-page:1 -->\n\n# First\n\nText\n\n<!-- tdag-page:3 -->\n\n## Next\n\nText');
assert.deepEqual(ocr.blocks.map(block => block.page), [1, 1, 3, 3]);
assert.deepEqual(ocr.chapters.map(chapter => chapter.title), ['First', 'Next']);
assert.ok(ocr.blocks.every(block => !block.text.includes('tdag-page')), 'Page routing comments never enter quoted content');
const repeatedPage = parsePdfTextOutline('<!-- tdag-page:1 -->\n\n# Same\n\n<!-- tdag-page:1 -->\n\n# Same');
assert.equal(new Set(repeatedPage.blocks.map(block => block.id)).size, 2);
assert.deepEqual(repeatedPage.chapters.map(chapter => chapter.startBlockId), repeatedPage.blocks.map(block => block.id));
const invalidPage = parsePdfTextOutline('<!-- tdag-page:99 -->\n\n# Body\n\n<!-- tdag-page:0 -->\n\nText', 3);
assert.ok(invalidPage.blocks.every(block => block.page === undefined), 'Invalid page labels keep readable text without inventing physical navigation');

const item = (str, top, x = 40, hasEOL = true) => ({ str, transform: [12, 0, 0, 12, x, 1000 - top],
  height: 12, width: str.length * 6, hasEOL });
const pageContent = [
  [item('Chapter one', 100), item('Body', 140), item('Detail', 200), item('More body', 240)],
  [],
  [item('Chapter three', 100), item('Last body', 140)],
];
let cleanups = 0;
const pdf = {
  numPages: 3,
  getPage: async number => ({
    getViewport: () => ({ height: 1000, width: 600, convertToViewportPoint: (x, y) => [x, 1000 - y] }),
    getTextContent: async () => ({ items: pageContent[number - 1] }),
    cleanup: () => { cleanups++; },
  }),
  getOutline: async () => [
    { title: 'Chapter one', dest: 'first', items: [{ title: 'Detail', dest: [0, { name: 'XYZ' }, 0, 800, null], items: [] }] },
    { title: 'Scanned chapter', dest: [1, { name: 'Fit' }], items: [] },
    { title: 'Chapter three', dest: [{ num: 9, gen: 0 }, { name: 'Fit' }], items: [] },
    { title: 'Missing destination', dest: 'missing', items: [] },
  ],
  getDestination: async name => name === 'first' ? [0, { name: 'Fit' }] : null,
  getPageIndex: async () => 2,
};
const progress = [];
const original = await readPdfOutlineDocument(pdf, { onProgress: (done, total) => progress.push([done, total]) });
assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
assert.equal(cleanups, 3);
assert.deepEqual(original.chapters.map(chapter => [chapter.title, chapter.depth]), [['Chapter one', 1], ['Detail', 2], ['Chapter three', 1]]);
assert.ok(original.blocks.every(block => block.page !== 2), 'An image-only page is not assigned another page’s text');
assert.equal(original.blocks[0].y, .088);
assert.equal(original.chapters[0].confidence, 1);
const originalRanges = documentChapterRanges(original);
assert.match(originalRanges[0].text, /Detail\n\nMore body/);
assert.doesNotMatch(originalRanges[0].text, /Chapter three/);
const estimated = await readPdfOutlineDocument({ ...pdf, getOutline: async () => [
  { title: 'Unmatched bookmark', dest: [2, { name: 'Fit' }], items: [] },
  { title: 'Another unmatched bookmark', dest: [2, { name: 'Fit' }], items: [] },
] });
assert.equal(estimated.chapters.length, 1, 'A shared page-only destination creates one boundary');
assert.equal(estimated.chapters[0].confidence, .6, 'Page estimates are distinguishable from verified headings');
assert.equal(estimated.chapters[0].enabled, false, 'Estimated page boundaries require explicit confirmation before becoming reference ports');
assert.equal(estimated.blocks.find(block => block.id === estimated.chapters[0].startBlockId).headingLevel, undefined);
const abort = new AbortController();
abort.abort();
await assert.rejects(readPdfOutlineDocument(pdf, { signal: abort.signal }), { name: 'AbortError' });

const archive = new JSZip();
archive.file('word/document.xml', xml(body));
archive.file('word/styles.xml', styles);
const attachment = { id: 'doc', name: 'headings.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 100, content: await archive.generateAsync({ type: 'base64' }) };
const imported = await extractDocumentOutline(attachment);
assert.equal(imported.chapters.length, 5);
assert.match(outlineText(imported), /First chapter\n\nFirst body/);
assert.equal(documentChapterRanges(imported)[0].text.endsWith('Loop body'), true, 'Parent reference includes every nested section before the next chapter');
const savedId = 'authored-wire';
const reopened = await extractDocumentOutline({ ...attachment,
  documentOutline: { ...imported, chapters: imported.chapters.map((chapter, index) => index ? chapter : { ...chapter, id: savedId }) } });
assert.equal(reopened.chapters[0].id, savedId, 'Re-extraction keeps an existing chapter wire identity');
const repeatedFile = { id: 'repeat-md', name: 'repeat.md', type: 'text/markdown', size: 100,
  content: '# Repeated\n\nAlpha body.\n\n# Repeated\n\nBeta body.' };
const repeatedOriginal = await extractDocumentOutline(repeatedFile);
const repeatedSaved = { ...repeatedOriginal, managed: true, chapters: repeatedOriginal.chapters.map((chapter, index) =>
  ({ ...chapter, id: index ? 'old-second-wire' : 'old-first-wire' })) };
const repeatedReRead = await extractDocumentOutline({ ...repeatedFile, editedText: '# Repeated\n\nBeta body.', documentOutline: repeatedSaved });
assert.equal(repeatedReRead.chapters.length, 1);
assert.equal(repeatedReRead.chapters[0].id, 'old-second-wire', 'A source re-read preserves the verified surviving duplicate, never the removed first chapter');
const nativeCollisionId = `native:${repeatedOriginal.blocks[0].id}`;
const firstOnly = { ...repeatedSaved, chapters: [{ ...repeatedSaved.chapters[0], id: nativeCollisionId }] };
const afterDeletion = await extractDocumentOutline({ ...repeatedFile, editedText: '# Repeated\n\nBeta body.', documentOutline: firstOnly });
assert.notEqual(afterDeletion.chapters[0].id, nativeCollisionId,
  'The newly parsed default native ID cannot accidentally revive an unrelated removed chapter wire');
const savedOcr = await extractDocumentOutline({ id: 'scan', name: 'scan.pdf', type: 'application/pdf', size: 100, content: '',
  extractedText: '<!-- tdag-page:2 -->\n\n# Recognized chapter\n\nRecognized body.' });
assert.equal(savedOcr.blocks[0].page, 2, 'OCR text is read without reopening or implicitly recognizing PDF bytes');
assert.equal(savedOcr.chapters[0].title, 'Recognized chapter');
await assert.rejects(extractDocumentOutline({ ...attachment, content: '', contentInVault: true }), /unavailable/);
console.log('PASS DOCX styles, inheritance, strict OOXML, native IDs, Markdown/OCR boundaries, PDF pages and bookmarks, cancellation and saved source integration');
