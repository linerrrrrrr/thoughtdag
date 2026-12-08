import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/lib/docx-equation-draft.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { equationDraftOrigin, equationDraftConflicts, readEquationDraft } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const capture = { sourceXml: '<m:oMath>same formula</m:oMath>', version: 'opaque-before', instanceToken: 'host-before' };
const stored = { ...equationDraftOrigin(capture), xml: '<m:oMath>retained draft</m:oMath>', fieldId: '0.1.0' };
const serialized = JSON.stringify(stored), restored = readEquationDraft(serialized);
assert.deepEqual(restored, stored);
assert.equal(equationDraftConflicts(restored, capture), false, 'Esc and reopening the same unchanged document restore without conflict');

const movedIdenticalFormula = { ...capture, version: 'opaque-after-deleting-first-formula' };
assert.equal(equationDraftConflicts(restored, movedIdenticalFormula), true,
  'A duplicate formula moved into the same location cannot silently inherit the deleted formula draft');
const recreatedHost = { ...capture, instanceToken: 'host-recreated' };
assert.equal(equationDraftConflicts(restored, recreatedHost), true, 'Even a reused opaque version does not cross native instances');
assert.equal(equationDraftConflicts(restored, { ...capture, sourceXml: '<m:oMath>changed formula</m:oMath>' }), true);
assert.deepEqual(restored, stored, 'Conflict checks preserve the retained draft and its original provenance');

for (const metadata of [{}, { baseVersion: 12, instanceToken: false }]) {
  const legacy = readEquationDraft(JSON.stringify({ baseXml: capture.sourceXml, xml: stored.xml, fieldId: stored.fieldId, ...metadata }));
  assert.equal(legacy.xml, stored.xml, 'Older or malformed identity metadata never discards valid draft XML');
  assert.equal(equationDraftConflicts(legacy, capture), true, 'Unproven provenance requires an explicit choice');
}

const explicitlyRebound = { ...restored, ...equationDraftOrigin(movedIdenticalFormula) };
assert.equal(equationDraftConflicts(explicitlyRebound, movedIdenticalFormula), false);
assert.equal(explicitlyRebound.xml, stored.xml, 'Explicit reuse changes provenance without rewriting the formula draft');
assert.equal(explicitlyRebound.fieldId, stored.fieldId);
assert.equal(equationDraftConflicts(explicitlyRebound, capture), true, 'Explicit reuse does not also bind the old capture');

const emptyCapture = { ...capture, sourceXml: '' };
assert.equal(equationDraftConflicts(equationDraftOrigin(emptyCapture), emptyCapture), false);
for (const invalid of ['', '{', 'null', '[]', JSON.stringify({ xml: 123, baseXml: null })]) assert.equal(readEquationDraft(invalid), undefined);
console.log('PASS formula draft provenance: same-version reopen, shifted duplicate, replaced native host, older records, explicit reuse, empty insertion');
