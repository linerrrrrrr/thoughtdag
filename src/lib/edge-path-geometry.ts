import { getBezierPath, type Position } from '@xyflow/system';
import { sideAnchorOffset } from './canvas-dimensions';

export interface Pt { x: number; y: number }
interface Box { x1: number; y1: number; x2: number; y2: number }
export interface Card extends Box { id: string; centered?: boolean }
type Cubic = [Pt, Pt, Pt, Pt];

const CLEARANCE = 20;
// Corridor search and native Bézier handles are independent of viewing preferences.
const CORRIDOR_LEAD = 28;
export const NATIVE_CURVATURE = 0.25;
const LEAD_ROOM_FRACTION = 0.45;
const MIN_CURVE_SPAN = 0.45;
const CORNER_RADIUS = 12;
const TURN_COST = 24;
const EPSILON = 0.001;
export type EdgeRouteMode = 'auto' | 'curve' | 'orthogonal';

export interface EdgeRoutingSettings {
  defaultRoute: Exclude<EdgeRouteMode, 'auto'>;
  avoidObstacles: boolean;
  obstacleClearance: number;
  curvature: number;
  /** How long the curve follows the port normals before turning. */
  endpointPerpendicularity: number;
  /** Straight distance along each port normal, in canvas units. */
  leadLength: number;
  /** Preferred radius of orthogonal bends; limited by the available safe corridor. */
  cornerRadius: number;
}

export const DEFAULT_EDGE_ROUTING_SETTINGS: Readonly<EdgeRoutingSettings> = {
  defaultRoute: 'curve',
  avoidObstacles: true,
  obstacleClearance: CLEARANCE,
  curvature: 0.5,
  endpointPerpendicularity: 1,
  leadLength: 2,
  cornerRadius: CORNER_RADIUS,
};

/** Stored units. The settings panel presents the two ratios as percentages. */
export const EDGE_ROUTING_LIMITS = {
  obstacleClearance: [8, 64],
  curvature: [0, 1],
  endpointPerpendicularity: [0, 1],
  leadLength: [0, 120],
  cornerRadius: [0, 64],
} as const;

/** Keep restored preferences and one-off route calls finite and bounded. */
export function normalizeEdgeRoutingSettings(settings: Partial<EdgeRoutingSettings> = {}): EdgeRoutingSettings {
  const bounded = (field: keyof typeof EDGE_ROUTING_LIMITS) => {
    const value = settings[field], [min, max] = EDGE_ROUTING_LIMITS[field];
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(min, Math.min(max, value)) : DEFAULT_EDGE_ROUTING_SETTINGS[field];
  };
  return {
    defaultRoute: settings.defaultRoute === 'orthogonal' ? 'orthogonal' : 'curve',
    avoidObstacles: settings.avoidObstacles !== false,
    obstacleClearance: bounded('obstacleClearance'),
    curvature: bounded('curvature'),
    endpointPerpendicularity: bounded('endpointPerpendicularity'),
    leadLength: bounded('leadLength'),
    cornerRadius: bounded('cornerRadius'),
  };
}

/** Saved edge and layout choices take precedence over the local default.
 * Legacy "auto" values inherit in the same order as missing choices. */
export function resolveEdgeRoute(edgeRoute: EdgeRouteMode | undefined, sourceRoute: EdgeRouteMode | undefined,
  defaultRoute: EdgeRoutingSettings['defaultRoute']): EdgeRoutingSettings['defaultRoute'] {
  if (edgeRoute === 'curve' || edgeRoute === 'orthogonal') return edgeRoute;
  if (sourceRoute === 'curve' || sourceRoute === 'orthogonal') return sourceRoute;
  return defaultRoute;
}

export interface RoutedPath {
  path: string;
  labelX: number;
  labelY: number;
}

export interface EdgeLane { sourceOffset: number; targetOffset: number; sourceStep: number; targetStep: number; obstacleOffset: number; rulerSource?: boolean }
const midpoint = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const inflate = (b: Box, amount: number): Box => ({ x1: b.x1 - amount, y1: b.y1 - amount, x2: b.x2 + amount, y2: b.y2 + amount });
const overlaps = (a: Box, b: Box) => a.x1 < b.x2 - EPSILON && a.x2 > b.x1 + EPSILON && a.y1 < b.y2 - EPSILON && a.y2 > b.y1 + EPSILON;
function bounds(points: Pt[]): Box {
  let x1 = points[0].x, x2 = x1, y1 = points[0].y, y2 = y1;
  for (let i = 1; i < points.length; i++) {
    x1 = Math.min(x1, points[i].x); x2 = Math.max(x2, points[i].x);
    y1 = Math.min(y1, points[i].y); y2 = Math.max(y2, points[i].y);
  }
  return { x1, x2, y1, y2 };
}
const inside = (p: Pt, b: Box) => p.x > b.x1 + EPSILON && p.x < b.x2 - EPSILON && p.y > b.y1 + EPSILON && p.y < b.y2 - EPSILON;

function extend(p: Pt, direction: Position | undefined, amount: number): Pt {
  switch (direction) {
    case 'left': return { x: p.x - amount, y: p.y };
    case 'right': return { x: p.x + amount, y: p.y };
    case 'top': return { x: p.x, y: p.y - amount };
    default: return { x: p.x, y: p.y + amount };
  }
}

function splitCubic([a, b, c, d]: Cubic): [Cubic, Cubic] {
  const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
  const left = midpoint(ab, bc), right = midpoint(bc, cd), center = midpoint(left, right);
  return [[a, ab, left, center], [center, right, cd, d]];
}

// Subdivision tests the whole curve, including thin cards between sample
// points. A control polygon outside a box proves that part of the arc clear.
function curveHits(points: [Pt, Pt, Pt, Pt], box: Box, depth = 0): boolean {
  if (!overlaps(bounds(points), box)) return false;
  if (inside(points[0], box) || inside(points[3], box) || depth === 10) return true;
  const [left, right] = splitCubic(points);
  return curveHits(left, box, depth + 1) || curveHits(right, box, depth + 1);
}

