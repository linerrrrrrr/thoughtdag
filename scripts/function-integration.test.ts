import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeDefinition, compileDefinition, createFunctionSession, definitionFromText,
  evaluateDefinition, functionHandles, functionSource, isFunctionDirty,
  moveFunctionHandle, reduceFunctionSession, restoreFunctionDraft,
  serializeFunctionDraft, validateDefinition,
} from '../src/lib/function-editor-model.ts';
import type { FunctionDefinition, FunctionRuleProfile } from '../src/lib/function-editor-model.ts';
import {
  commitFunction, DEFAULT_LEGACY_TYPOGRAPHY, readFunctionPreferences,
  serializeFunctionPreferences,
} from '../src/lib/function-preferences.ts';
import type { CanvasFunctionDocument, LegacyCanvasTypography } from '../src/lib/function-preferences.ts';
import { appliedFunctionForProfile, createFunctionProfiles } from '../src/lib/function-profiles.ts';
import type { ProfileTokens } from '../src/lib/function-profiles.ts';
import {
  createScreenFunctionResolver, edgeRuntimeValues, readingScaleFromScreenSize, screenToCanvasLength,
} from '../src/lib/function-runtime.ts';

const tokens: ProfileTokens = {
  bodySize: 16, controlSize: 14, metaSize: 12, density: .75,
  selectedStroke: 2.5, edgeHitBase: 20,
  edgeHitMinimum: 14, edgeOrderMinZoom: .6, summaryMinZoom: .32,
};
const profiles = createFunctionProfiles(tokens);
const allowed = new Set([...Object.keys(profiles), 'rulerHighlightThickness', 'baseline', 'nodeColumnGap']);
const zooms = [.04, .22, .32, .5, .6, .7, 1, 2];

function near(actual: number, expected: number, message?: string) {
  assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
    message ?? `Expected ${actual} to equal ${expected}`);
}
function documentOf(
  settings: Partial<LegacyCanvasTypography> = {},
  overrides: Record<string, FunctionDefinition> = {},
): CanvasFunctionDocument {
  return { version: 1, settings: { ...DEFAULT_LEGACY_TYPOGRAPHY, ...settings }, overrides };
}
function readReady(raw: string | null) {
  const result = readFunctionPreferences(raw, allowed);
  assert.ok(result.document, `Expected a usable document, received ${result.status}`);
  return result.document;
}
function builtin(document: CanvasFunctionDocument, token: ProfileTokens, id: string, z: number) {
  if (id === 'body') return token.bodySize * document.settings.bodySize / 16
    * Math.min(z, 1) ** document.settings.bodyExponent;
  if (id === 'summary') return token.controlSize * token.density * z
    * Math.max(z, token.summaryMinZoom) ** (document.settings.summaryExponent - 1);
  if (id === 'edgeStroke' || id === 'rulerHighlightThickness') return token.selectedStroke * z;
  if (id === 'edgeHit') return Math.max(token.edgeHitBase * z, token.edgeHitMinimum);
  if (id === 'edgeLabel') return token.controlSize * Math.min(z, 1);
  if (id === 'edgeOrder') return token.metaSize * Math.min(z / token.edgeOrderMinZoom, 1);
  if (id === 'baseline') return 0;
  if (id === 'nodeColumnGap') return 64 * z;
  throw new Error(`Unknown test rule: ${id}`);
}
function resolver(document: CanvasFunctionDocument, token = tokens, onInvalid?: (id: string, zoom: number, reason: string) => void) {
  const currentProfiles = createFunctionProfiles(token);
  return createScreenFunctionResolver({
    document,
    defaults: (id, z) => builtin(document, token, id, z),
    bounds: id => id === 'rulerHighlightThickness' ? currentProfiles.edgeStroke
      : id === 'baseline' || id === 'nodeColumnGap' ? { minOutput: -256, maxOutput: 256 }
      : currentProfiles[id],
    dependencies: { rulerHighlightThickness: { source: 'edgeStroke', ratio: 1 } },
    onInvalid,
  });
}
function edgeTokens(token = tokens) {
  return { selectedStroke: token.selectedStroke, controlSize: token.controlSize,
    metaSize: token.metaSize, defaultHitWidth: token.edgeHitBase, minimumHitScreen: token.edgeHitMinimum };
}
function value(profile: FunctionRuleProfile, definition: FunctionDefinition, zoom: number) {
  const result = evaluateDefinition(profile, definition, zoom);
  assert.ok(result.ok, result.ok ? undefined : result.error.message);
  return result.value;
}
test('the real three-field legacy preference migrates without losing its saved reading curve', () => {
  const raw = '{"bodySize":20,"bodyExponent":0.45,"summaryExponent":0.7}';
  const result = readFunctionPreferences(raw, allowed);
  assert.equal(result.status, 'migrated');
  assert.ok(result.document);
  assert.deepEqual(result.document.settings, { bodySize: 20, bodyExponent: .45, summaryExponent: .7 });
  assert.deepEqual(result.document.overrides, {});
  const readBody = appliedFunctionForProfile(profiles.body, result.document);
  const readSummary = appliedFunctionForProfile(profiles.summary, result.document);
  assert.ok(readBody && readSummary);
  const resolve = resolver(result.document);
  for (const z of zooms) {
    near(value(profiles.body, readBody, z), resolve('body', z));
    near(value(profiles.summary, readSummary, z), resolve('summary', z));
  }
});

