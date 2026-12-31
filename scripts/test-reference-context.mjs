// Exercise the real context compiler without attachment I/O or model calls.
import assert from 'node:assert/strict';
import { build, buildSync } from 'esbuild';
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pixel } from './fixtures/chat-media.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'tdag-reference-context-'));
const bundle = join(temporary, 'context.mjs');
const attachmentBundle = join(temporary, 'attachments.mjs');
const llmBundle = join(temporary, 'llm.mjs');
const source = readFileSync(join(root, 'src/store/context-builder.ts'), 'utf8').replace(
  "import { attachmentFingerprint } from '../lib/attachments';",
  'const attachmentFingerprint = (a: { id: string; content: string }) => `${a.id}:${a.content}`;',
);
const streamingSource = readFileSync(join(root, 'src/store/streaming.ts'), 'utf8');
const collectMapLinesSource = streamingSource.match(/export function collectMapLines[\s\S]*?\n}/)?.[0];
assert.ok(collectMapLinesSource, 'the real background-summary collector must be included');
const markdownSource = readFileSync(join(root, 'src/lib/export.ts'), 'utf8');
const markdownChainSource = markdownSource.slice(markdownSource.indexOf('function nodeToMd('), markdownSource.indexOf('// Entry ②:'));
const scopeSource = `
import { fence } from '../lib/notebook';
import { portableAnswerMarkdown } from '../lib/answer-assets';
import { getContextPath, isConversationStart } from '../lib/graph';
import { activeSummary } from '../utils';
export { getContextPath } from '../lib/graph';
export { overviewRulerMarks } from '../lib/overview-ruler';
export { pruneHighlights } from '../lib/highlight-match';
export { DEFAULT_HIGHLIGHT_PROMPT, saveHighlightPrompt } from '../lib/highlight-prompt';
export { buildCanvasChat } from '../lib/canvas-chat';
export { ladderContextFor } from '../lib/ladder-context';
export { compileContextBundle } from '../lib/context-bundle';
export { questionAttachmentText, questionAttachmentPatch } from '../lib/question-attachment-edit';
let exportGraph;
export const setExportGraph = graph => { exportGraph = graph; };
const useStore = { getState: () => exportGraph };
const activeProjectName = () => 'Context fixture';
const t = key => key;
${collectMapLinesSource}
${markdownChainSource}
`;
let failures = 0;
const test = (name, run) => {
  try { run(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name}: ${error.message}`); }
};
const asyncTest = async (name, run) => {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name}: ${error.message}`); }
};
const node = (id, data = {}) => ({ id, type: 'thought', position: { x: 0, y: 0 },
  data: { question: `QUESTION_${id}_SENTINEL`, response: `ANSWER_${id}_SENTINEL`, attachments: [],
    highlights: [], highlightMode: 'off', isCollapsed: false, ...data } });
const textAttachment = (id) => ({ id, name: `${id}.txt`, type: 'text/plain', content: `ATTACHMENT_${id}_SENTINEL` });
const imageAttachment = (id) => ({ id, name: `${id}.png`, type: 'image/png', content: `IMAGE_${id}_SENTINEL` });
const edge = (source, target, data = {}) => ({ id: `${source}-${target}`, source, target, data });
const fixture = () => ({
  nodes: [node('material', { stepKind: 'markdown', attachments: [textAttachment('material')] }),
    node('ancestor', { rolePrompt: 'ANCESTOR_ROLE_SENTINEL', attachments: [textAttachment('ancestor')] }),
    node('source', { attachments: [textAttachment('source'), imageAttachment('source-image')] }),
    node('target', { response: '' })],
  edges: [edge('material', 'ancestor'), edge('ancestor', 'source')],
});
const textOf = (result) => result.messages.map((message) => message.content).join('\n');

