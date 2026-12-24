import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise the production prompt, execution-lane checks and response decoder.
// Replace only the live catalog and transport. No API key or session is used.
const bundle = await build({
  entryPoints: ['src/lib/study-tutor.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{
    name: 'test-transport',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/(api|use-models)$/ }, ({ path }) => ({ path, namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `
        export const llmCallStream = (...args) => globalThis.transport(...args);
        export const getCachedModels = () => ({ models: globalThis.catalog.map(id => ({ id })) });
      ` }));
    },
  }],
});
const { runStudyTutor } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const account = 'plan_1_00000000-0000-0000-0000-000000000001';
const paired = 'api-connection:' + account + ':model';
globalThis.catalog = ['chat', 'codex-chat/model', paired, 'harness/agent', 'claude/local', 'pi/example', 'dsh/example'];
const input = {
  lang: 'en', book: 'Calculus', section: { title: 'Powers', text: 'UNIT_INPUT_ONLY', page: 42, attachment: 'HIDDEN' },
  goal: 'Differentiate a polynomial', intent: 'teach', question: '', answer: '',
  weakPoints: ['Sign errors'],
  history: Array.from({ length: 14 }, (_, i) => ({ role: 'user', text: 'X'.repeat(2000) + i, back: 'HIDDEN' })),
};
const teaching = { message: 'Consider powers.', point: 'Derivatives', verdict: 'teaching', question: 'd(x²)/dx?' };
const card = { front: 'Derivative of x²?', back: '2x' };
const complete = { message: 'Your derivation is correct.', point: 'Derivatives', verdict: 'complete', question: '', card };
const correct = { ...complete, verdict: 'correct', question: 'Try x³.' };
const retry = { ...correct, verdict: 'retry', message: 'Check the exponent.' };
const answering = { ...input, intent: 'answer', question: teaching.question, answer: '2x' };
const run = (data, model = 'chat', signal = new AbortController().signal) => runStudyTutor(data, model, signal);
const calls = [];
let response, interrupted = false;
globalThis.transport = async (messages, _onChunk, signal, images, callbacks, tools, id, agent) => {
  calls.push({ messages, signal, images, tools, id, agent });
  if (!interrupted) callbacks.onRunCompleted();
  return typeof response === 'string' ? response : JSON.stringify(response);
};
response = teaching;
assert.deepEqual(await run(input, 'codex/codex/model'), teaching);
const first = calls[0];
assert.equal(first.id, 'codex-chat/model');
assert.equal(first.images, undefined);
assert.equal(first.agent, undefined);
assert.deepEqual(first.tools, { explicitContextOnly: true, web: false, scholar: false, mcp: false });
assert.deepEqual(first.messages.map(m => m.role), ['system', 'user']);
assert.doesNotMatch(first.messages[0].content, /UNIT_INPUT_ONLY/);
assert.doesNotMatch(first.messages[1].content, /HIDDEN/);
const record = JSON.parse(first.messages[1].content);
assert.equal(record.section.page, 42);
assert.equal(record.section.text, input.section.text);
assert.deepEqual(record.weakPoints, input.weakPoints);
assert.ok(!('contextBefore' in record.section));
assert.equal(record.history.length, 10);
assert.equal(record.history.at(-1).text.length, 1200);
assert.ok(record.history.at(-1).text.endsWith('13'));
await run({ ...input, lang: 'zh', section: {
  ...input.section, contextBefore: 'HIDDEN' + 'a'.repeat(320), contextAfter: 'b'.repeat(320) + 'HIDDEN',
} }, 'codex/' + account + '/model');
assert.equal(calls.at(-1).id, paired);
assert.match(calls.at(-1).messages[0].content, /Simplified Chinese/);
const adjacent = JSON.parse(calls.at(-1).messages[1].content).section;
assert.equal(adjacent.contextBefore, 'a'.repeat(320));
assert.equal(adjacent.contextAfter, 'b'.repeat(320));

response = complete;
await assert.rejects(run(input), /invalid reply/);
for (const intent of ['hint', 'ask']) {
  const reply = await run({ ...answering, intent, answer: intent === 'ask' ? 'Why?' : '' });
  assert.equal(reply.question, answering.question);
  assert.equal(reply.verdict, 'teaching');
  assert.equal(reply.card, undefined);
}
await assert.rejects(run({ ...answering, assisted: true }), /invalid reply/);
assert.match(calls.at(-1).messages[0].content, /different problem/);
assert.deepEqual(await run(answering), complete);
response = { ...complete, card: undefined, question: undefined };
assert.equal((await run(answering)).verdict, 'complete');
response = { ...correct, question: answering.question };
await assert.rejects(run({ ...answering, assisted: true }), /invalid reply/);
response = correct;
assert.deepEqual(await run({ ...answering, assisted: true }), correct);
response = '```json\n' + JSON.stringify(retry) + '\n```';
assert.deepEqual(await run(answering), retry);
for (response of ['{', '[]', 'null', '{}{}', 'x'.repeat(32_001), { ...retry, question: ' ' }, teaching,
  { ...complete, message: 7 }, { ...complete, card: { front: 1 } }, { ...complete, question: 'Keep going?' }]) {
  await assert.rejects(run(answering), /invalid reply/);
}
response = complete;
interrupted = true;
await assert.rejects(run(answering), /interrupted/);
const before = calls.length;
for (const id of ['unknown', 'codex/codex/unknown', 'harness/agent', 'pi/example', 'dsh/example', 'claude/local']) {
  await assert.rejects(run(input, id), /available chat model/);
}
await assert.rejects(run({ ...answering, answer: ' ' }), /pending question/);
await assert.rejects(run({ ...answering, answer: 'x'.repeat(12001) }), /Shorten/);
await assert.rejects(run(input, 'chat', AbortSignal.abort()), { name: 'AbortError' });
assert.equal(calls.length, before);
interrupted = false;
const controller = new AbortController();
const pending = run(answering, 'chat', controller.signal);
controller.abort();
await assert.rejects(pending, { name: 'AbortError' });
assert.equal(calls.at(-1).signal.aborted, true);
assert.equal(calls.length, before + 1);
console.log('Study tutor: chat isolation, bounded context, assessment, cards, cancellation and recovery passed.');
