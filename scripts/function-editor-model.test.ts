import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeDefinition, createFunctionSession, definitionFromText, evaluateDefinition, functionChart, functionHandles,
  functionSource, isFunctionDirty, moveFunctionHandle, reduceFunctionSession, restoreFunctionDraft,
  serializeFunctionDraft, validateDefinition,
} from '../src/lib/function-editor-model.ts';
import type { FunctionDefinition, FunctionRuleProfile } from '../src/lib/function-editor-model.ts';
import { createFunctionProfiles } from '../src/lib/function-profiles.ts';

const profiles = createFunctionProfiles({ bodySize: 16, controlSize: 14, metaSize: 12, density: .75,
  selectedStroke: 2.5, edgeHitBase: 20, edgeHitMinimum: 14,
  edgeOrderMinZoom: .6, summaryMinZoom: .32 });
const profile = profiles.edgeStroke;
const value = (p: FunctionRuleProfile, definition: FunctionDefinition, z = 1) => {
  const result = evaluateDefinition(p, definition, z);
  assert.ok(result.ok);
  return result.value;
};
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);

test('native typed floor remains semantically editable and updates all zoom samples', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'text', text: 'f(z) = 3 * max(z, 0.5)' });
  assert.equal(state.error, null);
  assert.equal(state.draft?.kind, 'floor');
  near(value(profile, activeDefinition(profile, state)), 3);
  near(value(profile, activeDefinition(profile, state), .04), 1.5);
  assert.deepEqual(functionHandles(profile, activeDefinition(profile, state)).map(h => h.id), ['base', 'threshold']);
});

test('native drag freezes the domain, writes the expression and can be cancelled atomically', () => {
  let state = createFunctionSession(profile, null, .7);
  const before = structuredClone(state);
  const domain = functionChart(profile, state).domain;
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'base' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'base', point: { x: 1, y: 10 } });
  state = reduceFunctionSession(profile, state, { type: 'zoom', zoom: 1 });
  near(value(profile, activeDefinition(profile, state)), 10);
  assert.match(state.text, /10 \* z$/);
  assert.deepEqual(functionChart(profile, state).domain, domain);
  state = reduceFunctionSession(profile, state, { type: 'cancel' });
  assert.deepEqual(state, before);
});

test('end settles exactly once and stale pointer moves do not mutate a function', () => {
  let state = createFunctionSession(profile, { kind: 'floor', base: 2.5, threshold: .32 });
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'threshold' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'threshold', point: { x: .5, y: 1 } });
  state = reduceFunctionSession(profile, state, { type: 'end' });
  const ended = structuredClone(state);
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'threshold', point: { x: .8, y: 1 } });
  state = reduceFunctionSession(profile, state, { type: 'cancel' });
  assert.deepEqual(state, ended);
  near(value(profile, activeDefinition(profile, state), .04), 1.25);
});

test('invalid and empty formula drafts keep the last valid function across close and reopen', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'text', text: '3 * max(z, .5)' });
  state = reduceFunctionSession(profile, state, { type: 'text', text: '' });
  assert.ok(state.error);
  near(value(profile, activeDefinition(profile, state)), 3);
  const reopened = restoreFunctionDraft(profile, serializeFunctionDraft(state), null);
  assert.equal(reopened.text, '');
  assert.ok(reopened.error);
  near(value(profile, activeDefinition(profile, reopened)), 3);
});

test('a cancelled gesture restores the exact previous invalid raw text and zoom', () => {
  let state = createFunctionSession(profile, null, .32);
  state = reduceFunctionSession(profile, state, { type: 'text', text: 'max(' });
  const before = structuredClone(state);
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'base' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'base', point: { x: 1, y: 4 } });
  state = reduceFunctionSession(profile, state, { type: 'zoom', zoom: 1 });
  state = reduceFunctionSession(profile, state, { type: 'cancel' });
  assert.deepEqual(state, before);
});

