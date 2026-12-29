/** A recipe describes the appearance only, never the set of visible marks. */
export const OVERVIEW_RULER_STYLES = ['number-line', 'number', 'dual-track', 'single-gradient', 'minimap', 'marginalia'] as const;
export type OverviewRulerStyle = typeof OVERVIEW_RULER_STYLES[number];
export const DEFAULT_RULER_STYLE: OverviewRulerStyle = 'number-line';
export const RULER_TRACK_WIDTH = { min: 4, max: 9, initial: 6 } as const;
export const RULER_LINE_STEPS = [2, 3, 4, 6] as const;
// Lengths and stroke weights are relative to the selected drawing. A value
// of 100 preserves the original preset at every zoom and rail width.
export const rulerSizeDefaults = {
  nodeGap: 10, numberSize: 8,
  chapterLength: 45, chapterWeight: 35,
  sectionLength: 60, sectionWeight: 60,
  highlightLength: 100, highlightWeight: 60,
  mapWidth: 65, mapWeight: 50,
};
export type RulerSizeKey = keyof typeof rulerSizeDefaults;
export function rulerSizeLimits(key: RulerSizeKey) {
  if (key === 'nodeGap') return { min: 0, max: 32, step: 1, unit: 'px' };
  if (key === 'numberSize') return { min: 5, max: 16, step: 1, unit: 'px' };
  return { min: 10, max: key === 'mapWidth' ? 120 : 130, step: 5, unit: '%' };
}

// Horizontal coordinates of the two shoulders, and the depth interval
// over which a mark moves from its base color to its light color.
export const rulerCurveDefaults = (method: RulerDesign['method']) => ({
  bandTop: 35, bandBottom: 70,
  inkStart: method === 'luminance' ? 35 : method === 'complement' ? 45 : 30,
  inkEnd: method === 'luminance' ? 68 : method === 'complement' ? 79 : 75,
});
export type RulerCurveKey = 'bandTop' | 'bandBottom' | 'inkStart' | 'inkEnd';
export const curveLimits = (key: RulerCurveKey, d: Pick<RulerDesign, 'inkStart' | 'inkEnd'>) => {
  switch (key) {
    case 'bandTop': return [12, 46] as const;
    case 'bandBottom': return [54, 88] as const;
    case 'inkStart': return [5, Math.min(65, d.inkEnd - 10)] as const;
    case 'inkEnd': return [Math.max(40, d.inkStart + 10), 98] as const;
  }
};

type RulerSizes = typeof rulerSizeDefaults;
export interface RulerDesign extends RulerSizes, Record<RulerCurveKey, number> {
  spans: boolean;
  section: 'short' | 'long' | 'point';
  lanes: 'shared' | 'separate';
  mark: 'dash' | 'number' | 'ticks';
  align: 'center' | 'end' | 'out';
  point: boolean;
  solid: boolean;
  lines: boolean;
  reading: boolean;
  fillRange: boolean;
  trackContent: boolean;
  method: 'slant' | 'luminance' | 'complement';
  width: number;
  step: number;
  tone: number;
  power: number;
  maxLength: number;
  tail: number;
}
export interface RulerCombination { name: string; params: RulerDesign }
export interface RulerAppearance {
  style: OverviewRulerStyle;
  trackWidth: number;
  design?: RulerDesign;
  saved?: RulerCombination[];
  savedName?: string;
}

const rulerPresets: Record<OverviewRulerStyle, Partial<RulerDesign>> = {
  'number-line': { mark: 'dash' },
  number: { mark: 'number', point: true },
  'dual-track': { lanes: 'separate', solid: true, align: 'center' },
  'single-gradient': { mark: 'dash', reading: true, lines: true, step: 3,
    maxLength: 96, tail: 30, bandTop: 32, bandBottom: 72, inkStart: 29, inkEnd: 58 },
  minimap: { lines: true, solid: true, align: 'out', width: 16 },
  marginalia: { mark: 'number', spans: true, lanes: 'separate',
    reading: true, width: 10 },
};
export function rulerPreset(style: OverviewRulerStyle, width: number = RULER_TRACK_WIDTH.initial): RulerDesign {
  return {
    ...rulerSizeDefaults, ...rulerCurveDefaults('luminance'),
    spans: false, section: 'short',
    lanes: 'shared', mark: 'ticks', align: 'end', point: false, solid: false, lines: false,
    reading: false, fillRange: false, trackContent: false, method: 'luminance', width: style === 'dual-track' ? width : 10,
    power: 80, tone: 0, step: 4, maxLength: 96, tail: 70, ...rulerPresets[style],
  };
}
export const rulerDesign = (pref: RulerAppearance) => pref.design ?? rulerPreset(pref.style, pref.trackWidth);

