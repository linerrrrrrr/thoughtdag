import {
  compileFunctionExpression, createGuardedEvaluator, extractPiecewisePoints,
  piecewiseExpression, validateFunctionExpression,
} from './function-expression.ts';

export interface CurvePoint { x: number; y: number }
export interface NumericRange { min: number; max: number; step: number }
export type FunctionDefinition =
  | { kind: 'linear'; base: number }
  | { kind: 'floor'; base: number; threshold: number }
  | { kind: 'ceiling'; cap: number; threshold: number }
  | { kind: 'body'; base: number; exponent: number }
  | { kind: 'summary'; base: number; exponent: number; threshold: number }
  | { kind: 'expression'; source: string }
  | { kind: 'piecewise'; points: CurvePoint[] }
  | { kind: 'transform'; baseSource: string; gain: number; offset: number };

export interface FunctionRuleProfile {
  id: string;
  defaultDefinition: FunctionDefinition;
  fallbackDefinition?: FunctionDefinition;
  minZoom: number;
  maxZoom: number;
  minOutput: number;
  maxOutput: number;
  baseRange: NumericRange;
  thresholdRange: NumericRange;
  exponentRange: NumericRange;
  defaultYAxis: { min: number; max: number };
}

export interface CurveHandle extends CurvePoint {
  id: string;
  label: string;
  axis: 'x' | 'y' | 'xy';
  xMin: number; xMax: number; xStep: number;
  yMin: number; yMax: number; yStep: number;
  parameter?: { kind: 'exponent' | 'threshold'; value: number; min: number; max: number };
}

export interface EditorProblem {
  code: 'expression' | 'invalid-point' | 'invalid-zoom';
  message: string;
  reason?: string;
  position?: number;
}
interface EditSnapshot {
  draft: FunctionDefinition | null;
  preset: 'applied' | 'factory' | 'edited';
  text: string;
  error: EditorProblem | null;
  zoom: number;
}
export interface FunctionEditSession extends EditSnapshot {
  applied: FunctionDefinition | null;
  baseline?: string;
  formulaOpen: boolean;
  gesture: (EditSnapshot & { handleId: string; domain: ChartDomain; profile: FunctionRuleProfile }) | null;
}
export interface ChartDomain { xMin: number; xMax: number; yMin: number; yMax: number }
export type FunctionHandleNudge =
  | { axis: 'x' | 'y'; direction: -1 | 1; steps: number }
  | { boundary: 'min' | 'max' };
export type FunctionEditAction =
  | { type: 'text'; text: string }
  | { type: 'begin'; handleId: string }
  | { type: 'move'; handleId: string; point: CurvePoint }
  | { type: 'nudge'; handleId: string; command: FunctionHandleNudge }
  | { type: 'end' }
  | { type: 'cancel' }
  | { type: 'reset' }
  | { type: 'revert' }
  | { type: 'acknowledge'; definition: FunctionDefinition | null; baseline?: string; capturedText?: string; capturedDraft?: FunctionDefinition | null }
  | { type: 'zoom'; zoom: number }
  | { type: 'formula'; open: boolean };

const compileCache = new Map<string, ReturnType<typeof compileFunctionExpression>>();
const CACHE_LIMIT = 96;
const clone = <T>(value: T): T => structuredClone(value);
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-8;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const clean = (n: number) => Number(n.toPrecision(12));
const snap = (n: number, range: NumericRange) => clean(clamp(Math.round(n / range.step) * range.step, range.min, range.max));
const numeric = (n: number) => String(clean(n));

export function functionSource(definition: FunctionDefinition): string {
  switch (definition.kind) {
    case 'linear': return `${numeric(definition.base)} * z`;
    case 'floor': return `${numeric(definition.base)} * max(z, ${numeric(definition.threshold)})`;
    case 'ceiling': return `${numeric(definition.cap)} * min(z / ${numeric(definition.threshold)}, 1)`;
    case 'body': return `${numeric(definition.base)} * min(z, 1) ^ ${numeric(definition.exponent)}`;
    case 'summary': return `${numeric(definition.base)} * z * max(z, ${numeric(definition.threshold)}) ^ (${numeric(definition.exponent)} - 1)`;
    case 'expression': return definition.source;
    case 'piecewise': return piecewiseExpression(definition.points);
    case 'transform': return `(${definition.baseSource}) * ${numeric(definition.gain)} + ${numeric(definition.offset)}`;
  }
}

