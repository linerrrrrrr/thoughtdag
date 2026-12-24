// The canvas is a source too — and the contract's acid test: hand-made
// turns, wires, materials with page anchors, a person's edits and marks,
// mirrored turns that must not be counted twice, and what each request
// was actually built from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'thoughtdag.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'td-canvas-'));
const ccRoot = join(tmp, 'claude'); const canvasRoot = join(tmp, 'canvases'); const home = join(tmp, 'home');
mkdirSync(join(ccRoot, 'proj'), { recursive: true }); mkdirSync(canvasRoot, { recursive: true });
const proj = join(tmp, 'proj'); mkdirSync(proj, { recursive: true });
const L = (o) => JSON.stringify(o);

// the runner session a canvas node mirrors
const cc = (uuid, parent, type, content) => L({ type, uuid, parentUuid: parent, sessionId: 'sid-1', cwd: proj, isSidechain: false, timestamp: '2026-08-21T14:02:00.000Z', message: { role: type, content } });
writeFileSync(join(ccRoot, 'proj', 'sid-1.jsonl'), [
  cc('u1', null, 'user', '免费档模型一用就崩'),
  cc('a1', 'u1', 'assistant', [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: `${proj}/src/api.ts`, old_string: 'x = 1', new_string: 'x = 2' } }]),
  cc('r1', 'a1', 'user', [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
  cc('a2', 'r1', 'assistant', [{ type: 'text', text: '修好了。' }]),
].join('\n'));

const node = (id, data, extra = {}) => ({ id, type: 'thought', position: { x: 0, y: 0 }, data: {
  question: '', response: '', responses: [data.response ?? ''], responseIndex: 0, isCollapsed: true, isEditing: false, isEditingResponse: false, isLoading: false,
  tokenCount: 1, highlights: [], attachments: [], ...data }, ...extra });
const canvas = {
  version: 1, name: '脉冲网络综述', projectId: 'proj-snn-01', exportedAt: '2026-09-01T10:00:00.000Z',
  nodes: [
    node('n1', { question: 'surrogate gradient 的核心思想是什么', response: '第一段。\n\n它用可导的近似替代不可导的脉冲函数。', createdAt: '2026-08-30T09:00:00.000Z', lastGeneratedAt: '2026-08-30T09:01:00.000Z', generatedBy: ['glm-5.3-flash'], lastContextHash: 'abc123',
      attachments: [{ id: 'att-1', name: 'snn-review.pdf', type: 'application/pdf', size: 1000, content: '', addedAt: '2026-08-30T08:59:00.000Z', extractedText: 'Surrogate Gradient Learning in Spiking Neural Networks\nEmre Neftci, Hesham Mostafa, Friedemann Zenke\nAbstract. Spiking neural networks are…' }], anchor: { page: 7, attId: 'att-1' },
      highlights: [{ id: 'h1', text: '可导的近似', at: '2026-08-30T09:05:00.000Z' }], highlightMode: 'tag',
      references: [{ title: 'Neftci 2019', url: 'https://arxiv.org/abs/1901.09948' }] }),
    node('n2', { question: '那 STDP 呢', response: '第二段。\n\n它是局部的、无监督的时序规则。', createdAt: '2026-08-30T09:10:00.000Z', lastContextHash: 'def456' }),
    node('m1', { question: '免费档模型一用就崩（我改过）', response: '修好了。', importSource: { runner: 'claude-code', sessionId: 'sid-1', itemIds: ['u1', 'a1'], cwd: proj }, source: { question: '免费档模型一用就崩', response: '修好了。' } }),
  ],
  edges: [
    { id: 'e1', source: 'n1', target: 'n2', type: 'smoothstep' },
    { id: 'e2', source: 'm1', target: 'n2', type: 'smoothstep', data: { isCrossLink: true } },
    { id: 'related', source: 'n2', target: 'n1', type: 'smoothstep', data: { isAssociation: true } },
  ],
  events: [
    { t: '2026-08-30T09:00:30.000Z', op: 'ask', id: 'n1', d: { chars: 20 } },
    { t: '2026-08-30T09:10:05.000Z', op: 'commit', id: 'n2', d: { kind: 'request', sha: 'sha256:' + 'ab'.repeat(32), n: 4, m: 'n1,m1', model: 'glm-5.3-flash' } },
    { t: '2026-08-30T09:20:00.000Z', op: 'commit', id: 'n2', d: { kind: 'bundle', sha: 'sha256:' + 'cd'.repeat(32), bundle: 'cb_cdcdcdcdcdcdcdcd', n: 3, m: 'n1' } },
  ],
};
const canvasFile = join(canvasRoot, '脉冲网络综述.thoughtdag.json');
writeFileSync(canvasFile, JSON.stringify(canvas));