function segmentHits(a: Pt, b: Pt, box: Box): boolean {
  if (a.x === b.x) return a.x > box.x1 + EPSILON && a.x < box.x2 - EPSILON
    && Math.min(a.y, b.y) < box.y2 - EPSILON && Math.max(a.y, b.y) > box.y1 + EPSILON;
  return a.y > box.y1 + EPSILON && a.y < box.y2 - EPSILON
    && Math.min(a.x, b.x) < box.x2 - EPSILON && Math.max(a.x, b.x) > box.x1 + EPSILON;
}

function orthogonalPoints(start: Pt, end: Pt, sourcePosition: Position, targetPosition: Position, lead: number): Pt[] {
  const exit = extend(start, sourcePosition, lead), entry = extend(end, targetPosition, lead);
  const sourceHorizontal = sourcePosition === 'left' || sourcePosition === 'right';
  const targetHorizontal = targetPosition === 'left' || targetPosition === 'right';
  if (sourceHorizontal && targetHorizontal) {
    const x = (exit.x + entry.x) / 2;
    return [start, exit, { x, y: exit.y }, { x, y: entry.y }, entry, end];
  }
  if (!sourceHorizontal && !targetHorizontal) {
    const y = (exit.y + entry.y) / 2;
    return [start, exit, { x: exit.x, y }, { x: entry.x, y }, entry, end];
  }
  const corner = sourceHorizontal ? { x: entry.x, y: exit.y } : { x: exit.x, y: entry.y };
  return [start, exit, corner, entry, end];
}

// A small binary heap keeps obstructed long-distance links responsive.
class Queue {
  items: { state: number; cost: number; priority: number }[] = [];
  push(item: (typeof this.items)[number]) {
    let i = this.items.length;
    this.items.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent].priority <= item.priority) break;
      this.items[i] = this.items[parent];
      i = parent;
    }
    this.items[i] = item;
  }
  pop() {
    const first = this.items[0], last = this.items.pop()!;
    if (this.items.length) {
      let i = 0;
      while (i * 2 + 1 < this.items.length) {
        let child = i * 2 + 1;
        if (child + 1 < this.items.length && this.items[child + 1].priority < this.items[child].priority) child++;
        if (this.items[child].priority >= last.priority) break;
        this.items[i] = this.items[child];
        i = child;
      }
      this.items[i] = last;
    }
    return first;
  }
}

// Rectilinear visibility grid, only built when the natural curve is blocked.
// Direction is part of the search state: penalize bends and prohibit a
// reversal at either port so the arrow always enters along its handle.
function findDetour(start: Pt, end: Pt, source: Pt, target: Pt, boxes: Box[]): Pt[] | null {
  const xs = [...new Set([start.x, end.x, ...boxes.flatMap((b) => [b.x1, b.x2])])].sort((a, b) => a - b);
  const ys = [...new Set([start.y, end.y, ...boxes.flatMap((b) => [b.y1, b.y2])])].sort((a, b) => a - b);
  const width = xs.length;
  const indexOf = (p: Pt) => ys.indexOf(p.y) * width + xs.indexOf(p.x);
  const pointAt = (index: number): Pt => ({ x: xs[index % width], y: ys[Math.floor(index / width)] });
  const direction = (a: Pt, b: Pt) => a.x !== b.x ? (b.x > a.x ? 0 : 1) : (b.y > a.y ? 2 : 3);
  const firstDirection = direction(source, start), lastDirection = direction(end, target);
  const first = indexOf(start) * 4 + firstDirection, goal = indexOf(end);
  const costs = new Map<number, number>([[first, 0]]), previous = new Map<number, number>();
  const queue = new Queue();
  const heuristic = (p: Pt) => Math.abs(end.x - p.x) + Math.abs(end.y - p.y);
  queue.push({ state: first, cost: 0, priority: heuristic(start) });
  while (queue.items.length) {
    const { state, cost } = queue.pop();
    if (cost !== costs.get(state)) continue;
    const index = Math.floor(state / 4), incoming = state % 4;
    if (index === goal) {
      const points: Pt[] = [];
      for (let s: number | undefined = state; s !== undefined; s = previous.get(s)) points.push(pointAt(Math.floor(s / 4)));
      return points.reverse();
    }
    const x = index % width, y = Math.floor(index / width), a = pointAt(index);
    const neighbors = [x + 1 < width ? index + 1 : -1, x > 0 ? index - 1 : -1,
      y + 1 < ys.length ? index + width : -1, y > 0 ? index - width : -1];
    for (let outgoing = 0; outgoing < 4; outgoing++) {
      const next = neighbors[outgoing];
      if (next < 0 || outgoing === (incoming ^ 1) || (next === goal && outgoing === (lastDirection ^ 1))) continue;
      const b = pointAt(next);
      if (boxes.some((box) => segmentHits(a, b, box))) continue;
      const nextCost = cost + distance(a, b) + (outgoing === incoming ? 0 : TURN_COST)
        + (next === goal && outgoing !== lastDirection ? TURN_COST : 0);
      const nextState = next * 4 + outgoing;
      if (nextCost >= (costs.get(nextState) ?? Infinity)) continue;
      costs.set(nextState, nextCost);
      previous.set(nextState, state);
      queue.push({ state: nextState, cost: nextCost, priority: nextCost + heuristic(b) });
    }
  }
  return null;
}

function simplify(points: Pt[]): Pt[] {
  const simple: Pt[] = [];
  for (const p of points) {
    if (simple.length && distance(simple[simple.length - 1], p) < EPSILON) continue;
    while (simple.length > 1) {
      const a = simple[simple.length - 2], b = simple[simple.length - 1];
      if (((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))
        && (b.x - a.x) * (p.x - b.x) + (b.y - a.y) * (p.y - b.y) >= 0) simple.pop();
      else break;
    }
    simple.push(p);
  }
  return simple;
}