function valueIn<T extends string | number>(v: unknown, choices: readonly T[], fallback: T): T {
  return choices.find(c => c === v) ?? fallback;
}
function bounded(n: unknown, min: number, max: number, fallback: number) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}
export function normalizeDesign(raw: unknown, base = rulerPreset(DEFAULT_RULER_STYLE)): RulerDesign {
  const input = raw as Partial<RulerDesign> | null;
  const bool = (v: unknown, fallback: boolean) => typeof v === 'boolean' ? v : fallback;
  const method = valueIn(input?.method, ['slant', 'luminance', 'complement'], base.method);
  const defaults = method === base.method ? base : rulerCurveDefaults(method);
  // Decode the start against the full supported interval before clamping
  // the end. The default endpoint must not trim a wider saved interval.
  const curves: Record<RulerCurveKey, number> = { bandTop: defaults.bandTop, bandBottom: defaults.bandBottom,
    inkStart: defaults.inkStart, inkEnd: curveLimits('inkEnd', defaults)[1] };
  for (const key of Object.keys(curves) as RulerCurveKey[]) {
    const [min, max] = curveLimits(key, curves);
    curves[key] = bounded(input?.[key], min, max, Math.min(max, Math.max(min, defaults[key])));
  }
  const sizes = { ...rulerSizeDefaults };
  for (const key of Object.keys(sizes) as RulerSizeKey[]) {
    const { min, max } = rulerSizeLimits(key);
    sizes[key] = bounded(input?.[key], min, max, base[key]);
  }
  return {
    ...sizes, ...curves,
    spans: bool(input?.spans, base.spans),
    section: valueIn(input?.section, ['short', 'long', 'point'], base.section),
    lanes: valueIn(input?.lanes, ['shared', 'separate'], base.lanes),
    mark: valueIn(input?.mark, ['dash', 'number', 'ticks'], base.mark),
    align: valueIn(input?.align, ['center', 'end', 'out'], base.align),
    method,
    point: bool(input?.point, base.point), lines: bool(input?.lines, base.lines),
    solid: bool(input?.solid, base.solid), reading: bool(input?.reading, base.reading),
    fillRange: bool(input?.fillRange, base.fillRange),
    trackContent: bool(input?.trackContent, base.trackContent),
    width: bounded(input?.width, 4, 24, base.width), step: valueIn(input?.step, RULER_LINE_STEPS, base.step),
    power: bounded(input?.power, 25, 100, base.power), tone: bounded(input?.tone, 0, 2, base.tone),
    maxLength: bounded(input?.maxLength, 36, 120, base.maxLength), tail: bounded(input?.tail, 0, 70, base.tail),
  };
}

export function normalizeRulerAppearance(raw: unknown): RulerAppearance {
  const pref = raw as Partial<RulerAppearance> | null;
  const key: unknown = pref?.style;
  const retired = key === 'reading' || key === 'highlight-index';
  const style = valueIn(key, OVERVIEW_RULER_STYLES, retired ? 'number-line' : DEFAULT_RULER_STYLE);
  const trackWidth = bounded(pref?.trackWidth, RULER_TRACK_WIDTH.min, RULER_TRACK_WIDTH.max, RULER_TRACK_WIDTH.initial);
  const result: RulerAppearance = { style, trackWidth };
  // Preserve retired drawings as editable parameters without exposing them
  // in the preset list or including them in automatic preset matching.
  const fallback = rulerPreset(style, trackWidth);
  if (key === 'reading') Object.assign(fallback, { mark: 'ticks', reading: true, solid: true });
  if (key === 'highlight-index') Object.assign(fallback, { mark: 'ticks', lanes: 'separate', point: true });
  if (pref?.design && typeof pref.design === 'object') result.design = normalizeDesign(pref.design, fallback);
  else if (retired) result.design = fallback;
  if (Array.isArray(pref?.saved)) {
    // Legacy combinations stored partial parameters relative to number-line.
    const legacyBase = rulerPreset('number-line');
    const saved = pref.saved.filter(item => typeof item?.name === 'string' && item.name.trim() && item.params)
      .map(item => ({ name: item.name.trim().slice(0, 44), params: normalizeDesign(item.params, legacyBase) }));
    if (saved.length) result.saved = saved;
    const selected = saved.find(item => item.name === pref.savedName);
    if (selected && result.design && sameParameters(selected.params, result.design)) result.savedName = selected.name;
  }
  return result;
}

export function withRulerPreset(pref: RulerAppearance, style: OverviewRulerStyle): RulerAppearance {
  return { ...pref, style, trackWidth: RULER_TRACK_WIDTH.initial, design: undefined, savedName: undefined };
}

/** Compile the editable, backwards-compatible form into the active rules.
 * A rule describes one source. Several graphics may refer to the same source.
 * Disabled controls and the preset used to enter the editor have no identity. */
