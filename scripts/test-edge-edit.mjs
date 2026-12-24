// Edge editing must preserve context semantics while changing appearance.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = mkdtempSync(join(tmpdir(), 'tdag-edge-edit-'));
const bundle = join(temporary, 'edge-edit.mjs');
let failures = 0;
const test = (name, run) => {
  try { run(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name}: ${error.message}`); }
};
const node = (id, extra = {}) => ({
  id, type: 'thought', position: { x: 0, y: 0 }, data: {
    question: `Question ${id}`, response: `Answer ${id}`, responses: [`Answer ${id}`], responseIndex: 0,
    isCollapsed: false, isLoading: false,
    highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
    roleMode: 'inherit', ...extra,
  },
});
const edge = (source, target, data = {}) => ({
  id: `${source}-${target}`, source, target, type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top',
  animated: false, style: { stroke: '#6B5CE7', strokeWidth: 2 }, data,
});
try {
  await build({
    stdin: { contents: `export * from './lib/edge-edit'; export { editPromptText } from './lib/highlight-prompt-text'; export { buildContext, upstreamFingerprint } from './store/context-builder';`, resolveDir: join(process.cwd(), 'src'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent', define: { 'import.meta.env': '{}' }, loader: { '.css': 'empty' },
    // The context compiler uses only this pure attachment helper; the
    // attachment upload pipeline itself requires a browser session.
    plugins: [{ name: 'attachment-fingerprint', setup(builder) {
      builder.onResolve({ filter: /\/attachments$/ }, () => ({ path: 'attachments', namespace: 'test-stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'test-stub' }, () => ({
        contents: 'export const attachmentFingerprint = a => `${a.name}|${a.size}|${a.content?.substring(0,100)}`;', loader: 'js',
      }));
    } }],
  });
  const { applyEdgeSettings, applyBatchEdgeSettings, readEdgeSettings, edgeEditRestriction, editPromptText, buildContext, upstreamFingerprint } = await import(pathToFileURL(bundle).href);
  const nodes = [node('a'), node('b', { attachments: [{ id: 'att', name: 'evidence.txt', type: 'text/plain', size: 20, content: 'ATTACHMENT EVIDENCE' }] }), node('c')];
  const parent = edge('a', 'b');
  const reference = edge('b', 'c', { isCrossLink: true, createdAt: '2026-11-04', contextOrder: 2 });
  const edges = [parent, reference];
  const change = (selected, patch, ns = nodes, es = edges) => applyEdgeSettings(selected, ns, es, { ...readEdgeSettings(selected), ...patch });
  const replace = (selected, es = edges) => es.map((item) => item.id === selected.id ? selected : item);

  test('route and label edits preserve the exact upstream content fingerprint', () => {
    const before = structuredClone(reference);
    const result = change(reference, { route: 'orthogonal', label: '  Background evidence  ' });
    assert.equal(result.ok, true);
    assert.equal(result.semanticChanged, false);
    assert.equal(result.edge.data.label, 'Background evidence');
    assert.equal(result.edge.data.route, 'orthogonal');
    assert.equal(upstreamFingerprint('c', nodes, edges), upstreamFingerprint('c', nodes, replace(result.edge)));
    assert.deepEqual(reference, before, 'the original edge remains immutable');
    assert.deepEqual(result.edge.style, reference.style);
    assert.equal(result.edge.sourceHandle, reference.sourceHandle);
  });
  test('a multiline branch instruction edits one wire independently of its appearance and siblings', () => {
    const ns = [node('a', { highlightMode: 'tag', highlights: [{ id: 'quote', text: 'Answer' }] }),
      node('b', { response: '' }), node('c', { response: '' })];
    const wires = ['b', 'c'].map(target => ({
      ...edge('a', target, { label: 'Keep label', route: 'curve', contextOrder: 2 }), sourceHandle: 'ruler/text//quote/0',
    }));
    const original = structuredClone(wires);
    const prompt = 'First line\n  Indented instruction ' + 'x'.repeat(130);
    const edited = applyBatchEdgeSettings(ns, wires, [wires[0].id], { highlightPrompt: prompt });
    assert.ok(edited.ok);
    assert.deepEqual(wires, original);
    assert.deepEqual(edited.edges[1], wires[1]);
    const selected = edited.edges[0];
    assert.deepEqual(selected.data, { ...wires[0].data, highlightPrompt: prompt });
    assert.equal(selected.sourceHandle, wires[0].sourceHandle);
    assert.notEqual(upstreamFingerprint('b', ns, wires), upstreamFingerprint('b', ns, edited.edges));
    assert.equal(upstreamFingerprint('c', ns, wires), upstreamFingerprint('c', ns, edited.edges));
    const visual = change(selected, { label: 'New label', route: 'orthogonal' }, ns, edited.edges);
    assert.ok(visual.ok);
    assert.equal(visual.semanticChanged, false);
    assert.equal(visual.edge.data.highlightPrompt, prompt);
    const reset = change(visual.edge, { highlightPrompt: '  \n  ' }, ns, replace(visual.edge, edited.edges));
    assert.ok(reset.ok);
    assert.equal(reset.semanticChanged, true);
    assert.deepEqual(reset.edge.data, { label: 'New label', route: 'orthogonal', contextOrder: 2 });
    assert.equal(upstreamFingerprint('b', ns, replace(reset.edge, edited.edges)), upstreamFingerprint('b', ns, wires));
  });
  test('range deletion never changes the linked occurrence, including repeated and multiline passages', () => {
    for (const word of ['斜率', 'A\nB']) {
      const parts = { before: word + ' ', after: '\n' + word };
      const value = parts.before + word + parts.after;
      const right = parts.before.length + word.length;
      for (let start = 0; start <= value.length; start++) {
        for (let end = start; end <= value.length; end++) {
          const edited = editPromptText(parts, word, value.slice(0, start) + value.slice(end), start, start);
          assert.deepEqual(edited.text, {
            before: parts.before.slice(0, start) + parts.before.slice(end),
            after: parts.after.slice(0, Math.max(0, start - right)) + parts.after.slice(Math.max(0, end - right)),
          });
        }
      }
      const replacement = '关于\n' + word + ' 的设计';
      assert.deepEqual(editPromptText(parts, word, replacement, replacement.length, 0).text, { before: '关于\n', after: ' 的设计' });
    }
  });
  test('ordinary, inactive and association wires cannot leak a branch instruction', () => {
    const ns = [node('a', { highlightMode: 'tag', highlights: [{ id: 'quote', text: 'Answer' }] }), node('b', { response: '' })];
    for (const wire of [parent, { ...parent, sourceHandle: 'ruler/text//deleted/0' },
      { ...parent, sourceHandle: 'ruler/text//quote/0', data: { isAssociation: true } }]) {
      const withPrompt = { ...wire, data: { ...wire.data, highlightPrompt: 'UNUSED_INSTRUCTION' } };
      assert.deepEqual(buildContext('b', ns, [withPrompt]), buildContext('b', ns, [wire]));
      assert.equal(upstreamFingerprint('b', ns, [withPrompt]), upstreamFingerprint('b', ns, [wire]));
    }
  });
  test('single-node reference sends only the source Q&A, without an upstream trail or attachments', () => {
    const ctx = buildContext('c', nodes, edges).messages.map((message) => message.content).join('\n');
    assert.ok(ctx.includes('Question b') && ctx.includes('Answer b'));
    assert.ok(!ctx.includes('Question a') && !ctx.includes('Answer a') && !ctx.includes('ATTACHMENT EVIDENCE'));
  });
  test('several ruler marks from one source preserve a single full context contribution', () => {
    for (const kind of [undefined, 'file']) {
      const ns = nodes.map(n => n.id === 'b' ? { ...n, data: { ...n.data, stepKind: kind } } : n);
      for (const isCrossLink of [true, false]) {
        const base = edge('b', 'c', { isCrossLink });
        const extra = ['one', 'two'].map(id => ({ ...base, id, sourceHandle: `ruler/text//${id}/0` }));
        const original = buildContext('c', ns, [parent, base]);
        assert.deepEqual(buildContext('c', ns, [parent, ...extra]), original);
        assert.deepEqual(buildContext('c', ns, [parent, base, ...extra]), original);
      }
    }
  });
  test('semantic changes invalidate recorded upstream content while cancellation preserves it', () => {
    const recorded = upstreamFingerprint('c', nodes, edges);
    const continued = change(reference, { relation: 'continue' });
    assert.equal(continued.ok, true);
    assert.notEqual(upstreamFingerprint('c', nodes, replace(continued.edge)), recorded);
    assert.equal(upstreamFingerprint('c', nodes, edges), recorded, 'a preview never mutates the live graph');
  });
  test('continuing context inherits actual upstream material and preserves edge metadata', () => {
    const result = change(reference, { relation: 'continue', route: 'curve', label: 'Evidence' });
    assert.equal(result.ok, true);
    assert.equal(result.semanticChanged, true);
    assert.equal(result.edge.data.isCrossLink, undefined);
    assert.equal(result.edge.data.contextOrder, 2);
    assert.equal(result.edge.data.createdAt, reference.data.createdAt);
    const ctx = buildContext('c', nodes, replace(result.edge)).messages.map((message) => message.content).join('\n');
    assert.ok(ctx.includes('Answer a') && ctx.includes('ATTACHMENT EVIDENCE'));
  });
  test('switching to a single-node reference preserves visual choices and ordering', () => {
    const continued = edge('b', 'c', { route: 'orthogonal', label: 'Existing note', contextOrder: 4 });
    const result = change(continued, { relation: 'reference' }, nodes, [parent, continued]);
    assert.equal(result.ok, true);
    assert.equal(result.edge.data.isCrossLink, true);
    assert.equal(result.edge.data.route, 'orthogonal');
    assert.equal(result.edge.data.contextOrder, 4);
    assert.equal(result.edge.data.label, 'Existing note');
    assert.equal(result.edge.style.strokeDasharray, '8 4');
  });
  test('new structural cycles, including long paths, are rejected', () => {
    const backward = edge('c', 'a', { isCrossLink: true });
    const result = change(backward, { relation: 'continue' }, nodes, [parent, edge('b', 'c'), backward]);
    assert.deepEqual(result, { ok: false, error: 'cycle' });
    assert.deepEqual(change(edge('a', 'a', { isCrossLink: true }), { relation: 'continue' }), { ok: false, error: 'self-loop' });
  });
  test('reference feedback loops remain editable without becoming structural', () => {
    const backward = edge('c', 'a', { isCrossLink: true });
    const result = change(backward, { label: 'Feedback' }, nodes, [parent, edge('b', 'c'), backward]);
    assert.equal(result.ok, true);
    assert.equal(result.edge.data.isCrossLink, true);
  });
  test('edge handles do not restrict relationship edits', () => {
    const connection = { ...edge('b', 'c'), sourceHandle: 'left', targetHandle: 'right' };
    assert.equal(edgeEditRestriction(connection, nodes), null);
    const result = change(connection, { relation: 'reference', label: 'Evidence' });
    assert.equal(result.ok, true);
    assert.equal(result.edge.data.isCrossLink, true);
    assert.equal(result.edge.sourceHandle, 'left');
    assert.equal(result.edge.targetHandle, 'right');
  });
  test('a relationship can be converted to and from an association without transmitting context', () => {
    for (const original of [reference, edge('b', 'c')]) {
      const linked = change(original, { relation: 'association', label: 'Related', route: 'curve' }).edge;
      assert.equal(readEdgeSettings(linked).relation, 'association');
      assert.equal(linked.style.strokeDasharray, '2 5');
      assert.deepEqual(buildContext('c', nodes, replace(linked)), buildContext('c', nodes, [parent]));
      for (const relation of ['reference', 'continue']) {
        const restored = change(linked, { relation }, nodes, replace(linked)).edge;
        assert.deepEqual(readEdgeSettings(restored), { relation, label: 'Related', route: 'curve' });
        assert.equal(restored.data.isAssociation, undefined);
      }
    }
  });
  test('two-way context shares upstream turns without creating structural dependencies or stale flags', () => {
    const backward = edge('c', 'a', { isCrossLink: true, contextOrder: 4 });
    const chain = [parent, edge('b', 'c'), backward];
    const both = change(backward, { relation: 'bidirectional' }, nodes, chain);
    assert.ok(both.ok && both.semanticChanged);
    assert.deepEqual(both.edge.data, { isBidirectional: true, contextOrder: 4 });
    const ordered = { ...both.edge, data: { ...both.edge.data, reverseContextOrder: 7 } };
    const wires = replace(ordered, chain);
    assert.equal(change(ordered, { relation: 'continue' }, nodes, wires).error, 'cycle');
    assert.equal(change(ordered, { label: 'Shared' }, nodes, wires).edge.data.reverseContextOrder, 7);
    for (const relation of ['association', 'reference', 'continue']) {
      const converted = change(ordered, { relation }, nodes, [ordered]).edge;
      assert.equal(readEdgeSettings(converted).relation, relation);
      assert.equal(converted.data.isBidirectional, undefined);
      assert.equal(converted.data.reverseContextOrder, undefined);
      assert.equal(converted.data.contextOrder, 4);
    }
    assert.equal(change(edge('a', 'a'), { relation: 'bidirectional' }).error, 'self-loop');
  });
  test('opposite connections cannot silently duplicate a shared input', () => {
    const other = edge('b', 'a', { isCrossLink: true });
    const both = [parent, other];
    assert.equal(change(other, { relation: 'bidirectional' }, nodes, both).error, 'duplicate');
    assert.equal(applyBatchEdgeSettings(nodes, both, both.map(e => e.id), { relation: 'bidirectional' }).error, 'duplicate');
    const visual = change(other, { relation: 'association' }, nodes, both).edge;
    const shared = change(parent, { relation: 'bidirectional' }, nodes, [parent, visual]).edge;
    assert.equal(shared.data.isBidirectional, true);
    assert.equal(change(visual, { relation: 'reference' }, nodes, [shared, visual]).error, 'duplicate');
  });
  test('mind-map branches always share context both ways, including legacy association snapshots', () => {
    const ns = [node('a', { stepKind: 'markdown', question: 'Parent topic' }),
      node('b', { stepKind: 'markdown', question: 'Child topic' }), node('c')];
    for (const flags of [{}, { isAssociation: true }, { isBidirectional: true }]) {
      const branch = edge('a', 'b', { mindMap: true, ...flags });
      assert.equal(readEdgeSettings(branch).relation, 'bidirectional');
      for (const endpoint of ['a', 'b']) {
        const wires = [branch, edge(endpoint, 'c')];
        const payload = JSON.stringify(buildContext('c', ns, wires).messages);
        assert.match(payload, /Parent topic/);
        assert.match(payload, /Child topic/);
        for (const relation of ['continue', 'reference', 'association']) {
          assert.equal(change(branch, { relation }, ns, wires).error, 'restricted');
        }
        const labeled = change(branch, { label: 'Branch', route: 'curve' }, ns, wires);
        assert.ok(labeled.ok && !labeled.semanticChanged);
        assert.equal(labeled.edge.data.mindMap, true);
        assert.deepEqual(readEdgeSettings(labeled.edge), { relation: 'bidirectional', label: 'Branch', route: 'curve' });
        const batch = [...wires].reverse();
        const original = structuredClone(batch);
        assert.equal(applyBatchEdgeSettings(ns, batch, batch.map(e => e.id), { relation: 'association' }).error, 'restricted');
        assert.deepEqual(batch, original);
      }
    }
  });
  test('associations allow feedback loops and never contribute structural cycle constraints', () => {
    const backward = edge('c', 'a', { isAssociation: true });
    assert.equal(change(backward, { relation: 'continue' }, nodes, [parent, edge('b', 'c'), backward]).error, 'cycle');
    assert.equal(change(backward, { relation: 'continue' }, nodes, [parent, edge('b', 'c', { isAssociation: true }), backward]).ok, true);
  });
  test('ordinary material wires allow all purposes, while frame links retain their role', () => {
    for (const stepKind of ['file', 'markdown', 'link', 'frame']) {
      const specialNodes = [node('a'), node('b', { stepKind }), node('c')];
      const materialEdge = edge('b', 'c');
      const visual = change(materialEdge, { route: 'orthogonal' }, specialNodes);
      assert.equal(visual.ok, true);
      assert.equal(visual.semanticChanged, false);
      for (const relation of ['reference', 'association', 'bidirectional']) {
        const result = change(materialEdge, { relation }, specialNodes);
        if (stepKind === 'frame') { assert.equal(result.error, 'restricted'); continue; }
        assert.ok(result.ok && result.semanticChanged);
        assert.equal(readEdgeSettings(result.edge).relation, relation);
        const ctx = buildContext('c', specialNodes, replace(result.edge));
        if (relation === 'association') assert.deepEqual(ctx, buildContext('c', specialNodes, [parent]));
        else assert.equal(JSON.stringify(ctx.messages).includes('Question a'), relation === 'bidirectional');
        const restored = change(result.edge, { relation: 'continue' }, specialNodes, replace(result.edge));
        assert.ok(restored.ok);
        assert.deepEqual(buildContext('c', specialNodes, replace(restored.edge)), buildContext('c', specialNodes, replace(materialEdge)));
      }
    }
  });
  test('chapter links never expand into full-node intake and highlights retain their directional scope', () => {
    const handle = 'ruler/chapter//question/section';
    for (const chapter of [{ ...reference, sourceHandle: handle }, edge('b', 'c', { chapterHandle: handle })]) {
      const visual = change(chapter, { relation: 'association' }).edge;
      assert.equal(readEdgeSettings(visual).relation, 'association');
      assert.equal(change(visual, { relation: 'continue' }).error, 'restricted');
      assert.equal(change(visual, { relation: 'bidirectional' }).error, 'restricted');
      const restored = change(visual, { relation: 'reference' }).edge;
      assert.equal(restored.data.chapterHandle ?? restored.sourceHandle, handle);
    }
    const highlight = { ...reference, sourceHandle: 'ruler/text//quote/0' };
    assert.equal(change(highlight, { relation: 'bidirectional' }).error, 'restricted');
    assert.equal(change(highlight, { relation: 'continue' }).edge.sourceHandle, highlight.sourceHandle);
  });
  test('material highlights retain their selection through purpose, routing and batch edits', () => {
    const handle = 'ruler/text//quote/0';
    for (const stepKind of ['file', 'markdown', 'link']) {
      const ns = [node('a'), node('b'), node('c', { stepKind })];
      for (const wire of [{ ...edge('b', 'c', { isAssociation: true }), sourceHandle: handle },
        edge('b', 'c', { isAssociation: true, highlightHandle: handle })]) {
        assert.equal(edgeEditRestriction(wire, ns), 'excerpt');
        const ref = change(wire, { relation: 'reference', route: 'orthogonal', label: 'Scope' }, ns, [wire]).edge;
        assert.equal(ref.data.highlightHandle, handle);
        assert.equal(readEdgeSettings(ref).relation, 'reference');
        for (const relation of ['continue', 'bidirectional']) {
          assert.equal(applyBatchEdgeSettings(ns, [parent, ref], [parent.id, ref.id], { relation }).error, 'restricted');
        }
        const visual = change(ref, { relation: 'association' }, ns, [ref]).edge;
        assert.equal(visual.data.highlightHandle, handle);
        assert.equal(visual.data.label, 'Scope');
      }
    }
  });
  test('inherited route and empty notes clear only their own optional fields', () => {
    const customized = edge('b', 'c', { isCrossLink: true, route: 'curve', label: 'Note', contextOrder: 3 });
    const result = change(customized, { route: 'inherit', label: '  ' });
    assert.equal(result.ok, true);
    assert.equal(result.edge.data.route, undefined);
    assert.equal(result.edge.data.label, undefined);
    assert.equal(result.edge.data.contextOrder, 3);
    assert.equal(result.edge.data.isCrossLink, true);
  });
  test('missing endpoints and invalid drafts fail without touching the graph', () => {
    assert.deepEqual(change(reference, { label: 'Edit' }, nodes.slice(0, 2)), { ok: false, error: 'missing-node' });
    assert.deepEqual(change(reference, { route: 'zigzag' }), { ok: false, error: 'invalid-settings' });
    assert.deepEqual(change(reference, { label: 'x'.repeat(121) }), { ok: false, error: 'invalid-settings' });
    assert.deepEqual(change(reference, { highlightPrompt: [] }), { ok: false, error: 'invalid-settings' });
  });
} finally {
  unlinkSync(bundle);
  rmdirSync(temporary);
}
if (failures) process.exitCode = 1;
