import type { RulerDesign } from './ruler-design';

type Stop = [offset: number, strength: number];
type RGB = [number, number, number];
// Both palettes share the persisted tone indices. Only the translucent wash
// sits behind the marks, with the solid edge in the gutter.
const lightTones: { edge: RGB; ink: RGB }[] = [
  { edge: [50,120,201], ink: [18,62,118] },
  { edge: [20,127,118], ink: [16,78,72] },
  { edge: [92,113,137], ink: [35,57,79] },
];
const darkTones: { edge: RGB; near: RGB; far: RGB }[] = [
  { edge: [126,197,255], near: [97,159,234], far: [64,123,208] },
  { edge: [194,178,255], near: [157,139,227], far: [119,96,198] },
  { edge: [193,196,199], near: [151,157,164], far: [117,128,140] },
];
const clamp = (n: number) => Math.max(0, Math.min(1, n));

function color(rgb: RGB, opacity?: number) {
  return 'rgb(' + rgb.join(' ') + (opacity === undefined ? '' : ' / ' + opacity.toFixed(4)) + ')';
}

export function bandColor(tone: number, dark: boolean) {
  return color((dark ? darkTones : lightTones)[tone].edge);
}

export function coveredInk(design: RulerDesign, dark: boolean) {
  return dark ? 'rgb(236 237 255)' : color(lightTones[design.tone].ink);
}

export function readingEdge(gap: number) {
  // Leave one unit of tinted space before the first digit. Never paint on
  // the card when the user closes the gap.
  const inset = Math.min(3, gap);
  return { inset, width: Math.min(2, inset) };
}

function bandColors({ tone, power }: RulerDesign, dark: boolean) {
  const edge = (dark ? darkTones : lightTones)[tone].edge;
  // At 80% power the fill alphas are 56/23 in light mode and 102/54 in dark.
  const strength = dark ? .16 + .30 * power / 100 : 56 / 255 * power / 80;
  return {
    strength, edge: color(edge, clamp(power / 80)),
    near: color(dark ? darkTones[tone].near : edge, strength),
    far: color(dark ? darkTones[tone].far : edge, strength * (dark ? 54 / 102 : 23 / 56)),
  };
}

export function bandPaint(colors: ReturnType<typeof bandColors>, width = 0, horizontal = false) {
  const edge = width + 'px';
  return 'linear-gradient(' + (horizontal ? 'to bottom' : 'to right') + ', ' +
    (width ? colors.edge + ' 0 ' + edge + ', ' : '') + colors.near + ' ' + edge + ', ' + colors.far + ' 100%)';
}

const rounded: Stop[] = [[0,0],[.08,.055],[.17,.205],[.26,.475],[.34,.742],[.35,.742 + .168 / 6.5],[.405,.91],[.455,.977],
  [.5,1],[.545,.977],[.595,.91],[.66,.742],[.70,.6085],[.74,.475],[.83,.205],[.92,.055],[1,0]];

function coreProfile(d: RulerDesign): Stop[] {
  const left = d.bandTop / 100, right = d.bandBottom / 100;
  if (d.method !== 'slant') return [[0,0], [left,1], [right,1], [1,0]];
  // Keep the rounded peak fixed and stretch the two flanks independently.
  return rounded.map(([x, level]) => {
    const z = x <= .35 ? x * left / .35
      : x <= .5 ? .5 - (.5 - x) * (.5 - left) / .15
      : x <= .70 ? .5 + (x - .5) * (right - .5) / .20
      : 1 - (1 - x) * (1 - right) / .30;
    return [z, level];
  });
}

/** Extend only the shoulders. Dense rulers keep the stronger part of the ramp narrow. */
function feather(stops: Stop[], distance: number, threshold: number): Stop[] {
  if (!distance) return stops;
  const result: Stop[] = [];
  const push = (x: number, d: number) => {
    const q = clamp(1 - d / threshold);
    const delta = distance * (1 - Math.sqrt(1 - q * q));
    result.push([clamp((distance + x + (x < .5 ? -delta : delta)) / (1 + 2 * distance)), d]);
  };
  push(...stops[0]);
  for (let i = 1; i < stops.length; i++) {
    const [x, a] = stops[i - 1], [y, b] = stops[i];
    if (a !== b) {
      for (let j = 1; j <= 24; j++) {
        const t = (b > a ? j : 25 - j) / 24;
        const d = threshold * (1 - Math.cos(Math.PI * t / 2));
        if (d > Math.min(a, b) && d < Math.max(a, b)) push(x + (y - x) * (d - a) / (b - a), d);
      }
    }
    push(y, b);
  }
  return result;
}

