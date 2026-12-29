import type { RulerDesign } from './ruler-design';

type Stop = [offset: number, strength: number];
type RGB = [number, number, number];
export const bandTones: RGB[] = [[0,77,131], [19,84,78], [75,59,148]];
const darkHues: RGB[] = [[38,95,133], [24,91,84], [76,62,141]];
const cool: RGB[] = [[52,61,185], [0,89,149], [21,74,194]];
const warm: RGB[] = [[175,76,36], [176,78,142], [167,126,21]];
const clamp = (n: number) => Math.max(0, Math.min(1, n));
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

function luminance(background: RGB, tone: RGB, opacity: number) {
  return background.reduce((sum, v, i) => {
    const s = (v + (tone[i] - v) * opacity) / 255;
    return sum + [.2126, .7152, .0722][i] * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
  }, 0);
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
  const gain = 1 - (1 - design.power / 100) ** 1.5;
  const css = (dark: boolean) => {
    const rgb = (dark ? darkHues : bandTones)[design.tone].join(' ');
    const stops = ramp.map(([x, d]) => 'rgb(' + rgb + ' / ' + (gain * d).toFixed(4) + ') ' + (x * 100).toFixed(4) + '%');
    return 'linear-gradient(' + (slant ? '159deg' : '180deg') + ', ' + stops.join(',') + ')';
  };
  // The outer rail clips the paint, including the tails beyond the first or last mark.
  const pivot = readingProgress(extent, pageCount, visibleFraction);
  const at = (fraction: number) => pivot(fraction) - length / 2;
  const baseColor: RGB = design.solid ? [226,232,239] : [244,245,247];
  const tone = bandTones[design.tone];
  const maxWhite = clamp((.208 - luminance(baseColor, tone, gain)) / .075);
  let crossing = .62;
  if (slant) {
    let low = 0, high = 1;
    for (let i = 0; i < 14; i++) {
      crossing = (low + high) / 2;
      if (luminance(baseColor, tone, crossing) > .1807) low = crossing;
      else high = crossing;
    }
  }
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
  return { at, pivot, depth, length, gain, maxWhite, crossing, light: css(false), dark: css(true) };
}

// A reference rail leaves enough room for the full configured core.
// The live canvas measures each node and its actual mark density.
export function referenceReadingBand(design: RulerDesign) {
  return readingBand(design, 800, { from: 0, to: 800, active: true }, 48);
}

export function readingLightness(design: RulerDesign, depth: number, maxWhite: number, dark: boolean) {
  const progress = clamp((depth * 100 - design.inkStart) / (design.inkEnd - design.inkStart));
  return progress * (dark ? 1 : maxWhite);
}

// Preserve the adaptive diagonal split. At the initial limits this is the
// original 50% cut with a slope of 2.2 about the contrast crossing.
export function cutDepth(depth: number, gain: number, crossing: number, dark: boolean) {
  const center = dark ? .2 : crossing;
  return .30 + .45 * (.5 + (depth * gain - center) * 2.2);
}

export function readingCut(design: RulerDesign, depth: number, gain: number, crossing: number, dark: boolean) {
  return readingLightness(design, cutDepth(depth, gain, crossing, dark), 1, dark);
}

export function readingInk(design: RulerDesign, depth: number, maxWhite: number, highlight: boolean, dark: boolean, active = false) {
  const alt = design.method === 'complement';
  const f = readingLightness(design, depth, maxWhite, dark);
  const mid: RGB = dark ? [216,234,252] : active ? [133,84,220] : highlight ? [185,103,26] : (alt ? warm : cool)[design.tone];
  const to: RGB = active ? [241,236,255] : highlight ? [255,238,172] : [255,255,255];
  if (!f) return '';
  const rgb = mid.map((v,i) => Math.round(v + (to[i] - v) * Math.max(0, 2*f - 1)));
  return f >= .5 ? 'rgb(' + rgb + ')' :
    'color-mix(in srgb, var(--ruler-base-ink), rgb(' + mid + ') ' + (200*f).toFixed(2) + '%)';
}
