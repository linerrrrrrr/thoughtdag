import test from 'node:test';
import assert from 'node:assert/strict';
import type { ThoughtNode, ThoughtEdge } from '../src/types.ts';
import { InvalidResearchOutput, runRound, type ResearchCall, type RoundInput, type ResearchRequest } from '../src/lib/research/round.ts';
import { nextFrontier, researchPlan, roundTopics, watchTopics } from '../src/lib/research/lineage.ts';
import { lineageSnapshot, readLineage } from '../src/lib/research/interchange.ts';

const names = ['A', 'B', 'C', 'D'];
const input: RoundInput = {
  goal: 'Compare alternatives', language: 'en', round: 1,
  assignments: names.map(id => ({ parentId: 'private-' + id, topic: 'Topic ' + id, background: 'private material ' + id })),
  models: names.map(id => 'connection-' + id), chair: 'moderator', search: true,
};
function answer(request: ResearchRequest) {
  const { phase, seat } = request;
  if (phase === 'propose') return { title: 'Option ' + seat, claim: 'Claim ' + seat, test: 'Measurement ' + seat,
    limitation: 'Not established', sources: [1, 1, 2, 3, 4, 5, 99] };
  if (phase === 'review') return { reviews: names.filter(id => id !== seat).map(target => ({
    target, stance: target === 'A' ? 'support' : 'challenge', reason: 'Review ' + seat + '-' + target,
  })) };
  if (phase === 'respond') return { reply: 'Received ' + seat, revision: 'Revision ' + seat, next: 'Question ' + seat };
  return { title: 'Conclusion', consensus: 'Some agreement', disagreement: 'Contested',
    decisions: names.map(target => ({ target, verdict: target === 'B' ? 'drop' : target === 'C' ? 'hold' : 'advance', reason: 'Needs review' })) };
}
const complete: ResearchCall = async request => ({
  text: '```json\n' + JSON.stringify(answer(request)) + '\n```',
  sources: [
    { title: 'Original [paper](bad)', url: 'https://example.org/study(2)' },
    { title: 'Bad', url: 'javascript:alert(1)' },
    { title: 'File', url: 'file:///test' },
    { title: 'Invalid', url: 'http:///' },
    { title: 'Credentialed', url: 'https://user:secret@example.org' },
  ],
});
function graph() {
  const nodes = ['root', 'A', 'B', 'C', 'D', 'another'].map(id => ({
    id, position: { x: 0, y: 0 }, data: { question: id, stepKind: 'markdown', mindMap: { color: '#123456', body: 'body ' + id } },
  } as ThoughtNode));
  const edges = names.map(id => ({ id, source: 'root', target: id, data: { mindMap: true } } as ThoughtEdge));
  return { nodes, edges };
}

test('parallel windows share only published claims and addressed challenges across barriers', async () => {
  const requests: ResearchRequest[] = [];
  const gate = Promise.withResolvers<void>();
  const result = runRound(input, async (request, signal) => {
    requests.push(request);
    if (request.phase === 'propose' && request.seat === 'A') await gate.promise;
    return complete(request, signal);
  }, () => {}, new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(r => r.phase), Array(4).fill('propose'));
  gate.resolve();
  const { directions } = await result;
  assert.equal(requests.length, 13);
  assert.equal(directions.length, 4);
  for (const request of requests) {
    const data = JSON.parse(request.input);
    assert.doesNotMatch(request.input, /connection-|private-|moderator/);
    if (request.phase === 'propose') {
      assert.equal(request.model, 'connection-' + request.seat);
      assert.equal(request.search, true);
      assert.equal(data.background, 'private material ' + request.seat);
      assert.ok(!data.peers);
    } else {
      assert.doesNotMatch(request.input, /private material/);
      assert.equal(request.search, false);
    }
    if (request.phase === 'review') {
      assert.deepEqual(data.peers.map((p: { id: string }) => p.id), names.filter(id => id !== request.seat));
      assert.doesNotMatch(request.input, /Review [A-D]-[A-D]/);
      const shape = JSON.parse(request.system.split('\n').at(-1)!);
      assert.deepEqual(shape.reviews.map((v: { target: string }) => v.target), names.filter(id => id !== request.seat));
      assert.equal(data.seat, request.seat);
    }
    if (request.phase === 'respond') {
      assert.equal(data.reviews.length, 3);
      for (const item of data.reviews) assert.equal(item.target, request.seat);
      assert.equal(data.own.id, request.seat);
      assert.ok(!data.peers);
    }
    if (request.phase === 'decide') {
      assert.equal(request.model, input.chair);
      assert.equal(data.directions.length, 4);
      for (const direction of data.directions) assert.equal(direction.response.revision, 'Revision ' + direction.id);
    }
  }
  for (const direction of directions) {
    assert.equal(direction.reviews.length, 3);
    assert.equal(direction.proposal.sources.length, 1);
  }
});