export function compileDefinition(definition: FunctionDefinition) {
  const source = functionSource(definition);
  let compiled = compileCache.get(source);
  if (compiled) {
    compileCache.delete(source);
    compileCache.set(source, compiled);
    return compiled;
  }
  compiled = compileFunctionExpression(source);
  compileCache.set(source, compiled);
  if (compileCache.size > CACHE_LIMIT) compileCache.delete(compileCache.keys().next().value!);
  return compiled;
}

export function activeDefinition(profile: FunctionRuleProfile, session: FunctionEditSession) {
  if (session.preset === 'applied' && session.error && !session.draft) {
    return profile.fallbackDefinition ?? profile.defaultDefinition;
  }
  return session.draft ?? profile.defaultDefinition;
}

/** The renderer must also guard each actual zoom; sampling is not a proof over a continuum. */
export function evaluateDefinition(profile: FunctionRuleProfile, definition: FunctionDefinition, zoom: number) {
  return createGuardedEvaluator(compileDefinition(definition), profile)(zoom);
}

function checkedValue(profile: FunctionRuleProfile, definition: FunctionDefinition, zoom: number): number {
  const result = evaluateDefinition(profile, definition, zoom);
  if (!result.ok) throw result.error;
  return result.value;
}

export function chartZooms(profile: FunctionRuleProfile, definition: FunctionDefinition, zoom: number): number[] {
  const values = new Set<number>([profile.minZoom, profile.maxZoom, clamp(1, profile.minZoom, profile.maxZoom), zoom]);
  for (let i = 0; i <= 196; i++) values.add(profile.minZoom + (profile.maxZoom - profile.minZoom) * i / 196);
  if (definition.kind === 'floor' || definition.kind === 'ceiling' || definition.kind === 'summary') values.add(definition.threshold);
  for (const point of extractPiecewisePoints(compileDefinition(definition)) ?? []) values.add(point.x);
  return [...values].filter(x => x >= profile.minZoom && x <= profile.maxZoom).sort((a, b) => a - b);
}

export function validateDefinition(profile: FunctionRuleProfile, definition: FunctionDefinition, zoom = 1) {
  const compiled = compileDefinition(definition);
  return validateFunctionExpression(compiled, { ...profile, sampleZooms: chartZooms(profile, definition, zoom) });
}

export function createFunctionSession(profile: FunctionRuleProfile, applied: FunctionDefinition | null = null, zoom = 1,
  baseline?: string): FunctionEditSession {
  const initial = applied ?? profile.defaultDefinition;
  const common = { applied: clone(applied), baseline, preset: 'applied' as const, text: `f(z) = ${functionSource(initial)}`,
    zoom: clamp(zoom, profile.minZoom, profile.maxZoom), gesture: null, formulaOpen: false };
  try { validateDefinition(profile, initial); }
  catch (error) {
    return { ...common, draft: null, error: problem(error), formulaOpen: true };
  }
  return { ...common, draft: clone(applied), error: null };
}

export function isFunctionDirty(session: FunctionEditSession) {
  return JSON.stringify(session.draft) !== JSON.stringify(session.applied);
}

