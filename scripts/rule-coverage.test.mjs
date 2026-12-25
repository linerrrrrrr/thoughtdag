import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  acceptanceTable, collectCoverage, compareMessages, planOwner, renderReport,
  validateOverlays, validateRows,
} from './rule-coverage.mjs';

const catalog = [{ key: 'Panel', file: 'A.tsx' }];
const cell = { status: 'covered', note: 'Focus returns', checks: ['focus'] };
const panel = { name: 'Open', area: 'Tools', parts: ['Panel'], files: [], cells: { keys: cell } };
const problems = (rows, inventory = catalog, files = ['A.tsx']) =>
  validateRows(rows, { keys: [] }, inventory, files, key => key === 'focus');

test('each part has one owner even when a new part shares a file', () => {
  assert.deepEqual(problems([panel]), []);
  assert.deepEqual(problems([panel], [...catalog, { key: 'NewPanel', file: 'A.tsx' }]),
    ['Unassigned part: NewPanel (A.tsx)']);
  assert.deepEqual(problems([panel, { ...panel, name: 'Close' }]), ['Close: duplicate owner of Panel']);
  assert.deepEqual(problems([panel], catalog, ['A.tsx', 'B.tsx']), ['Unassigned surface file: B.tsx']);
  assert.deepEqual(problems([panel], [], []), ['Open: unknown workbench key Panel']);
  assert.match(problems([{ ...panel, files: ['removed-surface.tsx'] }])[0], /missing file/);
});

test('a journey needs a complete and meaningful set of assessments', () => {
  const invalid = cells => problems([{ ...panel, cells }]).join('\n');
  assert.match(invalid({}), /missing or invalid cell keys/);
  assert.match(invalid({ keys: { ...cell, status: 'maybe' } }), /invalid cell/);
  assert.match(invalid({ keys: { ...cell, note: ' ' } }), /invalid cell/);
  assert.match(invalid({ keys: cell, other: cell }), /unknown rule other/);
  assert.match(invalid({ keys: { ...cell, checks: [] } }), /missing evidence for keys/);
  assert.match(invalid({ keys: { ...cell, checks: ['deleted'] } }), /unknown check deleted/);
  assert.match(invalid({ keys: { ...cell, status: 'na', checks: [] } }), /no applicable rule/);
});

test('overlay evidence resolves markers and accounts for newly discovered dialog files', () => {
  const item = { id: 'a', name: 'Menu', entry: 'Open', natural: 'Left', evidence: ['A.tsx#Panel'] };
  const group = { fallback: 'Right', coexistence: 'Alone', evidence: ['A.tsx#Menu'], surfaces: [item] };
  const source = file => file === 'A.tsx' ? 'Panel Menu' : null;
  const validate = (g, files = ['A.tsx']) => validateOverlays({ groups: [g], related: [] }, files, source);
  assert.deepEqual(validate(group), []);
  assert.deepEqual(validate(group, ['A.tsx', 'B.tsx']), ['Unregistered dialog/menu file: B.tsx']);
  assert.deepEqual(validate({ ...group, fallback: '' }), ['Incomplete overlay: a']);
  assert.deepEqual(validate({ ...group, surfaces: [item, item] }), ['Invalid or duplicate overlay: a']);
  assert.deepEqual(validate({ ...group, evidence: ['A.tsx#Removed', 'B.tsx#Menu'] }),
    ['Missing overlay evidence: A.tsx#Removed', 'Missing overlay evidence: B.tsx#Menu']);
});

test('translations can reorder placeholders but cannot omit or rename them', () => {
  const en = new Map([['progress', '{done}/{all}'], ['count', '{n}'], ['open', 'Open']]);
  const zh = new Map([['progress', '共 {all} 项，完成 {done} 项'], ['count', '{num}'], ['exit', '退出']]);
  assert.deepEqual(compareMessages(en, zh),
    ['Different placeholders: count', 'Missing translation: open', 'Missing translation: exit']);
});

test('the planner counts exact npm aliases and declared suites only', () => {
  const script = 'test-canvas-type-scale-ui.mjs';
  const alias = command => ({ 'test:canvas-type-ui': command });
  const selected = ['build', 'test:node-display:ui'];
  assert.equal(planOwner('typography:check', selected, {}), 'build');
  assert.equal(planOwner(script, selected, alias('node scripts/' + script)), 'test:node-display:ui');
  assert.equal(planOwner(script, selected, alias('node scripts/' + script + ' --quick')), null);
  assert.equal(planOwner('test:other', selected, {}), null);
});

test('the acceptance table keeps multiple commands and rejects silent omissions', () => {
  const header = '## 现有回归入口\n| 影响范围 | 检查 |\n| --- | --- |\n';
  const line = '| 示例 | `npm run build`、`node scripts/test.mjs` |';
  assert.deepEqual(acceptanceTable(header + line + '\n## 其他\n' + line).map(r => r.check), ['build', 'test.mjs']);
  assert.throws(() => acceptanceTable(line), /table is missing/);
  assert.throws(() => acceptanceTable(header + line.replace('build', 'build --skip')), /Unknown acceptance command/);
});

test('offline report contains the current inventory and treats markup as data', () => {
  const data = collectCoverage();
  const assigned = data.journeys.flatMap(row => row.parts);
  assert.deepEqual(assigned.sort(), data.inventory.map(item => item.key).sort());
  const input = { ...data, probe: '</script><div>probe</div>' };
  const html = renderReport(input);
  assert.ok(!html.includes(input.probe));
  const match = html.match(/<script id="source" type="application\/json">([\s\S]*?)<\/script>/);
  assert.deepEqual(JSON.parse(match[1]), input);
});

test('totals count journeys once and drill down with the selected area', () => {
  const other = { ...panel, name: 'Close', area: 'Files', parts: [], files: ['B.tsx'] };
  const html = renderReport({
    rules: { keys: ['Keyboard', 'Focus', 'contract.md'] },
    journeys: [{ ...panel, parts: ['Panel', 'Button'] }, other],
    inventory: [...catalog, { key: 'Button', file: 'A.tsx' }],
    commands: [{ area: 'Tools', check: 'focus', command: 'npm run focus' }],
    evidence: { focus: { owner: null, command: 'npm run focus' } },
    messages: 1, surfaces: 2, overlays: 1,
  });
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(w) { w.HTMLElement.prototype.scrollTo = () => {}; },
  });
  try {
    const find = selector => window.document.querySelector(selector);
    const rows = () => window.document.querySelectorAll('tbody tr').length;
    find('[data-mode=totals]').click();
    assert.equal(find('tbody .covered').textContent, '2');
    find('#area').value = 'Tools';
    find('#area').dispatchEvent(new window.Event('input'));
    assert.equal(find('tbody .covered').textContent, '1');
    find('tbody .covered').click();
    assert.equal(find('#rule').value, 'keys');
    assert.equal(find('#status').value, 'covered');
    assert.equal(find('#area').value, 'Tools');
    assert.equal(rows(), 1);
    find('#clear').click();
    assert.equal(rows(), 2);
    find('[data-mode=parts]').click();
    assert.equal(rows(), 2);
    find('[data-mode=tests]').click();
    assert.equal(rows(), 1);
    assert.equal(find('#status').hidden, false);
    assert.match(find('tbody').textContent, /npm run focus/);
  } finally {
    window.close();
  }
});
