import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/structure/model';
  export * from './src/lib/structure/allocation';
  export * from './src/lib/structure/preview';
  export * from './src/lib/structure/tree-layout';
  export * from './src/lib/structure/surface';
  export { docxPaperLines } from './src/lib/structure/docx-alignment';
  export { cachedBitmap, pageBitmapKey, requestBitmap } from './src/lib/structure/page-bitmap';
  export * from './src/lib/structure/ribbons';
  export * from './src/lib/structure/ruler';
  export * from './src/lib/structure/conversation';
  export { recognitionChunks, recognitionMessages, parseProposal } from './src/lib/structure/recognize';
  export { chapterLabels } from './src/lib/ruler-glyph';
  export { chapterDiscussion, parseDiscussion, streamingAnswer, resolveTargets, targetOf } from './src/lib/structure/chapter-chat';
  export { RecognitionLog } from './src/lib/structure/recognition-log';
  export { answerWithFigures } from './src/lib/answer-assets';
  export { rulerDisplay, overviewRulerMarks, rulerChapterExcerpt, overviewRulerTicks } from './src/lib/overview-ruler';
` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
  plugins: [{ name: 'local-only', setup(b) {
    b.onResolve({ filter: /\/background-model$/ }, args => args.kind === 'dynamic-import'
      ? { path: args.path, external: true } : null);
  } }] });
const { structureRevision, structureProblem, paragraphs, boundaries, spans, mergeHeadings, relocate, previewCut, editChapter,
  cachedBitmap, pageBitmapKey, requestBitmap,
  chapterLabels, chapterDiscussion, parseDiscussion, streamingAnswer, resolveTargets, targetOf, rulerLabel,
  RecognitionLog, answerWithFigures,
  conversationFile, readConversation, withConversationStructure, structureSource,
  project, textSurface, coveragePath, pointAt, positionAt, paperSurface, docxPaperLines, autoRange, boundary, planTree, frameBranch, ribbons, overviewRulerTicks,
  chapterTree, makeCut, removeChapter, assignPassage, suggestedParent, ownerAt,
  foldedBranches, recognitionChunks, recognitionMessages, parseProposal, rulerDisplay, overviewRulerMarks, rulerChapterExcerpt } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const body = '# 序章　河岸\n\n测量。过桥。\n\n## 树荫\n\n温度差异。🌳\n\n# 复测\n\n按原路线返回。';
const file = { id: '路/线', type: 'text/markdown', name: '路线.md', content: body };
const revision = structureRevision(file);
const rows = paragraphs(body);
const parts = [0, 2, 4].map((i, n) => ({ id: String(n), start: rows[i].start, depth: n === 1 ? 2 : 1,
  title: ['序章 河岸', '树荫', '复测'][n], source: 'file' }));
const index = { version: 1, revision, body, sections: parts };
const withMiddle = patch => ({ ...index, sections: [parts[0], { ...parts[1], ...patch }, parts[2]] });
assert.equal(structureProblem(index), undefined);
assert.deepEqual([...spans(index).values()], [body.length, rows[4].start, rows[4].start]);
const bounded = { ...index, sections: [{ ...parts[0], end: rows[3].start }, ...parts.slice(1)] };
assert.equal(spans(bounded).get('1'), rows[3].start);
assert.equal(structureProblem(bounded), undefined);
assert.equal(structureProblem({ ...bounded, sections: [bounded.sections[0], { ...parts[1], end: rows[4].start }] }), 'structure.overlap');
assert.equal(spans(withMiddle({ disabled: true, depth: 1 })).get('0'), rows[4].start);
assert.equal(structureProblem(withMiddle({ start: 0 })), 'structure.repeatedStart');
assert.equal(structureProblem(withMiddle({ depth: 10 })), 'structure.invalidTitle');
assert.equal(structureProblem(withMiddle({ end: rows[4].start + 1 })), 'structure.overlap');
assert.equal(structureProblem(withMiddle({ end: body.indexOf('🌳') + 1 })), 'structure.invalidRange');
assert.equal(structureProblem(withMiddle({ end: rows[2].start })), 'structure.invalidRange');
assert.deepEqual(boundaries('测量。过桥。'), [0, 3]);
const manual = withMiddle({ title: '保留名称', source: 'manual', end: rows[3].start });
assert.deepEqual(mergeHeadings(manual, [{ ...parts[1], id: 'new' }]), manual.sections);
const moved = relocate(manual, { ...index, body: '前言\n' + body });
assert.equal(moved.sections[1].start, rows[2].start + 3);
assert.equal(moved.sections[1].end, rows[3].start + 3);
assert.equal(relocate(manual, { ...index, body: body + '\n## 树荫' }), undefined);
const data = { stepKind: 'file', response: '', question: '', attachments: [{ ...file, readingStructure: manual }] };
const marks = overviewRulerMarks(data);
assert.equal(marks.length, 3);
assert.equal(marks[1].text, '保留名称');
assert.equal(rulerChapterExcerpt(data, marks[1].id), '## 树荫');
assert.equal(rulerChapterExcerpt(data, marks[0].id), body.slice(0, rows[4].start).trimEnd());
assert.equal(overviewRulerMarks({ ...data, attachments: [{ ...data.attachments[0], content: body + '!' }] }).length, 0);
const masked = { ...data, rulerOptions: { excludedDepths: [2] } };
assert.equal(rulerDisplay(masked).visible.length, 2);
assert.equal(rulerChapterExcerpt(masked, marks[1].id), '## 树荫');
assert.equal(rulerDisplay({ ...data, rulerOptions: { hidden: true } }).visible.length, 0);
assert.ok(rulerDisplay({ ...data, attachments: [{ ...file, readingStructure: withMiddle({ hidden: true }) }] }).hidden.has(marks[1].id));
console.log('PASS structure boundaries, references, manual edits, source changes and mark visibility');

{
  const inline = { id: 'word', name: 'Report.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    size: 1024, content: 'package' };
  const vaulted = { ...inline, content: '', contentInVault: true };
  assert.equal(structureRevision(inline), structureRevision(vaulted));
  assert.notEqual(structureRevision(inline), structureRevision({ ...vaulted, editedDocxRevision: 'new' }));
  assert.notEqual(structureRevision(inline), structureRevision({ ...vaulted, contentVaultId: 'different' }));
  const story = '观察记录\nA1\nA2\n跨页段落，file 🌳\n观察记录\n第二次测量结果。';
  const row = (text, page, y, stops) => ({ text, line: { page, y, left: .1, right: .9, stops } });
  const lines = docxPaperLines(story, [
    row('Report', 1, .04), row('1. 观察记录', 1, .12), row('A1 A2', 1, .3, [3, .65]),
    row('跨 页 段', 1, .85), row('Report', 2, .04), row('落, ﬁle 🌳', 2, .1),
    row('2. 观察记录', 2, .4), row('第二次测量结果。', 2, .5),
  ]);
  const view = paperSurface({ body: story, pageRatios: [1.4, 1.5], lines }, 500, '16px sans-serif', { preserveGaps: true });
  assert.deepEqual(view.lines.map(r => [r.text, r.page]), [
    ['观察记录', 1], ['A1\nA2', 1], ['跨页段', 1], ['落，file 🌳', 2], ['观察记录', 2], ['第二次测量结果。', 2],
  ]);
  assert.equal(pointAt(view, story.indexOf('A2')).x, 325);
  assert.equal(positionAt(view, 325, view.lines[1].top + 1), story.indexOf('A2'));
  assert.ok(view.lines[1].bottom < 220 && view.lines[2].top > 580, 'A figure between rows must not snap to the nearest text');
  assert.equal(boundary(view, view.lines[1].end).y, boundary(view, view.lines[2].start).y);
  assert.equal(boundary(view, story.indexOf('落')).y, 700);
  assert.equal(view.lines[4].start, story.lastIndexOf('观察记录'));
  const paragraph = autoRange(view, story.indexOf('file'));
  assert.equal(story.slice(paragraph.start, paragraph.end), '跨页段落，file 🌳');
  console.log('PASS DOCX printed coordinates preserve table cells, repeated headings, split paragraphs and original UTF-16 offsets');
}

{
  const row = (text, page, y) => ({ text, line: { page, y } });
  const reading = [], printed = [];
  const needle = '午间对照点';
  for (let i = 0; i < 2200; i++) {
    const page = 1 + Math.floor(i * 75 / 2200);
    if (page !== printed.at(-1)?.line.page) {
      if (printed.length) printed.push(row('内部校样', page - 1, .95));
      printed.push(row('研究记录', page, .05));
    }
    const text = '林间记录，清晨的城市花园气温保持在15度' + (i === 1099 ? '，' + needle : '') + '，林间小路上的光照随时段变化。';
    reading.push(text);
    printed.push(row(text, page, .1 + i % 30 / 40));
  }
  const story = reading.join('\n');
  const lines = docxPaperLines(story, printed);
  assert.equal(lines.length, reading.length);
  assert.equal(lines.find(r => r.start <= story.indexOf(needle) && r.end > story.indexOf(needle)).page, 38);
  assert.ok(lines.every((line, i) => story.slice(line.start, line.end) === reading[i]));
  const repeat = '001122'.repeat(7);
  const table = Array.from({ length: 150 }, (_, i) => row(repeat, 1 + Math.floor(i / 30), .1 + i % 30 / 40));
  const repeated = docxPaperLines(table.map(r => r.text).join('\n'), [row('Report', 1, .03), ...table]);
  assert.equal(repeated.length, table.length);
  assert.ok(repeated.every((line, i) => line.start === i * (repeat.length + 1)));
  const numbered = Array.from({ length: 200 }, (_, i) => row((i + 1) + '. Report', 1 + Math.floor(i / 20), .1 + i % 20 / 25));
  const labels = numbered.flatMap((item, i) => i % 20 ? [item] : [row('Report', item.line.page, .04), item]);
  const numberedLines = docxPaperLines(numbered.map(() => 'Report').join('\n'), labels);
  assert.equal(numberedLines.length, numbered.length);
  assert.ok(numberedLines.every((line, i) => line.y === numbered[i].line.y && line.start === i * 7));
  const first = 'Preserved first heading', last = 'Preserved final heading';
  const rendered = [row(first, 1, .2), row('x'.repeat(500), 2, .5), row(last, 3, .1)];
  assert.throws(() => docxPaperLines(first + 'y'.repeat(500) + last, rendered), /map the DOCX/);
  assert.throws(() => docxPaperLines(first + 'y'.repeat(20) + last, rendered.slice(0, 1)), /map the DOCX/);
  console.log('PASS 75-page repeated DOCX search lands on page 38 and an unalignable preview cannot publish partial coordinates');
}

{
  const q = '# 同名\n\n问题。';
  const a = '# 同名\n\n回答。\n\n## 观察结果\n\n树荫。';
  const chat = { question: q, response: a, highlights: [{ id: 'note', text: '树荫' }], attachments: [file] };
  const original = overviewRulerMarks(chat).filter(mark => !mark.attachmentId);
  const source = structureSource(chat, '');
  const parsed = readConversation(source);
  assert.equal(structureProblem(parsed), undefined);
  assert.equal(structureSource(chat, file.id), file);
  assert.deepEqual(parsed.sections.map(s => s.id), original.filter(mark => mark.chapter).map(mark => mark.id));
  const [prompt, reply, detail] = parsed.sections;
  assert.equal(chapterTree(parsed).nodes.get(detail.id).parentId, reply.id);
  const saved = withConversationStructure(chat, editChapter(chapterTree(parsed), reply.id, '已改标题', ''));
  assert.equal(saved.attachments, chat.attachments);
  assert.equal(saved.question, q);
  assert.equal(saved.response, a);
  assert.equal(rulerChapterExcerpt(saved, prompt.id), q);
  assert.equal(rulerChapterExcerpt(saved, reply.id), a);
  assert.equal(rulerChapterExcerpt(saved, detail.id), a.slice(a.indexOf('##')));
  const current = prefs => rulerDisplay({ ...saved, rulerOptions: prefs }).visible.filter(mark => !mark.attachmentId);
  assert.equal(current({ noChapters: true }).length, 2);
  assert.equal(current({ noSections: true, noHighlights: true }).length, 2);
  assert.equal(current({ hidden: true }).length, 0);
  assert.deepEqual(current({}).map(m => m.id), original.map(m => m.id));
  assert.equal(current({})[1].text, '已改标题');
  assert.equal(current({})[1].section.line, '# 同名');
  assert.equal(conversationFile({ ...saved, response: '# 其他回答' }).readingStructure, undefined);
  assert.equal(conversationFile(JSON.parse(JSON.stringify(saved))).readingStructure.sections[1].title, '已改标题');
  const note = { ...chat, stepKind: 'markdown', question: a, response: '', attachments: [] };
  const noteIndex = readConversation(conversationFile(note));
  const start = a.indexOf('回答。');
  const changed = makeCut(chapterTree(noteIndex), { id: 'cut', start, end: start + 3, parentId: '', title: '正文选段' });
  const withNote = withConversationStructure(note, changed);
  assert.equal(rulerChapterExcerpt(withNote, 'ruler/chapter//question/cut'), '回答。');
  assert.equal(rulerChapterExcerpt(withNote, noteIndex.sections[0].id).includes('回答。'), false);
  assert.equal(withConversationStructure({ ...note, question: '新内容' }, changed).conversationStructure, undefined);
  console.log('PASS conversation and Markdown structure edits preserve native ports, version boundaries, highlights and source text');
}

const tree = chapterTree(index);
const middle = { start: rows[3].start + 2, end: rows[3].start + 4 };
assert.equal(suggestedParent(tree, middle), '1');
const cut = { ...middle, id: 'custom', parentId: '', title: '单独观察' };
const split = makeCut(tree, cut);
assert.equal(structureProblem(split), undefined);
assert.equal(split.sections.length, 4);
const splitTree = chapterTree(split);
assert.equal(splitTree.nodes.get('0').ranges.length, 2);
assert.equal(splitTree.nodes.get('1').ranges.length, 2);
assert.equal(ownerAt(splitTree, middle.start), 'custom');
assert.equal(ownerAt(splitTree, middle.end), '1');
const splitData = { ...data, attachments: [{ ...file, readingStructure: split }] };
assert.ok(!rulerChapterExcerpt(splitData, marks[0].id).includes(body.slice(middle.start, middle.end)));
assert.ok(!rulerChapterExcerpt(splitData, marks[1].id).includes(body.slice(middle.start, middle.end)));
const nested = makeCut(tree, { ...cut, parentId: '1' });
assert.equal(structureProblem(nested), undefined);
assert.equal(chapterTree(nested).nodes.get('0').ranges.length, 1);
assert.equal(chapterTree(nested).nodes.get('1').ranges.length, 1);
const shifted = makeCut(splitTree, { ...cut, replace: middle, start: middle.start - 1, end: middle.end + 1 });
assert.equal(structureProblem(shifted), undefined);
const adjacent = chapterTree(shifted).nodes.get('1').ranges;
assert.equal(adjacent[0].end, middle.start - 1);
assert.equal(adjacent[1].start, middle.end + 1);
const unassigned = chapterTree(removeChapter(splitTree, 'custom', true));
assert.equal(unassigned.gaps.length, 1);
const restored = assignPassage(unassigned, unassigned.gaps[0], '1');
assert.deepEqual(chapterTree(restored).runs, tree.runs);
assert.equal(structureProblem(restored), undefined);
console.log('PASS continuous parent coverage, disjoint chapter excerpts, live adjacent boundaries and gap reassignment');

const nodes = ['paper', 'note', 'private', 'shared', 'outside', 'leaf'].map(id => ({ id, data: id === 'paper' ? masked : {} }));
const wire = (source, target, id, handle) => ({ id, source, target, data: { chapterHandle: handle } });
const links = [wire('paper', 'note', '1', marks[1].id), wire('note', 'private', '2'), wire('note', 'shared', '3'),
  wire('outside', 'shared', '4'), wire('shared', 'leaf', '5'), wire('private', 'note', '6')];
const before = JSON.stringify([nodes, links]);
const folded = foldedBranches(nodes, links, d => rulerDisplay(d).hidden);
assert.deepEqual(folded.nodes, new Set(['note', 'private']));
assert.deepEqual(folded.edges, new Set(['1', '2', '3', '6']));
assert.equal(JSON.stringify([nodes, links]), before);
assert.equal(foldedBranches(nodes, [...links, wire('outside', 'note', '7')], d => rulerDisplay(d).hidden).nodes.size, 0);
assert.equal(foldedBranches(nodes, links, () => new Set()).edges.size, 0);
console.log('PASS hiding a tick folds private branches, preserves shared descendants and leaves the graph untouched');

const pending = { id: 'pending', title: '待核对', source: 'ai', depth: 1, disabled: true, start: rows[1].start };
const withSuggestion = chapterTree({ ...index, sections: [...parts, pending] });
assert.equal(withSuggestion.nodes.get('1').parentId, '0');
assert.deepEqual(withSuggestion.runs, tree.runs);
const renamed = chapterTree(editChapter(splitTree, '1', '更名后', '0'));
assert.equal(renamed.nodes.get('1').swatch, splitTree.nodes.get('1').swatch);
assert.deepEqual(renamed.runs, splitTree.runs);
const recovered = mergeHeadings(split, [{ ...parts[1], id: 're-read' }]);
assert.deepEqual(chapterTree({ ...split, sections: recovered }).runs, splitTree.runs);
const movedSplit = relocate(split, { ...index, body: '开头\n' + body });
assert.deepEqual(chapterTree(movedSplit).nodes.get('0').ranges, splitTree.nodes.get('0').ranges.map(
  r => ({ start: r.start + 3, end: r.end + 3 })));
const reading = textSurface(body, 420, 16, 'sans-serif');
const live = previewCut(tree, cut);
const chunks = project(live, reading, new Set(live.nodes.keys()), 0, reading.height);
const insert = chunks.find(row => row.id === cut.id);
assert.ok(insert.bottom > insert.top);
assert.equal(chunks.find(row => row.id === '1' && row.end === cut.start).bottom, insert.top);
assert.equal(chunks.find(row => row.id === '1' && row.start === cut.end).top, insert.bottom);
assert.ok(coveragePath(reading, cut, 0, reading.height).startsWith('M0 ' + insert.top + 'H'));
assert.equal(ownerAt(tree, cut.start), '1');
assert.equal(previewCut(tree, { ...cut, end: cut.start }), tree);
const glyph = pointAt(reading, body.indexOf('🌳'));
assert.equal(positionAt(reading, glyph.x, glyph.y), body.indexOf('🌳'));
assert.notEqual(positionAt(reading, glyph.x + 14, glyph.y), body.indexOf('🌳') + 1);
console.log('PASS single-line split, Unicode endpoints, stable ownership and colors across edits and suggestions');

const pageBodies = ['第一部分', '第一章', '第一节', '（一）甲', '向量空间', '（二）乙', '方程的解', '第二章'];
const pdfBody = pageBodies.join('\n');
const locators = pageBodies.map((s, i) => ({ start: pdfBody.indexOf(s), page: i < 5 ? 1 : 2, left: .1, right: .88,
  top: .12 + (i % 5) * .14, bottom: .17 + (i % 5) * .14, y: .16 + (i % 5) * .14 }));
const pdfIndex = { ...index, body: pdfBody, lines: locators, pageRatios: [1.4, 1.2],
  sections: [0, 1, 2, 3, 5, 7].map((i, slot) => ({ id: 'h' + i, depth: [1, 2, 3, 4, 4, 2][slot],
    title: pageBodies[i], start: locators[i].start, source: 'file' })) };
const paper = paperSurface(pdfIndex, 500, '16px sans-serif'), hierarchy = chapterTree(pdfIndex);
assert.equal(structureProblem(pdfIndex), undefined);
const joined = boundary(paper, locators[5].start);
assert.equal(joined.y, 700);
assert.equal(boundary(paper, locators[5].start - 1).y, joined.y);
assert.equal(positionAt(paper, 20, 699), locators[5].start - 1);
assert.equal(positionAt(paper, 480, 732), locators[5].start);
assert.equal(coveragePath(paper, hierarchy.nodes.get('h3'), 600, 200, 8), 'M-8 -2H508V100H-8Z');
assert.equal(coveragePath(paper, hierarchy.nodes.get('h5'), 600, 200, 8), 'M-8 100H508V202H-8Z');
const all = new Set(hierarchy.nodes.keys()), visible = project(hierarchy, paper, all, 600, 200);
assert.deepEqual(visible.map(row => row.id), ['h1', 'h2', 'h3', 'h5']);
assert.equal(new Set(visible.map(row => row.x)).size, 3);
for (const parent of visible.slice(0, 2)) assert.ok(parent.top < 0 && parent.bottom > 200);
assert.equal(visible[2].bottom, visible[3].top);
const collapsed = planTree(hierarchy, new Set(['h0']), 800, 900);
const expanded = planTree(hierarchy, all, 800, 900, collapsed.slots);
for (const [id, old] of collapsed.boxes) assert.deepEqual(expanded.boxes.get(id), old);
const redraw = planTree(hierarchy, new Set(), 800, 900, expanded.slots);
assert.deepEqual(planTree(hierarchy, all, 800, 900, redraw.slots).boxes, expanded.boxes);
const requested = ['h5', 'h2', 'h1', 'h3'];
const viewport = frameBranch(expanded, requested, { x: -980, y: 2150, scale: .8 }, 800, 900);
assert.equal(viewport.scale, .8);
for (const id of requested) {
  const box = expanded.boxes.get(id);
  assert.ok(viewport.x + box.x * viewport.scale >= 15.99);
  assert.ok(viewport.x + (box.x + box.width) * viewport.scale <= 748.01);
  assert.ok(viewport.y + (box.y - box.height / 2) * viewport.scale >= 67.99);
  assert.ok(viewport.y + (box.y + box.height / 2) * viewport.scale <= 832.01);
}
assert.deepEqual(frameBranch(expanded, requested, viewport, 800, 900), viewport);
const steps = ['h1', 'h2', 'h3', 'h5', 'h7'].map(id => expanded.boxes.get(id));
for (const [index, step] of steps.entries()) {
  if (index === 0) continue;
  const prev = steps[index - 1];
  assert.ok(step.y - step.height / 2 > prev.y + prev.height / 2, 'Every step follows the previous row');
}
assert.ok(steps[0].x < steps[1].x && steps[1].x < steps[2].x);
assert.ok(steps[4].y - steps[3].y > steps[3].y - steps[2].y, 'Separate sibling subtrees');
assert.equal(expanded.boxes.get('').x, expanded.boxes.get('h0').x);
assert.ok(expanded.boxes.get('').y + 74 < expanded.boxes.get('h0').y);
const wide = planTree(hierarchy, all, 1250, 900);
assert.ok(wide.boxes.get('').x + wide.boxes.get('').width < wide.boxes.get('h0').x);
const fan = expanded.branches.filter(b => b.colorId === 'h2');
assert.equal(fan.length, 2);
assert.equal(new Set(fan.map(b => b.d.split(' H')[0])).size, 2, 'Separate branch ports');
const screenBoxes = new Map([...expanded.boxes].map(([id, box]) => [id, { ...box,
  x: viewport.x + box.x * viewport.scale, y: viewport.y + box.y * viewport.scale,
  width: box.width * viewport.scale, height: box.height * viewport.scale }]));
const linksToSource = ribbons(hierarchy, hierarchy.runs, visible, screenBoxes, paper, 600, 800, 200, expanded.titleId);
assert.deepEqual(linksToSource.map(r => r.id), ['h3', 'h5'], 'Ancestor tracks do not duplicate their descendants’ ribbons');
assert.ok(linksToSource[0].hi < linksToSource[1].lo);
for (const link of linksToSource) {
  assert.doesNotMatch(link.d, /NaN|Infinity/);
  const [, x, y, fork] = /^M([\d.-]+) ([\d.-]+)H([\d.-]+)C/.exec(link.d);
  assert.ok(Number(fork) - Number(x) > 10 && Number(fork) < link.target, 'Leaves start with a straight line');
  assert.ok(link.d.endsWith(' ' + fork + ' ' + y), 'Both contours return to the same point on the line');
  assert.ok(link.d.includes('L' + link.target + ' ' + Math.round(link.hi * 100) / 100 + 'C'));
}
const chapterMark = (attachmentId, id, depth) => ({ id, attachmentId, page: 1, section: {}, chapter: { depth }, fraction: .23 });
const packed = overviewRulerTicks([chapterMark('a', 'sec', 2), chapterMark('a', 'root', 1), chapterMark('b', 'another', 1)], 320);
assert.equal(packed.length, 2);
assert.equal(packed[0].mark.id, 'root');
assert.deepEqual(packed[0].members.map(m => m.id), ['sec', 'root']);
assert.equal(packed[1].mark.id, 'another');
console.log('PASS continuous cross-page PDF fills, three simultaneous levels, staggered cards, separate ports, exclusive ribbons and same-page tick identity');

const long = 'a'.repeat(8999) + '🌳' + '桥。'.repeat(310);
const groups = recognitionChunks(long);
assert.ok(groups.length > 2);
assert.ok(groups.every(batch => batch.length <= 240 && batch.map(row => row.text).join('').length <= 9000));
assert.equal(groups.flat().map(row => row.text).join(''), long);
assert.ok(groups.flat().every(row => !/^[\uDC00-\uDFFF]/u.test(row.text)));
const response = (...sections) => JSON.stringify({ sections });
const found = { title: '河岸', level: 2, row: 1, confidence: 0.79 };
const [candidate] = parseProposal(response(found), rows);
assert.equal(candidate.start, rows[1].start);
assert.equal(candidate.disabled, true);
for (const invalid of [response(found, found), response({ ...found, row: 9999 }), response({ ...found, level: 0 }), 'invalid']) {
  assert.throws(() => parseProposal(invalid, rows));
}
console.log('PASS Unicode chunk boundaries, model address validation and review defaults');

{
  const streamLog = new RecognitionLog();
  const update = streamLog.begin({ text: '', messages: [] });
  update({ text: '  Intro' });
  update({ figures: ['a'] });
  const firstImage = streamLog.snapshot()[0];
  update({ text: '  Intro\n\nConclusion\n\n{"labels":["01"]}' });
  update({ figures: ['a', 'b'] });
  const received = streamLog.snapshot()[0];
  assert.equal(answerWithFigures(firstImage, 'Intro').trim(), 'Intro\n\n![](#tdag-figure-1)');
  const parsedText = parseDiscussion(received.text, parts).answer;
  assert.equal(parsedText, 'Intro\n\nConclusion');
  assert.match(answerWithFigures(received, parsedText), /Intro\s+!\[\]\(#tdag-figure-1\)\s+Conclusion\s+!\[\]\(#tdag-figure-2\)/);
  assert.doesNotMatch(received.text, /tdag-figure/);
  assert.equal(answerWithFigures(firstImage, 'Decoded').trim(), 'Decoded\n\n![](#tdag-figure-1)');
  const codes = (input, targets = parts) => parseDiscussion(JSON.stringify(input), targets).plans[0].labels.map(r => r.label);
  assert.deepEqual(codes(['a', 'C01', 'Ab4Z']), ['a', 'C01', 'Ab4Z']);
  assert.deepEqual(codes({ 标签: ['A', '01', '01'] }), ['A', '01', '01']);
  assert.deepEqual(codes({ sections: [{ title: parts[0].title, code: 'C', children: [{ id: '1', number: 12 }] }] }), ['C', '12']);
  assert.deepEqual(codes({ labels: { 1: '01', 2: '01', 3: 'a' } }), ['01', '01', 'a']);
  assert.deepEqual(codes({ labels: [['树荫', 'X'], [1, '02'], [3, '01']] }), ['X', '02', '01']);
  assert.deepEqual(codes({ 'chapter-9': 'zz' }, [{ ...parts[0], id: 'chapter-9' }]), ['zz']);
  const plans = parseDiscussion('两种方案\n```json\n' + JSON.stringify({ options: [
    { name: '沿用字母', labels: ['C1', 'C2', 'C3'] }, { name: '同号', labels: ['01', '01', 'D'] },
  ] }) + '\n```', parts);
  assert.equal(plans.answer, '两种方案');
  assert.deepEqual(plans.plans.map(p => p.labels.map(row => row.label)), [['C1', 'C2', 'C3'], ['01', '01', 'D']]);
  const mixed = parseDiscussion('{"labels":[{"ref":2,"label":"01"},{"ref":2,"label":"02"},{"ref":4,"label":"Z"},{"ref":1,"label":"A-1"}]}', parts);
  assert.deepEqual(mixed.plans[0].labels.map(row => [row.id, row.label]), [['1', '01']]);
  assert.equal(mixed.plans[0].skipped, 3);
  assert.equal(parseDiscussion('需要保留哪些字母？', parts).plans.length, 0);
  assert.equal(parseDiscussion('{"reply":"OK","instructions":"按节"}', parts).instructions, '按节');
  const answer = '换行\n保留 "01"、\\ 和 \u{1f333}';
  const stream = JSON.stringify({ reply: answer, plans: [{ name: 'A', labels: ['01', '01'] }] });
  for (let i = 0; i <= stream.length; i++) {
    const prefix = streamingAnswer(stream.slice(0, i));
    assert.ok(answer.startsWith(prefix));
    assert.doesNotMatch(prefix, /[\uD800-\uDBFF]$/);
  }
  assert.equal(streamingAnswer(stream), answer);
  assert.equal(streamingAnswer('{"reply":"半个转义\\uD83C\\uD'), '半个转义');
  assert.equal(streamingAnswer('{"reply":"已收到\\N'), '已收到');
  assert.equal(streamingAnswer('普通回答'), '普通回答');
  const prose = '[参考说明](https://example.org)\n\n## 划分规则\n\n**四级**\n\n```ts\nconst n = 4;\n```\n\n保留原编号。';
  for (const markdown of [prose, '[1](https://example.org)', '[1] 参考章节', '`01` 对应第一部分',
    '```text\n示例\n```\n\n下一段', '正文\n\n```json\n{"example":true}\n```\n\n继续']) {
    assert.equal(streamingAnswer(markdown), markdown);
    assert.equal(parseDiscussion(markdown, parts).answer, markdown);
  }
  const proposal = JSON.stringify({ labels: ['A', 'B'] });
  const example = '数据示例\n\n```json\n{"example":true}\n```';
  assert.equal(parseDiscussion(example, parts).answer, example);
  assert.deepEqual(parseDiscussion('建议：' + proposal, parts).plans[0].labels.map(l => l.label), ['A', 'B']);
  for (const suffix of [proposal, '```json\n' + proposal + '\n```']) {
    const source = prose + '\n\n' + suffix;
    assert.equal(streamingAnswer(source), prose);
    assert.equal(parseDiscussion(source, parts).answer, prose);
    assert.deepEqual(parseDiscussion(source, parts).plans[0].labels.map(l => l.label), ['A', 'B']);
  }
  assert.equal(streamingAnswer('{"plans":['), '');
  const structured = response({ row: 0, title: '河边的清早', level: 1, label: '01' }, { row: 1, title: '岸边的黄昏', level: 1, label: '01' });
  assert.equal(streamingAnswer(structured.slice(0, structured.indexOf('早'))), '河边的清');
  assert.equal(streamingAnswer(structured), '河边的清早 · 01\n岸边的黄昏 · 01');
  assert.equal(streamingAnswer('{"labels":[{"ref":2,"label":"01"'), '01');
  assert.equal(streamingAnswer('这是分章结果。\n' + structured), '这是分章结果。');
  const direct = parseDiscussion('这是分章结果。\n' + structured, [], rows);
  assert.equal(direct.answer, '这是分章结果。');
  assert.deepEqual(direct.sections.map(s => [s.start, s.rulerLabel]), [[rows[0].start, '01'], [rows[1].start, '01']]);
  assert.equal(direct.plans.length, 0);
  assert.equal(parseDiscussion(structured, [], [rows[0]]).invalidSections, true);
  assert.equal(parseDiscussion('这几处 [1] 不能确定。', parts).answer, '这几处 [1] 不能确定。');
  for (const value of ['第1节', 'A_1', 'C.2', '#01', 'A/B', '2 3', '', null, -1, 1.01, false, {}, ['A']]) {
    assert.equal(rulerLabel(value), undefined);
  }
  const tree = chapterTree(index), child = tree.nodes.get('1');
  const turn = { question: 'previous', answer: 'yes', revision, plans: [] };
  const scoped = chapterDiscussion(tree, child, [turn, { ...turn, question: 'child only', scope: targetOf(child) }], 'label?');
  assert.deepEqual(scoped.rows.map(row => row.id), ['1']);
  assert.doesNotMatch(scoped.messages[0].content, /01|C1|A B C|02|suggest 01|one or more plans/);
  assert.equal(rulerLabel('  Ａｚ０１  '), 'Az01');
  assert.equal(rulerLabel('Intro'.repeat(60)), 'Intro'.repeat(60));
  for (const [lang, title, terms] of [
    ['zh', '概览标尺标签规则', ['不能为空', '大小写', '前导零', '全角', '相邻重复', '内部空格', '固定上限', '只显示刻度']],
    ['en', 'Overview ruler labels', ['nonempty', 'case', 'leading zeros', 'full-width', 'may repeat', 'internal spaces', 'length limit', 'ticks']],
  ]) {
    const chat = chapterDiscussion(tree, undefined, [], 'label?', lang).messages[0].content;
    const batch = recognitionMessages(scoped.source, '', 1, 1, [], lang)[0].content;
    for (const term of [title, '^[A-Za-z0-9]+$', 'NFKC', ...terms]) assert.ok(chat.includes(term), term);
    assert.equal(chat.slice(chat.indexOf(title)), batch.slice(batch.indexOf(title)));
  }
  const portion = JSON.parse(scoped.messages.at(-1).content);
  assert.equal(portion.totalRows, portion.rows.length);
  assert.deepEqual(portion.rows.map(([n]) => n), scoped.source.map((_, i) => i));
  const large = chapterDiscussion(chapterTree({ ...index, sections: [], body: '长文示例。'.repeat(6000) }), undefined, [], '分章');
  const sample = JSON.parse(large.messages.at(-1).content);
  assert.ok(sample.rows.length > 0 && sample.rows.length < sample.totalRows && large.batches > 1);
  const request = JSON.stringify(scoped.messages.slice(1));
  assert.match(request, /树荫|温度差异/);
  assert.match(request, /child only/);
  assert.doesNotMatch(request, /河岸|测量。过桥|复测|previous/);
  const resolve = resolveTargets(tree);
  assert.equal(resolve({ ...parts[1], id: 'regenerated' }), child);
  assert.equal(resolve({ ...parts[1], title: 'changed' }), undefined);
  const [ai] = parseProposal(JSON.stringify([{ ...found, row: 2, title: '树荫', label: '01', confidence: 1 }]), rows);
  assert.equal(mergeHeadings(index, [ai], true)[1].rulerLabel, '01');
  assert.deepEqual(mergeHeadings(manual, [ai], true), manual.sections);
  assert.equal(parseProposal(response({ ...found, label: '2.3' }), rows)[0].rulerLabel, undefined);
  const labelled = { ...index, sections: parts.map((r, i) => ({ ...r, rulerLabel: ['cA1', '01', '01'][i] })) };
  const saved = { ...data, attachments: [{ ...file, readingStructure: labelled }] };
  const visible = rulerDisplay(saved).visible;
  const { numbers, digits, marks: painted } = chapterLabels(visible);
  assert.deepEqual([...numbers.values()], ['cA1', '01', '01']);
  assert.equal(digits, 3);
  assert.equal(painted[1].chapter.kind, 'chapter');
  assert.equal(visible[1].chapter.kind, 'section');
  assert.deepEqual(visible.map(m => m.id), marks.map(m => m.id));
  assert.match(rulerChapterExcerpt(saved, visible[1].id), /树荫/);
  assert.match(rulerChapterExcerpt(saved, visible[2].id), /复测/);
  const renamed = editChapter(chapterTree(labelled), '1', '改标题', '0');
  assert.equal(renamed.sections.find(row => row.id === '1').rulerLabel, '01');
  const partial = { ...data, attachments: [{ ...file, readingStructure: withMiddle({ rulerLabel: 'a' }) }] };
  assert.deepEqual([...chapterLabels(rulerDisplay(partial).visible).numbers.values()], ['01', 'a', '02']);
  console.log('PASS flexible label replies, scoped history, repeated labels, unchanged addresses and independent numbering');
}