/** Native detection is structural and conservative; arbitrary formulas keep their exact function. */
function nativeFromText(profile: FunctionRuleProfile, text: string): FunctionDefinition | undefined {
  const input = text.replace(/^\s*[fs]\s*\(\s*z\s*\)\s*=\s*/i, '').replace(/\s/g, '');
  const number = '([+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?)';
  const inRange = (n: number, r: NumericRange) => n >= r.min && n <= r.max && close(snap(n, r), n);
  const template = profile.defaultDefinition.kind;
  let match: RegExpExecArray | null;
  if (template === 'linear' && (match = new RegExp(`^${number}\\*z$`, 'i').exec(input))) {
    const base = Number(match[1]);
    if (inRange(base, profile.baseRange)) return { kind: 'linear', base };
  }
  // Previously saved stroke curves keep both their editable controls.
  if ((template === 'floor' || template === 'linear') && (match = new RegExp(`^${number}\\*max\\(z,${number}\\)$`, 'i').exec(input))) {
    const base = Number(match[1]), threshold = Number(match[2]);
    if (inRange(base, profile.baseRange) && inRange(threshold, profile.thresholdRange)) return { kind: 'floor', base, threshold };
  }
  if (template === 'ceiling' && (match = new RegExp(`^${number}\\*min\\(z/${number},1\\)$`, 'i').exec(input))) {
    const cap = Number(match[1]), threshold = Number(match[2]);
    if (inRange(cap, profile.baseRange) && inRange(threshold, profile.thresholdRange)) return { kind: 'ceiling', cap, threshold };
  }
  if (template === 'body' && (match = new RegExp(`^${number}\\*min\\(z,1\\)\\^${number}$`, 'i').exec(input))) {
    const base = Number(match[1]), exponent = Number(match[2]);
    if (inRange(base, profile.baseRange) && inRange(exponent, profile.exponentRange)) return { kind: 'body', base, exponent };
  }
  if (template === 'summary' && (match = new RegExp(`^${number}\\*z\\*max\\(z,${number}\\)\\^\\(${number}-1\\)$`, 'i').exec(input))) {
    const base = Number(match[1]), threshold = Number(match[2]), exponent = Number(match[3]);
    if (base >= profile.baseRange.min && base <= profile.baseRange.max && inRange(threshold, profile.thresholdRange) &&
      inRange(exponent, profile.exponentRange)) {
      return { kind: 'summary', base, threshold, exponent };
    }
  }
  return undefined;
}

export function definitionFromText(profile: FunctionRuleProfile, text: string): FunctionDefinition {
  const compiled = compileFunctionExpression(text);
  const native = nativeFromText(profile, text);
  if (native) return native;
  const points = extractPiecewisePoints(compiled);
  return points ? { kind: 'piecewise', points: points.map(p => ({ x: p.x, y: p.y })) } : { kind: 'expression', source: compiled.normalized };
}

