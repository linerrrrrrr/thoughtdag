import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { loadPropertyDetailCatalog } from './fixtures/property-detail-catalog.mjs';
import { priorityPropertyIds, propertyCoveragePlan, representativePropertyIds } from './fixtures/property-detail-cases.mjs';

const catalog = await loadPropertyDetailCatalog();
const { designRules, ruleScenes, propertyDetailRegistry, propertyDetailById, propertyDetailCapabilities,
  propertyPreviewDescriptors, propertyPreviewDescriptor, assertPropertyPreviewCoverage } = catalog;
const ids = designRules.map(rule => rule.id);
const rows = propertyDetailRegistry;
assert.equal(ids.length, 85, 'A deliberate catalog-size change must update the audited contract');
assert.equal(new Set(ids).size, ids.length, 'Property IDs are unique');
assert.equal(Object.values(ruleScenes).flat().length, 18);
assert.deepEqual(rows.map(row => row.id), ids, 'Every catalog entry has a detail entry in the same order');
assert.deepEqual(Object.keys(propertyPreviewDescriptors).sort(), [...ids].sort(), 'Explicit preview entries are a bijection with real catalog entries');
assert.doesNotThrow(() => assertPropertyPreviewCoverage(ids));
assert.throws(() => assertPropertyPreviewCoverage([...ids, '__unregistered_property__']), /preview|property|coverage|unknown|missing/i);
assert.throws(() => propertyPreviewDescriptor('__unregistered_property__'));
assert.throws(() => propertyDetailById('__unregistered_property__'));
const sources = rows.filter(row => row.capability.kind === 'source').map(row => row.id);
assert.deepEqual(sources.sort(), ['body', 'compact', 'edgeHit', 'edgeLabel', 'edgeOrder', 'edgeStroke', 'summary']);
for (const rule of designRules) {
  const row = propertyDetailById(rule.id);
  assert.equal(row.family, rule.family);
  assert.deepEqual(row.capability, propertyDetailCapabilities(rule));
  assert.deepEqual(row.preview, propertyPreviewDescriptor(rule.id));
  assert.ok(['source', 'derived', 'rule'].includes(row.capability.kind));
  if (row.capability.kind === 'derived') {
    assert.ok(sources.includes(row.capability.sourceId), rule.id + ' points to an editable source');
    assert.notEqual(row.capability.sourceId, rule.id);
  } else assert.equal(row.capability.sourceId, undefined, rule.id + ' has no spurious source link');
}
for (const [family, expected] of Object.entries(priorityPropertyIds)) {
  assert.deepEqual(rows.filter(row => row.family === family).map(row => row.id).sort(), [...expected].sort(), family + ' includes every priority property');
}
assert.equal(Object.values(priorityPropertyIds).flat().length, 19);

const { editNumericDraft, numericDraft, newRuleView, restoreDisplayRoute, selectDisplayRule, updateRuleView } = catalog;
const pair = { placement: 'auto', density: 'standard', direction: 'vertical' };
let route = restoreDisplayRoute(undefined, pair);
route = selectDisplayRule(route, 'insetX', pair);
route = updateRuleView(route, 'insetX', {
  width: editNumericDraft(numericDraft(335), '', true), formulaOpen: true, zoom: 129, pan: { x: -14, y: 21 },
});
route = selectDisplayRule(route, 'contentX', pair);
route = updateRuleView(route, 'contentX', { width: numericDraft(400) });
route = selectDisplayRule(route, 'nodeRowGap', pair);
route = updateRuleView(route, 'nodeRowGap', {
  pair: { ...pair, placement: 'manual', nextX: 0, nextY: -40 },
  coordinates: { nextX: numericDraft(0), nextY: editNumericDraft(numericDraft(-40), '-', false) },
});
const restoredRoute = restoreDisplayRoute(JSON.stringify(route), pair);
assert.equal(restoredRoute.lastRuleByFamily.bodyInsets, 'contentX', 'The last chosen property survives a family switch and remount');
assert.equal(restoredRoute.lastRuleByFamily.clearance, 'nodeRowGap');
assert.equal(restoredRoute.views.insetX.formulaOpen, true, 'Formula disclosure is per-property persisted state');
assert.deepEqual(restoredRoute.views.insetX.width, { text: '', value: 335, invalid: true }, 'An incomplete dimension keeps its last valid measurement');
assert.deepEqual(restoredRoute.views.insetX.pan, { x: -14, y: 21 });
assert.equal(restoredRoute.views.insetX.zoom, 129);
assert.equal(restoredRoute.views.nodeRowGap.coordinates.nextX.value, 0, 'Zero is a real manual origin');
assert.equal(restoredRoute.views.nodeRowGap.pair.nextX, 0);
assert.deepEqual(restoredRoute.views.nodeRowGap.coordinates.nextY, { text: '-', value: -40, invalid: true }, 'Negative coordinate drafts round-trip without losing the valid coordinate');
assert.equal(restoredRoute.views.nodeRowGap.pair.nextY, -40);
const malformed = JSON.parse(JSON.stringify(route));
malformed.views.insetX.formulaOpen = 'true';
malformed.lastRuleByFamily.bodyInsets = 'edgeStroke';
const sanitized = restoreDisplayRoute(JSON.stringify(malformed), pair);
assert.equal(sanitized.views.insetX.formulaOpen, false, 'Malformed disclosure data is not treated as truthy');
assert.equal(sanitized.lastRuleByFamily.bodyInsets, undefined, 'A remembered property cannot cross into a different family');
const resetRoute = updateRuleView(restoredRoute, 'nodeRowGap', newRuleView(pair));
assert.deepEqual(resetRoute.views.nodeRowGap, newRuleView(pair));
assert.equal(resetRoute.views.insetX, restoredRoute.views.insetX, 'Restoring one sample preserves all other property views and drafts');
assert.equal(resetRoute.views.contentX, restoredRoute.views.contentX);
for (const text of ['', '-', 'NaN', 'Infinity', '1e999', '0', '-1']) {
  assert.deepEqual(editNumericDraft(numericDraft(335), text, true), { text, value: 335, invalid: true }, 'Invalid dimension retains the last valid value: ' + text);
}
assert.deepEqual(editNumericDraft(numericDraft(5), '0', false), numericDraft(0));
assert.deepEqual(editNumericDraft(numericDraft(5), '-40', false), numericDraft(-40));