test('legacy migration matches the existing bounded finite-number normalizer', () => {
  assert.deepEqual(readReady('{"bodySize":9,"bodyExponent":2,"summaryExponent":-3}').settings,
    { bodySize: 12, bodyExponent: 1, summaryExponent: 0 });
  assert.deepEqual(readReady('{"bodySize":null,"bodyExponent":"0.5","summaryExponent":null}').settings,
    DEFAULT_LEGACY_TYPOGRAPHY);
  assert.deepEqual(readReady('{"bodySize":18.25,"bodyExponent":0.43,"summaryExponent":0.27}').settings,
    { bodySize: 18.25, bodyExponent: .43, summaryExponent: .27 });
  assert.equal(readFunctionPreferences(null, allowed).status, 'empty');
});

test('unknown schema versions and corrupt JSON do not produce a writable default document', () => {
  const future = '{"version":7,"settings":{"bodySize":21},"overrides":{"body":{"kind":"future-kind"}}}';
  const result = readFunctionPreferences(future, allowed);
  assert.equal(result.status, 'unsupported-version');
  assert.equal(result.document, null);
  assert.equal(future, '{"version":7,"settings":{"bodySize":21},"overrides":{"body":{"kind":"future-kind"}}}');
  for (const raw of ['{', 'null', '[]', '"broken"']) {
    const invalid = readFunctionPreferences(raw, allowed);
    assert.equal(invalid.status, 'invalid-json');
    assert.equal(invalid.document, null);
  }
});

test('a versioned document isolates unknown, unsafe and malformed overrides', () => {
  const raw = '{"version":1,"settings":{"bodySize":18,"bodyExponent":0.5,"summaryExponent":0},"overrides":'
    + '{"edgeStroke":{"kind":"floor","base":3,"threshold":0.4,"unexpected":"drop"},'
    + '"unknownRule":{"kind":"expression","source":"4"},'
    + '"body":{"kind":"expression","source":"fetch(z)"},'
    + '"__proto__":{"kind":"expression","source":"5"}}}';
  const result = readFunctionPreferences(raw, new Set([...allowed, '__proto__']));
  assert.equal(result.status, 'ready');
  assert.ok(result.document);
  assert.deepEqual(result.document.overrides, { edgeStroke: { kind: 'floor', base: 3, threshold: .4 } });
  assert.deepEqual([...result.rejectedRuleIds].sort(), ['__proto__', 'body', 'unknownRule'].sort());
  assert.equal(Object.getPrototypeOf(result.document.overrides), Object.prototype);
});

test('resetting body is one immutable document transition that also resets legacy fields', () => {
  const old = documentOf({ bodySize: 22, bodyExponent: .35, summaryExponent: .6 }, {
    body: { kind: 'transform', baseSource: '20 * min(z, 1)^0.4', gain: 1.1, offset: 0 },
    summary: { kind: 'expression', source: '12 * z' },
    edgeStroke: { kind: 'floor', base: 3, threshold: .4 },
  });
  const before = structuredClone(old);
  const next = commitFunction(old, 'body', null);
  assert.deepEqual(old, before);
  assert.notEqual(next, old);
  assert.deepEqual(next.settings, { bodySize: 16, bodyExponent: 1, summaryExponent: .6 });
  assert.equal(Object.hasOwn(next.overrides, 'body'), false);
  assert.deepEqual(next.overrides.summary, old.overrides.summary);
  assert.deepEqual(next.overrides.edgeStroke, old.overrides.edgeStroke);
  assert.equal(appliedFunctionForProfile(profiles.body, next), null);
  assert.deepEqual(readReady(serializeFunctionPreferences(next)), next);
});