export function rulerPlan(d: RulerDesign) {
  const variable = d.mark === 'ticks' || d.lanes !== 'shared';
  const backdrop = d.solid || d.reading || d.lines || d.spans;
  return {
    distribution: { fill: d.fillRange },
    layout: { lanes: d.lanes, gap: rulerNodeGap(d), solid: d.solid, trackContent: d.trackContent,
      align: variable ? d.align : undefined,
      width: variable ? d.width : d.mark === 'number' && backdrop ? Math.max(rulerNumberWidth(d), d.width) : undefined },
    chapter: { number: d.mark !== 'ticks', tick: d.mark !== 'number', span: d.spans },
    section: { tick: d.section },
    highlight: { point: d.point },
    sizes: {
      numberSize: d.mark !== 'ticks' ? d.numberSize : undefined,
      chapterLength: d.mark !== 'number' ? d.chapterLength : undefined,
      chapterWeight: d.mark !== 'number' ? d.chapterWeight : undefined,
      sectionLength: d.section !== 'point' ? d.sectionLength : undefined,
      sectionWeight: d.sectionWeight, highlightLength: d.highlightLength, highlightWeight: d.highlightWeight,
    },
    lines: d.lines ? { step: d.step, width: d.mapWidth, weight: d.mapWeight } : undefined,
    progress: d.reading ? { method: d.method, tone: d.tone, power: d.power, limit: d.maxLength, tail: d.tail,
      bandTop: d.bandTop, bandBottom: d.bandBottom, inkStart: d.inkStart, inkEnd: d.inkEnd } : undefined,
  };
}

export function sameRulerDesign(a: RulerDesign, b: RulerDesign) {
  return JSON.stringify(rulerPlan(a)) === JSON.stringify(rulerPlan(b));
}

// A hidden layer still owns its parameters. Dropping a draft on a visual
// match would reset its curves, sizes or spacing when the layer is reopened.
function sameParameters(a: RulerDesign, b: RulerDesign) {
  return (Object.keys(b) as (keyof RulerDesign)[]).every(key => a[key] === b[key]);
}

const originals = OVERVIEW_RULER_STYLES.map(style => ({ style, params: rulerPreset(style) }));
function matchingRulerPreset(design: RulerDesign) {
  return originals.find(item => sameParameters(design, item.params))?.style;
}

export function rulerSelection(pref: RulerAppearance) {
  const design = rulerDesign(pref);
  const builtin = pref.savedName ? undefined : matchingRulerPreset(design);
  const name = pref.savedName ?? (!builtin && pref.saved?.find(item => sameParameters(design, item.params))?.name);
  const quickWidth = pref.style === 'dual-track' && !name &&
    sameParameters(design, rulerPreset('dual-track', pref.trackWidth));
  return { builtin, name, quickWidth };
}

export function withRulerDesign(pref: RulerAppearance, patch: Partial<RulerDesign>): RulerAppearance {
  const design = { ...rulerDesign(pref), ...patch };
  const matching = matchingRulerPreset(design);
  if (matching) return withRulerPreset(pref, matching);
  const trackWidth = pref.style === 'dual-track' && design.width <= RULER_TRACK_WIDTH.max
    ? design.width : RULER_TRACK_WIDTH.initial;
  return { ...pref, savedName: undefined, trackWidth, design };
}

export function rulerLane(design: RulerDesign, kind: 'chapter' | 'section' | 'highlight') {
  return design.lanes === 'separate' && kind === 'highlight' ? 1 : 0;
}

// The canvas and SVG samples use the 12 px meta role as their reference.
// Changing the default size must not rescale existing saved combinations.
export const rulerNumberScale = (design: RulerDesign) => design.numberSize / 12;

export function rulerNumberWidth(design: RulerDesign, digits = 2) {
  return (17 + Math.max(0, digits - 2) * 7) * rulerNumberScale(design);
}

export function rulerNodeGap(d: RulerDesign) {
  return d.nodeGap ?? rulerSizeDefaults.nodeGap;
}

export function rulerColumns(design: RulerDesign, digits = 2) {
  const { width, mark, align } = design;
  const number = rulerNumberWidth(design, digits);
  const firstWidth = mark === 'ticks' ? width : mark === 'dash'
    ? number + 1 + 12 * design.chapterLength / 100
    : Math.max(number, rulerPlan(design).layout.width ?? 0);
  // Reserve the gap at the closest painted edge, including the chapter span.
  const start = rulerNodeGap(design) + (design.spans ? 2 : mark === 'ticks' && align === 'center' ? 1 : 0);
  return Array.from({ length: 1 + rulerLane(design, 'highlight') }, (_, lane) => {
    const left = lane ? start + firstWidth + 4 : start;
    const size = lane ? width : firstWidth;
    return { left, width: size, right: left + size };
  });
}