test('the native topic projection preserves votes and tests without inventing proof or remote links', async () => {
  const result = await runRound(input, complete, () => {}, new AbortController().signal);
  result.directions[0].response.revision = '![image](https://ignored.test) <script>execute()</script>';
  const items = roundTopics(result, 'root', 'run1', 1, 'en');
  assert.equal(items.length, 5);
  assert.equal(items[0].parent, 'private-A');
  assert.match(items[0].body, /Support/);
  assert.match(items[1].body, /Challenge/);
  assert.match(items[0].body, /example.org\/study%282%29/);
  assert.doesNotMatch(items[0].body, /<script>|https:\/\/ignored|javascript:|file:|secret@/);
  assert.equal(items[4].parent, 'root');
  assert.equal(items[4].research.verdict, 'summary');
  const noSearch = await runRound({ ...input, search: false }, complete, () => {}, new AbortController().signal);
  assert.equal(noSearch.directions[0].proposal.sources.length, 0);
  assert.match(roundTopics(noSearch, 'root', 'run2', 1, 'zh')[0].body, /仍需验证/);
});

test('a new discussion reuses the saved arguments but not the previous connection identity', async () => {
  const result = await runRound(input, complete, () => {}, new AbortController().signal);
  for (const language of ['zh', 'en'] as const) {
    const g = graph();
    const notes = roundTopics(result, 'root', 'run', 1, language);
    for (const note of [notes[0], notes[4]]) {
      const item = g.nodes[1];
      Object.assign(item.data.mindMap!, { body: note.body, research: note.research });
      assert.match(note.body, /connection-A|moderator/);
      const plan = researchPlan(g, item.id, 2);
      assert.doesNotMatch(plan.assignments[0].background!, /connection-A|moderator/);
      assert.match(plan.assignments[0].background!, /Claim A|Some agreement/);
      item.data.mindMap!.body = 'x'.repeat(8000) + '\n\nFinal observation';
      const next = researchPlan(g, item.id, 2).assignments[0].background!;
      assert.ok(next.length <= 6000 && next.endsWith('Final observation'));
    }
  }
});

test('model output cannot forge a self-review, duplicate vote, missing decision or dangling target', async () => {
  for (const failure of ['self', 'duplicate', 'missing', 'unknown', 'oversized', 'invalid']) {
    const call: ResearchCall = async (request, signal) => {
      const data = answer(request);
      if (data.reviews && failure === 'self') data.reviews[0].target = request.seat;
      if (data.reviews && failure === 'duplicate') data.reviews[0].target = data.reviews[1].target;
      if (data.decisions && failure === 'missing') data.decisions.pop();
      if (data.decisions && failure === 'unknown') data.decisions[0].target = '#666';
      if (failure === 'oversized' && data.claim) data.claim = 'x'.repeat(2000);
      if (failure === 'invalid') return { text: 'not a structured response' };
      signal.throwIfAborted();
      return { text: JSON.stringify(data) };
    };
    await assert.rejects(runRound(input, call, () => {}, new AbortController().signal), InvalidResearchOutput);
  }
});

test('a missing opening peer delimiter can be recovered without inferring missing or invalid votes', async () => {
  const example = (fault?: 'self' | 'missing' | 'incomplete'): ResearchCall => async request => {
    const item = answer(request);
    if (request.phase === 'review' && item.reviews) {
      if (fault === 'self') item.reviews[1].target = request.seat;
      if (fault === 'missing') item.reviews.pop();
      if (fault === 'incomplete') item.reviews[1].reason = '';
    }
    return { text: JSON.stringify(item).replaceAll('},{"target":', '}, "target":') };
  };
  const run = (call: ResearchCall) => runRound(input, call, () => {}, new AbortController().signal);
  const { directions } = await run(example());
  assert.equal(directions[1].reviews[2].reason, 'Review D-B');
  assert.equal(directions[3].decision.target, 'D');
  for (const fault of ['self', 'missing', 'incomplete'] as const) {
    await assert.rejects(run(example(fault)), InvalidResearchOutput);
  }
});