test('resetting summary restores its entire default source and preserves pending unrelated settings', () => {
  const old = documentOf({ bodySize: 20, bodyExponent: .3, summaryExponent: .8 }, {
    summary: { kind: 'piecewise', points: [{ x: .04, y: 2 }, { x: 2, y: 20 }] },
    body: { kind: 'expression', source: '19 * min(z, 1)^0.4' },
  });
  const next = commitFunction(old, 'summary', null);
  assert.deepEqual(next.settings, { bodySize: 20, bodyExponent: .3, summaryExponent: 0 });
  assert.equal(next.overrides.summary, undefined);
  assert.deepEqual(next.overrides.body, old.overrides.body);
  assert.notEqual(next.overrides.body, old.overrides.body);
  assert.equal(appliedFunctionForProfile(profiles.summary, next), null);
});

test('the complete session reset can be committed atomically and does not reset preview zoom', () => {
  const document = documentOf({ bodySize: 21, bodyExponent: .6, summaryExponent: .4 });
  const applied = appliedFunctionForProfile(profiles.body, document);
  let session = createFunctionSession(profiles.body, applied, .37);
  session = reduceFunctionSession(profiles.body, session, { type: 'text', text: '22 * min(z, 1)^0.2' });
  session = reduceFunctionSession(profiles.body, session, { type: 'reset' });
  assert.equal(session.draft, null);
  assert.equal(session.zoom, .37);
  assert.ok(isFunctionDirty(session));
  const next = commitFunction(document, 'body', session.draft);
  assert.deepEqual(next.settings, { bodySize: 16, bodyExponent: 1, summaryExponent: .4 });
  session = reduceFunctionSession(profiles.body, session, { type: 'acknowledge', definition: appliedFunctionForProfile(profiles.body, next) });
  assert.equal(isFunctionDirty(session), false);
});

test('profiles use live body tokens and density instead of prototype constants', () => {
  const token: ProfileTokens = { ...tokens, bodySize: 20, controlSize: 18, metaSize: 15, density: .6 };
  const currentProfiles = createFunctionProfiles(token);
  const document = documentOf({ bodySize: 20, bodyExponent: .5, summaryExponent: .25 });
  const body = appliedFunctionForProfile(currentProfiles.body, document);
  const summary = appliedFunctionForProfile(currentProfiles.summary, document);
  assert.ok(body && summary);
  assert.deepEqual(body, { kind: 'body', base: 25, exponent: .5 });
  const resolve = resolver(document, token);
  for (const z of zooms) {
    near(value(currentProfiles.body, body, z), resolve('body', z));
    near(value(currentProfiles.summary, summary, z), resolve('summary', z));
    near(readingScaleFromScreenSize(resolve('body', z), token.bodySize, z),
      (document.settings.bodySize / 16) * Math.min(z, 1) ** document.settings.bodyExponent / z);
  }
  near(value(currentProfiles.summary, currentProfiles.summary.defaultDefinition, 1), 10.8);
  near(value(currentProfiles.edgeLabel, currentProfiles.edgeLabel.defaultDefinition, 1), 18);
  near(value(currentProfiles.edgeOrder, currentProfiles.edgeOrder.defaultDefinition, 1), 15);
});

test('typed native summary round-trips retain its exponent handle and token scope', () => {
  for (const exponent of [0, .25, .5, 1]) {
    const definition: FunctionDefinition = { kind: 'summary', base: 10.5, exponent, threshold: .32 };
    const parsed = definitionFromText(profiles.summary, `f(z) = ${functionSource(definition)}`);
    assert.deepEqual(parsed, definition);
    assert.deepEqual(functionHandles(profiles.summary, parsed).map(handle => handle.id), ['base', 'threshold', 'exponent']);
  }
  assert.equal(definitionFromText(profiles.summary, '11 * z * max(z, .32)^(0.5 - 1)').kind, 'summary');
  assert.equal(definitionFromText(profiles.summary, '10.5 * z * max(z, .4)^(0.5 - 1)').kind, 'summary');
  assert.equal(definitionFromText(profiles.summary, '10.5 * z * max(z, .32)^(0.47 - 1)').kind, 'expression');
});