test('arbitrary formulas retain their function when dragged and do not accumulate wrapper nesting', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'text', text: '1 + z^2' });
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'gain' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'gain', point: { x: 1, y: 3 } });
  state = reduceFunctionSession(profile, state, { type: 'end' });
  assert.equal(state.draft?.kind, 'transform');
  near(value(profile, activeDefinition(profile, state), 2), 7.5);
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'gain' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'gain', point: { x: 1, y: 4 } });
  const transformed = state.draft;
  assert.equal(transformed?.kind, 'transform');
  if (transformed?.kind === 'transform') assert.doesNotMatch(transformed.baseSource, /\* 1.5/);
  near(value(profile, activeDefinition(profile, state), 2), 10);
});

test('piecewise points remain ordered and are written back to the complete formula', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'text', text: 'pw(z, .04,.8, .32,.8, 1,2.5, 2,5)' });
  assert.equal(state.draft?.kind, 'piecewise');
  assert.equal(functionHandles(profile, activeDefinition(profile, state)).length, 4);
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'point-1' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'point-1', point: { x: 1.4, y: 1.2 } });
  state = reduceFunctionSession(profile, state, { type: 'end' });
  assert.equal(state.error, null);
  if (state.draft?.kind === 'piecewise') {
    assert.ok(state.draft.points[1].x < state.draft.points[2].x);
    assert.equal(state.draft.points[1].y, 1.2);
  } else assert.fail('Expected an editable piecewise function.');
  assert.match(state.text, /pw\(z,/);
});

test('very close piecewise points have valid nonempty movement bounds', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'text', text: 'pw(z,.04,1,.4,1,.4001,2,2,4)' });
  assert.equal(state.error, null);
  for (const handle of functionHandles(profile, activeDefinition(profile, state))) assert.ok(handle.xMin < handle.xMax);
});

test('reset removes the entire pending model and errors, while revert restores the applied function', () => {
  const saved: FunctionDefinition = { kind: 'piecewise', points: [{ x: .04, y: 1 }, { x: 2, y: 4 }] };
  let state = createFunctionSession(profile, saved, .32);
  state = reduceFunctionSession(profile, state, { type: 'text', text: 'sqrt(-z)' });
  assert.ok(state.error);
  state = reduceFunctionSession(profile, state, { type: 'reset' });
  assert.equal(state.draft, null);
  assert.equal(state.error, null);
  assert.equal(state.zoom, .32);
  assert.equal(isFunctionDirty(state), true);
  near(value(profile, activeDefinition(profile, state)), 2.5);
  state = reduceFunctionSession(profile, state, { type: 'revert' });
  assert.deepEqual(state.draft, saved);
  assert.equal(isFunctionDirty(state), false);
});

test('an async save acknowledgment does not discard newer typing', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'text', text: '3 * max(z,.5)' });
  const capturedDraft = structuredClone(state.draft);
  const capturedText = state.text;
  state = reduceFunctionSession(profile, state, { type: 'text', text: '4 * max(z,.5)' });
  state = reduceFunctionSession(profile, state, { type: 'acknowledge', definition: capturedDraft, capturedDraft, capturedText });
  assert.equal(state.text, '4 * max(z,.5)');
  assert.deepEqual(state.applied, capturedDraft);
  near(value(profile, activeDefinition(profile, state)), 4);
  assert.ok(isFunctionDirty(state));
});

test('drafts based on an older saved function never silently overwrite external changes', () => {
  const state = reduceFunctionSession(profile, createFunctionSession(profile), { type: 'text', text: '4 * max(z,.5)' });
  const external: FunctionDefinition = { kind: 'floor', base: 5, threshold: .5 };
  const restored = restoreFunctionDraft(profile, serializeFunctionDraft(state), external);
  assert.deepEqual(restored.draft, external);
  assert.equal(isFunctionDirty(restored), false);
});

test('a stale draft retains the conflicting baseline and its exact raw text', () => {
  let state = createFunctionSession(profile, null, 1, 'initial');
  state = reduceFunctionSession(profile, state, { type: 'text', text: '4 * max(z,.5)' });
  state = reduceFunctionSession(profile, state, { type: 'text', text: '' });
  state = reduceFunctionSession(profile, state, { type: 'formula', open: true });
  const external: FunctionDefinition = { kind: 'floor', base: 5, threshold: .5 };
  const restored = restoreFunctionDraft(profile, serializeFunctionDraft(state), external, 'external');
  assert.equal(restored.baseline, 'initial');
  assert.equal(restored.text, '');
  assert.equal(restored.formulaOpen, true);
  near(value(profile, activeDefinition(profile, restored)), 4);
});