test('search synthesis takes the last complete object and remaps only verified inline references', async () => {
  const search: ResearchCall = async (request, signal) => {
    if (request.phase !== 'propose') return complete(request, signal);
    const final = { ...answer(request), claim: 'New } { verdict [2] [3] [1] [99]', sources: ['[3]', '3'] };
    return { text: JSON.stringify(answer(request)) + '\n' + JSON.stringify(final), sources: [
      { title: 'Unsafe', url: 'javascript:unsafe()' }, { title: 'One', url: 'https://example.org/1' },
      { title: 'Two', url: 'https://example.org/2' },
    ] };
  };
  const result = await runRound(input, search, () => {}, new AbortController().signal);
  assert.deepEqual(result.directions[0].proposal.sources.map(source => source.title), ['Two', 'One']);
  assert.equal(result.directions[0].proposal.claim, 'New } { verdict [2] [1]');
  await assert.rejects(runRound(input, async (request, signal) => ({
    text: (await search(request, signal)).text + '{"partial":',
  }), () => {}, new AbortController().signal), InvalidResearchOutput);
});

test('a failed or stopped window aborts siblings and prevents later phases', async () => {
  for (const external of [false, true]) {
    const controller = new AbortController();
    const aborted: string[] = [];
    const call: ResearchCall = (request, signal) => new Promise((_, reject) => {
      assert.equal(request.phase, 'propose');
      signal.addEventListener('abort', () => { aborted.push(request.seat); reject(signal.reason); });
      if (!external && request.seat === 'A') reject(new Error('unavailable'));
    });
    const result = runRound(input, call, () => {}, controller.signal);
    if (external) controller.abort();
    await assert.rejects(result, external ? /abort/i : /unavailable/);
    assert.deepEqual(aborted, names);
  }
});

test('branch priority, parking, convergence and stale snapshots protect the chosen map', async () => {
  const g = graph();
  const initial = researchPlan(g, 'root', 2);
  assert.deepEqual(initial.assignments.map(a => a.parentId), ['root', 'root']);
  g.nodes[2].data.mindMap!.researchMark = 'verify';
  g.nodes[5].data.mindMap!.researchMark = 'focus';
  const directed = researchPlan(g, 'root', 2);
  assert.deepEqual(directed.priority, ['B']);
  assert.ok(directed.assignments.every(a => a.verify && a.background === 'body B'));
  const { directions } = await runRound(input, complete, () => {}, new AbortController().signal);
  assert.deepEqual(nextFrontier(g, 'root', directions, names).map(item => item.id), ['B']);
  delete g.nodes[2].data.mindMap!.researchMark;
  const next = nextFrontier(g, 'root', directions, names);
  assert.deepEqual(next.map(item => item.id), ['A', 'D']);
  assert.deepEqual(researchPlan(g, 'root', 3, next).assignments.map(a => a.parentId), ['A', 'D', 'A']);
  g.nodes[1].data.mindMap!.researchMark = 'park';
  g.nodes[4].data.mindMap!.researchMark = 'park';
  assert.equal(nextFrontier(g, 'root', directions, names).length, 0);
  assert.deepEqual(researchPlan(g, 'root', 2, []).assignments, []);
  const valid = watchTopics(g, ['root', 'A']);
  g.nodes[0].position.x += 30;
  g.nodes[1].data.mindMap!.folded = true;
  g.nodes[2].data.question = 'Unrelated';
  assert.ok(valid(g));
  assert.equal(valid({ ...g, edges: g.edges.slice(1) }), false);
  assert.equal(valid({ ...g, nodes: g.nodes.slice(1) }), false);
  g.nodes[1].data.mindMap!.body = 'An edited document';
  assert.equal(valid(g), false);
});