// Detached canvases share one pixel budget, even when the user opens several documents.
{
  const timeout = globalThis.setTimeout, document = globalThis.document;
  const draws = [];
  let expire;
  const pdf = docId => ({
    loadingTask: { docId },
    async getPage() {
      return {
        getViewport: ({ scale }) => ({ width: scale, height: scale }),
        render: ({ viewport }) => {
          draws.push([docId, viewport.width]);
          return { promise: Promise.resolve() };
        },
      };
    },
  });
  const key = file => pageBitmapKey(file, 1, true);
  const draw = (file, size = 1200, thumbnail = false) => new Promise((resolve, reject) => {
    requestBitmap({ key: key(file), pdf: file, number: 1, projected: true, size, thumbnail, peek: false,
      paint: resolve, fail: reject });
  });
  try {
    globalThis.document = { createElement: () => ({ getContext: () => ({}) }) };
    globalThis.setTimeout = (run, ms) => {
      assert.equal(ms, 30_000);
      expire = run;
    };
    const first = pdf('a'), second = pdf('b');
    const [small, full] = await Promise.all([draw(first, 172, true), draw(first)]);
    assert.deepEqual(draws, [['a', 1200]], 'Reader and thumbnail share the larger render');
    assert.equal(full, small);
    const oldest = await draw(second);
    await draw(pdf('c'));
    assert.equal(cachedBitmap(key(first)), full);
    await draw(pdf('d'));
    assert.equal(cachedBitmap(key(second)), undefined);
    assert.equal(oldest.width, 0);
    const large = pdf('large');
    assert.equal((await draw(large, 2400)).width, 2400);
    assert.equal(cachedBitmap(key(large)), undefined);
    expire();
    assert.equal(full.width, 0);
    assert.equal(cachedBitmap(key(first)), undefined);
  } finally {
    globalThis.setTimeout = timeout;
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
  }
  console.log('PASS shared page renders, cross-document pixel limit, oversized page bypass and idle expiry');
}