export function cubicPoint([a, b, c, d]: Cubic, t: number): Pt {
  return lerp(lerp(lerp(a, b, t), lerp(b, c, t), t), lerp(lerp(b, c, t), lerp(c, d, t), t), t);
}

function cubicPath(curves: Cubic[], center?: Pt): RoutedPath {
  const first = curves[0][0];
  const path = `M ${first.x} ${first.y}` + curves.map(([, b, c, d]) => ` C ${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`).join('');
  if (center || curves.length === 1) {
    const point = center ?? cubicPoint(curves[0], 0.5);
    return { path, labelX: point.x, labelY: point.y };
  }
  const pieces = curves.map((curve) => {
    let length = 0;
    for (let i = 1; i <= 24; i++) length += distance(cubicPoint(curve, (i - 1) / 24), cubicPoint(curve, i / 24));
    return { curve, length };
  });
  let remaining = pieces.reduce((sum, piece) => sum + piece.length, 0) / 2;
  for (const { curve, length } of pieces) {
    if (remaining <= length) {
      const point = cubicPoint(curve, length ? remaining / length : 0);
      return { path, labelX: point.x, labelY: point.y };
    }
    remaining -= length;
  }
  return { path, labelX: first.x, labelY: first.y };
}

/** At the native bend xyflow uses half the forward span G. For a facing
 * pair with equal arms H the midpoint slope is offset / (G - H). Keep at
 * least a third of G available even at full bend, and more for shallow
 * offsets. The lower end must not collapse the turn onto the port either. */
function curvatureScale(curvature: number, transverseFraction = 1): number {
  const baseline = NATIVE_CURVATURE;
  const minimum = 0.5 + 0.15 * transverseFraction;
  const maximum = 1.14 + 0.18 * transverseFraction;
  return curvature <= baseline
    ? minimum + (1 - minimum) * curvature / baseline
    : 1 + (maximum - 1) * (curvature - baseline) / (1 - baseline);
}

/** Endpoint radius of a cubic is 3 * arm^2 / (2 * transverse distance
 * to the second control). Allocate enough arm for a gradual turn when
 * space permits. Keep the slider continuous even in a tight corridor. */
function shoulderReach(port: Pt, control: Pt, next: Pt, end: Pt, perpendicularity: number): number {
  const arm = distance(port, control);
  if (arm < EPSILON) return 1;
  const offset = Math.abs((control.x - port.x) * (next.y - port.y) - (control.y - port.y) * (next.x - port.x)) / arm;
  const radius = Math.min(32, distance(port, end) * 0.3);
  const minimum = Math.min(0.85, Math.max(0.25, Math.sqrt(2 * radius * offset / 3) / arm));
  return minimum + (1 - minimum) * perpendicularity;
}

/** Keep the endpoint tangents normal even at the earliest turn. On a single
 * span, split at t=1/2 before adjusting the outer handles so that the bend
 * still determines the midpoint and its tangent independently. Detours
 * already have interior joins whose tangents must stay intact. */
function shapeEndpoints(curves: Cubic[], perpendicularity: number, facingForward = false): Cubic[] {
  if (perpendicularity === 1) return curves;
  if (curves.length === 1) curves = splitCubic(curves[0]);
  const first = curves[0], last = curves[curves.length - 1];
  const from = shoulderReach(first[0], first[1], first[2], first[3], perpendicularity);
  const to = shoulderReach(last[3], last[2], last[1], last[0], perpendicularity);
  first[1] = lerp(first[0], first[1], from);
  last[2] = lerp(last[3], last[2], to);
  if (facingForward) {
    // Transfer the fractional shortening to the shared tangent. Both halves
    // gain room to turn without moving the midpoint or changing its slope.
    const scale = 2 - (from + to) / 2;
    first[2] = lerp(first[3], first[2], scale);
    last[1] = lerp(last[0], last[1], scale);
  }
  return curves;
}

export function nativeBezier(start: Pt, end: Pt, sourcePosition: Position, targetPosition: Position,
  { curvature, endpointPerpendicularity }: EdgeRoutingSettings): { route: RoutedPath; curves: Cubic[] } {
  // Use xyflow's MIT-licensed implementation, including its distance-scaled
  // controls and reverse-facing handles. No short port fans or artificial bow.
  // https://github.com/xyflow/xyflow/blob/main/packages/system/src/utils/edges/bezier-edge.ts
  const [path, labelX, labelY] = getBezierPath({ sourceX: start.x, sourceY: start.y, sourcePosition,
    targetX: end.x, targetY: end.y, targetPosition });
  const coordinates = path.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi)!.map(Number);
  const curve: Cubic = [start, { x: coordinates[2], y: coordinates[3] }, { x: coordinates[4], y: coordinates[5] }, end];
  const sourceLength = distance(start, curve[1]), targetLength = distance(end, curve[2]);
  if (curvature === NATIVE_CURVATURE && endpointPerpendicularity === 1 && sourceLength > 0 && targetLength > 0) {
    return { route: { path, labelX, labelY }, curves: [curve] };
  }
  // xyflow's curvature option only affects reverse-facing handles. Scale the
  // control arms as well so ordinary forward S curves respond continuously.
  const span = distance(start, end);
  const facing = dot(normal(sourcePosition), normal(targetPosition)) === -1;
  const offset = sourcePosition === 'left' || sourcePosition === 'right' ? end.y - start.y : end.x - start.x;
  const scale = curvatureScale(curvature, facing && span ? Math.abs(offset) / span : 1);
  const control = (port: Pt, side: Position, length: number): Pt => {
    // A fixed minimum can consume an entire subpixel forward gap.
    const arm = length > 0 ? length * scale : Math.min(1, span * 0.005);
    return extend(port, side, arm);
  };
  curve[1] = control(start, sourcePosition, sourceLength);
  curve[2] = control(end, targetPosition, targetLength);
  const forward = facing && dot(subtract(end, start), normal(sourcePosition)) > 0;
  const curves = shapeEndpoints([curve], endpointPerpendicularity, forward);
  // A subdivided direct connection already has an exact midpoint. Only
  // multi-waypoint detours need to be sampled for label placement.
  return { route: cubicPath(curves, curves[1]?.[0]), curves };
}