// Parse syntax and import edges rather than depending on source formatting or naming of local variables.
const root = path.resolve('src');
function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? sourceFiles(path.join(directory, entry.name)) : /\.[cm]?[jt]sx?$/.test(entry.name) ? [path.join(directory, entry.name)] : []);
}
const files = [...sourceFiles(root), ...sourceFiles(path.resolve('workbench'))];
const retired = ['CanvasFunctionDetail', 'CanvasTypographyCurve', 'CanvasTypographyPreview', 'DesignRuleEffect', 'EdgeRuleDiagram'];
const retiredPaths = retired.map(name => path.resolve('src/components/ui', name + '.tsx'));
retiredPaths.push(...['CanvasTypographyCurve.css', 'CanvasTypographyPreview.css', 'EdgeRuleDiagram.css']
  .map(name => path.resolve('src/components/ui', name)));
for (const retiredPath of retiredPaths) assert.equal(existsSync(retiredPath), false, path.basename(retiredPath) + ' is removed rather than left as a fallback');
const imports = new Map();
const syntax = new Map();
for (const file of files) {
  const parsed = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  syntax.set(file, parsed);
  const edges = [];
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const value = node.moduleSpecifier.text;
      assert.ok(!retired.some(name => path.basename(value).replace(/\.[^.]+$/, '') === name), file + ' does not import a retired renderer');
      if (value.startsWith('.')) {
        const stem = path.resolve(path.dirname(file), value);
        const resolved = [stem, stem + '.tsx', stem + '.ts', path.join(stem, 'index.tsx'), path.join(stem, 'index.ts')].find(candidate => files.includes(candidate));
        if (resolved) edges.push(resolved);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  imports.set(file, edges);
}
const settings = path.resolve('src/components/ui/CanvasTypographySettings.tsx');
const controller = path.resolve('src/components/ui/CanvasPropertyDetail.tsx');
const frame = path.resolve('src/components/FunctionCurveEditor.tsx');
assert.ok(imports.get(settings)?.includes(controller), 'Settings delegates every selected property to one detail controller');
const reachable = new Set();
function walk(file) { if (!reachable.has(file)) { reachable.add(file); for (const edge of imports.get(file) ?? []) walk(edge); } }
walk(controller);
assert.ok(reachable.has(frame), 'The universal controller reaches the common detail frame');
assert.ok(reachable.has(path.resolve('src/components/ui/PropertyPreview.tsx')), 'The universal controller reaches the explicit preview dispatch');
let detailMounts = 0;
function countMounts(node) {
  if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText() === 'CanvasPropertyDetail') detailMounts++;
  ts.forEachChild(node, countMounts);
}
countMounts(syntax.get(settings));
assert.equal(detailMounts, 1, 'One detail mount owns source, derived and rule entries');

const plan = propertyCoveragePlan(rows);
const representativeIds = representativePropertyIds(rows);
assert.equal(plan.properties.length, ids.length);
assert.equal(plan.status, 'planned', 'A generated inventory does not claim executed browser coverage');
assert.ok(plan.properties.every(row => row.execution === 'not-run' && row.states.length === 2));
for (const id of Object.values(priorityPropertyIds).flat()) assert.ok(plan.properties.find(row => row.id === id).conditionalCases.length > 0);
for (const kind of new Set(rows.map(row => row.preview.kind))) assert.ok(representativeIds.some(id => propertyDetailById(id).preview.kind === kind));
for (const row of rows) assert.ok(representativeIds.some(id => {
  const representative = propertyDetailById(id).preview;
  return representative.kind === row.preview.kind && representative.part === row.preview.part;
}), row.id + ' has a representative of its actual renderer and selected part');
console.log(`PASS property detail contract: ${ids.length} properties, 18 families, ${new Set(rows.map(row => row.preview.kind)).size} explicit preview kinds, 19 priority properties, one reachable frame, retired renderers removed.`);
