// Exercise the real context compiler without opening a canvas or calling a model.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `export * from './src/lib/graph';
      export { overviewRulerMarks, referenceExcerpt } from './src/lib/overview-ruler';
      export { runDiagnostics } from './src/lib/diagnostics';
      export { contextFocusForSelection } from './src/lib/context-focus';
      export { buildContext, buildIncomingContext, buildQuestionContext, upstreamFingerprint } from './src/store/context-builder';`,
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
  define: { 'import.meta.env': '{}' }, loader: { '.css': 'empty' },
});
const {
  branchDeletionScope, buildContext, buildIncomingContext, buildQuestionContext, contextFocusForSelection,
  directedContextEdges, edgeRelation, getContextPath, getDescendantIds, incomingContextEdges, inheritedAttachments,
  isConversationStart, overviewRulerMarks, partitionContext, referenceExcerpt, runDiagnostics, upstreamFingerprint, walkUpAncestors,
} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const node = (id, extra = {}) => ({ id, data: {
  question: 'q-' + id, response: 'a-' + id, attachments: [], highlights: [], ...extra,
} });
const topic = id => node(id, { stepKind: 'markdown', response: '', mindMap: { color: '#019283' } });
const edge = (source, target, data) => ({ id: source + '-' + target, source, target, data });
const shared = { isBidirectional: true };
const single = { isCrossLink: true };
const visual = { isAssociation: true };
const ids = list => list.map(item => item.id);
const text = result => result.messages.map(item => item.content);

test('one physical edge has two independently ordered inputs and no mirrored source selection', () => {
  const wire = { ...edge('a', 'b', { ...shared, contextOrder: 2, reverseContextOrder: 0, highlightPrompt: 'A' }),
    sourceHandle: 'ruler/text//choice/0' };
  const edges = [wire, edge('c', 'b', { contextOrder: 1 }), edge('d', 'a', { contextOrder: 1 }), edge('e', 'b', visual)];
  const nodes = [...'abcde'].map(id => node(id));
  const snapshot = structuredClone(edges);
  assert.deepEqual(ids(directedContextEdges(edges)), ['a-b', 'a-b', 'c-b', 'd-a']);
  const reverse = incomingContextEdges('a', edges)[0];
  assert.deepEqual([reverse.id, reverse.source, reverse.target, reverse.data.contextOrder], ['a-b', 'b', 'a', 0]);
  assert.equal(reverse.sourceHandle, undefined);
  assert.equal(reverse.data.highlightPrompt, undefined);
  assert.equal(incomingContextEdges('b', edges)[0], wire);
  assert.deepEqual(ids(getContextPath('a', nodes, edges)), ['c', 'b', 'd', 'a']);
  assert.deepEqual(ids(getContextPath('b', nodes, edges)), ['c', 'd', 'a', 'b']);
  assert.deepEqual(edges, snapshot);
});

test('a shortcut connecting two direct inputs respects their independent order at the merge', () => {
  const nodes = [...'abcd'].map(id => node(id));
  const edges = [edge('a', 'b', shared), edge('a', 'd', { contextOrder: 0 }), edge('c', 'b'),
    edge('d', 'b', { ...shared, reverseContextOrder: 1 })];
  assert.deepEqual(ids(getContextPath('d', nodes, edges)), ['a', 'c', 'b', 'd']);
  edges[1].data.contextOrder = 2;
  assert.deepEqual(ids(getContextPath('d', nodes, edges)), ['c', 'b', 'a', 'd']);
});

test('shared turns pass full upstream inputs to either end, but never reopen a quoted node or visual neighbor', () => {
  const file = { id: 'file', name: 'note.txt', type: 'text/plain', content: 'source file' };
  const nodes = [node('parent'), node('chat'), node('agent', { executionKind: 'codex', attachments: [file] }),
    node('other'), node('quoted'), node('hidden'), node('visual')];
  const edges = [edge('parent', 'chat'), edge('chat', 'agent', shared), edge('other', 'agent'),
    edge('hidden', 'quoted', shared), edge('quoted', 'agent', single), edge('visual', 'chat', visual)];
  const chat = buildQuestionContext(nodes[1], nodes, edges, [], false);
  const agent = buildQuestionContext(nodes[2], nodes, edges, [], false);
  assert.deepEqual(text(chat), ['[Reference: q-quoted]\nQ: q-quoted\nA: a-quoted', 'q-parent', 'a-parent',
    'q-other', 'a-other', '[File: note.txt]\nsource file', 'q-agent', 'a-agent']);
  assert.ok(text(agent).includes('a-chat'));
  assert.ok(!text(agent).includes('a-agent'));
  assert.deepEqual(inheritedAttachments('chat', nodes, edges).map(item => item.attachment.id), ['file']);
  assert.deepEqual(ids(walkUpAncestors('chat', nodes, edges).ordered), ['quoted', 'parent', 'other', 'agent', 'chat']);
  const focus = contextFocusForSelection(['chat'], nodes, edges);
  assert.deepEqual(focus.ctx, new Set(['parent', 'other', 'agent', 'quoted']));
  assert.deepEqual(focus.pathEdgeIds, new Set(['parent-chat', 'chat-agent', 'other-agent']));
  assert.deepEqual(focus.refEdgeIds, new Set(['quoted-agent']));
  assert.ok(focus.down.has('agent'));
});

test('legacy and current map branches share the complete tree exactly once, even through a folded root', () => {
  assert.equal(edgeRelation(edge('root', 'out', { ...shared, ...visual })), 'association');
  const nodes = [topic('root'), topic('left'), topic('right'), node('out')];
  nodes[0].data.mindMap.folded = true;
  const branches = [edge('root', 'left', { mindMap: true, isAssociation: true }),
    edge('root', 'right', { mindMap: true })];
  for (const branch of branches) assert.equal(edgeRelation(branch), 'bidirectional');
  for (const entry of ['root', 'left', 'right']) {
    const edges = [...branches, edge(entry, 'out')];
    const part = partitionContext('out', nodes, edges);
    assert.deepEqual(ids(part.materials).sort(), ['left', 'right', 'root']);
    assert.deepEqual(ids(part.mainline), ['out']);
    assert.equal(buildIncomingContext('out', nodes, edges).messages.length, 3);
    assert.deepEqual(text(buildIncomingContext('out', nodes, [...branches, edge(entry, 'out', single)])),
      ['[Markdown]\nq-' + entry]);
    assert.deepEqual(text(buildIncomingContext('out', nodes, [...branches, edge(entry, 'out', visual)])), []);
  }
});

test('overlapping full paths preserve directed precedence, avoid repeated turns and cannot replay the target', () => {
  const nodes = ['a', 'b', 'c', 'out'].map(id => node(id));
  const edges = [edge('a', 'out'), edge('a', 'c', shared), edge('a', 'b'), edge('b', 'c'),
    edge('c', 'out', shared), edge('b', 'out', single), edge('out', 'b', single)];
  const expected = ['q-a', 'a-a', 'q-b', 'a-b', 'q-c', 'a-c'];
  assert.deepEqual(text(buildIncomingContext('out', nodes, edges.slice(0, 4))), expected);
  assert.deepEqual(text(buildIncomingContext('out', nodes, edges)), expected);
  assert.deepEqual(text(buildQuestionContext(nodes[3], nodes, edges, [], false)), expected);
  assert.deepEqual(text(buildContext('out', nodes, edges)), [...expected, 'q-out', 'a-out']);
  const hash = upstreamFingerprint('out', nodes, edges);
  assert.equal(hash, upstreamFingerprint('out', nodes.map(n => n.id === 'out' ? node('out', { response: 'new' }) : n), edges));
  assert.notEqual(hash, upstreamFingerprint('out', nodes.map(n => n.id === 'c' ? node('c', { response: 'new' }) : n), edges));
});

test('shared inputs protect a branch from deletion but never own layout or execution descendants', () => {
  const nodes = [...'abcd'].map(id => node(id));
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('b', 'd', shared)];
  assert.ok(isConversationStart('d', edges));
  assert.deepEqual(getDescendantIds('d', edges), []);
  assert.deepEqual(getDescendantIds('b', edges), ['c']);
  assert.deepEqual([...branchDeletionScope('a', nodes, edges).ids], ['a']);
  assert.deepEqual([...branchDeletionScope('d', nodes, edges).ids], ['d']);
});

test('deleting an upstream conversation preserves passive materials and their downstream branches', () => {
  for (const material of [topic('material'), ...['markdown', 'file', 'link'].map(stepKind => node('material', { stepKind }))]) {
    const nodes = [node('root'), node('chat'), material, node('next'), node('merged')];
    const edges = [edge('root', 'chat'), edge('chat', 'material'), edge('material', 'next'),
      edge('chat', 'merged'), edge('next', 'merged')];
    assert.deepEqual(branchDeletionScope('root', nodes, edges), { ids: new Set(['root', 'chat']), retained: 3 });
    assert.deepEqual(branchDeletionScope('material', nodes, edges), { ids: new Set(['material', 'next']), retained: 1 });
  }
});

test('a selected passage reaches material targets without its source, attachments, sibling text or earlier turns', () => {
  const source = node('source', { response: 'Private prefix. Chosen passage. Private suffix.', highlightMode: 'tag',
    highlights: [{ id: 'selection', text: 'Chosen passage' }],
    attachments: [{ id: 'secret', name: 'hidden.txt', type: 'text/plain', content: 'Private file' }] });
  const handle = overviewRulerMarks(source.data).find(mark => mark.text === 'Chosen passage').id;
  for (const target of [topic('target'), ...['markdown', 'file', 'link'].map(stepKind => node('target', { stepKind }))]) {
    const nodes = [node('earlier'), source, target, node('out')];
    const edges = [edge('earlier', 'source'), edge('target', 'out')];
    for (const wire of [
      { ...edge('source', 'target', { ...single, highlightHandle: handle }), sourceHandle: 'continue' },
      { ...edge('source', 'target', single), sourceHandle: handle },
    ]) {
      const graph = [...edges, wire];
      for (const id of ['target', 'out']) {
        const part = partitionContext(id, nodes, graph);
        assert.deepEqual(part.references.map(ref => ref.rangeHandle), [handle]);
        assert.equal(referenceExcerpt(part.references[0]), 'Chosen passage');
        assert.deepEqual(inheritedAttachments(id, nodes, graph), []);
        assert.ok(!ids(getContextPath(id, nodes, graph, { wholeNodesOnly: true })).includes('source'));
        const incoming = buildIncomingContext(id, nodes, graph);
        assert.deepEqual(incoming.sources.filter(item => item.layer === 'reference'),
          [{ layer: 'reference', refSourceId: 'source', part: 'reference', highlightHandle: handle }]);
        assert.deepEqual(text(incoming).filter(s => s.includes('Chosen')), ['[Reference]\nChosen passage']);
        assert.doesNotMatch(text(incoming).join('\n'), /Private|q-source|earlier|hidden.txt|Branch focus/);
      }
      assert.deepEqual(contextFocusForSelection(['out'], nodes, graph).refEdgeIds, new Set([wire.id]));
      const visualWire = { ...wire, data: { ...wire.data, ...visual } };
      assert.deepEqual(text(buildIncomingContext('target', nodes, [...edges, visualWire])), []);
      assert.deepEqual(text(buildIncomingContext('out', nodes, [wire, edge('target', 'out', single)])),
        text(buildIncomingContext('out', nodes, [edge('target', 'out', single)])));
      for (const patch of [{ archived: true }, { highlights: [] }, { highlightMode: 'off' }]) {
        const changed = nodes.map(n => n === source ? { ...n, data: { ...n.data, ...patch } } : n);
        assert.deepEqual(text(buildIncomingContext('target', changed, graph)), []);
        assert.equal(contextFocusForSelection(['out'], changed, graph).refEdgeIds.size, 0);
      }
    }
  }
});

test('multiple paths through the map retain one reference per range and no access to the full source file', () => {
  const attachment = { id: 'file', name: 'report.md', type: 'text/markdown', content: '# Private\nOmitted\n# Public\nQuoted text' };
  const file = node('file', { stepKind: 'file', question: '', response: '', highlightMode: 'tag', attachments: [attachment],
    highlights: [{ id: 'part', text: 'Quoted text', attachmentId: 'file' }] });
  const marks = overviewRulerMarks(file.data);
  const chapterHandle = marks.find(m => m.text === 'Public').id;
  const highlightHandle = marks.find(m => m.text === 'Quoted text').id;
  const nodes = [file, topic('root'), topic('leaf'), node('out')];
  const links = [edge('root', 'leaf', { mindMap: true }), edge('leaf', 'out'), edge('root', 'out')];
  for (const [range, value] of [[{ chapterHandle }, '# Public\nQuoted text'], [{ highlightHandle }, 'Quoted text']]) {
    const edges = [...links, ...['root', 'leaf'].map(id => edge('file', id, { ...single, ...range }))];
    const excerpts = result => text(result).filter(s => s.startsWith('[Reference]'));
    const incoming = buildIncomingContext('out', nodes, edges);
    assert.deepEqual(excerpts(incoming), ['[Reference]\n' + value]);
    assert.doesNotMatch(text(incoming).join('\n'), /Private|Omitted|report\.md/);
    assert.deepEqual(inheritedAttachments('out', nodes, edges), []);
    assert.deepEqual(incoming.sources.filter(item => item.layer === 'reference'),
      [{ layer: 'reference', refSourceId: 'file', part: 'reference', ...range }]);
    assert.deepEqual(excerpts(buildIncomingContext('out', nodes, edges, ['file'])), []);
    const excluded = nodes.map(n => n.id === 'root' ? { ...n, data: { ...n.data, excludedAttachmentIds: ['file'] } } : n);
    assert.deepEqual(excerpts(buildIncomingContext('out', excluded, edges)), []);
    assert.equal(referenceExcerpt(partitionContext('out', excluded, edges).references[0]), undefined);
    assert.equal(contextFocusForSelection(['out'], excluded, edges).refEdgeIds.size, 0);
    const restored = excluded.map(n => n.id === 'out' ? { ...n, data: { ...n.data, includedAttachmentIds: ['file'] } } : n);
    assert.equal(referenceExcerpt(partitionContext('out', restored, edges).references[0]), value);
    assert.deepEqual(excerpts(buildIncomingContext('out', excluded, edges, [], ['file'])), excerpts(incoming));
    const tool = { ...file, data: { ...file.data, attachments: [{ ...attachment, name: 'tool: Read.md' }] } };
    assert.deepEqual(excerpts(buildIncomingContext('out', [tool, ...nodes.slice(1)], edges, [], [], [], true)), []);
    const fingerprint = upstreamFingerprint('out', nodes, edges);
    const updated = text => [{ ...file, data: { ...file.data, attachments: [{ ...attachment, content: text }] } }, ...nodes.slice(1)];
    assert.equal(upstreamFingerprint('out', updated(attachment.content.replace('Omitted', 'Unrelated')), edges), fingerprint);
    assert.notEqual(upstreamFingerprint('out', updated(attachment.content.replace('Quoted', 'Changed')), edges), fingerprint);
  }
});

test('one material reference stops at its own body, deduplicating equivalent files but retaining independent revisions', () => {
  const sharedFile = { name: 'file.bin', type: 'application/octet-stream', size: 42, content: 'AAAA',
    opaqueFile: true, extractedBy: 'manual', extractedText: 'Saved extraction' };
  const nodes = [node('private'), node('mat', { stepKind: 'markdown', attachments: [{ ...sharedFile, id: 'first' }] }),
    node('extra', { stepKind: 'file', question: '', attachments: [{ ...sharedFile, id: 'copy' },
      { ...sharedFile, id: 'revised', extractedText: 'Separate revision' }] }), topic('root'), node('out')];
  const edges = [edge('private', 'mat'), edge('mat', 'root', single), edge('extra', 'root', single), edge('root', 'out')];
  const incoming = text(buildIncomingContext('out', nodes, edges));
  assert.deepEqual(incoming.filter(s => s.includes('file.bin')), ['[File: file.bin]\nSaved extraction', '[File: file.bin]\nSeparate revision']);
  assert.ok(incoming.includes('[Markdown]\nq-mat'));
  assert.doesNotMatch(incoming.join('\n'), /private/);
  assert.deepEqual(inheritedAttachments('out', nodes, edges).map(item => item.attachment.id), ['first', 'revised']);
});

test('cleanup keeps chapter and passage wires even when a whole-node route is present', () => {
  const nodes = [node('a'), node('b'), topic('c')];
  const route = [edge('a', 'b'), edge('b', 'c')];
  const findings = wire => runDiagnostics(nodes, [...route, wire]).filter(f => f.fixable);
  assert.equal(findings(edge('a', 'c', single)).length, 1);
  for (const wire of [edge('a', 'c', { ...single, chapterHandle: 'ruler/chapter//question/heading' }),
    edge('a', 'c', { ...single, highlightHandle: 'ruler/text//quote/0' }),
    { ...edge('a', 'c', single), sourceHandle: 'ruler/text//quote/0' }]) {
    assert.deepEqual(findings(wire), []);
  }
});

test('a large bidirectional ring is finite and each node and wire is counted once', () => {
  const nodes = Array.from({ length: 12000 }, (_, i) => topic(String(i)));
  const edges = nodes.map((n, i) => edge(n.id, nodes[(i + 1) % nodes.length].id, shared));
  const { ordered, visitedEdgeIds } = walkUpAncestors('0', nodes, edges);
  assert.equal(ordered.length, nodes.length);
  assert.equal(new Set(ids(ordered)).size, nodes.length);
  assert.equal(ordered.at(-1).id, '0');
  assert.equal(visitedEdgeIds.size, edges.length);
});
