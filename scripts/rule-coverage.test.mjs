import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  acceptanceTable, collectCoverage, compareMessages, linkDesignEvidence, planOwner, readDesignAudit, renderReport,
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

test('the five-layer audit rejects empty paths, orphaned sources and invalid levels', () => {
  const source = readFileSync(new URL('../docs/reference/design-system-audit.md', import.meta.url), 'utf8');
  const { layers, issues, paths } = readDesignAudit(source);
  assert.deepEqual(layers.map(r => r.id), [1, 2, 3, 4, 5]);
  assert.ok(issues.some(r => r.layers.includes(4)));
  assert.ok(paths.some(r => r.layers.includes(5) && r.checks.includes('test-node-disclosure-ui.mjs')));
  assert.throws(() => readDesignAudit(source, file => file !== 'src/design-system/controls.css'), /Missing design file/);
  assert.throws(() => readDesignAudit(source, file => file !== 'scripts/test-node-disclosure-ui.mjs'), /Missing design file/);
  assert.throws(() => readDesignAudit(source.replace('| 核对层级 |', '| 不登记 |')), /Missing design table/);
  assert.throws(() => readDesignAudit(source.replace(/\| [1-5]、[1-5]/, '| 1、6')), /Invalid design layers/);
  assert.throws(() => readDesignAudit(source.replace('scripts/test-node-disclosure-ui.mjs', 'src/index.css')), /Invalid design test/);
});

test('design evidence links exact scripts both ways and rejects missing, unrelated or untested entries', () => {
  const scripts = { 'test:label': 'node scripts/test-label.mjs', other: 'node scripts/test-label.mjs --other' };
  const paths = [{ checks: ['test-label.mjs'] }];
  const rows = [{ name: 'Editor', cells: { layout: { status: 'partial', checks: ['test:label'] } } }];
  const docs = [{ check: 'test:label' }];
  const links = linkDesignEvidence(paths, rows, docs, scripts);
  assert.deepEqual(links('test-label.mjs'), { paths: [0], cells: [{ name: 'Editor', rule: 'layout', status: 'partial' }] });
  assert.equal(links('test:label'), links('test-label.mjs'));
  assert.equal(links('other'), undefined);
  assert.throws(() => linkDesignEvidence(paths, rows, [], scripts), /acceptance table/);
  for (const entry of [{ status: 'gap', checks: ['test:label'] }, { status: 'covered', checks: ['other'] }]) {
    assert.throws(() => linkDesignEvidence(paths, [{ name: 'Editor', cells: { layout: entry } }], docs, scripts), /journey rules/);
  }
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

test('report filters by layer and drills into real commands without turning registration into a test result', () => {
  const data = collectCoverage();
  for (const path of data.audit.paths) {
    for (const key of path.checks) {
      const { owner, design } = data.evidence[key];
      assert.ok(owner && design.cells.length, key);
      assert.ok(design.paths.includes(data.audit.paths.indexOf(path)), key);
    }
  }
  const { window } = new JSDOM(renderReport(data), {
    url: 'file:///report.html#design', runScripts: 'dangerously',
    beforeParse(w) {
      w.HTMLElement.prototype.scrollTo = () => {};
      w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    },
  });
  try {
    const find = selector => window.document.querySelector(selector);
    assert.equal(find('[data-mode=design]').getAttribute('aria-pressed'), 'true');
    assert.equal(window.document.querySelectorAll('tbody tr').length, 5);
    assert.match(find('tbody').textContent, /controls\.css/);
    find('tbody tr:nth-child(4) button').click();
    assert.match(find('#detail').textContent, /标题/);
    const key = 'test-file-node-layout-ui.mjs';
    find('#query').value = key;
    find('#query').dispatchEvent(new window.Event('input'));
    assert.equal(window.document.querySelectorAll('tbody tr').length,
      new Set(data.audit.paths.filter(r => r.checks.includes(key)).flatMap(r => r.layers)).size);
    find('tbody button').click();
    assert.match(find('#detail').textContent, /node scripts\/test-file-node-layout-ui\.mjs/);
    assert.match(find('#detail .related').textContent, /材料节点与提取正文/);
    find('#clear').click();
    find('[data-mode=journeys]').click();
    assert.equal(find('#area').hidden, false);
    assert.equal(find('#status').hidden, false);
    assert.equal(window.document.querySelectorAll('tbody tr').length, data.journeys.length);
    find('button[aria-label^="材料节点与提取正文 · 键盘焦点"]').click();
    assert.match(find('#detail details').textContent, /文件菜单.*标尺/);
  } finally {
    window.close();
  }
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