test('ordinary and Shift exponent arrows use semantic parameter steps in the visible direction', () => {
  for (const kind of ['body', 'summary'] as const) {
    const profile = profiles[kind];
    for (let index = 0; index <= 20; index++) {
      const exponent = index / 20;
      const definition = { ...profile.defaultDefinition, exponent } as FunctionDefinition;
      for (const direction of [-1, 1] as const) {
        for (const steps of [1, 10]) {
          let session = createFunctionSession(profile, definition);
          session = reduceFunctionSession(profile, session, { type: 'begin', handleId: 'exponent' });
          session = reduceFunctionSession(profile, session, {
            type: 'nudge', handleId: 'exponent', command: { axis: 'y', direction, steps },
          });
          session = reduceFunctionSession(profile, session, { type: 'end' });
          assert.equal(session.error, null);
          const moved = activeDefinition(profile, session);
          assert.ok(moved.kind === kind);
          const expected = Math.max(0, Math.min(1, exponent + direction * steps * (kind === 'body' ? -.05 : .05)));
          near(moved.exponent, expected, `${kind} exponent ${exponent}, direction ${direction}, steps ${steps}: ${moved.exponent} vs ${expected}`);
          assert.equal(session.zoom, kind === 'body' ? .5 : 2);
          assert.equal(session.gesture, null);
        }
      }
    }
  }
});

test('exponent Home and End move to screen size extrema rather than raw parameter extrema', () => {
  for (const kind of ['body', 'summary'] as const) {
    const profile = profiles[kind];
    const definition = { ...profile.defaultDefinition, exponent: .5 } as FunctionDefinition;
    for (const boundary of ['min', 'max'] as const) {
      let session = createFunctionSession(profile, definition);
      session = reduceFunctionSession(profile, session, { type: 'begin', handleId: 'exponent' });
      session = reduceFunctionSession(profile, session, { type: 'nudge', handleId: 'exponent', command: { boundary } });
      session = reduceFunctionSession(profile, session, { type: 'end' });
      const moved = activeDefinition(profile, session);
      assert.ok(moved.kind === kind);
      assert.equal(moved.exponent, kind === 'body' ? boundary === 'min' ? 1 : 0 : boundary === 'min' ? 0 : 1);
    }
  }
});

test('unrelated native templates are not silently reinterpreted or clamped', () => {
  const bodyAsFloor = definitionFromText(profiles.body, '16 * max(z, 0.32)');
  assert.equal(bodyAsFloor.kind, 'expression');
  const unsteppedBody = definitionFromText(profiles.body, '18.2 * min(z, 1)^0.43');
  assert.equal(unsteppedBody.kind, 'expression');
  near(compileDefinition(unsteppedBody).evaluate(.5), 18.2 * .5 ** .43);
  const largeBase = definitionFromText(profiles.edgeStroke, '20 * max(z, .32)');
  assert.equal(largeBase.kind, 'expression');
  near(compileDefinition(largeBase).evaluate(1), 20);
});

test('signed functions retain sign, domain and whole-function restoration', () => {
  const signed: FunctionRuleProfile = {
    ...profiles.edgeStroke, id: 'baseline', defaultDefinition: { kind: 'expression', source: '0' },
    minOutput: -32, maxOutput: 32, defaultYAxis: { min: -2, max: 2 },
  };
  let session = createFunctionSession(signed);
  session = reduceFunctionSession(signed, session, { type: 'text', text: 'z - 1' });
  assert.equal(session.error, null);
  const handle = functionHandles(signed, activeDefinition(signed, session))[0];
  assert.equal(handle.id, 'offset');
  const shifted = moveFunctionHandle(signed, activeDefinition(signed, session), handle.id, { x: 1, y: -5 });
  validateDefinition(signed, shifted);
  near(value(signed, shifted, .04), -5.96);
  near(value(signed, shifted, 2), -4);
  const document = commitFunction(documentOf(), 'baseline', shifted);
  const resolve = resolver(document);
  near(resolve('baseline', .04), -5.96);
  near(resolve('baseline', 2), -4);
  assert.equal(commitFunction(document, 'baseline', null).overrides.baseline, undefined);
});