try {
  await build({ stdin: { contents: `${source}\n${scopeSource}\nexport { partitionContext } from '../lib/graph'; export * from '../lib/node-numbers';`,
    resolveDir: join(root, 'src/store'), loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', outfile: bundle,
    plugins: [{ name: 'offline-model', setup(builder) {
      builder.onLoad({ filter: /[/\\]background-model\.ts$/ }, () => ({
        contents: 'export function streamApiAnswer() { throw new Error("Unexpected model request"); }',
      }));
    } }],
    define: { 'import.meta.env': '{}' }, loader: { '.css': 'empty' }, logLevel: 'silent' });
  const { buildContext, buildIncomingContext, referenceBlockContent, upstreamFingerprint, upstreamParts, partitionContext, numberCanvasNodes, resolveNodeNumberReferences,
    getContextPath, collectMapLines, ladderContextFor, contextChainMarkdown, setExportGraph, compileContextBundle,
    questionAttachmentText, questionAttachmentPatch, overviewRulerMarks, buildCanvasChat, pruneHighlights,
    DEFAULT_HIGHLIGHT_PROMPT, saveHighlightPrompt } = await import(pathToFileURL(bundle).href);

  test('runnable nodes carry attributed execution records on both edge types', () => {
    const run = node('script', { stepKind: 'python', question: 'print(2)', response: '1',
      runResult: { source: 'print(1)', status: 'success', exitCode: 0, ranAt: '2026-01-01' } });
    const target = node('target');
    for (const isCrossLink of [false, true]) {
      const graph = { nodes: [run, target], edges: [edge('script', 'target', { isCrossLink })] };
      const result = buildContext('target', graph.nodes, graph.edges);
      const record = result.messages.find(message => message.content.includes('print(2)'));
      assert.equal(record.role, 'user');
      assert.match(record.content, /\[Source of last run\]\nprint\(1\)/);
      assert.match(record.content, /\[Recorded output: success, exit 0\]\n1/);
      setExportGraph(graph);
      assert.match(contextChainMarkdown('target'), /Source of last run/);
    }
  });

  test('node numbers survive reordering and restore; deleted and duplicated nodes cannot steal references', () => {
    const imported = numberCanvasNodes([node('legacy'), node('file', { nodeNumber: 9 }), node('duplicate', { nodeNumber: 9 }),
      node('frame', { stepKind: 'frame' })]);
    assert.deepEqual(imported.nodes.map(n => n.data.nodeNumber), [10, 9, 11, undefined]);
    const copied = { ...imported.nodes[1], id: 'copy' };
    const live = numberCanvasNodes([copied, ...imported.nodes.slice().reverse()], imported.lastNodeNumber, imported.nodes);
    assert.equal(live.nodes[0].data.nodeNumber, 12);
    const afterDelete = numberCanvasNodes(live.nodes.filter(n => n.id !== 'copy'), live.lastNodeNumber, live.nodes);
    const reloaded = numberCanvasNodes(afterDelete.nodes, afterDelete.lastNodeNumber);
    const next = numberCanvasNodes([...reloaded.nodes, node('new')], reloaded.lastNodeNumber, reloaded.nodes);
    assert.equal(next.nodes.at(-1).data.nodeNumber, 13);
    const refs = resolveNodeNumberReferences('修改＃９，对照#10，再看 #9。#12 #f12 #123abc tag#13 /#13', next.nodes);
    assert.deepEqual(refs.nodes.map(n => n.id), ['file', 'legacy']);
    assert.deepEqual(refs.missing, [12]);
  });

  test('a reference sends only the source turn without mutating saved edges', () => {
    const graph = fixture();
    graph.edges.push(edge('source', 'target', { isCrossLink: true }));
    const before = JSON.stringify(graph);
    const result = buildContext('target', graph.nodes, graph.edges);
    const text = textOf(result);
    assert.ok(text.includes('QUESTION_source_SENTINEL') && text.includes('ANSWER_source_SENTINEL'));
    for (const excluded of ['QUESTION_ancestor_SENTINEL', 'ANSWER_ancestor_SENTINEL', 'QUESTION_material_SENTINEL',
      'ATTACHMENT_', 'IMAGE_', 'ANCESTOR_ROLE_SENTINEL', 'Trail (upstream questions)']) assert.ok(!text.includes(excluded), excluded);
    assert.deepEqual(result.images, []);
    assert.equal(JSON.stringify(graph), before);
    const reference = partitionContext('target', graph.nodes, graph.edges).references[0];
    assert.equal(reference.source.id, 'source');
  });

  test('direct reference pricing uses only the source turn', () => {
    const { nodes } = fixture();
    const content = referenceBlockContent({ source: nodes[2], edge: edge('source', 'target', { isCrossLink: true }) });
    assert.ok(content.includes('ANSWER_source_SENTINEL'));
    assert.ok(!content.includes('ancestor'));
  });

  test('continuation retains ancestor turns, materials and attachments without legacy roles', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target'));
    const result = buildContext('target', graph.nodes, graph.edges), text = textOf(result);
    for (const expected of ['QUESTION_ancestor_SENTINEL', 'ANSWER_ancestor_SENTINEL', 'QUESTION_material_SENTINEL',
      'ATTACHMENT_material_SENTINEL', 'ATTACHMENT_ancestor_SENTINEL', 'ATTACHMENT_source_SENTINEL']) {
      assert.ok(text.includes(expected), expected);
    }
    assert.ok(!text.includes('ANCESTOR_ROLE_SENTINEL'));
    assert.equal(result.images.length, 1);
  });

  test('Markdown context keeps existing staleness fingerprints and preserves user-written markers', () => {
    const source = 'User typed [Note] and [Markdown].';
    const nodes = [node('material', { stepKind: 'markdown', question: source }), node('target')];
    const edges = [edge('material', 'target')];
    const { messages } = buildContext('target', nodes, edges);
    const current = '[Markdown]\n' + source;
    assert.equal(messages[0].content, current);
    // Values recorded by the compiler that used the [Note] material tag.
    assert.equal(upstreamFingerprint('target', nodes, edges), 'tk01r0');
    assert.deepEqual(upstreamParts('target', nodes, edges).material,
      { h: '1wtpnf0', text: current, head: current.replace('\n', ' ') });
    nodes[0].data.question += ' Changed.';
    assert.notEqual(upstreamFingerprint('target', nodes, edges), 'tk01r0');
    assert.notEqual(upstreamParts('target', nodes, edges).material.h, '1wtpnf0');
  });

  test('legacy own, inherited, reset and picked roles do not change generated context or fingerprints', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target'));
    const baseline = buildContext('target', graph.nodes, graph.edges);
    const fingerprint = upstreamFingerprint('target', graph.nodes, graph.edges);
    const source = graph.nodes.find(n => n.id === 'source');
    const target = graph.nodes.find(n => n.id === 'target');
    for (const roleMode of ['inherit', 'reset', 'set-next']) {
      Object.assign(source.data, { rolePrompt: 'UPSTREAM_ROLE_SENTINEL', roleMode });
      Object.assign(target.data, { rolePrompt: 'OWN_ROLE_SENTINEL', roleMode, roleSourceNodeId: 'ancestor', appliedRole: 'SAVED_ROLE_SENTINEL' });
      assert.deepEqual(buildContext('target', graph.nodes, graph.edges), baseline);
      assert.equal(upstreamFingerprint('target', graph.nodes, graph.edges), fingerprint);
    }
  });

  test('a single-node reference continues downstream without reopening its source ancestry', () => {
    const graph = fixture(); graph.nodes.push(node('child', { response: '' }));
    graph.edges.push(edge('source', 'target', { isCrossLink: true }), edge('target', 'child'));
    const text = textOf(buildContext('child', graph.nodes, graph.edges));
    assert.ok(text.includes('ANSWER_source_SENTINEL'));
    assert.ok(!text.includes('QUESTION_ancestor_SENTINEL') && !text.includes('ANSWER_ancestor_SENTINEL') && !text.includes('ATTACHMENT_'));
  });

  test('ordinary reference never forwards another reference attached to its source', () => {
    const graph = fixture(); graph.nodes.push(node('external'));
    graph.edges.push(edge('external', 'source', { isCrossLink: true }), edge('source', 'target', { isCrossLink: true }));
    assert.ok(!textOf(buildContext('target', graph.nodes, graph.edges)).includes('external_SENTINEL'));
  });

  test('source changes affect reference fingerprints but excluded ancestors and attachments do not', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target', { isCrossLink: true }));
    const initial = upstreamFingerprint('target', graph.nodes, graph.edges);
    graph.nodes[1].data.question = 'Changed ancestor'; graph.nodes[1].data.response = 'Changed answer';
    graph.nodes[2].data.attachments[0].content = 'Changed attachment';
    assert.equal(upstreamFingerprint('target', graph.nodes, graph.edges), initial);
    graph.nodes[2].data.response = 'Changed source answer';
    assert.notEqual(upstreamFingerprint('target', graph.nodes, graph.edges), initial);
  });

  test('background summaries and context-chain export keep the single-node reference boundary', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target', { isCrossLink: true }));
    for (const n of graph.nodes) {
      n.data.summary = `SUMMARY_${n.id}_SENTINEL`;
      n.data.responseIndex = 0;
      n.data.summaryLadders = [{ tokens: [{ t: n.data.summary }], abstract: n.data.summary,
        sentences: [0], brief: [0], takeaway: [0], topic: [0] }];
    }
    assert.deepEqual(getContextPath('target', graph.nodes, graph.edges).map(n => n.id), ['source', 'target']);
    const mapLines = collectMapLines('target', graph.nodes, graph.edges).join('\n');
    assert.ok(mapLines.includes('SUMMARY_source_SENTINEL'));
    assert.ok(!mapLines.includes('ancestor') && !mapLines.includes('material'));
    const ladder = ladderContextFor('target', graph.nodes, graph.edges);
    assert.ok(ladder.thread.includes('QUESTION_source_SENTINEL'));
    assert.ok(!ladder.thread.includes('ancestor') && !ladder.thread.includes('material'));
    assert.equal(ladder.parentAnswer, undefined);
    setExportGraph(graph);
    const markdown = contextChainMarkdown('target');
    assert.ok(markdown.includes('QUESTION_source_SENTINEL') && markdown.includes('QUESTION_target_SENTINEL'));
    assert.ok(!markdown.includes('ancestor') && !markdown.includes('material'));
  });

  test('only an explicit Markdown export embeds the active answer image, never process pictures or other versions', () => {
    const other = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    const text = 'See ![figure](#tdag-figure-1)';
    const source = node('source', { response: text, responses: [text, text], responseIndex: 1,
      responseMedia: [{ figures: [other] }, { figures: [pixel, other], reasoningFigures: [other] }] });
    const nodes = [source, node('target')], edges = [edge('source', 'target')];
    setExportGraph({ nodes, edges });
    assert.ok(contextChainMarkdown('target').includes('![figure](' + pixel + ')'));
    assert.ok(!contextChainMarkdown('target').includes(other));
    assert.doesNotMatch(textOf(buildContext('target', nodes, edges)), /data:image\/|base64/);
    source.data.responseIndex = 0;
    assert.ok(contextChainMarkdown('target').includes(other));
    assert.ok(!contextChainMarkdown('target').includes(pixel));
    assert.equal(source.data.response, text);
  });

  test('a pictured reply leaves the surrounding prose in the summary thread and revision comparison', () => {
    const reply = 'Before ![](data:image/png;base64,' + 'A'.repeat(3000) + ') after';
    const source = node('source', { response: reply });
    // Model the first read before the local worker supplies a cached ladder.
    let ladder;
    globalThis.window = { requestIdleCallback(run) { queueMicrotask(() => run({ timeRemaining: () => 8 })); } };
    try { ladder = ladderContextFor('target', [source, node('target')], [edge('source', 'target')]); }
    finally { delete globalThis.window; }
    for (const text of [ladder.thread, ladder.parentAnswer]) {
      assert.doesNotMatch(text, /data:image|AAAA/);
      assert.match(text, /Before .* after/);
    }
    assert.equal(source.data.response, reply);
  });

  test('material roots never become the background summary opening question', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target'));
    const mapLines = collectMapLines('target', graph.nodes, graph.edges).join('\n');
    assert.ok(!mapLines.includes('Opening question of the map: QUESTION_material_SENTINEL'));
  });

  await asyncTest('section references retain their range in exports and summary inputs', async () => {
    const source = node('source', { response: '## First\nOutside section\n\n## Second\nIncluded section',
      summary: 'Whole-document takeaway' });
    const nodes = [source, node('target')];
    const heading = overviewRulerMarks(source.data).find(mark => mark.text === 'Second').id;
    const edges = [edge('source', 'target', { isCrossLink: true, chapterHandle: heading })];
    const bundle = await compileContextBundle('target', nodes, edges, {});
    assert.deepEqual(bundle.context.messages[0].selection, {
      mode: 'section', reason: 'heading-reference', source_handle: heading,
    });
    setExportGraph({ nodes, edges });
    assert.match(contextChainMarkdown('target'), /## Second\s+Included section/);
    assert.doesNotMatch(contextChainMarkdown('target'), /Outside section|QUESTION_source_SENTINEL/);
    assert.deepEqual(collectMapLines('target', nodes, edges), []);
  });

  await asyncTest('a material relay keeps a highlight scoped in every derived context', async () => {
    const source = node('source', { response: 'Unrelated sentence. Chosen words. Hidden ending.',
      highlights: [{ id: 'selection', text: 'Chosen words' }], highlightMode: 'tag',
      attachments: [imageAttachment('private')], summary: 'Unrelated summary' });
    const nodes = [source, node('material', { stepKind: 'markdown', question: 'Topic' }), node('target')];
    const handle = overviewRulerMarks(source.data).find(mark => mark.text === 'Chosen words').id;
    const edges = [edge('source', 'material', { isCrossLink: true, highlightHandle: handle }), edge('material', 'target')];
    const bundle = await compileContextBundle('target', nodes, edges, {});
    const selection = bundle.context.messages.find(m => m.selection.reason === 'highlight-reference')?.selection;
    assert.deepEqual(selection, { mode: 'section', reason: 'highlight-reference', source_handle: handle });
    assert.ok(!getContextPath('target', nodes, edges, { wholeNodesOnly: true }).includes(source));
    setExportGraph({ nodes, edges });
    const read = () => [textOf(buildContext('target', nodes, edges)), contextChainMarkdown('target'),
      ladderContextFor('target', nodes, edges).thread,
      buildCanvasChat(nodes, edges, 'target', 'Read', [], 'en', 40000).messages[0].content.split('[Referenced nodes]\n')[1] ?? ''];
    for (const text of read()) {
      assert.match(text, /Chosen words/);
      assert.doesNotMatch(text, /Unrelated|Hidden ending|QUESTION_source_SENTINEL|IMAGE_private/);
    }
    nodes[0] = { ...source, data: { ...source.data, highlights: [] } };
    for (const text of read()) assert.doesNotMatch(text, /Chosen words|Unrelated|Hidden ending|QUESTION_source_SENTINEL/);
  });

  test('canvas chat omits visual links and ignores retired two-way conversation wires', () => {
    const nodes = [node('source'), node('target')];
    const make = edges => buildCanvasChat(nodes, edges, 'target', 'Read the canvas.', [], 'en', 40000).messages;
    assert.deepEqual(make([edge('source', 'target', { isAssociation: true })]), make([]));
    assert.deepEqual(make([edge('target', 'source', { isBidirectional: true })]), make([]));
  });

  test('canvas chat exposes only an anchor alias and includes the whole graph exactly once', () => {
    const topic = (id, nodeNumber) => node(id, { stepKind: 'markdown', nodeNumber, mindMap: { color: '#123456', folded: true } });
    const nodes = [topic('root', 1), topic('branch', 2)];
    const edges = [edge('root', 'branch', { mindMap: true })];
    const ask = (focus, q) => buildCanvasChat(nodes, edges, focus, q, [], 'en', 10);
    const blocked = ask('branch', '#2');
    assert.equal(blocked.byId.has('branch'), false);
    assert.doesNotMatch(JSON.stringify(blocked.messages), /QUESTION_branch_SENTINEL/);
    const allowed = ask('root', '#1 #2 #1');
    assert.deepEqual(allowed.context.filter(c => c.layer === 'reference').map(c => c.node), ['root']);
    assert.equal(JSON.stringify(allowed.messages).split('QUESTION_branch_SENTINEL').length, 2);
  });

  test('canvas chat reference text and its delivery record follow the selected heading and budget', () => {
    const source = node('notes', { stepKind: 'markdown', question: '# One\nOmitted body\n# Two\nIncluded body' });
    const nodes = [source, node('target')];
    const heading = overviewRulerMarks(source.data).find(mark => mark.text === 'Two').id;
    const edges = [edge('notes', 'target', { isCrossLink: true, chapterHandle: heading })];
    const chat = budget => buildCanvasChat(nodes, edges, 'target', 'Read the selected context.', [], 'en', budget);
    const sent = chat(40000);
    const referenceText = sent.messages[0].content.split('[Referenced nodes]\n')[1];
    assert.match(referenceText, /# Two\nIncluded body/);
    assert.doesNotMatch(referenceText, /Omitted body/);
    assert.deepEqual(sent.context.filter(item => item.layer === 'reference'), [{ layer: 'reference', node: 'notes', chars: referenceText.length }]);
    const skipped = chat(1);
    assert.doesNotMatch(skipped.messages[0].content, /\[Referenced nodes\]/);
    assert.ok(skipped.context.every(item => item.layer !== 'reference'));
  });

  test('a separately continued ancestor still reaches the target and is not hidden by a reference', () => {
    const graph = fixture();
    graph.edges.push(edge('ancestor', 'target'), edge('source', 'target', { isCrossLink: true }));
    const text = textOf(buildContext('target', graph.nodes, graph.edges));
    assert.ok(text.includes('ANSWER_ancestor_SENTINEL') && text.includes('ANSWER_source_SENTINEL'));
    assert.ok(text.includes('ATTACHMENT_ancestor_SENTINEL') && !text.includes('ATTACHMENT_source_SENTINEL'));
  });

  test('direct material references keep the existing material intake behavior', () => {
    const graph = fixture(); graph.edges.push(edge('material', 'target', { isCrossLink: true }));
    const text = textOf(buildContext('target', graph.nodes, graph.edges));
    assert.ok(text.includes('[Markdown]') && text.includes('QUESTION_material_SENTINEL') && text.includes('ATTACHMENT_material_SENTINEL'));
  });

  test('a quoted question uses ordinary conversation context', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target'));
    graph.nodes[3].data.question = '> SELECTED_PASSAGE_SENTINEL\n\nExplain this passage';
    const text = textOf(buildContext('target', graph.nodes, graph.edges));
    assert.ok(text.includes('ANSWER_ancestor_SENTINEL') && text.includes('ATTACHMENT_source_SENTINEL') && text.includes('SELECTED_PASSAGE_SENTINEL'));
  });

  test('archived source stays excluded and response highlighting remains effective', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target', { isCrossLink: true }));
    graph.nodes[2].data.highlightMode = 'filter'; graph.nodes[2].data.highlights = [{ id: 'h', text: 'EXCERPT_SENTINEL' }];
    let text = textOf(buildContext('target', graph.nodes, graph.edges));
    assert.ok(text.includes('EXCERPT_SENTINEL') && !text.includes('ANSWER_source_SENTINEL'));
    graph.nodes[2].data.archived = true;
    text = textOf(buildContext('target', graph.nodes, graph.edges));
    assert.ok(!text.includes('EXCERPT_SENTINEL') && !text.includes('QUESTION_source_SENTINEL'));
  });

  test('question and answer marks tag and filter only their own speaker, including in references', () => {
    const question = 'Please explain common words.';
    const answer = 'These are common words in the answer.';
    const source = node('source', { question, response: answer, highlightMode: 'tag' });
    const target = node('target');
    const questionMark = { id: 'question-mark', source: 'question', text: 'common words' };
    const answerMark = { id: 'legacy-answer-mark', text: 'common words' };
    const check = (userText, assistantText) => {
      const { messages } = buildContext('target', [source, target], [edge('source', 'target')]);
      assert.deepEqual(messages.slice(0, 2).map(m => [m.role, m.content]), [['user', userText], ['assistant', assistantText]]);
      assert.ok(referenceBlockContent({ source }).endsWith(`\nQ: ${userText}\nA: ${assistantText}`));
    };
    const tagged = '[Important] common words [/Important]';
    source.data.highlights = [questionMark];
    check(question.replace('common words', tagged), answer);
    source.data.highlights = [answerMark];
    check(question, answer.replace('common words', tagged));
    source.data.highlightMode = 'filter';
    check(question, 'common words');
    source.data.highlights = [questionMark];
    check('common words', answer);
    source.data.highlights.push(answerMark);
    check('common words', 'common words');
    source.data.highlightMode = 'off';
    check(question, answer);
  });

  test('marking code leaves the program and matching prose intact and guidance uses its own question', () => {
    const question = 'Explain the directory.';
    const response = 'See directory.\n\n```\ndirectory\n```';
    const source = node('source', { question, response, responseIndex: 0, promptVersions: ['v1'], highlightMode: 'tag',
      promptGuidance: [{ id: 'guide', target: { versionKey: 'v1' }, text: 'Check directory.', attachments: [] }],
      highlights: [{ id: 'code', codeBlock: true, text: 'directory' },
        { id: 'followup', source: 'question', guidanceId: 'guide', text: 'directory' }] });
    const context = () => buildContext('target', [source, node('target')], [edge('source', 'target')]).messages.slice(0, 3).map(m => m.content);
    const important = '[Important] directory [/Important]';
    assert.deepEqual(context(), [question, `Check ${important}.`, `${response}\n\n${important}`]);
    assert.ok(referenceBlockContent({ source }).endsWith(`Q: ${question}\nQ: Check ${important}.\nA: ${response}\n\n${important}`));
    source.data.highlightMode = 'filter';
    assert.deepEqual(context(), [question, 'directory', 'directory']);
  });

  test('prose tags never rewrite fenced, indented, nested, inline or linked source literals', () => {
    const prose = { id: 'word', text: 'label' };
    const code = { id: 'program', text: 'label', codeBlock: true };
    const target = node('target');
    for (const literal of [
      '```js\nconst label = 1;\n```', '~~~python\nlabel = 1\n~~~', '    label = 1',
      '> ```\n> label = 1\n> ```', '`label`', '[Documentation](https://example.org/label)',
      '```ts\nconst label = 1;',
    ]) {
      const response = 'label\n\n' + literal;
      const source = node('source', { response, highlightMode: 'tag', highlights: [prose] });
      const expected = '[Important] label [/Important]\n\n' + literal;
      const chain = buildContext('target', [source, target], [edge('source', 'target')]);
      assert.equal(chain.messages.find(m => m.role === 'assistant').content, expected);
      assert.ok(referenceBlockContent({ source }).endsWith('A: ' + expected));
      if (literal.startsWith('`label') || literal.startsWith('[')) continue;
      assert.deepEqual(pruneHighlights([prose, code], literal), [code]);
      assert.deepEqual(pruneHighlights([prose, code], 'label'), [prose]);
      const mixed = node('source', { response, highlightMode: 'tag', highlights: [code, prose] });
      const tagged = buildContext('target', [mixed, target], [edge('source', 'target')]).messages[1].content;
      assert.ok(tagged.includes(literal));
      assert.equal(tagged.match(/\[Important\] label \[\/Important\]/g)?.length, 2);
      if (literal.startsWith('```ts')) assert.ok(tagged.endsWith(literal), 'No quote inside an open fence');
      assert.equal(overviewRulerMarks(mixed.data).filter(mark => !mark.chapter).length, 2);
    }
  });

  test('long repeated punctuation matches literally and does not rewrite an automatic link or a code info string', () => {
    const dashed = '-'.repeat(140) + 'end';
    const response = 'prefix ' + '-'.repeat(200) + 'x and ' + dashed + ' label https://example.org/label\n\n```label\nlabel\n```';
    const source = node('source', { response, highlightMode: 'tag', highlights: [
      { id: 'h1', text: dashed }, { id: 'h2', text: 'label' },
    ] });
    const answer = buildContext('target', [source, node('target')], [edge('source', 'target')]).messages[1].content;
    assert.equal(answer, response.replace(dashed, '[Important] ' + dashed + ' [/Important]').replace(' label ', ' [Important] label [/Important] '));
  });

  await asyncTest('only current instructions, marks and attached files participate in snapshot and model materials', async () => {
    const mark = { id: 'instruction', text: 'supplement', source: 'question', guidanceId: 'guide' };
    const firstFile = textAttachment('guide-file');
    const sample = async (responseIndex, highlights, file = firstFile) => {
      const source = node('source', { question: 'Question', response: 'Answer', questions: ['Question', 'Question'],
        responses: ['Answer', 'Answer'], responseIndex, promptVersions: ['v1', 'v2'], highlightMode: 'tag', highlights,
        promptGuidance: [{ id: 'guide', target: { versionKey: 'v1' }, text: 'supplement only', attachments: [file] }] });
      const nodes = [source, node('target')], edges = [edge('source', 'target')];
      const bundle = await compileContextBundle('target', nodes, edges, { now: '2026-01-01T00:00:00Z' });
      return { snapshot: bundle.graph.snapshot_hash, materials: bundle.context.materials.map(m => m.id),
        messages: textOf(buildContext('target', nodes, edges)), fingerprint: upstreamFingerprint('target', nodes, edges) };
    };
    const marked = await sample(0, [mark]), clean = await sample(0, []), hidden = await sample(1, [mark]);
    assert.deepEqual(marked.materials, [firstFile.id]);
    assert.match(marked.messages, /\[Important\] supplement \[\/Important\] only/);
    assert.notEqual(marked.snapshot, clean.snapshot);
    assert.notEqual(clean.snapshot, hidden.snapshot);
    assert.notEqual(marked.fingerprint, hidden.fingerprint);
    assert.deepEqual(hidden.materials, []);
    assert.doesNotMatch(hidden.messages, /supplement|guide-file/);
    assert.deepEqual(hidden, await sample(1, []));
    const changed = { ...firstFile, editedText: 'new evidence' };
    assert.notEqual((await sample(0, [mark], changed)).snapshot, marked.snapshot);
    assert.deepEqual(hidden, await sample(1, [], changed));
  });

  await asyncTest('reading-only highlights leave mainline and reference context, fingerprints and bundles unchanged', async () => {
    for (const isCrossLink of [false, true]) {
      const graph = fixture(); graph.edges.push(edge('source', 'target', { isCrossLink }));
      const source = graph.nodes[2];
      source.data.response = 'Keep the **important passage** and the remaining text.';
      const options = { now: '2026-11-12T00:00:00.000Z' };
      const baseline = buildContext('target', graph.nodes, graph.edges);
      const fingerprint = upstreamFingerprint('target', graph.nodes, graph.edges);
      const bundle = await compileContextBundle('target', graph.nodes, graph.edges, options);
      for (const highlights of [
        [{ id: 'one', text: 'important passage' }],
        [{ id: 'one', text: 'important passage' }, { id: 'two', text: 'remaining text' }],
        [{ id: 'two', text: 'remaining text' }],
        [],
      ]) {
        source.data.highlights = highlights;
        assert.deepEqual(buildContext('target', graph.nodes, graph.edges), baseline);
        assert.equal(upstreamFingerprint('target', graph.nodes, graph.edges), fingerprint);
        assert.deepEqual(await compileContextBundle('target', graph.nodes, graph.edges, options), bundle);
      }
      source.data.highlights = [{ id: 'one', text: 'important passage' }];
      source.data.highlightMode = 'tag';
      assert.match(textOf(buildContext('target', graph.nodes, graph.edges)), /\[Important\]/);
      assert.notEqual((await compileContextBundle('target', graph.nodes, graph.edges, options)).id, bundle.id);
      source.data.highlightMode = 'filter';
      const filtered = textOf(buildContext('target', graph.nodes, graph.edges));
      assert.ok(filtered.includes('important passage') && !filtered.includes('remaining text'));
      source.data.highlightMode = 'off';
      assert.deepEqual(buildContext('target', graph.nodes, graph.edges), baseline);
      assert.equal(upstreamFingerprint('target', graph.nodes, graph.edges), fingerprint);
      assert.deepEqual(await compileContextBundle('target', graph.nodes, graph.edges, options), bundle);
    }
  });

  await asyncTest('branch focus follows the wired occurrence and stays with that turn on a later follow-up', async () => {
    const source = node('source', {
      response: 'First: **result**.\n\n```txt\nresult\n```\n\nLast: result.',
      highlights: [{ id: 'repeat', text: 'result' }], highlightMode: 'tag',
    });
    const nodes = [source, node('target'), node('later', { response: '' })];
    const [first, last] = overviewRulerMarks(source.data);
    const wire = mark => ({ ...edge('source', 'target'), sourceHandle: mark.id });
    const focus = mark => buildIncomingContext('target', nodes, [wire(mark)]).messages.at(-1);
    const selection = mark => JSON.parse(focus(mark).content.split('\n').at(-1));
    assert.equal(selection(first).occurrence, 1);
    assert.equal(selection(last).occurrence, 3, 'the visible index includes the code occurrence');
    assert.match(selection(last).before, /Last: $/);
    assert.notEqual(upstreamFingerprint('target', nodes, [wire(first)]), upstreamFingerprint('target', nodes, [wire(last)]));
    const graph = [wire(last), edge('target', 'later')];
    const { messages, sources } = buildContext('later', nodes, graph);
    assert.equal(messages.length, sources.length);
    const index = sources.findIndex(item => item.highlightHandle === last.id);
    assert.deepEqual(messages[index], focus(last));
    assert.equal(messages[index + 1].content, nodes[1].data.question);
    assert.equal(sources.filter(item => item.part === 'highlight').length, 1);
    const bundle = await compileContextBundle('later', nodes, graph, { now: '2026-01-01T00:00:00Z' });
    assert.deepEqual(bundle.context.messages[index].selection, { mode: 'section', reason: 'branch-highlight', source_handle: last.id });
    const original = await compileContextBundle('later', nodes, [wire(first), graph[1]], { now: bundle.created_at });
    assert.notEqual(original.graph.snapshot_hash, bundle.graph.snapshot_hash);
  });

  await asyncTest('custom branch prompts affect new requests without changing the selection or rewriting history', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const storage = new Map();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    } });
    try {
      const source = node('source', { response: 'First: result. Second: result.', highlightMode: 'tag',
        highlights: [{ id: 'repeat', text: 'result' }] });
      const target = node('target', { response: '', responseIndex: 0 });
      const nodes = [source, target];
      const wires = [{ ...edge('source', 'target'), sourceHandle: 'ruler/text//repeat/1' }];
      const options = { now: '2026-01-01T00:00:00Z' };
      const bundle = () => compileContextBundle('target', nodes, wires, options);
      const incoming = () => buildIncomingContext('target', nodes, wires);
      const hash = () => upstreamFingerprint('target', nodes, wires);
      const baseline = await bundle();
      const original = incoming().messages.at(-1).content;
      const locator = original.split('\n').at(-1);
      assert.equal(JSON.parse(locator).occurrence, 2);
      assert.equal(original, '[Branch focus] ' + DEFAULT_HIGHLIGHT_PROMPT + '\n' + locator);
      const prompt = '只处理连线的目标。\n保留 {selected} 和 $& 字面内容。';
      saveHighlightPrompt(prompt);
      const custom = '[Branch focus] ' + prompt + '\n' + locator;
      assert.equal(incoming().highlightPrompt, prompt);
      assert.equal(incoming().messages.at(-1).content, custom);
      const draftHash = hash();
      const edited = await bundle();
      assert.notEqual(baseline.graph.snapshot_hash, edited.graph.snapshot_hash);
      assert.notEqual(baseline.id, edited.id);
      assert.equal(edited.context.messages.at(-2).content[0].text, custom);
      assert.doesNotMatch(textOf(buildIncomingContext('target', nodes, [edge('source', 'target')])), /Branch focus|只处理/);
      const sibling = node('sibling', { response: '' });
      const branches = [...nodes, sibling];
      const local = '比较第二处。\n说明计算过程。';
      const override = { ...edge('source', sibling.id, { highlightPrompt: local }), sourceHandle: wires[0].sourceHandle };
      const sameTick = [...wires, override];
      const inherited = buildIncomingContext('target', branches, sameTick);
      const independent = buildIncomingContext(sibling.id, branches, sameTick);
      assert.equal(inherited.messages.at(-1).content, custom, 'the original wire still inherits the saved preference');
      assert.equal(independent.messages.at(-1).content, '[Branch focus] ' + local + '\n' + locator);
      assert.equal(hash(), upstreamFingerprint('target', branches, sameTick), 'editing a sibling cannot invalidate this branch');
      const reset = [...wires, { ...override, data: {} }];
      assert.equal(buildIncomingContext(sibling.id, branches, reset).messages.at(-1).content, custom);
      assert.notEqual(upstreamFingerprint(sibling.id, branches, reset), upstreamFingerprint(sibling.id, branches, sameTick));
      const overridden = await compileContextBundle(sibling.id, branches, sameTick, options);
      assert.notEqual(overridden.graph.snapshot_hash, (await compileContextBundle(sibling.id, branches, reset, options)).graph.snapshot_hash);
      assert.equal(overridden.context.messages.at(-2).content[0].text, independent.messages.at(-1).content);
      const extra = { ...override, id: 'first-occurrence', target: target.id, sourceHandle: 'ruler/text//repeat/0' };
      const mixed = buildIncomingContext(target.id, branches, [...sameTick, extra]);
      assert.deepEqual(mixed.highlightPrompt, { [wires[0].id]: prompt, [extra.id]: local },
        'a mixed snapshot pins inherited and custom prompts on the target only');
      target.data.liveHighlightPrompt = prompt;
      saveHighlightPrompt('  \n ');
      assert.equal(storage.size, 0);
      assert.equal(hash(), draftHash, 'an active request keeps its instruction through a settings change');
      Object.assign(target.data, { liveHighlightPrompt: undefined, response: 'done', highlightPrompts: [prompt] });
      assert.equal(hash(), draftHash);
      assert.equal(incoming().messages.at(-1).content, original, 'rerunning reads the current preference');
      const followup = buildIncomingContext('next', [...nodes, node('next')], [...wires, edge('target', 'next')]);
      assert.equal(followup.highlightPrompt, undefined);
      assert.equal(followup.messages.find(m => m.canvasSource.part === 'highlight').content, custom);
    } finally {
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
      else delete globalThis.localStorage;
    }
  });

  test('two selections in one question keep their own prompts across edits, replay and rerun', () => {
    const source = node('source', { response: 'First: result. Second: result.', highlightMode: 'tag',
      highlights: [{ id: 'repeat', text: 'result' }] });
    const target = node('target', { response: '', responseIndex: 0 });
    const nodes = [source, target];
    const wires = overviewRulerMarks(source.data).map((mark, i) => ({
      ...edge(source.id, target.id, { isCrossLink: true, highlightPrompt: i ? 'Explain the second' : 'Verify the first' }),
      id: 'wire-' + i, sourceHandle: mark.id,
    }));
    const instructions = context => context.messages.filter(m => m.canvasSource?.part === 'highlight').map(m => {
      const lines = m.content.split('\n');
      return [JSON.parse(lines.pop()).occurrence, lines.join('\n')];
    }).sort(([a], [b]) => a - b);
    const sent = buildIncomingContext(target.id, nodes, wires);
    assert.deepEqual(instructions(sent), [[1, '[Branch focus] Verify the first'], [2, '[Branch focus] Explain the second']]);
    const reordered = buildIncomingContext(target.id, nodes, wires.map((wire, i) =>
      ({ ...wire, data: { ...wire.data, contextOrder: 1 - i } })));
    assert.deepEqual(reordered.sources.filter(s => s.part === 'highlight').map(s => s.highlightHandle),
      [wires[1].sourceHandle, wires[0].sourceHandle], 'display and request follow the same input order');
    assert.equal(sent.sources.filter(s => s.part === 'reference').length, 1, 'the source is still deduplicated');
    const inline = { before: 'Recheck the first\n', after: ' and explain.' };
    const changed = [wires[1], { ...wires[0], data: { ...wires[0].data, highlightPrompt: inline } }];
    const followup = () => buildIncomingContext('next', [...nodes, node('next')], [...changed, edge(target.id, 'next')]);
    target.data.liveHighlightPrompt = sent.highlightPrompt;
    assert.deepEqual(instructions(followup()), instructions(sent), 'edits during generation leave the current request intact');
    Object.assign(target.data, { liveHighlightPrompt: undefined, response: 'done',
      highlightPrompts: JSON.parse(JSON.stringify([sent.highlightPrompt])) });
    assert.deepEqual(instructions(followup()), instructions(sent), 'history follows the wire, independent of array order');
    const rerun = buildIncomingContext(target.id, nodes, changed);
    assert.deepEqual(instructions(rerun), [[1, '[Branch focus] Recheck the first\nresult and explain.'], [2, '[Branch focus] Explain the second']]);
    assert.deepEqual(rerun.highlightPrompt[wires[0].id], inline);
    target.data.highlightPrompts.push(JSON.parse(JSON.stringify(rerun.highlightPrompt)));
    changed[1].data.highlightPrompt = { before: '', after: '' };
    assert.deepEqual(instructions(buildIncomingContext(target.id, nodes, changed)),
      [[1, '[Branch focus] result'], [2, '[Branch focus] Explain the second']]);
    target.data.responseIndex = 1;
    assert.deepEqual(instructions(followup()), instructions(rerun));
    target.data.responseIndex = 0;
    assert.deepEqual(instructions(followup()), instructions(sent));
  });

  test('highlight links respect the selected speaker, exclusions, reading mode and missing marks', () => {
    const source = node('source', { question: 'Private context: same word', response: 'Other details: same word',
      highlightMode: 'filter', highlights: [{ id: 'q', text: 'same word', source: 'question' }, { id: 'a', text: 'same word' }] });
    const target = node('target');
    const wires = overviewRulerMarks(source.data).map(mark => ({ ...edge('source', 'target', { isCrossLink: true }), id: mark.id, sourceHandle: mark.id }));
    const compile = (data = {}, edges = wires) =>
      buildIncomingContext('target', [{ ...source, data: { ...source.data, ...data } }, target], edges);
    const focuses = result => result.messages.filter(message => message.canvasSource?.part === 'highlight');
    const result = compile();
    assert.equal(result.sources.filter(item => item.part === 'reference').length, 1);
    assert.deepEqual(focuses(result).map(m => JSON.parse(m.content.split('\n').at(-1)).source), ['question', 'answer']);
    assert.doesNotMatch(textOf(result), /Private context|Other details/);
    assert.equal(focuses(compile({ highlightMode: 'off' })).length, 0);
    assert.equal(focuses(compile({ archived: true })).length, 0);
    assert.equal(focuses(compile({ highlights: [] })).length, 0);
    assert.equal(focuses(compile({}, wires.map(wire => ({ ...wire, data: { isAssociation: true } })))).length, 0);
    const file = textAttachment('source-file');
    const fileData = { attachments: [file], highlights: [{ id: 'file', text: file.content, attachmentId: file.id }] };
    const fileWire = { ...edge('source', 'target'), sourceHandle: 'ruler/text/source-file/file/0' };
    assert.equal(focuses(compile(fileData, [fileWire])).length, 1);
    assert.equal(focuses(compile({ ...fileData, excludedAttachmentIds: [file.id] }, [fileWire])).length, 0);
    assert.equal(focuses(compile(fileData, [{ ...fileWire, data: { isCrossLink: true } }])).length, 0);
  });

  test('incoming context honors attachment exclusions and explicit inclusions without importing referenced files', () => {
    const graph = fixture();
    graph.nodes[2].data.excludedAttachmentIds = ['ancestor'];
    graph.nodes.push(node('other', { attachments: [textAttachment('other')] }));
    graph.edges.push(edge('source', 'target'), edge('other', 'target', { isCrossLink: true }));
    let result = buildIncomingContext('target', graph.nodes, graph.edges);
    assert.ok(!textOf(result).includes('ATTACHMENT_ancestor_SENTINEL'));
    result = buildIncomingContext('target', graph.nodes, graph.edges, [], ['ancestor', 'other']);
    assert.ok(textOf(result).includes('ATTACHMENT_ancestor_SENTINEL'));
    assert.ok(!textOf(result).includes('ATTACHMENT_other_SENTINEL'));
    assert.ok(!textOf(result).includes('QUESTION_target_SENTINEL'));
  });

  // Use the real store actions, replacing only networking, UI side effects
  // and placement so the exact first-generation payload can be inspected.
  const attachmentSource = readFileSync(join(root, 'src/store/slices/attachments.ts'), 'utf8').replace(
    "import { attachmentFingerprint } from '../../lib/attachments';",
    'const attachmentFingerprint = (a: { id: string; content: string }) => `${a.id}:${a.content}`;',
  )
    .replace("import { toast } from '../../lib/ui-store';", 'const toast = () => {};')
    .replace("import { t } from '../../i18n';", 'const t = (key: string) => key;');
  buildSync({ stdin: { contents: attachmentSource, resolveDir: join(root, 'src/store/slices'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: attachmentBundle, define: { 'import.meta.env': '{}' },
    loader: { '.css': 'text' }, logLevel: 'silent' });
  const { createAttachmentSlice } = await import(pathToFileURL(attachmentBundle).href);
  const contextUrl = pathToFileURL(bundle).href;
  const llmSource = readFileSync(join(root, 'src/store/slices/llm.ts'), 'utf8')
    .replace("import { pauseOwnerQueues } from '../prompt-queues';", 'const pauseOwnerQueues = () => {};')
    .replace("import { placeNewNodes } from '../../lib/layout';", 'const placeNewNodes = (nodes: unknown[]) => nodes;')
    .replace("import { COLORS } from '../../lib/constants';", 'const COLORS = { accent: "purple", warm: "orange" };')
    .replace("from '../context-builder';", `from '${contextUrl}';`)
    .replace(/import \{[^\n]+\} from '\.\.\/streaming';/, 'const activeAbortControllers = new Map(); const runNodeGeneration = async (_set: unknown, _get: unknown, _id: string, opts: unknown) => { globalThis.__capturedGeneration = opts; };')
    .replace(/import \{[^\n]+\} from '\.\.\/\.\.\/lib\/ui-store';/, 'const useUiStore = { getState: () => ({ webSearchEnabled: false, scholarSearchEnabled: false }) }; const toast = () => {}; const recallSnapshot = () => ({});')
    .replace("import { shownStaleIds } from '../../lib/stale-judge';", 'const shownStaleIds = () => [];')
    .replace("import { getCachedModels, rememberDraftExecutionModel } from '../../lib/use-models';", 'const getCachedModels = () => ({ models: [{ id: "codex/codex/new", efforts: ["high"] }] }); const rememberDraftExecutionModel = model => { globalThis.__lastSubmittedModel = model; };')
    .replace(/import \{[^\n]+\} from '\.\.\/\.\.\/lib\/agents\/agent-runtime';/, 'const requestAgentStop = async () => {};')
    .replace("import { t, fmt } from '../../i18n';", 'const t = (key: string) => key; const fmt = (key: string) => key;')
    .replace("import { condenseGuard } from '../../lib/condense-guard';", 'const condenseGuard = () => false;');
  // Keep the delete-only host guard lazy. Loading it here would recursively
  // initialize the production store and Vite UI in this generation fixture.
  buildSync({ stdin: { contents: llmSource, resolveDir: join(root, 'src/store/slices'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: llmBundle, external: [contextUrl, '../../lib/runnable-deletion'], define: { 'import.meta.env': '{}' },
    loader: { '.css': 'empty' }, logLevel: 'silent' });
  const { createLlmSlice } = await import(pathToFileURL(llmBundle).href);
  const makeStore = (graph) => {
    let state = { ...graph, pushHistory() {}, logEvent() {} };
    const get = () => state;
    const set = (patch) => { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; };
    state = { ...state, ...createAttachmentSlice(set, get), ...createLlmSlice(set, get) };
    return { get };
  };

  await asyncTest('sibling regeneration retains selected occurrences and reference boundaries', async () => {
    const source = node('source', { response: 'Pick either A or B.', highlightMode: 'tag', highlights: [{ id: 'chosen', text: 'B' }] });
    const reference = node('ref', { response: 'early here and later here', highlightMode: 'tag', highlights: [{ id: 'repeat', text: 'here' }] });
    const wires = [
      { ...edge('source', 'target', { highlightPrompt: 'Select B' }), sourceHandle: 'ruler/text//chosen/0' },
      ...overviewRulerMarks(reference.data).map((mark, i) => ({
        ...edge('ref', 'target', { isCrossLink: true, highlightPrompt: 'Explain reference ' + i }), id: mark.id, sourceHandle: mark.id,
      })),
      { ...edge('ref', 'target', { isAssociation: true }), id: 'related', sourceHandle: 'ruler/text//repeat/1' },
    ];
    const store = makeStore({ nodes: [source, reference, node('target')], edges: wires });
    await store.get().regenerate('target');
    const sibling = store.get().edges.filter(item => item.target === store.get().selectedNodeId);
    assert.equal(new Set(sibling.map(item => item.id)).size, 3);
    const expected = wires.slice(0, 3).map(item => item.sourceHandle);
    assert.deepEqual(sibling.map(item => item.sourceHandle), expected);
    assert.deepEqual(sibling.map(item => !!item.data.isCrossLink), [false, true, true]);
    const { messages, highlightPrompt } = globalThis.__capturedGeneration;
    const focuses = messages.filter(m => m.canvasSource?.part === 'highlight');
    assert.deepEqual(focuses.map(m => m.canvasSource.highlightHandle), expected);
    const prompts = wires.slice(0, 3).map(item => item.data.highlightPrompt);
    assert.deepEqual(sibling.map(item => item.data.highlightPrompt), prompts);
    assert.deepEqual(focuses.map(m => m.content.split('\n')[0]), prompts.map(prompt => '[Branch focus] ' + prompt));
    assert.deepEqual(sibling.map(item => highlightPrompt[item.id]), prompts);
  });

  await asyncTest('a same-text revision commits the next execution without relabeling the previous answer', async () => {
    const thread = '11111111-2222-3333-4444-555555555555';
    const history = { threadId: thread, question: 'Same question', response: 'Recorded answer' };
    const turn = node('source', {
      question: history.question, response: history.response, responses: [history.response], responseIndex: 0,
      model: 'codex/codex/old', executionKind: 'codex', generatedBy: ['codex/codex/old'], agentOptions: { fast: true },
      agentSession: { runtime: 'codex', sessionId: thread, nativeHistory: history },
    });
    const first = makeStore({ nodes: [turn], edges: [] });
    await first.get().editQuestion(turn.id, history.question, { model: 'api-second', agentOptions: { fast: true } });
    const apiTurn = first.get().nodes[0];
    assert.equal(apiTurn.data.model, 'api-second');
    assert.equal(globalThis.__lastSubmittedModel, 'api-second');
    assert.equal(apiTurn.data.executionKind, 'api');
    assert.equal(apiTurn.data.agentSession, undefined);
    assert.deepEqual(apiTurn.data.previousAgentSessions, [thread]);
    assert.equal(apiTurn.data.agentOptions, undefined);
    assert.deepEqual(apiTurn.data.generatedBy, ['codex/codex/old']);
    assert.deepEqual(apiTurn.data.codexThreadIds, [thread]);
    assert.deepEqual(apiTurn.data.codexHistories, [history]);
    assert.deepEqual(apiTurn.data.responses, ['Recorded answer']);
    assert.equal(globalThis.__capturedGeneration.versionMode, 'append');
    assert.deepEqual(globalThis.__capturedGeneration.messages.at(-1), { role: 'user', content: history.question });
    assert.equal(turn.data.agentSession.sessionId, thread, 'The original history snapshot remains usable for undo');

    const next = makeStore({ nodes: [{ ...apiTurn, data: { ...apiTurn.data, isLoading: false } }], edges: [] });
    await next.get().editQuestion(turn.id, 'Updated question', { model: 'codex/codex/new', agentOptions: { effort: 'high', fast: true } });
    const revised = next.get().nodes[0].data;
    assert.equal(revised.executionKind, 'codex');
    assert.equal(revised.model, 'codex/codex/new');
    assert.equal(globalThis.__lastSubmittedModel, 'codex/codex/new');
    assert.equal(revised.agentOptions.effort, 'high');
    assert.equal(revised.agentOptions.fast, undefined);
    assert.deepEqual(revised.questions, [history.question]);
    assert.deepEqual(revised.codexThreadIds, [thread]);
  });

  await asyncTest('associations exclude linked history, files and images from sends and downstream summaries', async () => {
    const graph = fixture();
    graph.nodes.push(node('child', { responses: [] }));
    graph.edges.push(edge('target', 'child'));
    const baseline = buildContext('child', graph.nodes, graph.edges);
    const fingerprint = upstreamFingerprint('child', graph.nodes, graph.edges);
    graph.edges.push(edge('source', 'target', { isAssociation: true }),
      edge('material', 'child', { isAssociation: true, isCrossLink: true }));
    assert.deepEqual(buildContext('child', graph.nodes, graph.edges), baseline);
    assert.equal(upstreamFingerprint('child', graph.nodes, graph.edges), fingerprint);
    assert.deepEqual(getContextPath('child', graph.nodes, graph.edges).map(n => n.id), ['target', 'child']);
    assert.deepEqual(ladderContextFor('target', graph.nodes, graph.edges), { thread: '', parentAnswer: undefined });
    const store = makeStore(graph);
    await store.get().editQuestion('child', 'Ask downstream');
    assert.ok(!/ancestor|source|material/.test(textOf(globalThis.__capturedGeneration)));
    assert.deepEqual(globalThis.__capturedGeneration.images, []);
    graph.edges.push(edge('ancestor', 'child', { isCrossLink: true }));
    const separateReference = textOf(buildContext('child', graph.nodes, graph.edges));
    assert.ok(separateReference.includes('ANSWER_ancestor_SENTINEL') && !separateReference.includes('ANSWER_source_SENTINEL'));
  });

  await asyncTest('rewriting a question removes obsolete instruction marks and retains matching answers and attachments', async () => {
    const source = node('source', {
      question: 'Original\n\nKeep **this detail**.', response: 'Original answer',
      responses: ['Original answer'], highlights: [
        { id: 'original', source: 'question', text: 'Original' },
        { id: 'instruction', source: 'question', text: 'this detail' },
        { id: 'answer', text: 'Original' }, { id: 'file', text: 'Original', attachmentId: 'file' },
      ],
    });
    const store = makeStore({ nodes: [source], edges: [] });
    const revised = 'Please retain this detail.';
    await store.get().editQuestion('source', revised);
    assert.deepEqual(store.get().nodes[0].data.highlights.map(mark => mark.id), ['instruction', 'answer', 'file']);
  });

  test('inherited attachment list matches material/continuation layers and excludes reference files', () => {
    const graph = fixture(); graph.edges.push(edge('source', 'target', { isCrossLink: true }));
    const state = makeStore(graph).get();
    assert.deepEqual(state.getInheritedAttachments('target'), []);
    graph.edges.push(edge('material', 'target', { isCrossLink: true }));
    assert.deepEqual(state.getInheritedAttachments('target').map((item) => item.attachment.id), ['material']);
  });

  await asyncTest('a typed node number sends only the exact same-named file and creates one reference', async () => {
    const files = [4, 8].map(number => node('file-' + number, { stepKind: 'file', nodeNumber: number,
      question: '', response: '', attachments: [{ ...textAttachment(String(number)), name: 'plan.txt' }] }));
    const store = makeStore({ nodes: files, edges: [] });
    await store.get().addQuestion('Read #8 and summarize #8.');
    const captured = globalThis.__capturedGeneration;
    assert.deepEqual(store.get().edges.map(edge => edge.source), ['file-8']);
    assert.ok(textOf(captured).includes('ATTACHMENT_8_SENTINEL'));
    assert.ok(!textOf(captured).includes('ATTACHMENT_4_SENTINEL'));
  });

  await asyncTest('an explicit mention alongside an existing association has an independent reference wire', async () => {
    const graph = fixture();
    graph.nodes[2].data.nodeNumber = 3;
    graph.nodes[3].data.responses = [];
    const relationship = { ...edge('source', 'target', { isAssociation: true }), id: 'crosslink-source-target' };
    graph.edges.push(relationship);
    const store = makeStore(graph);
    await store.get().editQuestion('target', 'Compare #3.');
    const pair = store.get().edges.filter(e => e.source === 'source' && e.target === 'target');
    assert.equal(pair.length, 2);
    assert.equal(new Set(pair.map(e => e.id)).size, 2);
    assert.deepEqual(pair[0], relationship);
    assert.ok(pair[1].data.isCrossLink);
    const text = textOf(globalThis.__capturedGeneration);
    assert.ok(text.includes('ANSWER_source_SENTINEL') && !text.includes('ANSWER_ancestor_SENTINEL'));
  });

  await asyncTest('an explicit whole-node mention can accompany a section reference', async () => {
    const source = node('source', { nodeNumber: 3, response: '## First\nOutside section\n\n## Second\nIncluded section' });
    const heading = overviewRulerMarks(source.data).find(mark => mark.text === 'Second').id;
    const store = makeStore({ nodes: [source, node('target', { responses: [] })],
      edges: [edge('source', 'target', { isCrossLink: true, chapterHandle: heading })] });
    await store.get().editQuestion('target', 'Compare the whole turn #3.');
    assert.ok(store.get().edges.some(edge => edge.source === 'source' && edge.data.isCrossLink && !edge.data.chapterHandle));
    assert.match(textOf(globalThis.__capturedGeneration), /Outside section/);
  });

  for (const hasParent of [false, true]) await asyncTest(`first-generation @mention with ${hasParent ? 'a continuation parent' : 'no parent'} includes the referenced turn and each own item once`, async () => {
    const graph = fixture();
    if (hasParent) graph.nodes.push(node('parent', { rolePrompt: 'PARENT_ROLE_SENTINEL', attachments: [textAttachment('parent'), imageAttachment('parent-image')] }));
    const store = makeStore(graph);
    await store.get().addQuestion('OWN_QUESTION_SENTINEL', { parentId: hasParent ? 'parent' : undefined, mentions: ['source'],
      initialAttachments: [textAttachment('own'), imageAttachment('own-image')] });
    const captured = globalThis.__capturedGeneration;
    const text = textOf(captured);
    assert.ok(text.includes('QUESTION_source_SENTINEL') && text.includes('ANSWER_source_SENTINEL'));
    assert.ok(!text.includes('QUESTION_ancestor_SENTINEL') && !text.includes('ANSWER_ancestor_SENTINEL') && !text.includes('ATTACHMENT_source_SENTINEL'));
    assert.equal(captured.messages.filter((message) => message.content === 'OWN_QUESTION_SENTINEL').length, 1);
    assert.equal(captured.messages.filter((message) => message.content.includes('ATTACHMENT_own_SENTINEL')).length, 1);
    assert.equal(captured.images.filter((image) => image.data === 'IMAGE_own-image_SENTINEL').length, 1);
    assert.ok(!captured.images.some((image) => image.data === 'IMAGE_source-image_SENTINEL'));
    assert.ok(!text.includes('PARENT_ROLE_SENTINEL'), 'legacy parent roles never enter the generated request');
    assert.equal(text.includes('ATTACHMENT_parent_SENTINEL'), hasParent);
    assert.equal(captured.images.length, hasParent ? 2 : 1);
  });

  await asyncTest('edited attachment text and image captions reach the first generation', async () => {
    const captioned = { ...imageAttachment('photo'), extractedText: 'prior caption', extractedBy: 'manual' };
    const store = makeStore({ nodes: [node('parent', { attachments: [captioned] })], edges: [] });
    const revise = (attachment, text) => ({ ...attachment, ...questionAttachmentPatch(attachment, attachment.name, text) });
    const pdf = { id: 'pdf', name: 'doc.pdf', type: 'application/pdf', content: 'BINARY', extractedText: 'old PDF' };
    const edited = [revise({ ...captioned, id: 'second-photo' }, 'new caption'),
      revise(textAttachment('text'), '修订'), revise(pdf, '')];
    await store.get().addQuestion('read these', { parentId: 'parent', initialAttachments: edited });
    const captured = globalThis.__capturedGeneration;
    assert.deepEqual(edited.map(questionAttachmentText), ['new caption', '修订', '']);
    assert.equal(edited[1].size, Buffer.byteLength('修订'));
    assert.equal(edited[2].content, pdf.content);
    assert.equal(edited[2].extractedText, pdf.extractedText);
    assert.ok(captured.messages.some(m => m.content.includes('prior caption')));
    assert.ok(captured.messages.some(m => m.content.includes('new caption') && m.canvasSource.attachmentId === 'second-photo'));
    assert.ok(captured.messages.some(m => m.content === '[File: text.txt]\n修订'));
    assert.ok(captured.messages.some(m => m.content === '[PDF: doc.pdf]\n'));
    assert.ok(!textOf(captured).includes('old PDF') && !textOf(captured).includes('BINARY'));
    assert.ok(captured.images.some(image => image.hasCompanion && image.canvasSource.attachmentId === 'second-photo'));
    await makeStore({ nodes: [], edges: [] }).get().addQuestion('', { initialAttachments: [captioned] });
    assert.deepEqual(globalThis.__capturedGeneration.messages.at(-1), { role: 'user', content: '' });
  });

  await asyncTest('docked follow-ups keep the canvas selection and notify once after creating a child', async () => {
    const store = makeStore({ nodes: [node('parent'), node('other')], edges: [], selectedNodeId: 'other', selectedNodeIds: ['other'] });
    const created = [];
    const options = { preserveSelection: true, onCreated: id => {
      created.push(id);
      assert.equal(store.get().nodes.find(n => n.id === id)?.data.question, 'Continue the discussion');
    } };
    await store.get().addQuestion('Continue the discussion', { ...options, parentId: 'missing' });
    assert.equal(store.get().nodes.length, 2);
    assert.deepEqual(created, []);
    await store.get().addQuestion('Continue the discussion', { ...options, parentId: 'parent' });
    assert.equal(store.get().nodes.length, 3);
    assert.deepEqual(created, [store.get().nodes.at(-1).id]);
    assert.equal(store.get().selectedNodeId, 'other');
    assert.deepEqual(store.get().selectedNodeIds, ['other']);
    assert.ok(store.get().edges.some(edge => edge.source === 'parent' && edge.target === created[0]));
  });

  await asyncTest('first-generation continuation respects attachment exclusion and ignores retired role options', async () => {
    const graph = fixture();
    const store = makeStore(graph);
    await store.get().addQuestion('OWN_QUESTION_SENTINEL', { parentId: 'source', excludeAllInheritedAttachments: true,
      inheritRole: false, rolePrompt: 'RESET_ROLE_SENTINEL', initialAttachments: [textAttachment('own'), imageAttachment('own-image')] });
    const captured = globalThis.__capturedGeneration, text = textOf(captured);
    assert.ok(text.includes('ANSWER_ancestor_SENTINEL') && !text.includes('ATTACHMENT_ancestor_SENTINEL') && !text.includes('ATTACHMENT_source_SENTINEL'));
    assert.equal(captured.images.length, 1);
    assert.ok(!text.includes('RESET_ROLE_SENTINEL') && !text.includes('ANCESTOR_ROLE_SENTINEL'));
    const created = store.get().nodes.find(n => n.id === store.get().selectedNodeId);
    assert.equal(created.data.rolePrompt, undefined, 'retired addQuestion options are not persisted');
    assert.equal(created.data.roleMode, undefined);
    assert.equal(captured.messages.filter((message) => message.content.includes('ATTACHMENT_own_SENTINEL')).length, 1);
  });
} finally {
  for (const path of [bundle, attachmentBundle, llmBundle]) {
    try { unlinkSync(path); } catch { /* A failed build may not create the bundle. */ }
  }
  rmdirSync(temporary);
}
if (failures) process.exitCode = 1;
