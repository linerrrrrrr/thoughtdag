import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAccountCodex } from '../runtime/agents/plan-codex.cjs';
import { planLaunch, planTurnError } from '../runtime/agents/codex.cjs';
import { apiConnectionModelId, planModel, planModelId } from '../runtime/api-model-sources.mjs';

const a = 'plan_1_' + randomUUID();
const b = 'plan_2_' + randomUUID();
const chat = apiConnectionModelId(a, 'model/version');
const agent = planModelId(chat, 'codex');
assert.equal(planModelId(agent, 'api'), chat);
assert.deepEqual(planModel(agent), { sourceId: a, modelId: 'model/version' });
assert.equal(planModelId('codex/codex/native', 'api'), undefined);
assert.equal(planModelId(apiConnectionModelId('custom', 'model/version'), 'codex'), undefined);

const launch = { args: ['-c', 'windows.sandbox=mxc', 'app-server', '--listen', 'stdio://'],
  env: { OPENAI_API_KEY: 'old', CODEX_API_KEY: 'old', CODEX_ACCESS_TOKEN: 'old', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'parent', Access_Token: 'old', PATH: 'keep' } };
const child = planLaunch(launch, 'sample-access-token');
assert.deepEqual(child.env, { PATH: 'keep', ACCESS_TOKEN: 'sample-access-token' });
assert.equal(launch.env.CODEX_API_KEY, 'old');
assert.deepEqual(child.args.slice(0, launch.args.length), launch.args);
assert.ok(!JSON.stringify(child.args).includes('sample-access-token'));
assert.ok(child.args.includes('model_provider="openai_chatgpt_plan"'));
assert.ok(child.args.includes('model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"'));
assert.ok(child.args.includes('model_providers.openai_chatgpt_plan.supports_websockets=false'));
assert.equal(planTurnError({ codexErrorInfo: 'usageLimitExceeded' }), 'plan:limit');
assert.equal(planTurnError({ codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }), 'plan:reauthorize');
assert.equal(planTurnError({ codexErrorInfo: 'sandboxError', message: 'Sandbox error' }), 'Sandbox error');

const credentials = new Map([[a, 'first'], [b, 'second']]);
const accounts = { async access(id) {
  if (!credentials.has(id)) throw new Error('reauthorize');
  return credentials.get(id);
} };
const children = [];
const runs = new Map();
const createRuntime = ({ plan }) => {
  const tag = plan?.token ?? 'native';
  const runtime = {
    tag,
    run: async (_req, emit) => {
      const runId = randomUUID();
      runs.set(runId, { tag, finish: () => emit({ runId, event: { type: 'run_end' } }) });
      return runId;
    },
    steer: () => tag, abort: () => tag, answer: () => tag,
    guidanceScope: () => tag, prepareGuidance: () => tag,
    shutdown: () => { runtime.closed = true; },
  };
  children.push(runtime);
  return runtime;
};
const runtime = createAccountCodex({ accounts, createRuntime });
const run = provider => runtime.run({ model: { provider, id: 'sample' } }, () => {});
try {
  const [first, second, concurrent] = await Promise.all([run(a), run(b), run(a)]);
  const local = await run('codex');
  assert.equal(children.length, 3);
  assert.equal(runtime.steer(first), 'first');
  assert.equal(runtime.answer(second), 'second');
  assert.equal(runtime.guidanceScope(concurrent), 'first');
  assert.equal(runtime.prepareGuidance(first), 'first');
  assert.equal(runtime.abort(local), 'native');
  credentials.set(a, 'renewed');
  const renewed = await run(a);
  assert.equal(runtime.steer(renewed), 'renewed');
  assert.equal(runtime.steer(first), 'first');
  assert.equal(children.length, 4);
  assert.ok(children.every(child => !child.closed));
  runs.get(concurrent).finish();
  const starting = run(a);
  credentials.delete(a);
  runtime.signOut(a);
  await assert.rejects(starting, /plan:reauthorize/);
  await assert.rejects(run(a), /plan:reauthorize/);
  await assert.rejects(run('plan_missing'), /plan:reauthorize/);
  await assert.rejects(run('copilot_1_' + randomUUID()), /plan:reauthorize/);
  await assert.rejects(run('copilot_missing'), /plan:reauthorize/);
  await assert.rejects(run('thoughtdag_api_missing'), /connection:invalid/);
  assert.deepEqual(children.filter(child => child.closed).map(c => c.tag).sort(), ['first', 'renewed']);
  assert.equal(runtime.answer(second), 'second');
  assert.equal(runtime.steer(local), 'native');
  assert.equal(runs.size, 5, 'Missing credentials never fall back to another account or the native process');
} finally {
  runtime.shutdown();
}
assert.ok(children.every(child => child.closed));
console.log('PASS shared Codex provider, per-account concurrency, token rotation, sign-out during launch and no native fallback');