const subtract = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Pt, b: Pt): number => a.x * b.x + a.y * b.y;
const unit = (point: Pt): Pt => {
  const length = Math.hypot(point.x, point.y);
  return length ? { x: point.x / length, y: point.y / length } : { x: 0, y: 0 };
};
const normal = (side: Position): Pt => extend({ x: 0, y: 0 }, side, 1);
const turn = (a: Pt, b: Pt) => Math.atan2(Math.abs(a.x * b.y - a.y * b.x), dot(a, b));

/** Evaluate the finished spline, including join tangents and inflections.
 * A short, tight hook should cost more than a slightly longer open curve.
 * This is a soft preference, independent of the recursive collision check. */
function curveBends([a, b, c, d]: Cubic) {
  const first = subtract(b, a), middle = subtract(c, b), last = subtract(d, c);
  let previous = first, rotation = 0, minRadius = Infinity;
  // v and acceleration are each divided by 3. The curvature radius is
  // 3 |v|^3 / |v x acceleration|. Include both endpoints of every cubic.
  for (let i = 0; i <= 8; i++) {
    const t = i / 8, left = lerp(first, middle, t), right = lerp(middle, last, t);
    const v = lerp(left, right, t), accel = subtract(right, left);
    const speed2 = dot(v, v);
    const area = 2 * Math.abs(v.x * accel.y - v.y * accel.x);
    if (speed2 < 1e-12) minRadius = 0;
    else if (area > 0) minRadius = Math.min(minRadius, 3 * speed2 * Math.sqrt(speed2) / area);
    rotation += turn(previous, v);
    previous = v;
  }
  return { rotation, minRadius };
}

// A right-angle turn is worth six canvas units. A bend tighter than the
// nominal turn budget adds up to one more turn cost, regardless of subdivision.
const turnCost = (radians: number) => radians * TURN_COST / (2 * Math.PI);
const tightCost = (radius: number) => Math.max(0, 24 - radius);

/** Segment/rectangle clipping for the visibility graph and rendered paths. */
function lineHits(a: Pt, b: Pt, box: Box): boolean {
  if (Math.max(a.x, b.x) <= box.x1 || Math.min(a.x, b.x) >= box.x2
    || Math.max(a.y, b.y) <= box.y1 || Math.min(a.y, b.y) >= box.y2) return false;
  let lo = 0, hi = 1;
  for (const [start, delta, min, max] of [[a.x, b.x - a.x, box.x1 + EPSILON, box.x2 - EPSILON],
    [a.y, b.y - a.y, box.y1 + EPSILON, box.y2 - EPSILON]]) {
    if (Math.abs(delta) < EPSILON) { if (start <= min || start >= max) return false; }
    else {
      const enter = (min - start) / delta, leave = (max - start) / delta;
      lo = Math.max(lo, Math.min(enter, leave)); hi = Math.min(hi, Math.max(enter, leave));
      if (lo >= hi - 1e-10) return false;
    }
  }
  return lo < hi - 1e-10;
}

/** Inspect the actual connector, not the chord between its ports. The same
 * collision predicate is used by candidate selection and final smoothing. */
