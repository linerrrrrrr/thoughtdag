// Verify the real settings store and model picker against an isolated local catalog.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const bundle = await build({
  stdin: { contents: `export { useUiStore } from './ui-store';
    export { agentEffortGroups, modelEffort } from './model-sources';`,
    loader: 'ts', resolveDir: resolve(import.meta.dirname, '../src/lib') },
  bundle: true, write: false, format: 'esm', platform: 'node', define: { 'import.meta.env': '{}' },
  plugins: [{ name: 'isolated-settings', setup(b) {
    b.onResolve({ filter: /.*/ }, args => {
      if (args.path === './disk-storage') return { path: args.path, namespace: 'storage' };
      // Keep real model id parsing and labels. No need to initialize the canvas, file system or network.
      if (args.importer.endsWith('agent-runtime.ts')) return { path: args.path, external: true, sideEffects: false };
    });
    b.onLoad({ filter: /.*/, namespace: 'storage' }, () => ({ contents: 'export const appSettings=globalThis.localStorage;' }));
  } }],
});
const storage = new Map([['thoughtdag.agentEffort', 'medium']]);
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
} });
globalThis.window = { desktopAgents: {}, location: { search: '' } };
const load = key => import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64') + '#' + key);
const { useUiStore, agentEffortGroups, modelEffort } = await load('initial');
const model = (id, efforts) => ({ id, provider: '__agent__', efforts, defaultEffort: 'low' });
const first = model('pi/one/m', ['low', 'medium', 'high']);
const second = model('pi/two/m', ['off', 'low', 'medium', 'high']);
const codex = model('codex/one/m', ['low', 'medium', 'high', 'xhigh']);
const limited = model('pi/one/limited', ['low', 'high']);
const data = {
  runtimes: { pi: { installed: true }, codex: { installed: true }, 'claude-code': { installed: false } },
  models: [limited, first, second, codex, model('claude/one/m', ['max']), model('harness/one/m', ['other'])],
};
assert.deepEqual(agentEffortGroups(data), [
  { runtime: 'codex', label: 'Codex', levels: codex.efforts, sources: [{ provider: 'one', levels: codex.efforts }] },
  { runtime: 'pi', label: 'Pi', levels: second.efforts, sources: [
    { provider: 'one', levels: first.efforts }, { provider: 'two', levels: second.efforts },
  ] },
]);
assert.deepEqual(agentEffortGroups({ ...data, runtimes: {} }), []);
const { setAgentEffortDefault: set, resetAgentEffortDefaults: reset } = useUiStore.getState();
const resolveChoice = (entry, effort) => modelEffort(entry, { effort }, useUiStore.getState().agentEffortDefaults);
assert.equal(resolveChoice(codex).effort, 'medium');
assert.equal(resolveChoice(first).effort, 'medium');
set('codex', 'xhigh');
set('pi', 'medium', 'one');
set('pi', 'high');
assert.equal(resolveChoice(first).requested, 'medium', 'an explicit source value stays pinned when the runtime changes');
assert.equal(resolveChoice(second).requested, 'high');
assert.equal(resolveChoice(codex).requested, 'xhigh', 'providers belong to their runtime');
assert.equal(resolveChoice(first, 'low').requested, 'low', 'a supported turn override wins');
assert.equal(resolveChoice(first, '').requested, 'medium', 'resetting one turn uses the source default');
assert.equal(resolveChoice(limited).effort, 'low', 'unsupported source values use the native default');
assert.equal(resolveChoice(limited).requested, undefined, 'unsupported values never override the runtime');
assert.equal(resolveChoice(model('pi/one/plain', [])).effort, undefined);
const reread = async key => (await load(key)).useUiStore.getState().agentEffortDefaults;
assert.deepEqual(await reread('saved'), useUiStore.getState().agentEffortDefaults);
set('pi', '', 'one');
assert.equal(resolveChoice(first).requested, 'high');
set('pi', '', undefined);
assert.equal(resolveChoice(first).requested, undefined);
set('pi', 'off', 'two');
assert.equal(resolveChoice(second).requested, 'off');
reset(['pi', 'codex']);
const remaining = await reread('reset');
assert.deepEqual(Object.keys(remaining), ['claude-code'], 'reset only clears connected runtimes and all their sources');
set('copilot', 'high', 'work');
assert.equal((await reread('github')).copilot.sources.work, 'high');
reset(['claude-code', 'copilot']);
assert.deepEqual(await reread('empty'), {}, 'legacy settings must not reappear after resetting everything');
storage.set('thoughtdag.agentEffortDefaults', '{');
assert.deepEqual(await reread('invalid'), {});
console.log('PASS: native scales, source grouping, migration, scoped effort defaults, turn overrides, fallback and persistence.');