export function functionHandles(profile: FunctionRuleProfile, definition: FunctionDefinition, zoom = 1): CurveHandle[] {
  const common = { xMin: profile.minZoom, xMax: profile.maxZoom, xStep: .01,
    yMin: profile.minOutput, yMax: profile.maxOutput, yStep: .1 };
  const handle = (id: string, label: string, x: number, axis: CurveHandle['axis'], extra: Partial<CurveHandle> = {}): CurveHandle =>
    ({ ...common, id, label, axis, x, y: checkedValue(profile, definition, x), ...extra });
  if (definition.kind === 'linear') return [
    handle('base', 'base', 1, 'y', { yMin: profile.baseRange.min, yMax: profile.baseRange.max, yStep: profile.baseRange.step }),
  ];
  if (definition.kind === 'floor') return [
    handle('base', 'base', 1, 'y', { yMin: Math.max(profile.baseRange.min, profile.minOutput / Math.max(profile.minZoom, definition.threshold)), yMax: profile.baseRange.max, yStep: profile.baseRange.step }),
    handle('threshold', 'threshold', definition.threshold, 'x', { xMin: profile.thresholdRange.min, xMax: profile.thresholdRange.max, xStep: profile.thresholdRange.step }),
  ];
  if (definition.kind === 'ceiling') return [
    handle('cap', 'cap', profile.maxZoom, 'y', { yMin: Math.max(profile.baseRange.min, profile.minOutput / Math.min(profile.minZoom / definition.threshold, 1)), yMax: profile.baseRange.max, yStep: profile.baseRange.step }),
    handle('threshold', 'threshold', definition.threshold, 'x', { xMin: profile.thresholdRange.min, xMax: profile.thresholdRange.max, xStep: profile.thresholdRange.step }),
  ];
  if (definition.kind === 'body') return [
    handle('base', 'base', 1, 'y', { yMin: profile.baseRange.min, yMax: profile.baseRange.max, yStep: profile.baseRange.step }),
    handle('exponent', 'exponent', .5, 'y', { yMin: definition.base * .5 ** profile.exponentRange.max, yMax: definition.base * .5 ** profile.exponentRange.min,
      yStep: definition.base * .5 ** definition.exponent * (.5 ** -profile.exponentRange.step - 1),
      parameter: { kind: 'exponent', value: definition.exponent, min: profile.exponentRange.min, max: profile.exponentRange.max } }),
  ];
  if (definition.kind === 'summary') return [
    handle('base', 'base', 1, 'y', { yMin: profile.baseRange.min, yMax: profile.baseRange.max, yStep: profile.baseRange.step }),
    handle('threshold', 'threshold', definition.threshold, 'x',
      { xMin: profile.thresholdRange.min, xMax: profile.thresholdRange.max, xStep: profile.thresholdRange.step }),
    handle('exponent', 'exponent', profile.maxZoom, 'y', {
      yMin: definition.base * profile.maxZoom ** profile.exponentRange.min,
      yMax: definition.base * profile.maxZoom ** profile.exponentRange.max,
      yStep: definition.base * profile.maxZoom ** definition.exponent * (profile.maxZoom ** profile.exponentRange.step - 1),
      parameter: { kind: 'exponent', value: definition.exponent, min: profile.exponentRange.min, max: profile.exponentRange.max },
    }),
  ];
  if (definition.kind === 'piecewise') return definition.points.flatMap((point, index): CurveHandle[] => {
    if (point.x < profile.minZoom || point.x > profile.maxZoom) return [];
    const previous = definition.points[index - 1]?.x ?? -Infinity;
    const next = definition.points[index + 1]?.x ?? Infinity;
    const separation = Math.min(.001, (point.x - previous) / 4, (next - point.x) / 4);
    return [{ ...common, ...point, id: `point-${index}`, label: `point-${index + 1}`, axis: 'xy', xStep: separation,
      xMin: Math.max(profile.minZoom, previous + separation),
      xMax: Math.min(profile.maxZoom, next - separation) }];
  });
  const anchor = [zoom, 1, profile.minZoom, profile.maxZoom].find(x => evaluateDefinition(profile, definition, x).ok);
  if (anchor === undefined) return [];
  const source = definition.kind === 'transform' ? { kind: 'expression' as const, source: definition.baseSource } : definition;
  const base = evaluateDefinition({ ...profile, minOutput: -Number.MAX_VALUE, maxOutput: Number.MAX_VALUE }, source, anchor);
  if (!base.ok) return [];
  const id = Math.abs(base.value) < 1e-9 ? 'offset' : 'gain';
  return [handle(id, id, anchor, 'y')];
}

