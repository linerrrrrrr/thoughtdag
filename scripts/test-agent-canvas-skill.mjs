// Validate the guide the model receives against the same rules as a live tool call.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const payload = process.argv.includes('--payload');
const base = payload ? '../desktop/payload/' : '../';
const { canvasTools, canvasToolInstructions, resolveCanvasCall } = require(base + 'runtime/agents/canvas-tools.cjs');
const guide = name => resolveCanvasCall('canvas_help', { action: name }).help;
const topics = resolveCanvasCall('canvas_help', {}).help;
const actions = Object.keys(topics).flatMap(group => Object.keys(guide(group)));
assert.equal(new Set(actions).size,actions.length);
assert.ok(actions.length >= 59);
assert.deepEqual(canvasTools.map(t => t.name),['canvas_help','canvas_call']);
assert.match(canvasToolInstructions,/canvas_help\(\{action:"skill"\}\)/);
const root = new URL('../.agents/skills/thoughtdag-canvas/',import.meta.url);
const read = file => readFileSync(new URL(file,root),'utf8');
assert.match(read('agents/openai.yaml'), /default_prompt: .*\$thoughtdag-canvas/);
const references = {
  skill:'SKILL.md', conversations:'references/conversations.md',
  'canvas-guide':'references/canvas.md', documents:'references/documents.md',
};
const documented = new Set(), examples = new Set();
let count = 0;
for (const [key, file] of Object.entries(references)) {
  const source = guide(key);
  assert.equal(source,read(file));
  if (key === 'skill') {
    assert.match(source,/^---\r?\nname: thoughtdag-canvas\r?\ndescription: .+\r?\n---/);
    for (const path of Object.values(references).slice(1)) assert.ok(source.includes('(' + path + ')'));
  }
  for (const [name] of source.matchAll(/\bcanvas_[a-z_]+\b/g)) {
    if (['canvas_help','canvas_call'].includes(name)) continue;
    assert.ok(actions.includes(name),'Unknown action in ' + file + ': ' + name);
    documented.add(name);
  }
  for (const block of source.matchAll(/```jsonl\r?\n([\s\S]*?)\r?\n```/g)) {
    for (const line of block[1].split(/\r?\n/).filter(Boolean)) {
      const input = JSON.parse(line);
      const result = resolveCanvasCall('canvas_call',input);
      assert.deepEqual(result, {tool:input.action,arguments:input.args});
      examples.add(input.action);
      count++;
    }
  }
}
assert.deepEqual(actions.filter(name => !documented.has(name)),[]);
for (const name of actions) {
  assert.ok(examples.has(name), 'No recipe for ' + name);
  const { example } = guide(name);
  assert.deepEqual(resolveCanvasCall('canvas_call', example), { tool: name, arguments: example.args });
}
for (const invalid of ['toString','../SKILL.md','references/documents.md','__proto__']) assert.throws(() => guide(invalid));
console.log('PASS: ' + (payload ? 'packaged' : 'source') + ' guide, ' + actions.length + ' actions, '
  + count + ' executable examples, ' + (JSON.stringify(canvasTools).length + canvasToolInstructions.length) + ' startup characters.');