export function measureRoute(path: string, cards: readonly Card[]) {
  const tokens = path.match(/[MLQC]|[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi) ?? [];
  let index = 0, cursor: Pt = { x: 0, y: 0 }, length = 0, blocked = false;
  let previous: Pt | undefined, rotation = 0, minRadius = Infinity;
  const join = (direction: Pt, exit = direction) => {
    if (dot(direction, direction) < 1e-12) return;
    if (previous) rotation += turn(previous, direction);
    previous = exit;
  };
  const read = (): Pt => ({ x: Number(tokens[index++]), y: Number(tokens[index++]) });
  const curveLength = (curve: Cubic, depth = 0): number => {
    const [a, b, c, d] = curve;
    const chord = distance(a, d), polygon = distance(a, b) + distance(b, c) + distance(c, d);
    if (depth === 10 || polygon - chord < 0.05) return (chord + polygon) / 2;
    const [left, right] = splitCubic(curve);
    return curveLength(left, depth + 1) + curveLength(right, depth + 1);
  };
  while (index < tokens.length) {
    const command = tokens[index++];
    const a = cursor, b = read();
    if (command === 'M') { cursor = b; continue; }
    if (command === 'L') {
      join(subtract(b, a));
      length += distance(a, b);
      blocked ||= cards.some(card => lineHits(a, b, card));
      cursor = b;
    } else if (command === 'Q' || command === 'C') {
      const c = read();
      const curve: Cubic = command === 'Q'
        ? [a, lerp(a, b, 2 / 3), lerp(c, b, 2 / 3), c] : [a, b, c, read()];
      join(subtract(curve[1], a), subtract(curve[3], curve[2]));
      const bends = curveBends(curve);
      rotation += bends.rotation;
      minRadius = Math.min(minRadius, bends.minRadius);
      length += curveLength(curve);
      blocked ||= cards.some(card => curveHits(curve, card));
      cursor = curve[3];
    } else return { length: Infinity, bendCost: Infinity, blocked: true };
  }
  return { length: Number.isFinite(length) ? length : Infinity, blocked: blocked || !Number.isFinite(length),
    bendCost: turnCost(rotation) + tightCost(minRadius) };
}

/** Any-angle visibility routing, separate from the SVG connector. Corners are
 * clearance guides, not a Manhattan path to disguise with rounded elbows.
 * The router/connector split follows React Flow Smart Edge (MIT):
 * https://github.com/tisoap/react-flow-smart-edge/blob/main/src/getSmartEdge/index.ts
 */
function findFreeDetour(start: Pt, end: Pt, source: Pt, target: Pt, boxes: Box[]): Pt[] | null {
  const corners = boxes.flatMap((box) => [{ x: box.x1, y: box.y1 }, { x: box.x2, y: box.y1 },
    { x: box.x2, y: box.y2 }, { x: box.x1, y: box.y2 }]).sort((a, b) => a.x - b.x || a.y - b.y);
  const seen = new Set([`${start.x}:${start.y}`, `${end.x}:${end.y}`]);
  const points = [start, end];
  for (const point of corners) {
    const key = `${point.x}:${point.y}`;
    if (!seen.has(key) && !boxes.some((box) => inside(point, box))) { points.push(point); seen.add(key); }
  }
  const costs = new Map<number, number>([[0, 0]]), previous = new Map<number, number>();
  const queue = new Queue();
  queue.push({ state: 0, cost: 0, priority: distance(start, end) });
  while (queue.items.length) {
    const { state, cost } = queue.pop();
    if (cost !== costs.get(state)) continue;
    if (state === 1) {
      const result: Pt[] = [];
      for (let index: number | undefined = state; index !== undefined; index = previous.get(index)) result.push(points[index]);
      return result.reverse();
    }
    const from = points[state];
    for (let index = 1; index < points.length; index++) {
      if (index === state) continue;
      const to = points[index];
      if (state === 0 && dot(subtract(to, source), subtract(start, source)) < -EPSILON) continue;
      if (index === 1 && dot(subtract(target, from), subtract(target, end)) < -EPSILON) continue;
      if (boxes.some((box) => lineHits(from, to, box))) continue;
      const nextCost = cost + distance(from, to) + (index === 1 ? 0 : 8);
      if (nextCost >= (costs.get(index) ?? Infinity)) continue;
      costs.set(index, nextCost); previous.set(index, state);
      queue.push({ state: index, cost: nextCost, priority: nextCost + distance(to, end) });
    }
  }
  return null;
}

function normalRoom(port: Pt, side: Position, cards: readonly Card[], ownId: string): number {
  let room = Infinity;
  for (const card of cards) {
    if (card.id === ownId) continue;
    if (side === 'right' || side === 'left') {
      if (port.y <= card.y1 || port.y >= card.y2) continue;
      const gap = side === 'right' ? card.x1 - port.x : port.x - card.x2;
      if (gap >= 0) room = Math.min(room, gap);
    } else {
      if (port.x <= card.x1 || port.x >= card.x2) continue;
      const gap = side === 'bottom' ? card.y1 - port.y : port.y - card.y2;
      if (gap >= 0) room = Math.min(room, gap);
    }
  }
  return room;
}

function withLeads(start: Pt, end: Pt, exit: Pt, middle: RoutedPath): RoutedPath {
  return { ...middle, path: `M ${start.x} ${start.y} L ${exit.x} ${exit.y}` + continuation(middle.path) + ` L ${end.x} ${end.y}` };
}

/** Cubic Hermite interpolation with shared interior tangents and fixed
 * endpoint normals. This independently implemented connector follows the
 * tangent-constraint approach documented by JointJS curve, not its source:
 * https://docs.jointjs.com/api/connectors/#curve
 */
function connectFreeRoute(points: Pt[], sourceSide: Position, targetSide: Position,
  cards: readonly Card[], sourceId: string, targetId: string, settings: Readonly<EdgeRoutingSettings>): RoutedPath | null {
  const { curvature, endpointPerpendicularity } = settings;
  const simple = points.filter((point, index) => !index || distance(point, points[index - 1]) > EPSILON);
  if (simple.length < 2) return null;
  const directions = simple.map((point, index) => {
    if (!index) return normal(sourceSide);
    if (index === simple.length - 1) {
      const outward = normal(targetSide);
      return { x: -outward.x, y: -outward.y };
    }
    const before = unit(subtract(point, simple[index - 1])), after = unit(subtract(simple[index + 1], point));
    return unit({ x: before.x + after.x, y: before.y + after.y });
  });
  const sourceRoom = normalRoom(simple[0], sourceSide, cards, sourceId) * 0.45;
  const targetRoom = normalRoom(simple[simple.length - 1], targetSide, cards, targetId) * 0.45;
  let best: Cubic[] | null = null, bestCost = Infinity;
  for (const tension of [0.4, 0.3, 0.2, 0.1, 0.04, 0.01]) {
    const tangents = simple.map((point, index) => {
      const before = index ? distance(point, simple[index - 1]) : Infinity;
      const after = index + 1 < simple.length ? distance(point, simple[index + 1]) : Infinity;
      let amount = Math.min(Math.min(before, after) * tension * curvatureScale(curvature),
        !index ? sourceRoom : index === simple.length - 1 ? targetRoom : Infinity);
      // Keep an outward arm within the forward distance to its guide.
      // Reverse-facing exits still need space to turn around their card.
      if (!index || index === simple.length - 1) {
        const segment = index ? subtract(point, simple[index - 1]) : subtract(simple[1], point);
        const projection = dot(directions[index], segment);
        if (projection > 0) amount = Math.min(amount, projection * 0.66);
      }
      const tangent = { x: directions[index].x * amount, y: directions[index].y * amount };
      if (index > 0 && index + 1 < simple.length) {
        // A narrow final corridor must not overshoot its entry and curl back
        // before the straight lead. Limit shared tangents on monotone axes;
        // both adjacent cubics retain the same tangent at their join.
        for (const axis of ['x', 'y'] as const) {
          const before = point[axis] - simple[index - 1][axis];
          const after = simple[index + 1][axis] - point[axis];
          if (before * after > 0) tangent[axis] = Math.sign(tangent[axis])
            * Math.min(Math.abs(tangent[axis]), Math.abs(before) / 2, Math.abs(after) / 2);
        }
      }
      return tangent;
    });
    const curves = shapeEndpoints(simple.slice(1).map((point, index) => [simple[index],
      { x: simple[index].x + tangents[index].x, y: simple[index].y + tangents[index].y },
      { x: point.x - tangents[index + 1].x, y: point.y - tangents[index + 1].y }, point]), endpointPerpendicularity);
    // Smoothing is not a collision guarantee: check the finished curve, not
    // its endpoint chord or the route's waypoint polygon.
    if (curves.some((curve) => cards.some((card) => curveHits(curve, card)))) continue;
    // Keep the requested tension when it is already smooth. Otherwise try
    // the remaining safe fits and retain the least abrupt one, even when
    // the available gap is too narrow to achieve the preferred radius.
    let rotation = 0, radius = Infinity;
    for (const curve of curves) {
      const bends = curveBends(curve);
      rotation += bends.rotation;
      radius = Math.min(radius, bends.minRadius);
    }
    const cost = turnCost(rotation) + tightCost(radius);
    if (cost < bestCost) { best = curves; bestCost = cost; }
    if (!tightCost(radius)) break;
  }
  return best && cubicPath(best);
}

function roundedPath(points: Pt[], cornerRadius = CORNER_RADIUS, cards: readonly Box[] = []): RoutedPath {
  const simple = simplify(points);
  let path = `M ${simple[0].x} ${simple[0].y}`;
  // Keep edge actions on the path, near its length midpoint.
  const pieces: { length: number; at: (t: number) => Pt }[] = [];
  const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  let cursor = simple[0];
  const lineTo = (p: Pt) => {
    const a = cursor;
    pieces.push({ length: distance(a, p), at: (t) => lerp(a, p, t) });
    path += ` L ${p.x} ${p.y}`;
    cursor = p;
  };
  for (let i = 1; i < simple.length - 1; i++) {
    const a = simple[i - 1], b = simple[i], c = simple[i + 1];
    let radius = Math.min(cornerRadius, distance(a, b) / 2, distance(b, c) / 2);
    // A larger corner may cut into the inside of an obstacle. Restrict this
    // corner by its actual geometry, not by a global cap that makes the upper
    // half of the radius control ineffective even on an empty canvas.
    while (radius > EPSILON) {
      const entry = lerp(b, a, radius / distance(a, b)), exit = lerp(b, c, radius / distance(b, c));
      const curve: Cubic = [entry, lerp(entry, b, 2 / 3), lerp(exit, b, 2 / 3), exit];
      if (!cards.some(card => curveHits(curve, card))) break;
      radius /= 2;
    }
    if (radius <= EPSILON) { lineTo(b); continue; }
    const entry = lerp(b, a, radius / distance(a, b)), exit = lerp(b, c, radius / distance(b, c));
    lineTo(entry);
    path += ` Q ${b.x} ${b.y} ${exit.x} ${exit.y}`;
    const at = (t: number) => lerp(lerp(entry, b, t), lerp(b, exit, t), t);
    // Quadratic corners are short; this approximation is subpixel accurate.
    let length = 0;
    for (let j = 1; j <= 12; j++) length += distance(at((j - 1) / 12), at(j / 12));
    pieces.push({ length, at });
    cursor = exit;
  }
  lineTo(simple[simple.length - 1]);
  let remaining = pieces.reduce((sum, piece) => sum + piece.length, 0) / 2;
  for (const piece of pieces) {
    if (remaining <= piece.length) {
      const mid = piece.at(piece.length ? remaining / piece.length : 0);
      return { path, labelX: mid.x, labelY: mid.y };
    }
    remaining -= piece.length;
  }
  return { path, labelX: cursor.x, labelY: cursor.y };
}

function routeCorridor(
  sourceX: number, sourceY: number, sourcePosition: Position | undefined,
  targetX: number, targetY: number, targetPosition: Position | undefined,
  sourceId: string, targetId: string,
  routeMode: EdgeRouteMode,
  cards: readonly Card[],
  obstacleOffset = 0,
  preferredClearance = CLEARANCE,
  settings = DEFAULT_EDGE_ROUTING_SETTINGS,
): RoutedPath {
  sourcePosition ??= 'bottom' as Position;
  targetPosition ??= 'top' as Position;
  const start = { x: sourceX, y: sourceY }, end = { x: targetX, y: targetY };
  const native = nativeBezier(start, end, sourcePosition, targetPosition,
    routeMode === 'orthogonal' ? DEFAULT_EDGE_ROUTING_SETTINGS : settings);
  // Tight hand-placed gaps may need less breathing room, rather than a
  // fallback that cuts through the card because its padded box blocks a port.
  const tightClearance = Math.min(0.5, normalRoom(start, sourcePosition, cards, sourceId) * 0.2,
    normalRoom(end, targetPosition, cards, targetId) * 0.2);
  // Try the physical outlines before giving up on a subpixel corridor.
  for (const clearance of [...new Set([preferredClearance, 8, 2, 0.5, Math.max(EPSILON, tightClearance), EPSILON])]) {
    const siblingClearance = clearance + obstacleOffset * clearance / CLEARANCE;
    const obstacles = cards.map((card) => ({ ...inflate(card, card.id === sourceId || card.id === targetId ? 0 : siblingClearance), id: card.id }));
    const sourceGap = dot(subtract(end, start), normal(sourcePosition));
    const targetGap = dot(subtract(start, end), normal(targetPosition));
    const lead = Math.min(CORRIDOR_LEAD * clearance / CLEARANCE,
      sourceGap > 0 && targetGap > 0 ? Math.min(sourceGap, targetGap) / 3 : Infinity,
      normalRoom(start, sourcePosition, cards, sourceId) / 2,
      normalRoom(end, targetPosition, cards, targetId) / 2);
    const directPoints = routeMode === 'orthogonal' ? orthogonalPoints(start, end, sourcePosition, targetPosition, lead) : null;
    const blocked = obstacles.filter((box) => directPoints
      ? directPoints.some((p, i) => i > 0 && segmentHits(directPoints[i - 1], p, box))
      : native.curves.some(curve => curveHits(curve, box)));
    if (!blocked.length) return directPoints ? roundedPath(directPoints, settings.cornerRadius, cards) : native.route;
    const exit = extend(start, sourcePosition, lead), entry = extend(end, targetPosition, lead);
    if (obstacles.some((box) => (box.id !== sourceId && segmentHits(start, exit, box))
      || (box.id !== targetId && segmentHits(entry, end, box)))) continue;

    const relevant = new Set([...blocked.map((b) => b.id), sourceId, targetId]);
    // Grow the routing region only if a detour meets another card. Distant
    // canvas nodes do not multiply grid coordinates for a local connection.
    for (;;) {
      const boxes = cards.filter((b) => relevant.has(b.id)).map((b) => {
        // The routed middle starts at the end of a real lead. Include that
        // endpoint in its routing outline so reverse-facing visibility paths
        // have a forward corner to reach before turning around the card.
        const terminal = b.id === sourceId ? start : b.id === targetId ? end : undefined;
        const outline = terminal ? { x1: Math.min(b.x1, terminal.x), y1: Math.min(b.y1, terminal.y),
          x2: Math.max(b.x2, terminal.x), y2: Math.max(b.y2, terminal.y) } : b;
        return inflate(outline, terminal ? clearance : siblingClearance);
      });
      const detour = routeMode === 'orthogonal' ? findDetour(exit, entry, start, end, boxes) : findFreeDetour(exit, entry, start, end, boxes);
      if (!detour) break;
      const hits = obstacles.filter((box) => !relevant.has(box.id)
        && detour.some((p, i) => i > 0 && lineHits(detour[i - 1], p, box)));
      if (!hits.length) {
        if (routeMode === 'orthogonal') return roundedPath([start, ...detour, end], settings.cornerRadius, cards);
        // Endpoint guides constrain routing, but are not forced short SVG
        // segments: the connector can span the entire free corridor.
        const connected = connectFreeRoute([start, ...detour.slice(1, -1), end], sourcePosition, targetPosition, cards, sourceId, targetId, settings)
          ?? connectFreeRoute([start, ...detour, end], sourcePosition, targetPosition, cards, sourceId, targetId, settings);
        if (connected) return connected;
        break;
      }
      for (const hit of hits) relevant.add(hit.id);
    }
  }
  // Physically overlapping cards can cover a port completely; preserve the
  // connection until the user separates them instead of losing the edge.
  return routeMode === 'orthogonal' ? roundedPath(orthogonalPoints(start, end, sourcePosition, targetPosition, CORRIDOR_LEAD), settings.cornerRadius, cards) : native.route;
}

/** Reserve actual straight terminal segments before constructing the middle
 * connector. A Bézier tangent alone does not provide a visible straight lead.
 * Shorten a requested lead only when nearby geometry leaves insufficient room. */
function terminalPoints(start: Pt, end: Pt, sourcePosition: Position, targetPosition: Position,
  sourceId: string, targetId: string, cards: readonly Card[], requestedLead: number, curved: boolean): { exit: Pt; entry: Pt } {
  const sourceGap = dot(subtract(end, start), normal(sourcePosition));
  const targetGap = dot(subtract(start, end), normal(targetPosition));
  // Reserve a middle corridor on forward-facing pairs, including a narrow
  // axial gap with a large sideways offset. The two terminals never reverse.
  // Even a small offset can become a step if two long leads consume the
  // middle. Reserve the same fraction as the ports move through alignment.
  const facingCurve = curved && dot(normal(sourcePosition), normal(targetPosition)) === -1;
  const fraction = facingCurve ? (1 - MIN_CURVE_SPAN) / 2 : LEAD_ROOM_FRACTION;
  const forwardRoom = sourceGap > 0 && targetGap > 0 ? Math.min(sourceGap, targetGap) * fraction : Infinity;
  const sourceLead = Math.min(requestedLead, forwardRoom, normalRoom(start, sourcePosition, cards, sourceId) * LEAD_ROOM_FRACTION);
  const targetLead = Math.min(requestedLead, forwardRoom, normalRoom(end, targetPosition, cards, targetId) * LEAD_ROOM_FRACTION);
  return { exit: extend(start, sourcePosition, sourceLead), entry: extend(end, targetPosition, targetLead) };
}

const continuation = (path: string) => path.replace(/^M\s*[-+\d.e]+[\s,]+[-+\d.e]+/i, '');

interface PortFan { point: Pt; points: Pt[] }
function portFan(port: Pt, side: Position, offset: number, reach: number): PortFan {
  const horizontal = side === 'left' || side === 'right';
  const shift = (point: Pt) => horizontal ? { x: point.x, y: point.y + offset } : { x: point.x + offset, y: point.y };
  const point = shift(extend(port, side, reach));
  const lead = extend(port, side, Math.min(12, reach / 3));
  return { point, points: [port, lead, shift(lead), point] };
}

/** Route and separate the middle corridor after reserving normal leads. */
function routeMiddle(start: Pt, end: Pt, sourcePosition: Position, targetPosition: Position,
  sourceId: string, targetId: string, routeMode: EdgeRouteMode, cards: readonly Card[],
  clearance: number, settings: Readonly<EdgeRoutingSettings>, lane?: EdgeLane): RoutedPath {
  const single = (from: Pt, to: Pt, offset = lane?.obstacleOffset) => routeCorridor(from.x, from.y,
    sourcePosition, to.x, to.y, targetPosition, sourceId, targetId, routeMode, cards, offset, clearance, settings);
  if (routeMode !== 'orthogonal' || !lane || (!lane.sourceOffset && !lane.targetOffset)) {
    const route = single(start, end);
    // Separating siblings is optional; an obstacle contour must never make a
    // feasible tight corridor fail and fall back through a neighboring card.
    return lane?.obstacleOffset && measureRoute(route.path, cards).blocked ? single(start, end, 0) : route;
  }
  const sourceGap = dot(subtract(end, start), normal(sourcePosition));
  const targetGap = dot(subtract(start, end), normal(targetPosition));
  const gap = sourceGap > 0 && targetGap > 0 ? Math.min(sourceGap, targetGap) : distance(start, end);
  const reach = Math.min(52, gap / 4);
  const safe = (fan: PortFan, endpointId: string) => !cards.some((card) =>
    fan.points.some((point, index) => index > 0 && segmentHits(fan.points[index - 1], point, card.id === endpointId ? card : inflate(card, 6))));
  for (const scale of [1, 0.65, 0.35, 0.15]) {
    const from = portFan(start, sourcePosition, lane.sourceOffset * scale, Math.min(reach + lane.sourceStep, gap * 0.4) * scale);
    const to = portFan(end, targetPosition, lane.targetOffset * scale, Math.min(reach + lane.targetStep, gap * 0.4) * scale);
    if (!safe(from, sourceId) || !safe(to, targetId)) continue;
    const middle = single(from.point, to.point, lane.obstacleOffset * scale);
    const first = roundedPath(from.points, settings.cornerRadius, cards);
    const last = roundedPath([...to.points].reverse(), settings.cornerRadius, cards);
    const combined = { ...middle, path: first.path + continuation(middle.path) + continuation(last.path) };
    if (!measureRoute(combined.path, cards).blocked) return combined;
  }
  // A blocked port has no safe fan-out; keep the shortest valid route visible.
  return single(start, end, 0);
}

/** React Flow may retain an offscreen handle measurement after a card resize
 * or semantic-zoom transition. Keep normal handle protrusion, but project
 * clearly stale coordinates onto the newest side instead of routing from
 * inside the source card. This repairs geometry without changing its side.
 */
function coherentPort(point: Pt, side: Position, card: Card | undefined): Pt {
  if (!card) return point;
  const horizontal = side === 'left' || side === 'right';
  const boundary = side === 'left' ? card.x1 : side === 'right' ? card.x2 : side === 'top' ? card.y1 : card.y2;
  const outward = side === 'left' || side === 'top' ? -1 : 1;
  const coordinate = horizontal ? point.x : point.y;
  const offset = (coordinate - boundary) * outward;
  const corrected = offset >= -1 && offset <= 10 ? coordinate : boundary + outward * 7;
  const transverse = horizontal ? point.y : point.x;
  const min = horizontal ? card.y1 : card.x1, max = horizontal ? card.y2 : card.x2;
  const aligned = transverse >= min - 8 && transverse <= max + 8 ? transverse
    : horizontal ? card.y1 + sideAnchorOffset(card.y2 - card.y1, card.centered) : (card.x1 + card.x2) / 2;
  return horizontal ? { x: corrected, y: aligned } : { x: aligned, y: corrected };
}

/** The editor and offline reader route against the same measured card boundaries. */
export function routeMeasuredEdge(
  sourceX: number, sourceY: number, sourcePosition: Position | undefined,
  targetX: number, targetY: number, targetPosition: Position | undefined,
  sourceId: string, targetId: string, routeMode: EdgeRouteMode, visible: readonly Card[],
  settings: Readonly<EdgeRoutingSettings>, lane?: EdgeLane,
): RoutedPath {
  settings = normalizeEdgeRoutingSettings(settings);
  // Endpoint cards still constrain their own ports when other obstacles are
  // ignored. Keep the context's full card list for stable shared-port lanes.
  let cards = settings.avoidObstacles ? visible : visible.filter((card) => card.id === sourceId || card.id === targetId);
  const clearance = settings.avoidObstacles ? settings.obstacleClearance : CLEARANCE;
  sourcePosition ??= 'bottom' as Position;
  targetPosition ??= 'top' as Position;
  const sourceCard = cards.find((card) => card.id === sourceId), targetCard = cards.find((card) => card.id === targetId);
  // Ruler ticks deliberately extend beyond the ordinary card boundary and
  // can occupy several columns. React Flow measures their actual wire tips.
  const sourcePort = lane?.rulerSource ? { x: sourceX, y: sourceY } : coherentPort({ x: sourceX, y: sourceY }, sourcePosition, sourceCard);
  if (lane?.rulerSource && sourceCard && sourceX > sourceCard.x2) {
    // Include the ruler in this wire's source outline so a backward wire
    // has space to turn around the tick and route past its own card.
    cards = cards.map(card => card === sourceCard ? { ...card, x2: sourceX } : card);
  }
  const targetPort = coherentPort({ x: targetX, y: targetY }, targetPosition, targetCard);
  sourceX = sourcePort.x; sourceY = sourcePort.y;
  targetX = targetPort.x; targetY = targetPort.y;
  // Port selection is the anchor planner's responsibility. Preserve these
  // exact sides even while a drag carries a target behind its source.
  const start = { x: sourceX, y: sourceY }, end = { x: targetX, y: targetY };
  if (settings.leadLength <= EPSILON) {
    return routeMiddle(start, end, sourcePosition, targetPosition, sourceId, targetId, routeMode, cards, clearance, settings, lane);
  }
  const { exit, entry } = terminalPoints(start, end, sourcePosition, targetPosition, sourceId, targetId, cards,
    settings.leadLength, routeMode !== 'orthogonal');
  const middle = routeMiddle(exit, entry, sourcePosition, targetPosition, sourceId, targetId, routeMode,
    cards, clearance, settings, lane);
  return withLeads(start, end, exit, middle);
}
