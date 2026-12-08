import assert from 'node:assert/strict';
import { build } from 'esbuild';

let readSource;
globalThis.__outlineCoreExtract = attachment => readSource(attachment);
const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/document-outline.ts';
  export * from './src/lib/document-outline-cache.ts';
  export * from './src/lib/document-outline-navigation.ts';
  export { docxChapterAddress } from './src/lib/docx-ruler-navigation.ts';
  export { overviewRulerMarks, visibleOverviewRulerMarks, documentChapterMarks, rulerChapterExcerpt, remapOverviewRulerHandle } from './src/lib/overview-ruler.ts';
  export { buildIncomingContext, upstreamFingerprint } from './src/store/context-builder.ts';
  export { resolveEdgeAnchors } from './src/lib/edge-anchors.ts';
` }, bundle: true, platform: 'node', format: 'esm', define: { 'import.meta.env': '{}' }, loader: { '.css': 'text' }, write: false,
plugins: [{ name: 'mock-local-outline-source', setup(builder) {
  builder.onResolve({ filter: /^\.\/document-outline-source$/ }, () => ({ path: 'outline-source', namespace: 'mock' }));
  builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
    contents: 'export const extractDocumentOutline = attachment => globalThis.__outlineCoreExtract(attachment);', loader: 'js',
  }));
} }], });
const {
  documentOutlineSourceKey, isDocumentOutlineCurrent, documentChapterRanges, validateDocumentChapters,
  documentChapterAnchorKey, documentOutlineBlockRelocations, documentOutlineChapterRelocations,
  reconcileDocumentChapters, buildDocumentOutline, refreshDocumentOutline, savedDocumentOutline, projectedDocumentChapterOffset,
  docxChapterAddress,
  overviewRulerMarks, visibleOverviewRulerMarks, documentChapterMarks, rulerChapterExcerpt, remapOverviewRulerHandle,
  buildIncomingContext, upstreamFingerprint,
  resolveEdgeAnchors,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const blocks = [
  { id: 'intro', text: 'Unrelated preface.' },
  { id: 'one', text: '第一章 方法', nativeBlockId: 'native-one', headingLevel: 1 },
  { id: 'one-body', text: 'First chapter evidence.' },
  { id: 'detail', text: '细节', nativeBlockId: 'native-detail', headingLevel: 2 },
  { id: 'detail-body', text: 'Evidence inside the section.' },
  { id: 'uncertain', text: 'A doubtful chapter-like line' },
  { id: 'uncertain-body', text: 'This still belongs to the confirmed chapter.' },
  { id: 'two', text: '第二章 结论', nativeBlockId: 'native-two', headingLevel: 1 },
  { id: 'two-body', text: 'Separate conclusion.' },
];
const chapter = (id, startBlockId, title, depth = 1) => ({ id, startBlockId, title, depth, source: 'native' });
const chapters = [
  chapter('chapter-one', 'one', '第一章 方法'), chapter('section-detail', 'detail', '细节', 2),
  { ...chapter('pending', 'uncertain', 'A doubtful chapter-like line'), source: 'ai', confidence: .6, enabled: false },
  chapter('chapter-two', 'two', '第二章 结论'),
];
const baseFile = { id: 'doc/%中文', name: 'Paper.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 100, content: 'ORIGINAL_BINARY_MUST_NOT_ENTER_CONTEXT', extractedText: '# Unrelated projection\n\nProjection offsets differ.' };
const outline = { version: 1, sourceKey: documentOutlineSourceKey(baseFile), blocks, chapters,
  updatedAt: '2026-01-01T00:00:00.000Z' };
const file = { ...baseFile, documentOutline: outline };
const base = { question: '', response: '', attachments: [], highlights: [] };
const data = { ...base, stepKind: 'file', attachments: [file] };

assert.deepEqual(validateDocumentChapters(blocks, chapters), []);
const ranges = documentChapterRanges(outline);
assert.deepEqual(ranges.map(range => range.chapter.id), ['chapter-one', 'section-detail', 'chapter-two']);
assert.match(ranges[0].text, /Evidence inside the section/);
assert.match(ranges[0].text, /This still belongs to the confirmed chapter/,
  'A pending disabled candidate cannot truncate a confirmed chapter reference');
assert.doesNotMatch(ranges[0].text, /Unrelated preface|Separate conclusion/);
assert.match(ranges[1].text, /^细节\n\nEvidence inside the section/);
assert.match(ranges[1].text, /This still belongs/);
assert.equal(ranges[2].text, '第二章 结论\n\nSeparate conclusion.');
assert.equal(documentChapterRanges(outline, { includeDisabled: true }).length, 4, 'The editor can preview pending candidates separately');
assert.deepEqual(validateDocumentChapters(blocks, [{ ...chapters[0], depth: 9 }]), []);
assert.ok(validateDocumentChapters(blocks, [{ ...chapters[0], depth: 10 }]).includes('invalid-depth'));
assert.ok(validateDocumentChapters(blocks, [{ ...chapters[0], startBlockId: 'missing' }]).includes('unknown-start'));
assert.ok(validateDocumentChapters(blocks, [{ ...chapters[0], endBlockId: 'intro' }]).includes('invalid-range'));
assert.ok(validateDocumentChapters(blocks, [chapters[0], { ...chapters[0], id: 'duplicate-boundary' }]).includes('duplicate-start'));
assert.ok(validateDocumentChapters(blocks, [
  { ...chapters[0], endBlockId: 'detail-body' }, chapters[1], chapters[3],
]).includes('overlap'), 'A child cannot run past an explicitly shortened parent');
assert.equal(documentChapterRanges({ blocks, chapters: [{ ...chapters[0], endBlockId: 'detail' }] })[0].text,
  '第一章 方法\n\nFirst chapter evidence.', 'An explicit end block is excluded from the quote');
assert.deepEqual(ranges.map(range => [range.startOffset, range.endOffset]), [[0, 0], [0, 0], [0, 0]],
  'Legacy block boundaries retain zero offsets and their exclusive end-block meaning');

// Multiple real references can begin in one original paragraph. Keep its
// bytes, Unicode characters, native identity and block array intact.
const inlineText = '序言不引用。方法甲说明😀，需要核对。细节甲的原文。方法乙说明。结论独立。';
const inlineBlocks = [
  { id: 'inline', nativeBlockId: 'native-inline', text: inlineText },
  { id: 'inline-tail', nativeBlockId: 'native-tail', text: '尾注属于末项。' },
];
const inlineAt = text => inlineText.indexOf(text);
const inlineChapter = (id, label, startOffset, depth = 1, extra = {}) => ({
  id, title: label, depth, kind: 'logical', source: 'manual', startBlockId: 'inline', startOffset, ...extra,
});
const inlineChapters = [
  inlineChapter('method-a', '方法', inlineAt('方法甲')),
  inlineChapter('method-a-first', '起始说明', inlineAt('方法甲'), 2),
  inlineChapter('method-a-detail', '细节', inlineAt('细节甲'), 2),
  inlineChapter('method-b', '方法', inlineAt('方法乙')),
  inlineChapter('conclusion', '结论', inlineAt('结论')),
];
const inlineOutline = buildDocumentOutline(inlineBlocks, [...inlineChapters].reverse(), documentOutlineSourceKey(baseFile));
const inlineRanges = documentChapterRanges(inlineOutline);
assert.equal(inlineOutline.blocks, inlineBlocks, 'Offset support never splits or rewrites the saved body blocks');
assert.deepEqual(inlineRanges.map(range => range.chapter.id), inlineChapters.map(item => item.id),
  'Structures sort by block, then offset, then parent depth, independent of input order');
assert.deepEqual(validateDocumentChapters(inlineBlocks, inlineChapters), []);
assert.equal(inlineRanges[0].text, inlineText.slice(inlineAt('方法甲'), inlineAt('方法乙')));
assert.equal(inlineRanges[1].text, inlineText.slice(inlineAt('方法甲'), inlineAt('细节甲')));
assert.equal(inlineRanges[2].text, inlineText.slice(inlineAt('细节甲'), inlineAt('方法乙')));
assert.equal(inlineRanges[3].text, inlineText.slice(inlineAt('方法乙'), inlineAt('结论')));
assert.equal(inlineRanges[4].text, `${inlineText.slice(inlineAt('结论'))}\n\n尾注属于末项。`);
assert.deepEqual(inlineRanges[0] && [inlineRanges[0].startBlock, inlineRanges[0].startOffset, inlineRanges[0].endBlock, inlineRanges[0].endOffset],
  [0, inlineAt('方法甲'), 0, inlineAt('方法乙')], 'A same-paragraph range reports the real containing end block and offset');
assert.deepEqual([inlineRanges.at(-1).endBlock, inlineRanges.at(-1).endOffset], [inlineBlocks.length, 0],
  'Automatic document end keeps the legacy block-count sentinel');
assert.notEqual(documentChapterAnchorKey(inlineChapters[0]), documentChapterAnchorKey(inlineChapters[1]),
  'A parent and first child at the same character have separate structure addresses');
assert.notEqual(documentChapterAnchorKey(inlineChapters[0]), documentChapterAnchorKey(inlineChapters[3]),
  'Repeated labels in one paragraph are identified by position, not title');
assert.equal(documentChapterAnchorKey(chapters[0]), documentChapterAnchorKey({ ...chapters[0], startOffset: 0 }));

const explicitInline = { ...inlineChapters[0], endBlockId: 'inline', endOffset: inlineAt('细节甲') };
assert.deepEqual(validateDocumentChapters(inlineBlocks, [explicitInline]), []);
assert.equal(documentChapterRanges({ blocks: inlineBlocks, chapters: [explicitInline] })[0].text, inlineRanges[1].text,
  'An explicit exclusive end inside the start paragraph quotes only the chosen segment');
const intoTail = { ...inlineChapters[4], endBlockId: 'inline-tail', endOffset: 2 };
const intoTailRange = documentChapterRanges({ blocks: inlineBlocks, chapters: [intoTail] })[0];
assert.equal(intoTailRange.end, inlineText.length + 2 + 2, 'Cross-block offsets use the canonical two-newline separator');
assert.equal(intoTailRange.text, `${inlineText.slice(inlineAt('结论'))}\n\n尾注`);
assert.deepEqual([intoTailRange.endBlock, intoTailRange.endOffset], [1, 2]);
assert.ok(validateDocumentChapters(inlineBlocks, [inlineChapters[0], { ...inlineChapters[0], id: 'same-depth-copy' }]).includes('duplicate-start'));
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...inlineChapters[0], kind: 'summary' }]).includes('invalid-kind'));
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...inlineChapters[0], endOffset: 0 }]).includes('invalid-range'),
  'An end offset cannot silently attach to an automatic boundary');
for (const offset of [-1, .5, inlineText.length + 1, NaN, Infinity, '2', null]) {
  assert.ok(validateDocumentChapters(inlineBlocks, [{ ...inlineChapters[0], startOffset: offset }]).includes('invalid-offset'));
  assert.ok(validateDocumentChapters(inlineBlocks, [{ ...explicitInline, endOffset: offset }]).includes('invalid-offset'));
}
const insideEmoji = inlineAt('😀') + 1;
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...inlineChapters[0], startOffset: insideEmoji }]).includes('invalid-offset'));
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...explicitInline, endOffset: insideEmoji }]).includes('invalid-offset'));
assert.deepEqual(validateDocumentChapters(inlineBlocks, [{ ...explicitInline, startOffset: insideEmoji - 1, endOffset: insideEmoji + 1 }]), [],
  'A full supplementary Unicode character is an addressable nonempty range');
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...explicitInline, endOffset: inlineChapters[0].startOffset }]).includes('invalid-range'));
assert.ok(validateDocumentChapters(inlineBlocks, [explicitInline, inlineChapters[1], inlineChapters[2], inlineChapters[3]]).includes('overlap'),
  'A child must fit its parent even when it starts exactly after a shortened explicit parent');
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...inlineChapters[0], endBlockId: 'inline', endOffset: inlineAt('结论') }, inlineChapters[3]]).includes('overlap'),
  'Two same-depth ranges cannot cross inside one paragraph');
const separatorOnly = [inlineChapter('separator-only', '空范围', inlineText.length),
  { ...chapter('tail-start', 'inline-tail', '尾注'), startOffset: 0 }];
assert.ok(validateDocumentChapters(inlineBlocks, separatorOnly).includes('invalid-range'));
assert.equal(documentChapterRanges({ blocks: inlineBlocks, chapters: separatorOnly }).length, 1,
  'The two separator newlines are never exposed as a valid reference');
assert.ok(validateDocumentChapters(inlineBlocks, [{ ...chapter('past-end', 'inline-tail', '空范围'), startOffset: inlineBlocks[1].text.length }]).includes('invalid-range'));
assert.equal(JSON.parse(JSON.stringify(inlineOutline)).chapters[2].startOffset, inlineChapters[2].startOffset,
  'Portable outlines retain logical kind and exact offsets without changing version 1');

for (const type of [baseFile.type, 'application/pdf']) {
  const inlineFileBase = { ...baseFile, id: 'inline-file', type, name: type === 'application/pdf' ? 'inline.pdf' : 'inline.docx' };
  const inlineFile = { ...inlineFileBase, documentOutline: { ...inlineOutline, sourceKey: documentOutlineSourceKey(inlineFileBase) } };
  const inlineData = { ...base, stepKind: 'file', attachments: [inlineFile] };
  const inlineMarks = documentChapterMarks(inlineFile);
  assert.equal(inlineMarks.length, inlineChapters.length, 'Every inline structure has its own ruler handle');
  assert.equal(new Set(inlineMarks.map(mark => mark.id)).size, inlineChapters.length);
  const inlineSource = { id: 'inline-source', data: inlineData };
  const inlineTarget = { id: 'inline-target', data: { ...base, question: 'Explain only this region.' } };
  for (const [index, mark] of inlineMarks.entries()) {
    assert.equal(rulerChapterExcerpt(inlineData, mark.id), inlineRanges[index].text);
    const inlineEdge = { id: 'inline-reference', source: inlineSource.id, target: inlineTarget.id, sourceHandle: mark.id,
      data: { isCrossLink: true, chapterHandle: mark.id } };
    const inlineContext = buildIncomingContext(inlineTarget.id, [inlineSource, inlineTarget], [inlineEdge]);
    assert.equal(inlineContext.messages.filter(message => message.canvasSource?.chapterHandle).map(message => message.content).join('\n'),
      `[Reference]\n${inlineRanges[index].text}`, 'The model receives the exact same-paragraph range, never the whole source block');
  }
  assert.doesNotMatch(rulerChapterExcerpt(inlineData, inlineMarks[0].id), /序言不引用|方法乙|结论独立|尾注/);
}

const marks = overviewRulerMarks(data);
assert.equal(marks.length, 3, 'Native headings render even without a single highlight');
assert.deepEqual(marks.map(mark => mark.chapter.kind), ['chapter', 'section', 'chapter']);
assert.equal(marks[0].documentAnchor.blockId, 'native-one');
assert.equal(marks[0].documentAnchor.text, '第一章 方法');
assert.equal(rulerChapterExcerpt(data, marks[0].id), ranges[0].text);
assert.equal(rulerChapterExcerpt(data, marks[1].id), ranges[1].text);
assert.doesNotMatch(rulerChapterExcerpt(data, marks[0].id), /ORIGINAL_BINARY|Unrelated projection/,
  'Every excerpt uses the canonical saved blocks, never a second text projection');
assert.ok(marks[0].fraction < marks[1].fraction && marks[1].fraction < marks[2].fraction);
const renamed = { ...file, documentOutline: { ...outline, chapters: chapters.map(item => item.id === 'chapter-one'
  ? { ...item, title: 'My renamed chapter', source: 'manual' } : item) } };
assert.equal(documentChapterMarks(renamed)[0].id, marks[0].id, 'Renaming a chapter preserves its wire endpoint');
assert.equal(documentChapterMarks(renamed)[0].documentAnchor.text, '第一章 方法', 'A renamed label is not used as a jump destination');
const duplicate = { ...file, id: 'copy/文件' };
assert.deepEqual(documentChapterMarks(duplicate).map(mark => mark.id), marks.map(mark =>
  remapOverviewRulerHandle(mark.id, new Map([[file.id, duplicate.id]]), new Map())));
assert.equal(isDocumentOutlineCurrent(JSON.parse(JSON.stringify(file))), true, 'Saved indices survive a portable JSON round trip');
assert.equal(documentOutlineSourceKey({ ...file, name: 'Renamed.docx', documentFrozen: true, documentHighlights: [{ id: 'new' }] }), outline.sourceKey,
  'Reading mode, name, and highlighter changes do not invalidate a saved body');
assert.notEqual(documentOutlineSourceKey({ ...file, editedDocxRevision: 'next-revision' }), outline.sourceKey);

const pdfBase = { ...baseFile, id: 'pdf', name: 'paper.pdf', type: 'application/pdf', numPages: 4 };
const pdf = { ...pdfBase, documentOutline: { ...outline, sourceKey: documentOutlineSourceKey(pdfBase),
  blocks: blocks.map((block, index) => ({ ...block, page: index < 7 ? 1 : 4, y: index < 7 ? index / 10 : .2 })) } };
const pdfMarks = documentChapterMarks(pdf);
assert.equal(pdfMarks[0].page, 1);
assert.equal(pdfMarks.at(-1).page, 4);
assert.equal(pdfMarks.at(-1).fraction, .8, 'PDF positions use actual page and page-local geometry');

const source = { id: 'document', data };
const target = { id: 'question', data: { ...base, question: 'Explain this section.' } };
const edge = { id: 'section-reference', source: source.id, target: target.id, sourceHandle: marks[1].id,
  data: { isCrossLink: true, chapterHandle: marks[1].id } };
const context = buildIncomingContext(target.id, [source, target], [edge]);
const references = context.messages.filter(message => message.canvasSource?.chapterHandle).map(message => message.content).join('\n');
assert.equal(references, `[Reference]\n${ranges[1].text}`);
assert.doesNotMatch(references, /First chapter evidence|Separate conclusion|ORIGINAL_BINARY|Unrelated projection/);
assert.deepEqual(context.images, [], 'A section reference does not accidentally add every document image');
const oldFingerprint = upstreamFingerprint(target.id, [source, target], [edge]);
for (const toggle of ['overviewRulerHidden', 'overviewChaptersHidden']) {
  const hiddenData = { ...data, [toggle]: true };
  assert.deepEqual(visibleOverviewRulerMarks(hiddenData), [], `${toggle} hides the chapter ruler visually`);
  assert.equal(rulerChapterExcerpt(hiddenData, marks[1].id), ranges[1].text, 'Visibility does not change saved quotation ranges');
  assert.equal(upstreamFingerprint(target.id, [{ ...source, data: hiddenData }, target], [edge]), oldFingerprint,
    'Closing a ruler must never disconnect a chapter reference or alter the model context');
}
const hiddenChapter = { ...file, documentOutline: { ...outline, chapters: chapters.map(item => item.id === 'section-detail'
  ? { ...item, hidden: true } : item) } };
const hiddenChapterData = { ...data, attachments: [hiddenChapter] };
assert.equal(visibleOverviewRulerMarks(hiddenChapterData).length, 2);
assert.equal(rulerChapterExcerpt(hiddenChapterData, marks[1].id), ranges[1].text, 'A hidden chapter remains a confirmed boundary and reference');
const highlightedData = { ...data, attachments: [{ ...file, documentHighlights: [{ id: 'highlight', text: 'First chapter evidence.', color: 'yellow', fraction: .3 }] }] };
assert.equal(visibleOverviewRulerMarks({ ...highlightedData, overviewChaptersHidden: true }).length, 1,
  'Hiding chapter markers leaves highlight markers available');
assert.equal(visibleOverviewRulerMarks({ ...highlightedData, overviewHighlightsHidden: true }).length, 3,
  'Hiding highlight markers leaves chapter markers available');
for (const levels of [[], [1], [2], [1, 2], [3, 9]]) {
  const filteredData = { ...data, overviewChapterLevels: levels };
  assert.deepEqual(visibleOverviewRulerMarks(filteredData).map(mark => mark.id),
    marks.filter(mark => levels.includes(mark.chapter.depth)).map(mark => mark.id));
  assert.equal(rulerChapterExcerpt(filteredData, marks[1].id), ranges[1].text,
    'Level selection is a display setting and leaves a filtered section reference active');
  assert.equal(upstreamFingerprint(target.id, [{ ...source, data: filteredData }, target], [edge]), oldFingerprint);
  assert.deepEqual(buildIncomingContext(target.id, [{ ...source, data: filteredData }, target], [edge]), context,
    'Hiding any combination of heading depths does not change the downstream model context');
}
assert.equal(visibleOverviewRulerMarks({ ...highlightedData, overviewChapterLevels: [] }).length, 1,
  'An empty level selection hides all structure tags while preserving the independent highlight');
assert.deepEqual(visibleOverviewRulerMarks({ ...highlightedData, overviewChapterLevels: [], overviewHighlightsHidden: true }), []);
assert.equal(visibleOverviewRulerMarks({ ...highlightedData, overviewChapterLevels: [2], overviewChaptersHidden: true }).length, 1,
  'The chapter layer master switch still overrides an individual level selection');
assert.deepEqual(visibleOverviewRulerMarks({ ...hiddenChapterData, overviewChapterLevels: [2] }), [],
  'Selecting a level does not override a chapter that was individually hidden');
assert.deepEqual(JSON.parse(JSON.stringify({ ...data, overviewChapterLevels: [] })).overviewChapterLevels, [],
  'Portable JSON preserves an intentionally empty selection rather than restoring all levels');

const levelBlocks = Array.from({ length: 9 }, (_, index) => [
  { id: `level-${index + 1}`, text: `Heading at depth ${index + 1}` },
  { id: `level-body-${index + 1}`, text: `Evidence at depth ${index + 1}` },
]).flat();
const levelChapters = Array.from({ length: 9 }, (_, index) => chapter(`level-chapter-${index + 1}`, `level-${index + 1}`,
  `Heading at depth ${index + 1}`, index + 1));
for (const type of [baseFile.type, 'application/pdf']) {
  const levelBase = { ...baseFile, type, name: type === 'application/pdf' ? 'levels.pdf' : 'levels.docx' };
  const levelFile = { ...levelBase, documentOutline: { ...outline, blocks: levelBlocks, chapters: levelChapters,
    sourceKey: documentOutlineSourceKey(levelBase) } };
  const levelData = { ...base, stepKind: 'file', attachments: [levelFile] };
  const allLevelMarks = overviewRulerMarks(levelData);
  assert.deepEqual(allLevelMarks.map(mark => mark.chapter.depth), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(visibleOverviewRulerMarks(levelData), allLevelMarks, 'Existing documents without the new field show every depth');
  const originalOutline = JSON.stringify(levelFile.documentOutline);
  for (let bits = 0; bits < 512; bits++) {
    const levels = Array.from({ length: 9 }, (_, index) => index + 1).filter(level => bits & (1 << (level - 1)));
    const filtered = { ...levelData, overviewChapterLevels: levels };
    assert.deepEqual(visibleOverviewRulerMarks(filtered).map(mark => mark.chapter.depth), levels,
      'All 512 independent depth selections work for saved DOCX and PDF outlines');
    assert.deepEqual(overviewRulerMarks(filtered), allLevelMarks, 'Display filtering never changes a native range or chapter identity');
  }
  assert.equal(JSON.stringify(levelFile.documentOutline), originalOutline, 'Depth filtering does not mutate the saved outline');
}
const geometrySource = { ...source, position: { x: 0, y: 0 }, width: 400, height: 300 };
const geometryTarget = { ...target, position: { x: 700, y: 0 }, width: 400, height: 300 };
const visibleAnchor = resolveEdgeAnchors(edge, [geometrySource, geometryTarget]);
assert.equal(visibleAnchor.sourceHandle, marks[1].id);
const hiddenAnchor = resolveEdgeAnchors(edge, [{ ...geometrySource, data: { ...data, overviewRulerHidden: true } }, geometryTarget]);
assert.match(hiddenAnchor.sourceHandle, /^out-/, 'An existing wire falls back to a visible node port when the ruler is closed');
assert.equal(edge.data.chapterHandle, marks[1].id, 'Geometry fallback never rewrites the saved chapter reference');
assert.match(resolveEdgeAnchors(edge, [{ ...geometrySource, data: { ...data, overviewChapterLevels: [1] } }, geometryTarget]).sourceHandle,
  /^out-/, 'A wire from a filtered level uses a regular geometric port while retaining chapter provenance');
assert.deepEqual(resolveEdgeAnchors(edge, [geometrySource, geometryTarget]), visibleAnchor,
  'Reopening the ruler returns the existing wire to the same chapter endpoint');
const changedBody = { ...file, documentOutline: { ...outline, blocks: blocks.map(block => block.id === 'detail-body'
  ? { ...block, text: 'Revised section evidence.' } : block) } };
const changedSource = { ...source, data: { ...data, attachments: [changedBody] } };
assert.notEqual(upstreamFingerprint(target.id, [changedSource, target], [edge]), oldFingerprint);
const staleFile = { ...file, editedDocxRevision: 'changed-source-without-reindexing' };
assert.equal(isDocumentOutlineCurrent(staleFile), false);
const staleSource = { ...source, data: { ...data, attachments: [staleFile] } };
assert.deepEqual(overviewRulerMarks(staleSource.data), []);
assert.equal(rulerChapterExcerpt(staleSource.data, marks[1].id), undefined);
const staleContext = buildIncomingContext(target.id, [staleSource, target], [edge]);
assert.ok(staleContext.messages.every(message => !message.canvasSource?.chapterHandle), 'A stale link cannot read guessed or old document offsets');
assert.ok(staleContext.sources.every(item => item.refSourceId !== source.id), 'A missing chapter never falls back to the whole document');

const currentExtraction = { ...outline, sourceKey: 'new-source-key', blocks: blocks.map(block => block.id === 'detail-body'
  ? { ...block, text: 'Changed saved body.' } : block), chapters: [chapters[0], chapters[1], chapters[3]] };
const userManaged = { ...outline, managed: true, chapters: [chapters[0], chapters[3]], model: 'test/model' };
const refreshed = refreshDocumentOutline(userManaged, currentExtraction);
assert.deepEqual(refreshed.chapters.map(item => item.id), ['chapter-one', 'chapter-two'],
  'A native heading explicitly removed by the user cannot reappear after a body save');
assert.equal(refreshed.sourceKey, 'new-source-key');
assert.equal(refreshed.model, 'test/model');
assert.deepEqual(refreshDocumentOutline({ ...outline, managed: true, chapters: [] }, currentExtraction).chapters, [],
  'An intentionally empty managed outline remains empty');
const importedNativeIds = new Map(blocks.map(block => [block.id, `saved-native:${block.id}`]));
const afterFirstNativeSave = { ...currentExtraction,
  blocks: blocks.map(block => ({ ...block, id: importedNativeIds.get(block.id) })),
  chapters: currentExtraction.chapters.map(item => ({ ...item, id: `new-${item.id}`, startBlockId: importedNativeIds.get(item.startBlockId) })),
};
const firstSaveRebase = refreshDocumentOutline(userManaged, afterFirstNativeSave);
assert.deepEqual(firstSaveRebase.chapters.map(item => item.id), userManaged.chapters.map(item => item.id),
  'The first native save can add paragraph IDs without changing a confirmed chapter wire');
assert.deepEqual(firstSaveRebase.chapters.map(item => item.startBlockId), userManaged.chapters.map(item => importedNativeIds.get(item.startBlockId)));
const renamedNative = refreshDocumentOutline({ ...outline, chapters: [chapters[0]] }, { ...currentExtraction,
  blocks: blocks.map(block => block.id === 'one' ? { ...block, text: 'First chapter renamed in the document' } : block),
  chapters: [{ ...chapters[0], title: 'First chapter renamed in the document', depth: 2 }],
});
assert.equal(renamedNative.chapters[0].title, 'First chapter renamed in the document', 'Unmanaged native headings follow source edits');
assert.equal(renamedNative.chapters[0].id, chapters[0].id);

const inlineManaged = { ...inlineOutline, managed: true, managementRevision: 'inline-user-apply', model: 'test/logical' };
const shiftedInlineBlocks = [{ id: 'new-preface', text: 'A new paragraph before the unchanged body.' },
  ...inlineBlocks.map(block => ({ ...block, id: `saved:${block.id}` }))];
const shiftedInline = { ...inlineOutline, sourceKey: 'inline-source-after-prefix', blocks: shiftedInlineBlocks,
  chapters: [...inlineChapters].reverse().map((item, index) => ({ ...item, id: `fresh-inline-${index}`, startBlockId: 'saved:inline' })) };
const movedInline = refreshDocumentOutline(inlineManaged, shiftedInline);
assert.ok(movedInline);
assert.deepEqual(movedInline.chapters.map(item => item.id), inlineChapters.map(item => item.id));
assert.deepEqual(movedInline.chapters.map(item => item.startOffset), inlineChapters.map(item => item.startOffset),
  'An unchanged paragraph can move while its interior UTF-16 addresses stay exact');
assert.equal(movedInline.managementRevision, 'inline-user-apply');
assert.equal(documentChapterRanges(movedInline)[0].text, inlineRanges[0].text);
assert.equal(documentChapterRanges(movedInline)[0].start, shiftedInlineBlocks[0].text.length + 2 + inlineRanges[0].start);
const inlinePreferences = { ...inlineOutline, chapters: inlineChapters.map((item, index) => ({ ...item,
  hidden: index === 0, enabled: index !== 1 })) };
const refreshedInline = refreshDocumentOutline(inlinePreferences, shiftedInline);
assert.deepEqual(refreshedInline.chapters.map(item => [item.id, item.startOffset, item.hidden, item.enabled]),
  inlinePreferences.chapters.map(item => [item.id, item.startOffset, item.hidden, item.enabled]),
  'Unmanaged refresh keys preferences by the exact inline identity, including a coincident parent and child');
const repeatedInline = reconcileDocumentChapters(inlineChapters, shiftedInline.chapters, shiftedInline.blocks, inlineBlocks);
assert.deepEqual(repeatedInline.map(item => item.id), inlineChapters.map(item => item.id),
  'Reordered candidates with repeated logical labels keep their own same-paragraph wire IDs');

const changedDepths = reconcileDocumentChapters(inlineChapters.slice(0, 2), [
  { ...inlineChapters[0], depth: 3, title: 'Renamed while changing depth' },
  { ...inlineChapters[1], depth: 1 },
], inlineBlocks, inlineBlocks);
assert.deepEqual(changedDepths.map(item => [item.id, item.depth]), [['method-a-first', 1], ['method-a', 3]],
  'Explicit manual IDs survive a coincident parent/child depth change without swapping their references');
assert.equal(changedDepths.find(item => item.id === 'method-a').kind, 'logical', 'Renaming keeps the structure kind');
assert.equal(reconcileDocumentChapters([inlineChapters[2]], [{ ...inlineChapters[2], id: 'fresh-depth', depth: 3 }], inlineBlocks, inlineBlocks)[0].id,
  inlineChapters[2].id, 'A single verified structure may change depth without changing its reference ID');
const reservedManualId = reconcileDocumentChapters(inlineChapters.slice(0, 2), [
  { ...inlineChapters[1], id: 'new-unknown-parent', depth: 1 }, { ...inlineChapters[0], depth: 3 },
], inlineBlocks, inlineBlocks);
assert.equal(reservedManualId.find(item => item.depth === 3).id, 'method-a');
assert.notEqual(reservedManualId.find(item => item.depth === 1).id, 'method-a',
  'A new positional candidate cannot claim an ID reserved for an explicitly edited structure');

const changedInterior = { ...inlineOutline, sourceKey: 'inline-changed-inside',
  blocks: inlineBlocks.map(block => block.id === 'inline' ? { ...block, text: `${block.text}新增原文。` } : block) };
assert.ok(!documentOutlineChapterRelocations(inlineChapters, inlineBlocks, changedInterior.blocks).has('method-a'),
  'A native paragraph ID cannot certify an interior offset after its text changes');
assert.equal(refreshDocumentOutline(inlineManaged, changedInterior), undefined,
  'Changed source paragraphs leave managed interior ranges stale for explicit review');
const reidentifiedInterior = reconcileDocumentChapters(inlineChapters, inlineChapters, changedInterior.blocks, inlineBlocks);
assert.ok(reidentifiedInterior.every(item => !inlineChapters.some(old => old.id === item.id)),
  'Fresh recognition cannot revive old wire identities merely by reusing numeric offsets in a changed paragraph');
const otherParagraphChanged = { ...inlineOutline, sourceKey: 'tail-only-change',
  blocks: inlineBlocks.map(block => block.id === 'inline-tail' ? { ...block, text: 'A changed tail after the same anchors.' } : block) };
assert.equal(refreshDocumentOutline(inlineManaged, otherParagraphChanged).chapters[0].id, 'method-a',
  'An edit outside the source anchor paragraph does not discard verified interior identities');

const manualEnd = { ...inlineChapter('manual-end', '手工范围', 0), endBlockId: 'inline-tail', endOffset: 2 };
const manualEndOutline = { ...inlineManaged, chapters: [manualEnd] };
assert.equal(refreshDocumentOutline(manualEndOutline, otherParagraphChanged), undefined,
  'A hand-set nonzero end offset also becomes stale when its own source paragraph changes');
assert.notEqual(reconcileDocumentChapters([manualEnd], [manualEnd], otherParagraphChanged.blocks, inlineBlocks)[0].id, manualEnd.id,
  'A changed interior end boundary cannot retain an old reference ID through a stable zero start');
const movedManualEnd = refreshDocumentOutline(manualEndOutline, shiftedInline);
assert.equal(movedManualEnd.chapters[0].endBlockId, 'saved:inline-tail');
assert.equal(movedManualEnd.chapters[0].endOffset, 2, 'Unchanged explicit endpoint text permits exact offset relocation');
assert.equal(refreshDocumentOutline(userManaged, { ...currentExtraction, blocks: blocks.filter(block => block.id !== 'one') }), undefined,
  'A lost start anchor leaves the old index stale for review');
assert.equal(refreshDocumentOutline({ ...userManaged, chapters: [{ ...chapters[0], endBlockId: 'detail' }] },
  { ...currentExtraction, blocks: blocks.filter(block => block.id !== 'detail') }), undefined,
  'A lost explicit end anchor cannot silently widen a quotation');
// Text block IDs include the occurrence of the same content. Removing the
// first duplicate reuses :0 for a different paragraph, unlike a native paraId.
const repeatedBody = [
  { id: 'text:repeat:0', text: 'Repeated' }, { id: 'text:alpha:0', text: 'Alpha body.' },
  { id: 'text:repeat:1', text: 'Repeated' }, { id: 'text:beta:0', text: 'Beta body.' },
];
const repeatedOutline = { ...outline, managed: true, sourceKey: 'repeated-old', blocks: repeatedBody,
  chapters: [chapter('old-first-repeat', 'text:repeat:0', 'Repeated')] };
const removedFirstRepeat = { ...repeatedOutline, sourceKey: 'repeated-new',
  blocks: [repeatedBody[0], repeatedBody[3]], chapters: [chapter('new-repeat', 'text:repeat:0', 'Repeated')] };
assert.equal(refreshDocumentOutline(repeatedOutline, removedFirstRepeat), undefined,
  'A reused content occurrence ID cannot turn a removed first chapter into the surviving second chapter');
const survivingRepeat = refreshDocumentOutline({ ...repeatedOutline,
  chapters: [chapter('old-second-repeat', 'text:repeat:1', 'Repeated')] }, removedFirstRepeat);
assert.equal(survivingRepeat.chapters[0].id, 'old-second-repeat', 'Unique neighboring body text can verify a moved duplicate');
assert.equal(survivingRepeat.chapters[0].startBlockId, 'text:repeat:0');
const swappedRepeats = refreshDocumentOutline(repeatedOutline, { ...removedFirstRepeat,
  blocks: [repeatedBody[0], repeatedBody[3], repeatedBody[2], repeatedBody[1]] });
assert.equal(swappedRepeats?.chapters[0].startBlockId, 'text:repeat:1',
  'Even unchanged duplicate counts cannot override distinctive neighboring body text');
const oldDefaultId = 'native:text:repeat:0';
const reRead = reconcileDocumentChapters([chapter(oldDefaultId, 'text:repeat:0', 'Repeated')],
  [chapter(oldDefaultId, 'text:repeat:0', 'Repeated')], removedFirstRepeat.blocks, repeatedBody);
assert.notEqual(reRead[0].id, oldDefaultId,
  'An unmatched native candidate cannot secretly reuse an old default chapter ID during explicit re-reading');
const reReadBoth = reconcileDocumentChapters([
  chapter(oldDefaultId, 'text:repeat:0', 'Repeated'), chapter('second-wire', 'text:repeat:1', 'Repeated'),
], [chapter(oldDefaultId, 'text:repeat:0', 'Repeated')], removedFirstRepeat.blocks, repeatedBody);
assert.equal(reReadBoth[0].id, 'second-wire', 'Explicit re-reading preserves only the verified surviving heading identity');
const laterBody = [repeatedBody[0], { id: 'text:gamma:0', text: 'A new unrelated chapter body.' }, repeatedBody[2], repeatedBody[3]];
const reReadAgain = reconcileDocumentChapters(reRead, [
  chapter(oldDefaultId, 'text:repeat:0', 'Repeated'), chapter('native:text:repeat:1', 'text:repeat:1', 'Repeated'),
], laterBody, removedFirstRepeat.blocks);
assert.notEqual(reReadAgain[0].id, oldDefaultId, 'A later edit cannot resurrect an older dangling wire through the default native ID');
assert.equal(reReadAgain[1].id, reRead[0].id, 'The verified surviving chapter keeps its wire across multiple edits');
const indistinguishable = [
  { id: 'repeat:0', text: 'Repeat' }, { id: 'body:0', text: 'Same body.' },
  { id: 'repeat:1', text: 'Repeat' }, { id: 'body:1', text: 'Same body.' },
];
assert.ok(!documentOutlineBlockRelocations(indistinguishable, indistinguishable.slice(0, 2)).has('repeat:0'),
  'A neighboring phrase that belonged to both old duplicates cannot identify a surviving paragraph');
const joinedNeighborhood = [
  { id: 'prefix-a', text: 'Prefix A' }, { id: 'repeat:0', text: 'Repeat' }, { id: 'suffix-a', text: 'Suffix A' },
  { id: 'prefix-b', text: 'Prefix B' }, { id: 'repeat:1', text: 'Repeat' }, { id: 'suffix-b', text: 'Suffix B' },
];
const mixedNeighborhood = [joinedNeighborhood[0], joinedNeighborhood[1], joinedNeighborhood[5]];
const collided = documentOutlineBlockRelocations(joinedNeighborhood, mixedNeighborhood);
assert.ok(!collided.has('repeat:0') && !collided.has('repeat:1'),
  'Conflicting old paragraphs cannot each claim the one remaining mixed neighborhood');
const ambiguous = reconcileDocumentChapters([
  chapter('old-a', 'a', 'Repeated'), chapter('old-b', 'b', 'Repeated'),
], [chapter('new-c', 'c', 'Repeated')], [{ id: 'c', text: 'Repeated' }]);
assert.equal(ambiguous[0].id, 'new-c', 'An ambiguous repeated title never borrows an unrelated wire identity');
const sameBodyDuplicateNames = [{ id: 'earlier-name', text: 'Repeated' }, { id: 'later-name', text: 'Repeated' }];
for (const kind of [undefined, 'heading', 'logical']) {
  const earlier = { ...chapter('earlier-wire', 'earlier-name', 'Repeated'), kind };
  const later = { ...chapter('later-candidate', 'later-name', 'Repeated'), kind };
  assert.equal(reconcileDocumentChapters([earlier], [later], sameBodyDuplicateNames)[0].id, 'later-candidate',
    'A unique old and new label in one unchanged body cannot move a reference between different source blocks');
  assert.notEqual(reconcileDocumentChapters([earlier], [{ ...later, id: earlier.id }], sameBodyDuplicateNames)[0].id, earlier.id,
    'Even an accidentally reused candidate ID cannot cross to another same-named source position');
}

// The original DOCX copy can be Markdown while later saves are plain text.
const headingMark = { ...marks[0], documentAnchor: { text: 'Heading text', occurrences: 1, occurrence: 0 } };
assert.equal(projectedDocumentChapterOffset('Heading text\n\nBody.', headingMark), 0);
assert.notEqual(projectedDocumentChapterOffset('# Heading **text**\n\nBody.', headingMark), undefined,
  'A native heading remains navigable in a frozen Markdown projection');
const repeatMark = { ...headingMark, documentAnchor: { text: 'Repeat', occurrences: 2, occurrence: 1 } };
assert.equal(projectedDocumentChapterOffset('Repeat\nA\nRepeat\nB', repeatMark), 9);
assert.equal(projectedDocumentChapterOffset('Repeat\nA\nRepeat\nB\nRepeat\nC', repeatMark), undefined,
  'Changed duplicate counts invalidate ordinal fallback');
assert.equal(projectedDocumentChapterOffset('Repeat\nA', repeatMark), undefined,
  'Removing another identical heading does not make an ambiguous anchor unique');
const mentioned = 'Mention Heading text inside a paragraph.\n\nHeading text\n\nBody.';
assert.equal(projectedDocumentChapterOffset(mentioned, headingMark), mentioned.indexOf('\n\nHeading text') + 2,
  'An in-paragraph mention is not the heading block');
const nativeInstance = { activeEditor: { doc: { extract: async () => ({ blocks: [{ nodeId: 'different-native-id', text: 'Repeat' }] }) } } };
assert.equal(await docxChapterAddress(nativeInstance, file, repeatMark, new AbortController().signal), undefined,
  'A live editor with a removed duplicate cannot reuse an arbitrary remaining paragraph');
const exactNativeMark = { ...repeatMark, documentAnchor: { ...repeatMark.documentAnchor, blockId: 'different-native-id' } };
assert.equal((await docxChapterAddress(nativeInstance, file, exactNativeMark, new AbortController().signal)).blockId, 'different-native-id',
  'A verified native paragraph ID remains authoritative even after duplicate counts change');

// A temporary unavailable vault must not poison every future automatic attempt.
let reads = 0;
readSource = attachment => {
  reads++;
  if (reads === 1) throw new Error('Temporary source unavailable');
  return { ...outline, sourceKey: documentOutlineSourceKey(attachment) };
};
const uncached = { ...baseFile, id: 'cache-retry' };
const pending = savedDocumentOutline(uncached);
assert.equal(savedDocumentOutline(uncached), pending, 'Concurrent mounts share one local extraction');
await assert.rejects(pending, /Temporary source unavailable/);
const retried = await savedDocumentOutline(uncached);
assert.equal(retried.sourceKey, documentOutlineSourceKey(uncached));
assert.equal(reads, 2, 'A failed extraction is retried after the source becomes available');
await savedDocumentOutline(uncached);
assert.equal(reads, 2, 'A successful extraction is reused');

delete globalThis.__outlineCoreExtract;
console.log('PASS document outlines: inline UTF-16 ranges, coincident hierarchy, exact context references, conservative relocation, stable IDs, legacy compatibility, frozen navigation, and extraction retry');