/** This never converts an arbitrary expression to a sampled approximation. */
export function moveFunctionHandle(profile: FunctionRuleProfile, definition: FunctionDefinition, handleId: string, point: CurvePoint,
  anchorZoom = 1): FunctionDefinition {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error('The control point must be finite.');
  const result = clone(definition);
  if (result.kind === 'linear') {
    if (handleId !== 'base') throw new Error('Unknown control point.');
    result.base = snap(point.y, profile.baseRange);
    return result;
  }
  if (result.kind === 'floor') {
    if (handleId === 'base') result.base = snap(point.y / Math.max(1, result.threshold), { ...profile.baseRange,
      min: Math.max(profile.baseRange.min, profile.minOutput / Math.max(profile.minZoom, result.threshold)) });
    else if (handleId === 'threshold') result.threshold = snap(point.x, profile.thresholdRange);
    else throw new Error('Unknown control point.');
    return result;
  }
  if (result.kind === 'ceiling') {
    if (handleId === 'cap') result.cap = snap(point.y, { ...profile.baseRange, min: Math.max(profile.baseRange.min, profile.minOutput / Math.min(profile.minZoom / result.threshold, 1)) });
    else if (handleId === 'threshold') result.threshold = snap(point.x, profile.thresholdRange);
    else throw new Error('Unknown control point.');
    return result;
  }
  if (result.kind === 'body' || result.kind === 'summary') {
    if (handleId === 'base') result.base = snap(point.y, profile.baseRange);
    else if (handleId === 'threshold' && result.kind === 'summary') result.threshold = snap(point.x, profile.thresholdRange);
    else if (handleId === 'exponent') {
      const zoom = result.kind === 'body' ? .5 : profile.maxZoom;
      const exponent = Math.log(Math.max(1e-12, point.y) / result.base) / Math.log(zoom);
      result.exponent = snap(exponent, profile.exponentRange);
    } else throw new Error('Unknown control point.');
    return result;
  }
  if (result.kind === 'piecewise') {
    const index = Number(handleId.replace(/^point-/, ''));
    const handle = functionHandles(profile, result).find(h => h.id === handleId);
    if (!handle || !Number.isInteger(index) || !result.points[index]) throw new Error('Unknown control point.');
    result.points[index] = { x: clamp(point.x, handle.xMin, handle.xMax),
      y: clean(clamp(point.y, profile.minOutput, profile.maxOutput)) };
    return result;
  }
  const transform = result.kind === 'transform' ? result : { kind: 'transform' as const, baseSource: functionSource(result), gain: 1, offset: 0 };
  const baseDefinition: FunctionDefinition = { kind: 'expression', source: transform.baseSource };
  const baseProfile = { ...profile, minOutput: -1e9, maxOutput: 1e9 };
  const baseAt = checkedValue(baseProfile, baseDefinition, anchorZoom);
  const samples = chartZooms(profile, baseDefinition, anchorZoom).map(z => checkedValue(baseProfile, baseDefinition, z));
  const low = Math.min(...samples), high = Math.max(...samples);
  if (Math.abs(baseAt) < 1e-9) {
    if (handleId !== 'offset') throw new Error('Unknown control point.');
    const actualLow = Math.min(low * transform.gain, high * transform.gain);
    const actualHigh = Math.max(low * transform.gain, high * transform.gain);
    transform.offset = clean(clamp(point.y - baseAt * transform.gain, profile.minOutput - actualLow, profile.maxOutput - actualHigh));
  } else {
    if (handleId !== 'gain') throw new Error('Unknown control point.');
    let minimum = -Infinity, maximum = Infinity;
    for (const value of [low, high]) {
      if (value > 0) { minimum = Math.max(minimum, (profile.minOutput - transform.offset) / value); maximum = Math.min(maximum, (profile.maxOutput - transform.offset) / value); }
      if (value < 0) { minimum = Math.max(minimum, (profile.maxOutput - transform.offset) / value); maximum = Math.min(maximum, (profile.minOutput - transform.offset) / value); }
    }
    transform.gain = clean(clamp((point.y - transform.offset) / baseAt, minimum, maximum));
  }
  return transform;
}

/** Keyboard increments use the source parameter's units, including nonlinear exponents. */
export function nudgeFunctionHandle(profile: FunctionRuleProfile, definition: FunctionDefinition, handleId: string, command: FunctionHandleNudge,
  zoom = 1): FunctionDefinition {
  const handle = functionHandles(profile, definition, zoom).find(item => item.id === handleId);
  if (!handle) throw new Error('Unknown control point.');
  if (!('boundary' in command) && (!Number.isInteger(command.steps) || command.steps < 1 || command.steps > 100)) throw new Error('Invalid keyboard step count.');
  if (handleId === 'exponent' && (definition.kind === 'body' || definition.kind === 'summary')) {
    if (!('boundary' in command) && command.axis !== 'y') return definition;
    const range = profile.exponentRange;
    const direction = definition.kind === 'body' ? -1 : 1;
    const exponent = 'boundary' in command
      ? ((command.boundary === 'min') === (definition.kind === 'body') ? range.max : range.min)
      : definition.exponent + direction * command.direction * command.steps * range.step;
    return { ...definition, exponent: snap(exponent, range) };
  }
  const next = { x: handle.x, y: handle.y };
  if ('boundary' in command) {
    if (handle.axis !== 'y') next.x = command.boundary === 'min' ? handle.xMin : handle.xMax;
    if (handle.axis !== 'x') next.y = command.boundary === 'min' ? handle.yMin : handle.yMax;
  } else if (command.axis === 'x' && handle.axis !== 'y') next.x = clamp(handle.x + command.direction * command.steps * handle.xStep, handle.xMin, handle.xMax);
  else if (command.axis === 'y' && handle.axis !== 'x') next.y = clamp(handle.y + command.direction * command.steps * handle.yStep, handle.yMin, handle.yMax);
  return moveFunctionHandle(profile, definition, handleId, next, handle.x);
}