test('close piecewise points remain directly editable without mutating the stored definition', () => {
  const definition: FunctionDefinition = { kind: 'piecewise', points: [
    { x: .04, y: 1 }, { x: .5, y: 2 }, { x: .5001, y: 3 }, { x: .5002, y: 4 }, { x: 2, y: 5 },
  ] };
  validateDefinition(profiles.edgeStroke, definition);
  const before = structuredClone(definition);
  const handle = functionHandles(profiles.edgeStroke, definition).find(point => point.id === 'point-2');
  assert.ok(handle && handle.xMin <= handle.x && handle.x <= handle.xMax);
  const next = moveFunctionHandle(profiles.edgeStroke, definition, 'point-2', { x: .5001, y: 3.5 });
  validateDefinition(profiles.edgeStroke, next);
  assert.deepEqual(definition, before);
  assert.ok(next.kind === 'piecewise');
  near(next.points[2].x, .5001);
  near(next.points[2].y, 3.5);
});

test('an invalid saved override is repairable in the editor and falls back at runtime', () => {
  const loaded = readReady('{"version":1,"settings":{"bodySize":16,"bodyExponent":1,"summaryExponent":0},"overrides":{"body":{"kind":"expression","source":"0"}}}');
  const applied = appliedFunctionForProfile(profiles.body, loaded);
  const session = restoreFunctionDraft(profiles.body, undefined, applied);
  assert.ok(session.error);
  near(value(profiles.body, activeDefinition(profiles.body, session), 1), 16);
  const repaired = reduceFunctionSession(profiles.body, session, { type: 'reset' });
  assert.equal(repaired.error, null);
  assert.ok(isFunctionDirty(repaired));
  const diagnostics: string[] = [];
  near(resolver(loaded, tokens, id => diagnostics.push(id))('body', 1), 16);
  assert.deepEqual(diagnostics, ['body']);
});

test('default ink scales continuously while hit areas remain usable and custom linear curves round trip', () => {
  const profile = profiles.edgeStroke;
  const resolve = resolver(documentOf());
  const saved = commitFunction(documentOf(), 'edgeStroke', definitionFromText(profile, '3.2 * z'));
  const restored = readReady(JSON.stringify(saved));
  assert.deepEqual(restored.overrides.edgeStroke, { kind: 'linear', base: 3.2 });
  const custom = resolver(restored);
  const reset = resolver(commitFunction(restored, 'edgeStroke', null));
  for (let percent = 4; percent <= 200; percent++) {
    const z = percent / 100;
    near(value(profile, profile.defaultDefinition, z), 2.5 * z);
    near(resolve('edgeStroke', z), 2.5 * z);
    near(reset('rulerHighlightThickness', z), 2.5 * z);
    near(resolve('edgeHit', z), Math.max(20 * z, 14));
    near(custom('rulerHighlightThickness', z), 3.2 * z);
  }
});

test('edgeStroke and ruler share one resolved function, including fallback after a bad ruler override', () => {
  let document = documentOf({}, { edgeStroke: { kind: 'floor', base: 4, threshold: .5 } });
  let resolve = resolver(document);
  for (const z of zooms) near(resolve('rulerHighlightThickness', z), resolve('edgeStroke', z));
  document = commitFunction(document, 'rulerHighlightThickness', { kind: 'expression', source: '1 / 0' });
  const failures: string[] = [];
  resolve = resolver(document, tokens, id => failures.push(id));
  near(resolve('rulerHighlightThickness', 1), 4);
  assert.deepEqual(failures, ['rulerHighlightThickness']);
  document = commitFunction(document, 'rulerHighlightThickness', { kind: 'expression', source: '7' });
  near(resolver(document)('rulerHighlightThickness', 1), 7);
  document = commitFunction(document, 'rulerHighlightThickness', null);
  near(resolver(document)('rulerHighlightThickness', 1), 4);
});

test('every actual runtime coordinate is guarded, even a singularity between chart samples', () => {
  const source = '2 + 0.000000000001 / (z - (1 / 3)) ^ 2';
  const document = documentOf({}, { edgeStroke: { kind: 'expression', source } });
  const invalid: { id: string; zoom: number }[] = [];
  const resolve = resolver(document, tokens, (id, zoom) => invalid.push({ id, zoom }));
  near(resolve('edgeStroke', 1 / 3), 2.5 / 3);
  assert.deepEqual(invalid, [{ id: 'edgeStroke', zoom: 1 / 3 }]);
  near(resolve('rulerHighlightThickness', 1 / 3), resolve('edgeStroke', 1 / 3));
});

