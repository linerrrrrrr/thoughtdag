// Real DOCX packages and the shared ruler projection, without a native editor
// transport double pretending to provide document geometry.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createEmbeddedFixture } from './fixtures/office-embedded-fixture.mjs';

const dom = new JSDOM();
globalThis.DOMParser = dom.window.DOMParser;
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { createOfficeHighlightIndex } from './src/lib/office-document-highlights.ts';
    export { draftDocxHighlights, subscribeDocxHighlights } from './src/lib/docx-highlight-drafts.ts';
    export { liveDocxRulerData } from './src/lib/docx-ruler-data.ts';
    export { overviewRulerMarks, rulerChapterExcerpt, isChapterRulerHandle } from './src/lib/overview-ruler.ts';
    export { docxReadingMetadata } from './src/lib/document-highlights.ts';
    export { locateOfficePreviewHighlight } from './src/lib/office-preview-navigation.ts';
  ` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
});
const { createOfficeHighlightIndex, draftDocxHighlights, subscribeDocxHighlights, liveDocxRulerData, overviewRulerMarks,
  rulerChapterExcerpt, isChapterRulerHandle, docxReadingMetadata, locateOfficePreviewHighlight } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const snapshot = async (first, second) => {
  const zip = new JSZip();
  const run = (text, color) => `<w:r>${color ? `<w:rPr><w:highlight w:val="${color}"/></w:rPr>` : ''}<w:t>${text}</w:t></w:r>`;
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>
    <w:p w14:paraId="00000001">${run('Repeated passage', first)}</w:p>
    <w:p w14:paraId="00000002">${run('Repeated passage', second)}</w:p>
    <w:p w14:paraId="00000003"><w:pPr><w:shd w:fill="FFFF00"/></w:pPr>${run('Paragraph fill is not a highlight')}</w:p>
    </w:body></w:document>`);
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  return { draftRevision: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('base64') };
};
const plain = await snapshot();
const marked = await snapshot('yellow', 'cyan');
const recolored = await snapshot('green', 'cyan');
const removed = await snapshot(undefined, 'cyan');
const samples = Object.fromEntries(Object.entries({ plain, marked, recolored, removed })
  .map(([key, value]) => [key, { ...value, baseRevision: plain.draftRevision }]));