// the app's own record of the SAME canvas, in the default root — one project, two files
mkdirSync(join(home, 'canvases'), { recursive: true });
writeFileSync(join(home, 'canvases', 'proj-snn-01.thoughtdag.json'), JSON.stringify({ ...canvas, record: 'thoughtdag-canvas-record', exportedAt: '2026-09-02T10:00:00.000Z' }));
// and a record of a canvas that exists nowhere else
writeFileSync(join(home, 'canvases', 'proj-only-record.thoughtdag.json'), JSON.stringify({ version: 1, name: '只有源记录', projectId: 'proj-only-record', exportedAt: '2026-09-02T11:00:00.000Z', record: 'thoughtdag-canvas-record',
  nodes: [node('r1', { question: '自动落盘的画布也能被找到吗', response: '能。\n\n源记录不依赖备份文件夹。', createdAt: '2026-09-02T10:59:00.000Z' })], edges: [], events: [] }));

const env = { ...process.env, THOUGHTDAG_HOME: home, THOUGHTDAG_SESSION_ROOTS: ccRoot, THOUGHTDAG_CANVAS_ROOTS: canvasRoot };
const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { env, cwd: proj, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const events = (file) => run('events', file).trim().split('\n').map((l) => JSON.parse(l));

test('current and legacy Markdown nodes project their authored source as the same event', () => {
  const file = join(tmp, 'markdown.thoughtdag.json');
  const question = '# Analysis\n\nA **source** paragraph.';
  const project = stepKind => {
    writeFileSync(file, JSON.stringify({ ...canvas, nodes: [node('material', { stepKind, question })], edges: [], events: [] }));
    return events(file).filter(event => event.kind === 'message.recorded');
  };
  const current = project('markdown');
  assert.deepEqual(project('note'), current);
  assert.deepEqual(current.map(({ role, actor, excerpt }) => ({ role, actor, excerpt })), [
    { role: 'custom', actor: 'human', excerpt: question },
  ]);
});

test('a canvas backup projects onto the contract with its own runner and manifest', () => {
  const ev = events(canvasFile);
  assert.equal(ev[0].kind, 'adapter.manifest'); assert.equal(ev[0].runner, 'thoughtdag');
  const s = ev.find((e) => e.kind === 'session.started');
  assert.equal(s.sessionId, 'thoughtdag:proj-snn-01', 'the project id is the identity when the backup carries one'); assert.equal(s.title, '脉冲网络综述'); assert.equal(s.sourceId, canvasFile);
  const ids = ev.filter((e) => e.kind !== 'adapter.manifest').map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
});

test('canvas turns retain their messages even when they have an agent source', () => {
  const ev = events(canvasFile);
  const turns = ev.filter((e) => e.kind === 'turn.started');
  assert.equal(turns.length, 3);
  const m1 = turns.find((t) => t.turnId.endsWith('#m1'));
  assert.equal(m1.mirrorOf, undefined);
  assert.ok(ev.some((e) => e.kind === 'message.recorded' && e.turnId.endsWith('#m1') && e.role === 'user' && e.excerpt.includes('我改过')), 'the canvas keeps its edited text');
  assert.ok(ev.some((e) => e.kind === 'message.recorded' && e.turnId.endsWith('#m1') && e.role === 'assistant'));
  const q1 = ev.find((e) => e.kind === 'message.recorded' && e.turnId.endsWith('#n1') && e.role === 'user');
  assert.equal(q1.actor, 'human'); assert.equal(q1.modelVisible, true);
  const a1 = ev.find((e) => e.kind === 'message.recorded' && e.turnId.endsWith('#n1') && e.role === 'assistant');
  assert.equal(a1.actor, 'model');
});

test('one-way context wires are projected and visual links are omitted', () => {
  const ev = events(canvasFile);
  const edges = ev.filter((e) => e.kind === 'edge.recorded');
  assert.equal(edges.length, 2);
  assert.ok(!edges.some((e) => e.source.ref === 'related'));
  assert.ok(edges.every((e) => e.edgeType === 'context'));
  assert.equal(edges.find((e) => e.fromTurnId.endsWith('#n1')).via, 'mainline');
  assert.equal(edges.find((e) => e.fromTurnId.endsWith('#m1')).via, 'reference');
});

test('a two-way wire records both context inputs under a single physical source', () => {
  const file = join(tmp, 'shared.thoughtdag.json');
  for (const data of [{ isBidirectional: true }, { mindMap: true, isAssociation: true }]) {
    writeFileSync(file, JSON.stringify({ ...canvas, edges: [{ ...canvas.edges[0], data }] }));
    const edges = events(file).filter(e => e.kind === 'edge.recorded');
    assert.equal(edges.length, 2);
    assert.equal(edges[0].source.ref, edges[1].source.ref);
    assert.notEqual(edges[0].id, edges[1].id);
    assert.equal(edges[0].fromTurnId, edges[1].toTurnId);
    assert.equal(edges[0].toTurnId, edges[1].fromTurnId);
  }
});

test('materials, marks and edits are facts: attachment with its page, cited paper, highlight visibility, edited mirror', () => {
  const ev = events(canvasFile);
  const att = ev.find((e) => e.kind === 'artifact.attached' && e.via === 'attachment');
  assert.deepEqual(att.artifact, { id: 'thoughtdag:attachment/att-1', observedPath: 'snn-review.pdf', locator: { pages: '7' } });
  assert.equal(att.inContext, true); assert.equal(att.mediaType, 'application/pdf');
  const ref = ev.find((e) => e.kind === 'artifact.attached' && e.via === 'reference');
  assert.equal(ref.artifact.id, 'arxiv:1901.09948');
  const hl = ev.find((e) => e.kind === 'message.recorded' && e.role === 'custom');
  assert.equal(hl.actor, 'human'); assert.equal(hl.modelVisible, true, 'tag mode: the mark shapes the request');
  const edit = ev.find((e) => e.kind === 'record.edited');
  assert.equal(edit.field, 'question'); assert.ok(edit.turnId.endsWith('#m1'));
});

test('context.committed: exact from a logged commit, upstream-only from the older fingerprint', () => {
  const ev = events(canvasFile);
  const commits = ev.filter((e) => e.kind === 'context.committed');
  const exact = commits.find((c) => c.hashOf === 'request');
  assert.equal(exact.contentHash, 'sha256:' + 'ab'.repeat(32)); assert.equal(exact.completeness, 'full'); assert.equal(exact.basis, 'observed');
  assert.deepEqual(exact.members, [{ nodeId: 'n1' }, { nodeId: 'm1' }]);
  assert.equal(exact.messageCount, 4); assert.equal(exact.model, 'glm-5.3-flash');
  assert.equal(exact.id, 'thoughtdag:proj-snn-01/commit:n2@2026-08-30T09:10:05.000Z', 'id from node and time, not log position');
  const bundle = commits.find((c) => c.hashOf === 'bundle');
  assert.equal(bundle.requestId, 'cb_cdcdcdcdcdcdcdcd'); assert.equal(bundle.contentHash, 'sha256:' + 'cd'.repeat(32)); assert.equal(bundle.messageCount, 3);
  assert.notEqual(bundle.id, exact.id);
  assert.deepEqual(events(canvasFile).filter((e) => e.kind === 'context.committed').map((c) => c.id), commits.map((c) => c.id), 'stable across projections');
  const partial = commits.filter((c) => c.hashOf === 'upstream');
  assert.equal(partial.length, 2);
  assert.ok(partial.every((c) => c.completeness === 'partial' && c.members.length === 0));
});

test('indexed together, a mirrored turn counts once and the canvas answers why for its materials', () => {
  const out = run('index');
  assert.match(out, /indexed 4 sessions/, out.split('\n')[0]);
  const why = run('why', `${proj}/src/api.ts`);
  assert.match(why.split('\n')[0], /1 turn in 1 session/, 'the mirror does not double the runner turn');
  const pdf = run('why', 'snn-review.pdf');
  assert.match(pdf.split('\n')[0], /why snn-review\.pdf  \(thoughtdag:attachment\/att-1\)  ·  1 turn in 1 session/);
  assert.match(pdf, /📎 attach\s+#0  p\.7/);
  assert.match(pdf, /thoughtdag  「脉冲网络综述」/);
  assert.match(pdf, /thoughtdag:\/\/open\?canvas=proj-snn-01&node=n1/, 'a canvas hit opens the project BY ID at the node');
  assert.match(pdf, /≈ 它用可导的近似替代不可导的脉冲函数/);
  const paper = run('why', 'arxiv:1901.09948');
  assert.match(paper.split('\n')[0], /1 turn in 1 session/);
  const facts = JSON.parse(readFileSync(join(home, 'fact-index.json'), 'utf8'));
  assert.ok(!JSON.stringify(facts).includes('它用可导的近似'), 'facts hold no answer text');
});

test('a material is found by its own words — the title in its extracted text — whatever the file is called', () => {
  const hit = run('find', 'Surrogate Gradient Learning in Spiking');
  assert.match(hit.split('\n')[0], /1 turn in 1 session/);
  assert.match(hit, /M: .*\[snn-review\.pdf\] Surrogate Gradient Learning in Spiking Neural Networks/);
  assert.match(run('find', 'Neftci', '--in', 'm'), /1 turn/);
  const facts = readFileSync(join(home, 'fact-index.json'), 'utf8');
  assert.ok(!facts.includes('Friedemann'), 'material text lives in the text cache, not in facts');
});

test('the app\'s own canvas records are a default root: found without --canvas, and one project in two files counts once', () => {
  assert.match(run('find', '自动落盘的画布').split('\n')[0], /1 turn in 1 session/);
  assert.match(run('why', 'snn-review.pdf').split('\n')[0], /1 turn in 1 session/, 'the record and the backup of proj-snn-01 do not double the attachment');
  assert.match(run('status'), /3 sessions in 4 files/);
});

test('an archived node is out of the record: no turn, no wire, no commit, and the words are not found (#51)', () => {
  const file = join(canvasRoot, 'archived.thoughtdag.json');
  writeFileSync(file, JSON.stringify({ version: 1, name: '有归档', projectId: 'proj-archived', exportedAt: '2026-09-30T10:00:00.000Z',
    nodes: [
      node('k1', { question: '量子退火的退火时间怎么选', response: '按能隙。', createdAt: '2026-09-30T09:00:00.000Z' }),
      node('k2', { question: '搁置的老问题：石墨烯的带隙', response: '零带隙。', createdAt: '2026-09-30T09:05:00.000Z', archived: true }),
    ],
    edges: [{ id: 'e1', source: 'k1', target: 'k2', type: 'smoothstep' }],
    events: [{ t: '2026-09-30T09:05:05.000Z', op: 'commit', id: 'k2', d: { kind: 'request', sha: 'sha256:' + 'ef'.repeat(32), n: 2, m: 'k1' } }] }));
  const ev = events(file);
  assert.deepEqual(ev.filter((e) => e.kind === 'turn.started').map((e) => e.turnId.split('#')[1]), ['k1'], 'only the live node starts a turn');
  assert.ok(!ev.some((e) => e.kind === 'edge.recorded'), 'the wire into the archived node goes with it');
  assert.ok(!ev.some((e) => e.kind === 'context.committed'), 'so does its commit');
  assert.ok(!JSON.stringify(ev).includes('石墨烯'), 'none of its words reach the record');
  run('index');
  assert.match(run('find', '量子退火').split('\n')[0], /1 turn in 1 session/, 'the live node is found');
  assert.ok(!run('find', '石墨烯').includes('石墨烯的带隙'), 'the archived node is not');
});

test('recall reads a canvas turn from the backup', () => {
  const rec = run('recall', 'proj-snn-01', '0');
  assert.ok(rec.includes('surrogate gradient') && rec.includes('它用可导的近似'), rec.slice(0, 200));
  rmSync(tmp, { recursive: true, force: true });
});