export function functionChart(profile: FunctionRuleProfile, session: FunctionEditSession) {
  const definition = activeDefinition(profile, session);
  const samples = chartZooms(profile, definition, session.zoom).map(x => {
    const result = evaluateDefinition(profile, definition, x);
    return { x, y: result.ok ? result.value : NaN };
  });
  const values = samples.map(p => p.y).filter(Number.isFinite);
  const low = Math.min(profile.defaultYAxis.min, ...values);
  const high = Math.max(profile.defaultYAxis.max, ...values);
  const padding = Math.max(.1, (high - low) * .1);
  const domain = session.gesture?.domain ?? { xMin: profile.minZoom, xMax: profile.maxZoom,
    yMin: low < 0 ? low - padding : 0, yMax: high + padding };
  return { samples, domain };
}

const problem = (error: unknown): EditorProblem => ({ code: 'expression',
  message: error instanceof Error ? error.message : String(error),
  ...((error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') ? { reason: error.code } : {}),
  ...((error && typeof error === 'object' && 'position' in error && typeof error.position === 'number') ? { position: error.position } : {}),
});

export function refreshFunctionSession(profile: FunctionRuleProfile, state: FunctionEditSession,
  applied: FunctionDefinition | null, baseline: string): FunctionEditSession {
  if (state.gesture || state.baseline !== baseline) return state;
  const draft = state.preset === 'applied' && (!state.error || state.draft) ? applied : state.draft;
  const text = state.error || state.preset === 'edited' ? state.text
    : `f(z) = ${functionSource(draft ?? profile.defaultDefinition)}`;
  if (JSON.stringify(state.applied) === JSON.stringify(applied) && JSON.stringify(state.draft) === JSON.stringify(draft) &&
    state.text === text) return state;
  return { ...state, applied, draft, text };
}

export function reduceFunctionSession(profile: FunctionRuleProfile, state: FunctionEditSession, action: FunctionEditAction): FunctionEditSession {
  switch (action.type) {
    case 'text': {
      try {
        const definition = definitionFromText(profile, action.text);
        validateDefinition(profile, definition, state.zoom);
        return { ...state, draft: definition, preset: 'edited', text: action.text, error: null };
      } catch (error) { return { ...state, text: action.text, error: problem(error) }; }
    }
    case 'begin': {
      if (state.gesture) return state;
      if (!functionHandles(profile, activeDefinition(profile, state), state.zoom).some(p => p.id === action.handleId)) return state;
      return { ...state, gesture: clone({ draft: state.draft, preset: state.preset, text: state.text, error: state.error,
        zoom: state.zoom, handleId: action.handleId, domain: functionChart(profile, state).domain, profile }) };
    }
    case 'move': {
      if (!state.gesture || state.gesture.handleId !== action.handleId) return state;
      try {
        const frozen = state.gesture.profile;
        const startingDefinition = activeDefinition(frozen, { ...state, ...state.gesture });
        const definition = moveFunctionHandle(frozen, startingDefinition, action.handleId, action.point, action.point.x);
        const zoom = functionHandles(frozen, definition, action.point.x).find(handle => handle.id === action.handleId)?.x ?? state.zoom;
        validateDefinition(frozen, definition, zoom);
        return { ...state, draft: definition, preset: 'edited', text: `f(z) = ${functionSource(definition)}`, error: null, zoom };
      } catch (error) { return { ...state, error: problem(error) }; }
    }
    case 'nudge': {
      if (!state.gesture || state.gesture.handleId !== action.handleId) return state;
      try {
        const definition = nudgeFunctionHandle(profile, activeDefinition(profile, state), action.handleId, action.command, state.zoom);
        const zoom = functionHandles(profile, definition, state.zoom).find(handle => handle.id === action.handleId)?.x ?? state.zoom;
        validateDefinition(profile, definition, zoom);
        return { ...state, draft: definition, preset: 'edited', text: `f(z) = ${functionSource(definition)}`, error: null, zoom };
      } catch (error) { return { ...state, error: problem(error) }; }
    }
    case 'end': return { ...state, gesture: null };
    case 'cancel': return state.gesture ? { ...state, draft: clone(state.gesture.draft), preset: state.gesture.preset, text: state.gesture.text,
      error: clone(state.gesture.error), zoom: state.gesture.zoom, gesture: null } : state;
    case 'reset': return { ...state, draft: null, preset: 'factory', text: `f(z) = ${functionSource(profile.defaultDefinition)}`, error: null, gesture: null };
    case 'revert': return { ...createFunctionSession(profile, state.applied, state.zoom, state.baseline), formulaOpen: state.formulaOpen };
    case 'acknowledge': {
      const editedWhileSaving = action.capturedText !== undefined &&
        (state.text !== action.capturedText || JSON.stringify(state.draft) !== JSON.stringify(action.capturedDraft));
      const baseline = action.baseline ?? state.baseline;
      return editedWhileSaving ? { ...state, applied: clone(action.definition), baseline }
        : { ...createFunctionSession(profile, action.definition, state.zoom, baseline), formulaOpen: state.formulaOpen };
    }
    case 'zoom': {
      if (!Number.isFinite(action.zoom)) return state;
      return { ...state, zoom: clamp(action.zoom, profile.minZoom, profile.maxZoom) };
    }
    case 'formula': return { ...state, formulaOpen: action.open };
  }
}

/** Preserve raw/empty invalid text as a session draft; never persist it as a runtime preference. */
export function serializeFunctionDraft(session: FunctionEditSession): string {
  const settled = session.gesture ? { ...session, ...session.gesture } : session;
  return JSON.stringify({ version: 1, applied: settled.applied, baseline: settled.baseline, draft: settled.draft,
    preset: settled.preset, invalidText: !!settled.error, text: settled.text, zoom: settled.zoom, formulaOpen: settled.formulaOpen });
}

export function restoreFunctionDraft(profile: FunctionRuleProfile, raw: string | undefined, applied: FunctionDefinition | null,
  baseline?: string): FunctionEditSession {
  const fallback = createFunctionSession(profile, applied, 1, baseline);
  if (!raw) return fallback;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (data.version !== 1 || typeof data.text !== 'string') return fallback;
    const savedBaseline = typeof data.baseline === 'string' ? data.baseline : undefined;
    if (savedBaseline === undefined && JSON.stringify(data.applied) !== JSON.stringify(applied)) return fallback;
    const savedApplied = (data.applied as FunctionDefinition | null) ?? null;
    const candidate = data.draft == null ? null : data.draft as FunctionDefinition;
    validateDefinition(profile, candidate ?? profile.defaultDefinition);
    const zoom = typeof data.zoom === 'number' && Number.isFinite(data.zoom) ? clamp(data.zoom, profile.minZoom, profile.maxZoom) : 1;
    const preset = data.preset === 'applied' || data.preset === 'factory' ? data.preset : 'edited';
    const state: FunctionEditSession = { ...fallback, applied: savedApplied, baseline: savedBaseline ?? baseline,
      draft: clone(candidate), zoom, preset, formulaOpen: data.formulaOpen === true, text: data.text, error: null };
    if (data.invalidText !== false) {
      const checked = reduceFunctionSession(profile, state, { type: 'text', text: data.text });
      state.error = checked.error;
    }
    return baseline === undefined ? state : refreshFunctionSession(profile, state, applied, baseline);
  } catch { return fallback; }
}