test('default drafts follow tokens across reopening while invalid text is kept', () => {
  const newer = { ...profile, defaultDefinition: { kind: 'floor' as const, base: 6, threshold: .32 } };
  const applied: FunctionDefinition = { kind: 'floor', base: 4, threshold: .5 };
  let state = createFunctionSession(profile, applied, 1, 'applied');
  state = reduceFunctionSession(profile, state, { type: 'reset' });
  let reopened = restoreFunctionDraft(newer, serializeFunctionDraft(state), applied, 'applied');
  near(value(newer, activeDefinition(newer, reopened)), 6);
  assert.equal(reopened.text, 'f(z) = 6 * max(z, 0.32)');
  state = reduceFunctionSession(profile, state, { type: 'text', text: 'max(' });
  reopened = restoreFunctionDraft(newer, serializeFunctionDraft(state), applied, 'applied');
  assert.equal(reopened.text, 'max(');
  assert.ok(reopened.error);
  near(value(newer, activeDefinition(newer, reopened)), 6);
});

test('piecewise handles stay inside the viewport while offscreen knots stay in the expression', () => {
  const definition = definitionFromText(profile, 'pw(z,-1,2,.5,3,1,4,3,5)');
  validateDefinition(profile, definition);
  assert.deepEqual(functionHandles(profile, definition).map(handle => handle.id), ['point-1', 'point-2']);
  const moved = moveFunctionHandle(profile, definition, 'point-1', { x: .7, y: 4 });
  assert.match(functionSource(moved), /-1, 2, 0.7, 4, 1, 4, 3, 5/);
  near(value(profile, moved, 4), 5);
});

test('signed generic functions cross zero and signed domains retain their controls', () => {
  const signed: FunctionRuleProfile = { ...profile, id: 'baseline', minOutput: -32, maxOutput: 32,
    defaultDefinition: { kind: 'expression', source: '0' }, defaultYAxis: { min: -4, max: 4 } };
  let state = createFunctionSession(signed);
  state = reduceFunctionSession(signed, state, { type: 'text', text: '10' });
  state = reduceFunctionSession(signed, state, { type: 'begin', handleId: 'gain' });
  state = reduceFunctionSession(signed, state, { type: 'move', handleId: 'gain', point: { x: 1, y: -10 } });
  state = reduceFunctionSession(signed, state, { type: 'end' });
  near(value(signed, activeDefinition(signed, state)), -10);
  assert.ok(functionChart(signed, state).domain.yMin < -10);
  state = reduceFunctionSession(signed, state, { type: 'reset' });
  assert.equal(functionHandles(signed, activeDefinition(signed, state))[0].id, 'offset');
  state = reduceFunctionSession(signed, state, { type: 'begin', handleId: 'offset' });
  state = reduceFunctionSession(signed, state, { type: 'move', handleId: 'offset', point: { x: 1, y: -4 } });
  near(value(signed, activeDefinition(signed, state)), -4);
});

test('no invalid plotted value enters the last valid model', () => {
  let state = createFunctionSession(profile);
  const before = functionSource(activeDefinition(profile, state));
  for (const text of ['1 / 0', 'sqrt(-z)', 'log(z-1)', '1e999', 'pw(z,.04,1,.04,3)']) {
    state = reduceFunctionSession(profile, state, { type: 'text', text });
    assert.ok(state.error, text);
    assert.equal(functionSource(activeDefinition(profile, state)), before);
    assert.ok(functionChart(profile, state).samples.every(p => Number.isFinite(p.y)));
  }
});

test('a gesture snapshot, not an incomplete drag, is serialized on unmount', () => {
  let state = createFunctionSession(profile);
  state = reduceFunctionSession(profile, state, { type: 'begin', handleId: 'base' });
  state = reduceFunctionSession(profile, state, { type: 'move', handleId: 'base', point: { x: 1, y: 7 } });
  const restored = restoreFunctionDraft(profile, serializeFunctionDraft(state), null);
  assert.equal(restored.draft, null);
  near(value(profile, activeDefinition(profile, restored)), 2.5);
});
