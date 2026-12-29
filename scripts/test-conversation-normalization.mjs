import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = mkdtempSync(join(tmpdir(), 'thoughtdag-normalization-'));
try {
  const bundle = join(temporary, 'normalization.mjs');
  await build({
    stdin: { contents: `export * from './lib/normalize-graph';
      export { isConversationStart } from './lib/graph';
      export { healLegacyMarkdownEdges } from './lib/layout';
      export { buildContext } from './store/context-builder';`,
    resolveDir: join(process.cwd(), 'src'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: bundle,
    define: { 'import.meta.env': '{}' }, logLevel: 'silent',
    plugins: [{ name: 'attachment-io', setup(builder) {
      builder.onResolve({ filter: /\/attachments$/ }, () => ({ path: 'attachments', namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export const attachmentFingerprint = a => a.id;', loader: 'js',
      }));
    } }],
  });
  const { normalizeConversationGraph, isConversationStart, healLegacyMarkdownEdges, buildContext } = await import(pathToFileURL(bundle).href);
  const node = (id, extra = {}) => ({ id, type: 'thought', position: { x: 0, y: 0 }, data: {
    question: `Question ${id}`, response: `Answer ${id}`, responses: [`Answer ${id}`], responseIndex: 0,
    highlights: [], attachments: [], ...extra,
  } });
  const oldSteps = {
    nodes: [
      node('submitted', { stepKind: 'human', askedAt: '2025-01-01', instruction: 'Enter a city', question: 'Nanjing', response: '', responses: [] }),
      node('finished', { stepKind: 'prompt', instruction: 'Question finished' }),
      node('unused', { stepKind: 'prompt', question: 'Compare', instruction: 'Compare both routes', response: '', responses: [] }),
    ],
    edges: [{ id: 'next', source: 'submitted', target: 'finished' }, { id: 'later', source: 'finished', target: 'unused' }],
  };
  const plain = normalizeConversationGraph(oldSteps);
  assert.deepEqual(plain.edges, oldSteps.edges);
  assert.ok(plain.nodes.every(n => !('stepKind' in n.data) && !('instruction' in n.data)));
  assert.deepEqual(plain.nodes.map(n => n.data.question), ['Nanjing', 'Question finished', 'Compare\n\nCompare both routes']);
  assert.equal(plain.nodes[0].data.displaySummary, 'Enter a city');
  assert.deepEqual(plain.nodes[1].data.responses, ['Answer finished']);
  assert.equal(plain.nodes[2].data.response, '');
  assert.deepEqual(normalizeConversationGraph(plain), plain);
  assert.equal(oldSteps.nodes[0].data.instruction, 'Enter a city');
  console.log('PASS old steps become ordinary turns, retain text and answers, and stay stable across reloads');

  const document = { id: 'pdf', name: 'Notes.pdf', type: 'application/pdf', content: 'JVBERg==' };
  const materials = {
    nodes: [
      node('outline', { stepKind: 'markdown', question: '## Notes', study: { kind: 'chapter' } }),
      node('paper', { stepKind: 'file', studyCards: [{ prompt: 'Private' }],
        attachments: [{ ...document, studyReview: { planId: 'outline' } }] }),
      node('list', { stepKind: 'todo', todo: { groups: [{ id: 'g', title: 'Keep me' }] } }),
    ],
    edges: [{ id: 'ref', source: 'outline', target: 'paper', data: { isAssociation: true } }],
  };
  const ordinary = normalizeConversationGraph(materials);
  assert.deepEqual(ordinary.nodes[0], node('outline', { stepKind: 'markdown', question: '## Notes' }));
  assert.deepEqual(ordinary.nodes[1], node('paper', { stepKind: 'file', attachments: [document] }));
  assert.equal(ordinary.nodes[2], materials.nodes[2]);
  assert.deepEqual(ordinary.edges, materials.edges);
  assert.equal(materials.nodes[1].data.attachments[0].studyReview.planId, 'outline');
  assert.deepEqual(normalizeConversationGraph(ordinary), ordinary);
  console.log('PASS retired metadata leaves Markdown, PDF files, tasks and links intact');

  const origin = { runner: 'codex', sessionId: 'original', itemIds: [] };
  const imported = [node('before', { importSource: origin }), node('annotation', { stepKind: 'markdown', importSource: origin }),
    node('after', { importSource: origin }), node('outside')];
  const incoming = { id: 'in', source: 'before', target: 'annotation' };
  const onward = { id: 'out', source: 'annotation', target: 'after' };
  const intentional = [{ ...incoming, id: 'reference', data: { isCrossLink: true } },
    { ...incoming, id: 'manual', sourceHandle: 'continue', targetHandle: 'top' },
    { ...incoming, id: 'external', source: 'outside' }];
  assert.deepEqual(healLegacyMarkdownEdges(imported, [incoming, onward, ...intentional]),
    [onward, ...intentional, { ...incoming, target: 'after' }]);
  assert.deepEqual(healLegacyMarkdownEdges(imported, [incoming]), [incoming], 'preserve inputs without an imported onward turn');
  const saved = {
    nodes: [node('opening', { isRoot: false, rolePrompt: 'Old inherited role', roleMode: 'set-next' }), node('source', { isBranch: true, condensedFrom: ['old-a', 'old-b'] }), node('target', {
      isRoot: true, isEvaluator: true, autoRerun: true, autoRerunRounds: 5, evaluatorTrigger: 'auto',
      rolePrompt: 'Old own role', roleMode: 'reset', roleSourceId: 'opening', roleSourceNodeId: 'opening', appliedRole: 'Old saved role',
      stepKind: 'review', fanoutRoles: [{ name: 'Old role', prompt: 'Old instruction' }],
      branchContext: 'Selected evidence\nsecond line', questions: ['First question', 'Second question'],
    })],
    edges: [
      { id: 'a', source: 'opening', target: 'source', data: { isBranchFromSelection: true, branchYRatio: .6 } },
      { id: 'b', source: 'source', target: 'target', animated: true,
        style: { stroke: '#ff0000', strokeDasharray: '4 4' },
        data: { isCrossLink: true, isWatch: true, followsTip: true, contextDepth: 'full', label: 'Evidence', route: 'curve' } },
      { id: 'related', source: 'opening', target: 'target', data: { isAssociation: true, isCrossLink: true, isWatch: true, label: 'Related' } },
    ],
  };
  const original = JSON.stringify(saved);
  const cleaned = normalizeConversationGraph(saved);
  assert.equal(JSON.stringify(saved), original, 'loading does not mutate the source backup');
  assert.equal('condensedFrom' in cleaned.nodes[1].data, false, 'old copies shed the source ids');
  assert.equal(cleaned.nodes[1].data.response, 'Answer source');
  assert.deepEqual(normalizeConversationGraph(cleaned), cleaned, 'reload and export cannot duplicate the selected quote');
  assert.equal(cleaned.nodes[2].data.response, 'Answer target', 'saved answers survive cleanup');
  assert.deepEqual(cleaned.nodes[2].data.responses, ['Answer target']);
  assert.ok(cleaned.nodes[2].data.questions.every(q => q.startsWith('> Selected evidence\n> second line\n\n')));
  assert.equal(cleaned.nodes[2].data.stepKind, undefined, 'retired steps become ordinary turns, never automatic prompts');
  assert.doesNotMatch(JSON.stringify(cleaned), /"(?:isRoot|isBranch|isEvaluator|autoRerun|autoRerunRounds|evaluatorTrigger|branchContext|fanoutRoles|rolePrompt|roleMode|roleSourceId|roleSourceNodeId|appliedRole|isWatch|followsTip|isBranchFromSelection|branchYRatio|contextDepth)":/);
  assert.equal(cleaned.edges[1].source, 'source', 'the explicit connection is retained');
  assert.equal(cleaned.edges[1].animated, false);
  assert.equal(cleaned.edges[1].data.label, 'Evidence');
  assert.equal(cleaned.edges[1].data.route, 'curve');
  assert.deepEqual(cleaned.edges[2].data, { isAssociation: true, isCrossLink: true, label: 'Related' });
  const text = buildContext('target', cleaned.nodes, cleaned.edges).messages.map(m => m.content).join('\n');
  assert.ok(text.includes('Selected evidence') && text.includes('Answer source'));
  assert.ok(!text.includes('Answer opening'), 'a normalized reference carries only its source turn');
  assert.doesNotMatch(text, /Old (?:inherited|own|saved) role/, 'retired roles are never reintroduced after loading');
  assert.equal(isConversationStart('source', cleaned.edges), false);
  assert.equal(isConversationStart('opening', cleaned.edges), true);
  assert.equal(isConversationStart('source', []), true, 'removing the incoming conversation changes the start immediately');
  assert.equal(isConversationStart('target', cleaned.edges), true, 'references do not create conversation ancestry');
  assert.equal(isConversationStart('target', [...cleaned.edges, { source: 'source', target: 'target' }]), false);
  console.log('PASS legacy canvas and role cleanup, visible quotations, reference scope, and dynamic conversation starts');

  const body = '# Source\n\n- **Kept**\n- `as written`\n';
  const legacyNode = node('stable-material-id', {
    stepKind: 'note', question: body, response: '', displayName: 'My original note',
    highlights: [{ id: 'highlight', text: 'Kept' }],
    anchor: { attId: 'original-pdf', page: 3 },
    recallSource: { topicId: 'topic-1' },
  });
  legacyNode.position = { x: 125, y: 240 };
  legacyNode.width = 480;
  const currentNode = node('current', { stepKind: 'markdown', question: '', response: '' });
  const file = node('pdf', { stepKind: 'file', attachments: [{ id: 'original-pdf', pdfAnnotations: [{ id: 'comment', kind: 'note' }] }] });
  const wire = { id: 'input', source: legacyNode.id, target: 'target' };
  const migrated = normalizeConversationGraph({ nodes: [legacyNode, currentNode, file, node('target')], edges: [wire] });
  assert.deepEqual(migrated.nodes[0], { ...legacyNode, data: { ...legacyNode.data, stepKind: 'markdown' } });
  assert.equal(legacyNode.data.stepKind, 'note', 'The original backup stays intact');
  assert.equal(migrated.nodes[1], currentNode, 'A current Markdown node needs no migration');
  assert.equal(migrated.nodes[2], file, 'A PDF point note is an annotation');
  assert.equal(migrated.edges[0], wire, 'Connected materials keep their edge identity');
  assert.equal(normalizeConversationGraph(migrated).nodes[0], migrated.nodes[0]);
  assert.ok(buildContext('target', migrated.nodes, migrated.edges).messages.some(m => m.content === '[Markdown]\n' + body));
  console.log('PASS legacy Markdown node identity, raw source, annotation and context compatibility');
  const style = { color: '#3595FF', side: 'left', folded: true, layout: 'both',
    size: 'large', shape: 'pill', spacing: 'compact', filled: true, paddingX: 14, paddingY: 4.5 };
  const topics = [{ ...node('map', { stepKind: 'markdown', mindMap: style }),
    width: 160, height: 120, initialHeight: 120, measured: { width: 160, height: 120 }, style: { height: '120px' } },
    node('child', { stepKind: 'markdown', mindMap: { color: '#123456', folded: 'false', side: 'invalid',
      size: 'huge', shape: {}, spacing: 'invalid', filled: 1, paddingX: -1, paddingY: 120 } }),
    node('unsafe', { stepKind: 'markdown', mindMap: { color: 'url(https://example.org)' } }),
    node('ordinary', { mindMap: style })];
  const branch = { id: 'branch', source: 'map', target: 'child', data: { mindMap: true, isAssociation: true } };
  const restored = normalizeConversationGraph(JSON.parse(JSON.stringify({ nodes: topics, edges: [branch] })));
  assert.deepEqual(restored.nodes[0].data.mindMap, style);
  assert.equal(restored.nodes[0].width, 160);
  assert.deepEqual(restored.nodes[0].position, topics[0].position);
  for (const key of ['height', 'initialHeight', 'measured']) assert.equal(restored.nodes[0][key], undefined);
  assert.equal(restored.nodes[0].style?.height, undefined);
  assert.equal(normalizeConversationGraph(restored).nodes[0], restored.nodes[0]);
  assert.deepEqual(restored.nodes[1].data.mindMap, { color: '#123456' });
  assert.equal(restored.nodes[2].data.mindMap, undefined);
  assert.equal(restored.nodes[3].data.mindMap, undefined);
  assert.deepEqual(restored.edges[0].data, { mindMap: true, isBidirectional: true });
  assert.equal(normalizeConversationGraph(restored).edges[0], restored.edges[0]);
  assert.equal(branch.data.isAssociation, true);
  const mixed = { ...branch, data: { isAssociation: true } };
  const shared = { ...branch, data: { isBidirectional: true, contextOrder: 1, reverseContextOrder: 2 } };
  assert.deepEqual(normalizeConversationGraph({ nodes: topics, edges: [mixed, shared] }).edges,
    [mixed, { ...shared, animated: false, data: { isAssociation: true, contextOrder: 1 } }]);
  const invalid = { ...mixed, target: 'ordinary' };
  assert.deepEqual(normalizeConversationGraph({ nodes: topics, edges: [invalid] }).edges, []);
  const importedMap = normalizeConversationGraph({
    nodes: topics.slice(0, 2).map(n => ({ ...n, data: { ...n.data, mindMap: { ...style, kind: 'legacy' } } })),
    edges: [{ ...branch, data: { ...branch.data, unknownFlag: true, label: 'Branch' } },
      { id: 'note', source: 'child', target: 'map', data: { isAssociation: true, unknownFlag: true, label: 'Note' } }],
  });
  assert.deepEqual(importedMap.nodes.map(n => n.data.mindMap), [style, style]);
  assert.deepEqual(importedMap.edges[0].data, { mindMap: true, isBidirectional: true, label: 'Branch' });
  assert.deepEqual(importedMap.edges[1].data, { isAssociation: true, label: 'Note' });
  assert.deepEqual(normalizeConversationGraph(importedMap), importedMap);
  assert.deepEqual(normalizeConversationGraph(restored), restored);
  console.log('PASS topic metadata, color validation and legacy two-way branch restore');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
