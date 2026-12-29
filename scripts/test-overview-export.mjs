import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

// Bundle in memory with the real sensitive scanner and Office digest matching.
// Only the UI locale bootstrap needs a browser facade.
const bundle = await build({
  entryPoints: [resolve(import.meta.dirname, '../src/lib/overview-export.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', define: { 'import.meta.env': '{}' },
  loader: { '.css': 'empty' }, logLevel: 'silent',
  banner: { js: "const window = { location: { search: '' }, addEventListener() {} }, localStorage = { getItem() { return null }, setItem() {} };" },
});
const { prepareOverviewExport: prepare } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const center = { x: -51, y: 524.5, zoom: .8 };
const secret = 'sk-' + 'X'.repeat(24);
const node = (id, data = {}, extra = {}) => ({
  id, type: 'thought', position: { x: 15, y: -40 }, data: { question: 'Q', response: 'A', attachments: [], ...data }, ...extra,
});
const file = (name, content, extra = {}) => ({ id: 'private-file', name, type: 'text/plain', size: 15, content, ...extra });
const scene = (nodes, extra = {}) => ({ graph: { nodes, edges: [], ...extra } });
const encoded = text => Buffer.from(text).toString('base64');
const digest = text => createHash('sha256').update(text).digest('hex');

test('publish only the current presentation, camera and visible edges without changing the original', async () => {
  const source = scene([
    node('private-node', {
      question: 'Shown', response: 'Answer', responseIndex: 1, responses: [secret, 'Answer'], questions: ['private', 'Shown'],
      displayName: 'Label', displaySummary: 'Summary', detailLevel: 'summary', isEditing: true, isLoading: true,
      agentSession: { cwd: 'private', sessionId: 'private' }, importSource: { runner: 'private' }, reasoning: secret,
      agentActivities: [[{ command: secret }]], codexThreadIds: ['private'], codexVisuals: [[{ html: 'private' }]],
      highlights: [{ text: 'private' }], promptGuidance: [{ attachments: [file('private.txt', secret)] }],
      extra: 'private', initialDraftText: 'private', previousAgentSessions: ['private'],
    }, { measured: { width: 300, height: 150 }, selected: true, style: { background: 'private' } }),
    node('private-map', { stepKind: 'markdown', mindMap: { body: 'Body', color: '#2288aa', shape: 'pill',
      research: { run: 'private' }, bodyDocument: { docx: 'private' }, figures: [{ data: 'private' }] } }),
    node('private-frame', { stepKind: 'frame', frameColor: 'gray', frameCarry: false }),
    node('private-link', { stepKind: 'link', question: 'Snapshot', linkUrl: 'private', linkSnapshotHtml: 'private' }),
    node('hidden', { response: secret }, { hidden: true }), node('archived', { archived: true }),
    node('side', { sideChatMember: true }), node('pending', { promptReservation: 'private' }),
    node('run', { stepKind: 'python', runResult: 'private' }), node('todo', { stepKind: 'todo' }),
  ], {
    events: ['private'], promptQueues: { content: 'private' }, projectId: 'private', lastNodeNumber: 200,
    edges: [
      { id: 'private-edge', source: 'private-node', target: 'private-map', sourceHandle: 'right', targetHandle: 'private',
        data: { label: 'Route', route: 'curve', mindMap: true, highlightPrompt: 'private', createdAt: 'private' } },
      { id: 'hidden-edge', source: 'private-node', target: 'private-link', hidden: true },
      { id: 'incident', source: 'side', target: 'private-node' },
    ],
  });
  const original = structuredClone(source);
  const pack = await prepare(source, 'Overview', { ...center, metadata: 'private' });
  assert.deepEqual(source, original);
  assert.equal(pack.flagged, false);
  assert.equal(pack.excluded, 6);
  assert.equal(pack.bytes.type, 'application/json');
  const json = await pack.bytes.text();
  assert.equal(json, JSON.stringify(pack.sample));
  assert.doesNotMatch(json, /private|sk-X/);
  const sample = JSON.parse(json);
  assert.deepEqual({ ...sample, graph: undefined }, {
    format: 'thoughtdag-overview', version: 1, id: 'overview.default', name: 'Overview', center, graph: undefined,
  });
  const { nodes, edges } = sample.graph;
  assert.deepEqual(Object.keys(sample.graph).sort(), ['edges', 'nodes']);
  assert.deepEqual(nodes.map(n => n.id), ['node-1', 'node-2', 'node-3', 'node-4']);
  const data = nodes[0].data;
  assert.deepEqual([data.question, data.responses, data.responseIndex, data.displayName, data.displaySummary, data.detailLevel],
    ['Shown', ['Answer'], 0, 'Label', 'Summary', 'summary']);
  assert.equal(data.isEditing || data.isLoading, false);
  assert.deepEqual(nodes[0].position, { x: 15, y: -40 });
  assert.equal(nodes[0].width, 300);
  assert.deepEqual(nodes[1].data.mindMap, { body: 'Body', color: '#2288aa', shape: 'pill' });
  assert.equal(nodes[2].data.frameCarry, false);
  assert.equal(nodes[3].data.stepKind, 'markdown');
  assert.deepEqual(edges, [{ id: 'edge-1', source: 'node-1', target: 'node-2', type: 'smoothstep',
    sourceHandle: 'right', data: { label: 'Route', route: 'curve', mindMap: true } }]);
});

test('list only embedded display material and retain pages matching the exported Office revision', async () => {
  const source = scene([
    node('a', { stepKind: 'file', attachments: [
      file('C:\\private\\paper.docx', encoded('old'), { editedDocxContent: encoded('current'), editedDocxRevision: 'private',
        treePath: 'private', extractedText: 'private', editedHtml: 'private', officeFileId: 'private' }),
      file('/home/private/paper.pdf', encoded('old'), { pdfFileContent: encoded('saved'), pdfAnnotations: [{ text: 'private' }] }),
      file('private.py', 'private'), file('busy.txt', 'private', { isExtracting: true }),
      file('missing.xlsx', encoded('old'), { editedDocxRevision: 'private' }),
    ] }),
    node('b', { attachments: [
      file('note.md', 'abc', { paths: ['private'], type: 'private' }), file('photo.png', encoded('image')),
      file('tool: private.txt', secret), file('trace.txt', 'private', { op: 'run' }),
    ] }),
    node('c', { stepKind: 'file', attachments: [file('video.mp4', 'private')] }),
    node('d', { stepKind: 'frame', attachments: [file('unrelated.txt', 'private')] }),
  ], { officePreviews: { [digest('current')]: encoded('pages'), [digest('old')]: encoded('old'), [digest('other')]: 'private' } });
  const pack = await prepare(source, 'Review', center);
  assert.equal(pack.count, 4);
  assert.deepEqual(pack.files, ['paper.docx', 'paper.pdf', 'note.md', 'photo.png'].map((name, i) => ({ key: 'file-' + (i + 1), name })));
  assert.equal(pack.excluded, 1);
  assert.equal(pack.omitted, 7);
  assert.equal(pack.flagged, false);
  const json = await pack.bytes.text();
  assert.doesNotMatch(json, /private|sk-X/);
  const { nodes, officePreviews } = JSON.parse(json).graph;
  assert.deepEqual(officePreviews, { [digest('current')]: encoded('pages') });
  const files = nodes.flatMap(n => n.data.attachments);
  assert.deepEqual(files.map(f => f.content), [encoded('current'), encoded('saved'), 'abc', encoded('image')]);
  assert.equal(files[0].size, 7);
  assert.deepEqual(files.map(f => f.type), [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/pdf', 'text/markdown', 'image/png',
  ]);
  for (const f of files) assert.deepEqual(Object.keys(f).sort(), ['content', 'id', 'name', 'size', 'type']);
});

test('strip local path references and reject nested metadata in display fields', async () => {
  const data = { question: 'See [file](file:///Users/private/path.md) or [file](/D:/private/path.md)',
    response: 'C:\\Users\\private\\path\n:codex-file-citation{path="private/path.txt"}',
    displayName: { private: true }, displaySummary: '/home/private/path', frameColor: 'private', lockAspectRatio: { private: 1 },
    attachments: [file('readme.txt', '\\\\server\\private\\file')], mindMap: { body: 'https://example.org/home/readme', color: ['#aaaaaa'] } };
  const pack = await prepare(scene([node('a', data)]), 'Overview', center);
  assert.doesNotMatch(await pack.bytes.text(), /private|file:|server/);
  assert.equal(pack.sample.graph.nodes[0].data.mindMap.body, 'https://example.org/home/readme');
});

test('scan the active answer, plain-text attachments and captions including the package name and edge label', async () => {
  for (const data of [{ response: secret }, { displayName: secret }, { displaySummary: 'TOKEN="01234567890123456789"' },
    { attachments: [file('log.txt', secret)] },
    { attachments: [file(secret + '.pdf', encoded('doc'))] }, { mindMap: { body: secret } }]) {
    assert.equal((await prepare(scene([node('a', data)]), 'Review', center)).flagged, true);
  }
  assert.equal((await prepare(scene([node('a')]), secret, center)).flagged, true);
  const edges = [{ source: 'a', target: 'b', data: { label: secret } }];
  assert.equal((await prepare(scene([node('a'), node('b')], { edges }), 'Review', center)).flagged, true);
});

test('do not publish an empty canvas, unsupported files or frames alone', async () => {
  assert.equal(await prepare(scene([]), 'Overview', center), null);
  const nodes = [node('frame', { stepKind: 'frame' }), node('file', { stepKind: 'file', attachments: [file('a.pdf', '')] })];
  assert.equal(await prepare(scene(nodes), 'Overview', center), null);
});
