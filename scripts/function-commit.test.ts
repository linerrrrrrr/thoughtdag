import test from 'node:test';
import assert from 'node:assert/strict';
import { createFunctionCommitHandler } from '../src/lib/function-commit.ts';
import { createFunctionProfiles } from '../src/lib/function-profiles.ts';
import { functionSourceStamp, type CanvasFunctionDocument } from '../src/lib/function-preferences.ts';

const profile = createFunctionProfiles({ bodySize: 16, controlSize: 14, metaSize: 12, density: .75,
  selectedStroke: 2.5, edgeStrokeMinZoom: .32, edgeHitBase: 20, edgeHitMinimum: 14,
  edgeOrderMinZoom: .6, summaryMinZoom: .32 }).edgeStroke;

test('the apply boundary merges only the current function into the latest document', () => {
  let current: CanvasFunctionDocument = { version: 1, settings: { bodySize: 20, bodyExponent: .5, summaryExponent: 0 },
    overrides: { edgeLabel: { kind: 'expression', source: '16' } } };
  let transactions = 0;
  const apply = createFunctionCommitHandler(profile, { transaction(update) { transactions++; current = update(current); } });
  apply({ kind: 'floor', base: 3, threshold: .5 }, functionSourceStamp(current, profile.id), 1);
  assert.equal(transactions, 1);
  assert.equal(current.settings.bodySize, 20);
  assert.deepEqual(current.overrides.edgeLabel, { kind: 'expression', source: '16' });
  assert.deepEqual(current.overrides.edgeStroke, { kind: 'floor', base: 3, threshold: .5 });
});

test('a stale expected function and an invalid formula cannot overwrite current applied values', () => {
  let current: CanvasFunctionDocument = { version: 1, settings: { bodySize: 16, bodyExponent: 1, summaryExponent: 0 },
    overrides: { edgeStroke: { kind: 'floor', base: 4, threshold: .5 } } };
  const before = structuredClone(current);
  const apply = createFunctionCommitHandler(profile, { transaction(update) { current = update(current); } });
  assert.throws(() => apply({ kind: 'expression', source: '3' }, functionSourceStamp({ ...current, overrides: {} }, profile.id), 1), /changed/);
  const stamp = functionSourceStamp(current, profile.id);
  assert.throws(() => apply({ kind: 'expression', source: '1/0' }, stamp, 1));
  assert.throws(() => apply({ kind: 'expression', source: '2 + 1e-12 / (z - (1 / 3)) ^ 2' }, stamp, 1 / 3));
  assert.deepEqual(current, before);
});

test('restoring a source checks legacy fields even with an unchanged override', () => {
  let current: CanvasFunctionDocument = { version: 1, settings: { bodySize: 16, bodyExponent: 1, summaryExponent: 0 },
    overrides: { body: { kind: 'expression', source: '20' } } };
  const body = { ...profile, id: 'body' };
  const expected = functionSourceStamp(current, body.id);
  const apply = createFunctionCommitHandler(body, { transaction(update) { current = update(current); } });
  current.settings.bodyExponent = .7;
  assert.throws(() => apply(null, expected, 1), /changed/);
  assert.equal(current.settings.bodyExponent, .7);
  assert.equal(current.overrides.body.kind, 'expression');
});