test('screen-to-canvas conversion preserves physical stroke, text and ruler sizes', () => {
  const document = documentOf({}, {
    edgeStroke: { kind: 'expression', source: '3 + z' },
    edgeLabel: { kind: 'expression', source: '10 + 2*z' },
    edgeOrder: { kind: 'expression', source: '8 + z' },
  });
  const resolve = resolver(document);
  for (const z of zooms) {
    const runtime = edgeRuntimeValues(z, resolve, edgeTokens());
    near(runtime.strokeScale * tokens.selectedStroke * z, resolve('edgeStroke', z));
    near(runtime.labelScale * tokens.controlSize * z, resolve('edgeLabel', z));
    near(runtime.orderScale * tokens.metaSize * z, resolve('edgeOrder', z));
    near(runtime.rulerHighlightHeight * z, resolve('edgeStroke', z));
    near(runtime.strokeScale * 1 * z, resolve('edgeStroke', z) / tokens.selectedStroke);
  }
  near(screenToCanvasLength(-5, .5), -10);
});

test('default edge interaction widths exactly preserve the old per-edge behavior', () => {
  const resolve = resolver(documentOf());
  for (const z of zooms) {
    for (const explicit of [undefined, 0, 5, 10, 20, 40, 120]) {
      const actual = edgeRuntimeValues(z, resolve, edgeTokens(), explicit, false);
      near(actual.interactionWidth, Math.max(explicit ?? 20, 14 / z));
    }
  }
});

test('a custom hit function controls default edges and preserves explicit per-edge widths', () => {
  const document = documentOf({}, { edgeHit: { kind: 'expression', source: '30' } });
  const resolve = resolver(document);
  for (const z of zooms) {
    const implicit = edgeRuntimeValues(z, resolve, edgeTokens(), undefined, true);
    near(implicit.interactionWidth * z, 30);
    for (const explicit of [0, 5, 20, 40]) {
      const runtime = edgeRuntimeValues(z, resolve, edgeTokens(), explicit, true);
      near(runtime.interactionWidth, Math.max(explicit, 14 / z));
    }
  }
});

test('non-finite geometry inputs are rejected before producing a CSS scale', () => {
  for (const invalid of [0, -1, NaN, Infinity, -Infinity]) {
    assert.throws(() => screenToCanvasLength(10, invalid));
    assert.throws(() => readingScaleFromScreenSize(10, invalid, 1));
    assert.throws(() => readingScaleFromScreenSize(invalid, 16, 1));
  }
  assert.throws(() => screenToCanvasLength(Infinity, 1));
  assert.throws(() => createFunctionProfiles({ ...tokens, density: Infinity }));
  assert.throws(() => resolver(documentOf())('edgeStroke', 0));
});

test('empty invalid expression buffers survive a normal draft round trip without reaching preferences', () => {
  let session = createFunctionSession(profiles.edgeStroke);
  session = reduceFunctionSession(profiles.edgeStroke, session, { type: 'text', text: '3 * max(z, .4)' });
  session = reduceFunctionSession(profiles.edgeStroke, session, { type: 'text', text: '' });
  const restored = restoreFunctionDraft(profiles.edgeStroke, serializeFunctionDraft(session), null);
  assert.equal(restored.text, '');
  assert.ok(restored.error);
  near(value(profiles.edgeStroke, activeDefinition(profiles.edgeStroke, restored), 1), 3);
  const committed = commitFunction(documentOf(), 'edgeStroke', restored.draft);
  const raw = serializeFunctionPreferences(committed);
  assert.equal(raw.includes('"text"'), false);
  assert.equal(raw.includes('"gesture"'), false);
  assert.equal(raw.includes('"error"'), false);
});


test('world-to-screen roundoff at a hit minimum keeps the editor and renderer available', () => {
  const resolve = createScreenFunctionResolver({
    document: { version: 1, settings: { bodySize: 16, bodyExponent: 1, summaryExponent: 0 }, overrides: {} },
    bounds: () => ({ minOutput: 14, maxOutput: 160 }),
    defaults: (_, z) => Math.max(20, 14 / z) * z,
  });
  for (let i = 40; i < 700; i++) assert.equal(resolve('edgeHit', i / 1000) >= 14, true);
});