try {
  const embedded = await createEmbeddedFixture();
  const original = await docxReadingMetadata(embedded.toString('base64'));
  assert.deepEqual(original.docxChapters.map(c => [c.depth, c.text]), [[1, '第一章 实验记录']]);
  assert.deepEqual(original.documentHighlights.map(c => c.text), ['重点结论']);
  const zip = await JSZip.loadAsync(embedded);
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  zip.file('word/styles.xml', `<w:styles xmlns:w="${ns}">
    <w:style w:type="paragraph" w:styleId="custom"><w:basedOn w:val="base"/></w:style>
    <w:style w:type="paragraph" w:styleId="base"><w:name w:val="标题 2"/></w:style>
    <w:style w:type="paragraph" w:styleId="cycle"><w:basedOn w:val="cycle"/></w:style>
  </w:styles>`);
  const paragraph = (text, style = '', level) => `<w:p><w:pPr>
    ${style ? `<w:pStyle w:val="${style}"/>` : ''}
    ${level !== undefined ? `<w:outlineLvl w:val="${level}"/>` : ''}
    </w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  async function indexSections(names, previous) {
    zip.file('word/document.xml', `<w:document xmlns:w="${ns}"><w:body>
      ${paragraph('开篇', '', 0)}${paragraph('正文', 'Heading1', 9)}${paragraph('普通段落', 'cycle')}
      <w:del>${paragraph('已删除', 'Heading1')}</w:del>
      ${names.map(name => paragraph('总计', 'custom') + paragraph(name)).join('')}
      ${paragraph('结论', 'Heading1')}
    </w:body></w:document>`);
    const bytes = await zip.generateAsync({ type: 'arraybuffer' });
    return docxReadingMetadata(bytes, [], previous);
  }
  const imported = await indexSections(['甲组', '乙组']);
  const data = (metadata, copy) => ({ stepKind: 'file', attachments: [{
    id: '书/卷', name: 'chapters.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    contentInVault: true, ...metadata, ...copy,
  }] });
  const initial = data(imported, { extractedText: '# 开篇\n正文\n普通段落\n## 总计\n甲组\n## 总计\n乙组\n# 结论' });
  const ticks = overviewRulerMarks(initial);
  assert.deepEqual(ticks.map(mark => [mark.text, mark.chapter.kind, mark.chapter.depth]), [
    ['开篇', 'chapter', 1], ['总计', 'section', 2], ['总计', 'section', 2], ['结论', 'chapter', 1],
  ]);
  assert.ok(ticks.every(mark => isChapterRulerHandle(mark.id) && mark.documentMarkId));
  assert.equal(new Set(ticks.map(mark => mark.id)).size, 4);
  assert.equal(rulerChapterExcerpt(initial, ticks[2].id), '## 总计\n乙组');
  const moved = await indexSections(['乙组', '甲组'], imported.docxChapters);
  const repeated = await indexSections(['同一首段', '同一首段']);
  const repeatedSave = await indexSections(['同一首段', '同一首段'], repeated.docxChapters);
  assert.deepEqual(repeatedSave.docxChapters, repeated.docxChapters, 'Both neighbors can distinguish identical opening paragraphs');
  const saved = data(moved, { editedText: '开篇\n正文\n普通段落\n总计\n乙组\n总计\n甲组\n结论' });
  assert.equal(overviewRulerMarks(saved)[1].id, ticks[2].id, 'A reordered same-title section keeps its link');
  assert.equal(rulerChapterExcerpt(saved, ticks[2].id), '总计\n乙组');
  assert.equal(rulerChapterExcerpt(saved, ticks[0].id), '开篇\n正文\n普通段落\n总计\n乙组\n总计\n甲组');
  assert.equal(rulerChapterExcerpt(data(moved, { editedText: '开篇\n总计\n结论' }), ticks[2].id), undefined);
  const pdf = (...pages) => ({ numPages: pages.length, getPage: async n => ({
    getTextContent: async () => ({ items: [{ str: pages[n - 1] }] }),
  }) });
  const section = { ...moved.docxChapters[1], fraction: 0 };
  const location = await locateOfficePreviewHighlight(pdf('总计甲组', '新增分页', '页眉 总 计 乙组'), section);
  assert.equal(location?.page, 3, 'Running headers do not obscure the unique following paragraph');
  assert.equal(await locateOfficePreviewHighlight(pdf('总计乙组', '总计乙组'), section), undefined);
  assert.equal(await locateOfficePreviewHighlight(pdf('普通段落总计甲组', '总计乙组'), section), undefined);
  console.log('PASS DOCX heading styles, direct outlines, chapter links, saved excerpts and ambiguous reflow');

  const result = await (async () => {
    const check = (condition, message) => { assert.ok(condition, message); checks.push(message); };
    const checks = [];
    let file = { id: 'office-file', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      name: 'office.docx', content: samples.plain.content, documentHighlights: [] };
    const initial = JSON.stringify(file);
    let publications = 0;
    const stop = subscribeDocxHighlights(() => publications++);
    const index = createOfficeHighlightIndex(file);
    const data = () => ({ stepKind: 'file', question: '', response: '', attachments: [file] });
    const ticks = () => overviewRulerMarks(liveDocxRulerData(data()));

    await index.read(samples.marked, () => true);
    const original = ticks();
    check(original.length === 2 && new Set(original.map(mark => mark.id)).size === 2,
      'Native draft highlighting produces two independent ruler handles for repeated passages');
    check(original[0].color === '#ffff00' && original[1].color === '#00ffff',
      'Word highlight colors reach the shared overview model');
    check(JSON.stringify(file) === initial, 'Indexing a service draft never mutates the canonical attachment');
    const quiet = publications;
    await index.read(samples.marked, () => true);
    check(publications === quiet, 'The same immutable snapshot does not notify the canvas again');

    await index.read(samples.recolored, () => true);
    check(ticks().map(mark => mark.id).join() === original.map(mark => mark.id).join() && ticks()[0].color === '#00ff00',
      'Recoloring preserves both ruler handle identities');
    await index.read(samples.removed, () => true);
    check(ticks().length === 1 && ticks()[0].id === original[1].id,
      'Erasing one repeated passage removes only its own overview handle');
    await index.read(samples.marked, () => true);
    check(ticks().map(mark => mark.id).join() === original.map(mark => mark.id).join(),
      'Undo restores a removed highlight with its original handle');

    const sameIdOtherProject = { ...file };
    const previous = file;
    file = { ...file, name: 'renamed.docx' };
    index.setAttachment(file);
    check(draftDocxHighlights(previous) === undefined && draftDocxHighlights(file)?.length === 2
      && draftDocxHighlights(sameIdOtherProject) === undefined,
      'Metadata updates transfer the overlay without leaking to another project or clone');
    let current = true;
    const stale = index.read(samples.removed, () => current);
    current = false;
    await stale;
    check(ticks().length === 2, 'An invalidated asynchronous snapshot cannot replace the current ruler index');

    const committed = { ...file, content: samples.marked.content, documentHighlights: index.marks() };
    index.saved(committed, samples.marked.draftRevision);
    file = committed;
    check(draftDocxHighlights(previous) === undefined && draftDocxHighlights(file) === undefined
      && ticks().map(mark => mark.id).join() === original.map(mark => mark.id).join(),
      'Explicit save moves the same handles into canonical metadata and removes the draft overlay');
    await index.read({ ...samples.plain, baseRevision: samples.marked.draftRevision }, () => true);
    check(draftDocxHighlights(file)?.length === 0 && ticks().length === 0,
      'Removing every native highlight overrides a nonempty saved index');
    index.dispose();
    check(draftDocxHighlights(file) === undefined && ticks().length === 2,
      'Disposing the draft projection restores canonical overview metadata');
    stop();
    return checks;
  })();
  for (const message of result) console.log('PASS', message);
} finally {
  delete globalThis.DOMParser;
  dom.window.close();
}
