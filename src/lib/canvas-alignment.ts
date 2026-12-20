import type { Rect } from './frames';

export type Point = { x: number; y: number };
export type Axis = keyof Point;
export const alignmentAxes = ['x', 'y'] as const;
export const alignmentCapture = 6;
const alignmentRelease = 10;
const dimension = { x: 'width', y: 'height' } as const;

export type AlignmentObject = { id: string; rect: Rect; frame: boolean };
export type AlignmentConstraint = {
  axis: Axis;
  source: number;
  anchor: number;
  kind: 'position' | 'size';
  target: AlignmentObject;
  value: number;
  distance: number;
  locked: boolean;
};
export type AlignmentPair = Partial<Record<Axis, AlignmentConstraint>>;
export type AlignmentGuide = AlignmentConstraint & { rect: Rect; others: AlignmentObject[] };
export type AlignmentSource = {
  rect: Rect;
  axes?: Point;
  frame?: boolean;
  unknownHeight?: boolean;
};

export function sameAlignmentCoordinate(a: number, b: number, scale: number) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(scale) || scale <= 0) return false;
  const error = Math.abs(a - b);
  const roundoff = Math.max(1e-6, 16 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b)));
  return error <= roundoff && error * scale <= 0.1;
}

export function rectAnchor(rect: Rect, axis: Axis, fraction: number) {
  return rect[axis] + rect[dimension[axis]] * fraction;
}

export function alignmentValue(rect: Rect, { kind, axis, source }: AlignmentConstraint) {
  return kind === 'size' ? rect[dimension[axis]] : rectAnchor(rect, axis, source);
}

export function equalRect(a: Rect, b: Rect) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function validAlignmentRect(rect: Rect) {
  return Number.isFinite(rect.x + rect.width) && Number.isFinite(rect.y + rect.height) && rect.width > 0 && rect.height > 0;
}

export function alignmentBounds(rects: Rect[]): Rect | undefined {
  if (!rects.length) return;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function alignmentInViewport(rect: Rect, viewport: Rect, scale: number) {
  const pad = alignmentRelease / scale;
  return rect.x <= viewport.x + viewport.width + pad && rect.x + rect.width >= viewport.x - pad
    && rect.y <= viewport.y + viewport.height + pad && rect.y + rect.height >= viewport.y - pad;
}

const anchors = [0, 0.5, 1] as const;
const rank = (item: AlignmentConstraint) => item.kind === 'size' ? 1 : 0;
const byId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
type TargetAnchor = { target: AlignmentObject; value: number; fraction: number };
type AlignmentIndex = Record<Axis, { position: TargetAnchor[]; size: [TargetAnchor[], TargetAnchor[]] }>;

export function indexAlignmentObjects(objects: AlignmentObject[]): AlignmentIndex {
  const axisIndex = (axis: Axis) => {
    const position: TargetAnchor[] = [];
    const size: [TargetAnchor[], TargetAnchor[]] = [[], []];
    for (const target of objects) {
      for (const fraction of anchors) position.push({ target, fraction, value: rectAnchor(target.rect, axis, fraction) });
      size[Number(target.frame)].push({ target, fraction: 0, value: target.rect[dimension[axis]] });
    }
    const compare = (a: TargetAnchor, b: TargetAnchor) => a.value - b.value;
    position.sort(compare);
    size.forEach(group => group.sort(compare));
    return { position, size };
  };
  return { x: axisIndex('x'), y: axisIndex('y') };
}

function* nearby(sorted: TargetAnchor[], coordinate: number, range: number) {
  let low = 0, high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle].value < coordinate - range) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < sorted.length && sorted[i].value <= coordinate + range; i++) yield sorted[i];
}

export function compareAlignment(a: AlignmentConstraint, b: AlignmentConstraint) {
  return Number(b.locked) - Number(a.locked)
    || Math.round(a.distance * 1e7) - Math.round(b.distance * 1e7)
    || rank(a) - rank(b) || byId(a.axis, b.axis) || byId(a.target.id, b.target.id)
    || a.source - b.source || a.anchor - b.anchor;
}

export function alignmentCandidates(source: AlignmentSource, index: AlignmentIndex, scale: number, prior: AlignmentPair) {
  const result: Record<Axis, AlignmentConstraint[]> = { x: [], y: [] };
  if (!validAlignmentRect(source.rect) || !Number.isFinite(scale) || scale <= 0) return result;
  for (const axis of alignmentAxes) {
    const direction = source.axes?.[axis];
    if (direction === 0 || axis === 'y' && source.unknownHeight) continue;
    const previous = prior[axis];
    const range = (alignmentRelease + 1e-8) / scale;
    const add = ({ target, value, fraction: to }: TargetAnchor, kind: AlignmentConstraint['kind'], from: number, current: number) => {
      const distance = Math.abs(value - current) * scale;
      const locked = !!previous && previous.target.id === target.id && equalRect(previous.target.rect, target.rect)
        && previous.kind === kind && previous.source === from && previous.anchor === to;
      if (distance <= (locked ? alignmentRelease : alignmentCapture) + 1e-8) {
        result[axis].push({ target, axis, kind, source: from, anchor: to, value, distance, locked });
      }
    };
    const sourceAnchors = direction === undefined ? anchors : [direction < 0 ? 0 : 1];
    for (const from of sourceAnchors) {
      const current = rectAnchor(source.rect, axis, from);
      for (const hit of nearby(index[axis].position, current, range)) add(hit, 'position', from, current);
    }
    if (direction !== undefined) {
      const current = source.rect[dimension[axis]];
      for (const hit of nearby(index[axis].size[Number(!!source.frame)], current, range)) add(hit, 'size', sourceAnchors[0], current);
    }
    result[axis].sort(compareAlignment);
  }
  return result;
}

/** Include only relations that hold at the geometry actually being shown. */
export function alignmentGuides(pair: AlignmentPair, rect: Rect, objects: AlignmentObject[], scale: number): AlignmentGuide[] {
  return alignmentAxes.flatMap(axis => {
    const item = pair[axis];
    const target = item && objects.find(object => object.id === item.target.id);
    if (!item || !target || !equalRect(item.target.rect, target.rect)
      || !sameAlignmentCoordinate(alignmentValue(rect, item), item.value, scale)) return [];
    const cross = axis === 'x' ? 'y' : 'x';
    const others = item.kind === 'size' ? [] : objects.filter(object => object.id !== target.id
      && anchors.some(anchor => sameAlignmentCoordinate(rectAnchor(object.rect, axis, anchor), item.value, scale)))
      .sort((a, b) => Math.abs(rectAnchor(a.rect, cross, .5) - rectAnchor(rect, cross, .5))
        - Math.abs(rectAnchor(b.rect, cross, .5) - rectAnchor(rect, cross, .5)) || byId(a.id, b.id)).slice(0, 2);
    return [{ ...item, rect, others }];
  });
}