export interface RulerExtent {
  from: number; to: number; active: boolean;
  start?: number; end?: number;
  ticks?: readonly { top: number; mark: { fraction: number } }[];
}

// Densely packed chapter groups can shift relative to the physical page. Map
// the middle of the viewport through those same coordinates in long books.
function bookProgress(extent: RulerExtent, visible: number, first: number, last: number) {
  const edge = Math.min(.5, .8 * visible / (1 - visible));
  const points = [[0, first]];
  for (const { top, mark } of extent.ticks ?? []) {
    const p = (mark.fraction - visible / 2) / (1 - visible);
    const [prev, y] = points.at(-1)!;
    if (p > Math.max(prev, edge) && p < 1 - edge && top >= y && top <= last) points.push([p, top]);
  }
  points.push([1, last]);
  return (fraction: number) => {
    const p = clamp(fraction);
    let i = 0, j = points.length - 1;
    while (j - i > 1) {
      const k = (i + j) >> 1;
      if (p < points[k][0]) j = k; else i = k;
    }
    const [a, x] = points[i], [b, y] = points[j];
    return x + (y - x) * (p - a) / (b - a);
  };
}

/** A cue reports scroll progress independently of its footprint or opacity. */
function readingProgress(extent: RulerExtent, pageCount: number, visible: number) {
  const { start = extent.from, end = extent.to } = extent;
  if (pageCount >= 20 && visible < 1 / 3) return bookProgress(extent, visible, start, end);
  return (fraction: number) => start + clamp(fraction) * (end - start);
}

export function readingBand(design: RulerDesign, height: number, extent: RulerExtent, count: number,
  pageCount = 0, visibleFraction = 1) {
  const span = Math.max(0, extent.to - extent.from);
  const bookLimit = pageCount >= 20
    ? Math.min(pageCount > 120 ? 36 : 78, Math.max(34, 30 + 3.37 * Math.sqrt(height * visibleFraction)))
    : Infinity;
  const base = Math.min(design.maxLength, height * .15, span * .45, bookLimit);
  const extra = Math.min(height * design.tail / 1000, 220);
  const length = base + 2 * extra;
  const threshold = pageCount > 120 ? .3 : .3 + .7 * clamp((span / Math.max(1, count) - 16) / 26);
  const slant = design.method === 'slant';
  const ramp = feather(coreProfile(design), base ? extra / base : 0, threshold);
  const stops = ramp.map(([x, d]) => color([0,0,0], d) + ' ' + (x * 100).toFixed(4) + '%');
  const mask = 'linear-gradient(' + (slant ? '159deg' : '180deg') + ', ' + stops.join(',') + ')';
  // The outer rail clips the paint, including the tails beyond the first or last mark.
  const pivot = readingProgress(extent, pageCount, visibleFraction);
  const at = (fraction: number) => pivot(fraction) - length / 2;
  function depth(z: number) {
    if (z <= 0 || z >= 1) return 0;
    let i = 0, j = ramp.length - 1;
    while (j - i > 1) {
      const mid = (i + j) >> 1;
      if (ramp[mid][0] < z) i = mid; else j = mid;
    }
    const [x,a] = ramp[i], [y,b] = ramp[j];
    return a + (b-a) * (z-x) / (y-x);
  }
  return { at, pivot, depth, length, mask, light: bandColors(design, false), dark: bandColors(design, true) };
}

// A reference rail leaves enough room for the full configured core.
// The live canvas measures each node and its actual mark density.
export function referenceReadingBand(design: RulerDesign) {
  return readingBand(design, 800, { from: 0, to: 800, active: true }, 48);
}

export function inkProgress(design: RulerDesign, depth: number) {
  return clamp((depth * 100 - design.inkStart) / (design.inkEnd - design.inkStart));
}

export function readingInk(design: RulerDesign, depth: number, dark: boolean) {
  const f = inkProgress(design, depth);
  if (!f) return '';
  const ink = coveredInk(design, dark);
  return f === 1 ? ink : 'color-mix(in srgb, var(--ruler-base-ink), ' + ink + ' ' + (100 * f).toFixed(2) + '%)';
}
