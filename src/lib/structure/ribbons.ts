import type { Box, Ribbon } from './tree-layout';
import { clamp } from './surface';

interface Point { x: number; y: number }
interface Profile { exponent: number; offset: number }
const smooth = (v: number) => v * v * v * (10 + v * (6 * v - 15));
const round = (n: number) => Math.round(n * 100) / 100;

function passage(s: Ribbon, boxes: Box[], height: number, origin: number) {
  const x = s.x + s.width;
  const walls = boxes.filter(b => b.x > x + .5 && b.x < s.target - 2);
  if (!walls.length || (!s.group && walls.every(b => b.y + b.height / 2 + 5 < Math.min(origin, s.lo)
    || b.y - b.height / 2 - 5 > Math.max(origin, s.hi)))) return;
  const first = Math.min(...walls.map(b => b.x)), last = Math.max(...walls.map(b => b.x + b.width));
  if (last >= s.target - 6) return;
  const gaps = [];
  let end = 1;
  const clearance = s.height < 64 ? 3.5 : 5.5;
  for (const b of walls.sort((a, b) => a.y - b.y)) {
    const stop = b.y - b.height / 2 - clearance;
    if (stop > end + 2) gaps.push({ top: end, bottom: stop });
    end = Math.max(end, b.y + b.height / 2 + clearance);
  }
  if (end < height - 3) gaps.push({ top: end, bottom: height - 1 });
  return gaps.map(gap => ({ ...gap, first, last, y: clamp(origin, gap.top + .15, gap.bottom - .15) }))
    .sort((a, b) => Math.abs(a.y - origin) - Math.abs(b.y - origin))[0];
}

function inverse(limit: number) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (smooth(mid) < limit) lo = mid;
    else hi = mid;
  }
  return lo;
}

// Sample the derivative as well as the position. This keeps the contour smooth
// even where a large chapter has to pass through a narrow gap between cards.
function curve(a: Point, b: Point, shape: Profile, steps: number) {
  const { exponent, offset } = shape;
  const dx = (b.x - a.x) / steps, dy = b.y - a.y;
  const points = [], values = [0], slopes = [0];
  for (let i = 1; i < steps; i++) {
    const t = Math.max(0, (i / steps - offset) / (1 - offset)), v = t ** exponent;
    values.push(smooth(v));
    slopes.push(t > 0 ? 10 * exponent * v ** 3 * (1 - v) ** 2 / (t * steps * (1 - offset)) : 0);
  }
  values.push(1); slopes.push(0);
  let prev = a, v0 = 0;
  for (let i = 1; i <= steps; i++) {
    const to = i === steps ? b : { x: a.x + dx * i, y: a.y + dy * values[i] };
    const v1 = i === steps ? 0 : dy * Math.min(slopes[i], (values[i] - values[i - 1]) * .66, (values[i + 1] - values[i]) * .66);
    points.push([prev, { x: prev.x + dx / 3, y: prev.y + v0 }, { x: to.x - dx / 3, y: to.y - v1 }, to]);
    prev = to;
    v0 = v1;
  }
  return points;
}

function contourPath(arcs: Point[][], reverse: boolean) {
  if (reverse) arcs = arcs.slice().reverse().map(arc => arc.slice().reverse());
  return arcs.map(arc => 'C' + arc.slice(1).map(p => round(p.x) + ' ' + round(p.y)).join(' ')).join('');
}

function ribbonPath(s: Ribbon, boxes: Box[], height: number, layers: number) {
  const pitch = Math.min(s.height * .54 / s.count, 20);
  const y = s.y + (s.group ? Math.min(s.height * .15, 10) : 0) + (s.order - (s.count - 1) / 2) * pitch;
  const slot = passage(s, boxes, height, y);
  if (slot && layers > 1 && slot.y !== y) {
    // Separate nested contours that would otherwise hug the same card edge.
    const step = Math.min(2.25, (slot.bottom - slot.top) * .32);
    slot.y += Math.sign(slot.y - y) * step;
  }
  const from = [-.135, .135].map(dy => ({ x: s.x + s.width - .72, y: y + dy }));
  const start = slot && Math.abs(slot.y - y) > .01
    ? [-.135, .135].map(dy => ({ x: slot.first - .5, y: slot.y + dy })) : from;
  const at = slot ? clamp((slot.last - start[0].x + 2) / (s.target - start[0].x), .001, .994) : 0;
  const limits = [s.lo, s.hi].map((dest, i) => {
    const delta = dest - start[i].y;
    if (!slot || !delta) return 1;
    const room = delta < 0 ? start[i].y - slot.top : slot.bottom - start[i].y;
    return room >= Math.abs(delta) ? 1 : clamp(.8 * room / Math.abs(delta), 0, 1);
  });
  const common = (s.lo - start[0].y) * (s.hi - start[1].y) > 0;
  const exponent = layers > 1 ? .9 : layers ? 1.37 : s.group ? 1.82 : slot ? 2.05 : 2.39;
  const edges = [s.lo, s.hi].map((end, i) => {
    const limit = common ? Math.min(...limits) : limits[i];
    const safe = limit < 1 ? inverse(limit) ** (1 / exponent) : 1;
    const lead = (layers > 1 ? .13 : .055) * (1 - at);
    const offset = Math.max(0, layers ? at - lead : 0, safe < at ? (at - safe) / (1 - safe) : 0);
    const steps = clamp(Math.ceil(12 / (1 - offset)), 14, 48);
    const arcs = curve(start[i], { x: s.target, y: end }, { exponent, offset }, steps);
    if (start !== from) arcs.unshift(...curve(from[i], start[i], { exponent: 1, offset: 0 }, 6));
    return arcs;
  });
  return 'M' + round(from[0].x) + ' ' + round(from[0].y) + contourPath(edges[0], false)
    + 'L' + round(s.target) + ' ' + round(s.hi) + contourPath(edges[1], true) + 'Z';
}

export function ribbons(items: Ribbon[], boxes: Box[], height: number) {
  return items.map(item => {
    let layers = 0;
    for (const other of items) {
      if (item.start <= other.start && other.end <= item.end) layers = Math.max(layers, other.rank - item.rank);
    }
    return { ...item, d: ribbonPath(item, boxes, height, layers) };
  });
}