test('checkpoint questions reopen individual directions and remain private to their assigned windows', async () => {
  const g = graph();
  const { directions } = await runRound(input, complete, () => {}, new AbortController().signal);
  const questions = new Map([['B', 'Ask one thing'], ['C', 'Ask another thing'], ['another', 'Outside']]);
  const next = nextFrontier(g, 'root', directions, names, questions);
  const plan = researchPlan(g, 'root', 4, next);
  assert.deepEqual(plan.priority, ['B', 'C']);
  assert.deepEqual(plan.assignments.map(a => a.question), ['Ask one thing', 'Ask another thing', 'Ask one thing', 'Ask another thing']);
  const requests: ResearchRequest[] = [];
  const follow = await runRound({ ...input, round: 2, assignments: plan.assignments }, async (request, signal) => {
    requests.push(request);
    return complete(request, signal);
  }, () => {}, new AbortController().signal);
  for (const request of requests) {
    assert.doesNotMatch(request.input, /Outside/);
    if (request.phase !== 'propose') assert.doesNotMatch(request.input, /Ask (one|another) thing/);
    else assert.equal(JSON.parse(request.input).question, ['A', 'C'].includes(request.seat) ? 'Ask one thing' : 'Ask another thing');
  }
  const reports = roundTopics(follow, 'root', 'run', 2, 'en', input.goal, questions);
  assert.match(reports[1].body, /Ask another thing/);
  assert.doesNotMatch(reports[0].body, /Ask another thing/);
  g.nodes[2].data.mindMap!.researchMark = 'park';
  assert.deepEqual(nextFrontier(g, 'root', directions, names, questions).map(item => item.id), ['C']);
});

test('existing branches are opt-in, budgeted, isolated, and frozen before new branches arrive', () => {
  const g = graph();
  const plan = researchPlan(g, 'root', 2, undefined, 3);
  assert.deepEqual(plan.assignments.map(a => a.background), ['body A', 'body B']);
  assert.deepEqual(plan.waiting, [{ id: 'C' }]);
  g.edges.push({ id: 'extra', source: 'root', target: 'another', data: { mindMap: true } } as ThoughtEdge);
  const next = researchPlan(g, 'root', 2, [...plan.waiting, { id: 'A', background: 'published' }], 4);
  assert.deepEqual(next.assignments.map(a => a.background), ['body C', 'published']);
  assert.deepEqual(next.waiting, []);
  g.nodes[2].data.mindMap!.researchMark = 'focus';
  const directed = researchPlan(g, 'root', 2, undefined, 4);
  assert.deepEqual(directed.subjects, ['B']);
  assert.deepEqual(directed.waiting, []);
  g.edges = g.edges.map(edge => edge.target === 'D' ? { ...edge, source: 'A' } : edge);
  const current = watchTopics(g, ['root', 'D']);
  g.edges = g.edges.map(edge => edge.target === 'A' ? { ...edge, source: 'B' } : edge);
  assert.equal(current(g), false, 'Reparenting an ancestor invalidates the assigned branch');
});

test('v1 lineage files preserve tree membership, visual links, priorities and evidence with a redacted tool view', async () => {
  const g = graph();
  const result = await runRound(input, complete, () => {}, new AbortController().signal);
  const direction = roundTopics(result, 'root', 'run', 1, 'en')[1];
  Object.assign(g.nodes[2].data.mindMap!, { researchMark: 'verify', research: direction.research, body: direction.body });
  g.edges.push({ id: 'cross', source: 'A', target: 'B', data: { isAssociation: true } } as ThoughtEdge);
  g.edges.push({ id: 'out', source: 'A', target: 'another', data: { isAssociation: true } } as ThoughtEdge);
  const full = lineageSnapshot(g, 'root', 'en', true);
  assert.equal(full.graph.nodes.length, 5);
  assert.equal(full.graph.edges.length, 1);
  assert.equal(full.graph.nodes[2].verdict, 'drop');
  assert.match(full.graph.nodes[2].evidence![0].url, /example.org/);
  assert.equal(full.marks.marks[0].kind, 'need_evidence');
  const redacted = lineageSnapshot(g, 'root', 'en', false);
  assert.doesNotMatch(JSON.stringify(redacted), /example.org|another|body root|Review |private-/);
  const reconstructed = readLineage(JSON.stringify(full.graph), JSON.stringify(full.marks), 'zh');
  assert.equal(reconstructed.topics[2].mark, 'verify');
  assert.equal(reconstructed.associations.length, 1);
  assert.equal(reconstructed.topics[2].parent, reconstructed.topics[0].key);
  const base = full.graph.nodes[0];
  const oversized = JSON.stringify({ ...full.graph, extra: '字'.repeat(350000) });
  assert.ok(oversized.length < 1024 * 1024);
  assert.throws(() => readLineage(oversized, undefined, 'en'), /too large/);
  for (const nodes of [[base, base], [{ ...base, parent: base.id }], [{ ...base, parent: 'missing' }]]) {
    assert.throws(() => readLineage(JSON.stringify({ ...full.graph, nodes }), undefined, 'en'));
  }
  assert.throws(() => readLineage(JSON.stringify(full.graph), '{"schema_version":1,"marks":[{"id":"m","node_id":"bad","status":"open","kind":"iterate"}]}', 'en'));
});
