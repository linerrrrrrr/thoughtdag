/** Geometry is in React Flow canvas units unless a name ends in `Px`.
 * Never apply the application's 0.75 UI density to these coordinates again. */
export interface QueuePoint { x: number; y: number }
export interface QueueRect extends QueuePoint { width: number; height: number }
export type QueueDockSide = 'right' | 'left' | 'bottom';
export interface QueueMetrics {
  rowWidth: number;
  railWidth: number;
  railGap: number;
  firstLineOffset: number;
}
export interface QueueLayout {
  rows: QueueRect;
  toolbar: QueueRect;
  bounds: QueueRect;
  target: QueuePoint;
  railSide: 'left' | 'right';
}
export interface QueueAnchor {
  nodeId: string;
  side: QueueDockSide;
  /** An absolute offset from the node top, never a percentage of its height. */
  offsetY: number;
}
/** Persist beside QueueDocument, scoped to its project. Width is derived from
 * the current owner; viewport/zoom, measurements and proxy ports are transient. */
export interface QueueDockDocument {
  schema: 1;
  queueId: string;
  anchor: QueueAnchor;
  /** Preferred side placement. Bottom docks use the owner's live bottom edge. */
  rowOrigin: QueuePoint;
  collapsed: boolean;
}
export interface QueueEntryAnchor extends QueueAnchor {
  purpose: 'natural' | 'existing' | 'proxy';
  point: QueuePoint;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const right = (r: QueueRect) => r.x + r.width;
const bottom = (r: QueueRect) => r.y + r.height;
const queueDockGap = 36;
const minimumSideGap = 20;
export const defaultQueueFirstLineOffset = 24;

function positive(n: number, name: string): number {
  if (!Number.isFinite(n) || n <= 0) throw new RangeError(`${name} must be positive and finite`);
  return n;
}

/** `rows.width` is exactly the owner width. The toolbar occupies extra space. */
export function queueLayout(
  rowOrigin: QueuePoint,
  rowHeight: number,
  metrics: QueueMetrics,
  side: QueueDockSide = 'right',
  minimumToolbarHeight = metrics.railWidth * 2 + metrics.railGap,
): QueueLayout {
  positive(metrics.rowWidth, 'rowWidth');
  positive(metrics.railWidth, 'railWidth');
  if (metrics.railGap < 0 || !Number.isFinite(metrics.railGap)) throw new RangeError('railGap must be nonnegative');
  const height = Math.max(rowHeight, minimumToolbarHeight);
  const railSide = side === 'left' ? 'left' : 'right';
  const rows = { ...rowOrigin, width: metrics.rowWidth, height: rowHeight };
  const railX = railSide === 'left'
    ? rows.x - metrics.railGap - metrics.railWidth
    : right(rows) + metrics.railGap;
  return {
    rows,
    toolbar: { x: railX, y: rows.y, width: metrics.railWidth, height },
    bounds: {
      x: Math.min(rows.x, railX), y: rows.y,
      width: metrics.rowWidth + metrics.railGap + metrics.railWidth, height,
    },
    target: side === 'bottom'
      ? { x: rows.x + rows.width / 2, y: rows.y }
      : { x: side === 'left' ? right(rows) : rows.x, y: rows.y + metrics.firstLineOffset },
    railSide,
  };
}

/** Resolve only the *entry affordance*. Saved queue edges use frozen anchors. */
export function visibleSideEntry(input: {
  nodeId: string;
  node: QueueRect;
  visibleFlowRect: QueueRect;
  side: 'right' | 'left';
  preferredOffsetY: number;
  zoom: number;
  existingOffsetY?: number;
  safeInsetPx?: number;
  hitSizePx?: number;
}): QueueEntryAnchor | null {
  const { node, visibleFlowRect: visible, side } = input;
  const zoom = positive(input.zoom, 'zoom');
  const halfHit = (input.hitSizePx ?? 32) / (2 * zoom);
  const safeInset = Math.max(input.safeInsetPx ?? 52, input.hitSizePx ?? 32) / zoom;
  const x = side === 'right' ? right(node) : node.x;
  if (x < visible.x + halfHit || x > right(visible) - halfHit) return null;
  const minY = Math.max(node.y + halfHit, visible.y + halfHit);
  const maxY = Math.min(bottom(node) - halfHit, bottom(visible) - halfHit);
  if (maxY < minY) return null;
  const isVisible = (y: number) => y >= minY && y <= maxY;
  const natural = node.y + clamp(input.preferredOffsetY, 0, node.height);
  const existing = input.existingOffsetY === undefined ? null : node.y + input.existingOffsetY;
  let y: number;
  let purpose: QueueEntryAnchor['purpose'];
  if (isVisible(natural)) {
    const sameHitArea = existing !== null && isVisible(existing) && Math.abs(existing - natural) < halfHit * 2;
    y = sameHitArea ? existing : natural;
    purpose = sameHitArea ? 'existing' : 'natural';
  } else if (existing !== null && isVisible(existing)) {
    y = existing; purpose = 'existing';
  } else {
    y = clamp(visible.y + safeInset, minY, maxY); purpose = 'proxy';
  }
  return { nodeId: input.nodeId, side, offsetY: y - node.y, purpose, point: { x, y } };
}

/** Take this snapshot on pointerdown; viewport changes never rewrite it. */
export function freezeQueueAnchor(entry: QueueEntryAnchor): QueueAnchor {
  return { nodeId: entry.nodeId, side: entry.side, offsetY: entry.offsetY };
}

export function queueSourcePoint(node: QueueRect, anchor: QueueAnchor): QueuePoint {
  if (anchor.side === 'bottom') return { x: node.x + node.width / 2, y: bottom(node) };
  return { x: anchor.side === 'right' ? right(node) : node.x, y: node.y + clamp(anchor.offsetY, 0, node.height) };
}

/** Width changes/representation changes must be handled explicitly by the host. */
export function isQueueAnchorValid(node: QueueRect, anchor: QueueAnchor): boolean {
  return anchor.side === 'bottom' || anchor.offsetY >= 0 && anchor.offsetY <= node.height;
}

const bottomDockOrigin = (node: QueueRect): QueuePoint => ({ x: node.x, y: bottom(node) + queueDockGap });

export function suggestedQueueOrigin(node: QueueRect, anchor: QueueAnchor, drop?: QueuePoint): QueuePoint {
  if (anchor.side === 'bottom') return bottomDockOrigin(node);
  const x = anchor.side === 'left' ? Math.min(node.x - queueDockGap, drop?.x ?? node.x) - node.width
    : Math.max(right(node) + queueDockGap, drop?.x ?? right(node));
  return { x, y: (drop?.y ?? node.y + anchor.offsetY) - defaultQueueFirstLineOffset };
}

export function resolveQueueOrigin(node: QueueRect, { anchor, rowOrigin }: QueueDockDocument): QueuePoint {
  if (anchor.side === 'bottom') return bottomDockOrigin(node);
  const x = anchor.side === 'left' ? Math.min(rowOrigin.x, node.x - node.width - minimumSideGap)
    : Math.max(rowOrigin.x, right(node) + minimumSideGap);
  return { x, y: rowOrigin.y };
}

/** Match the product's straight/whole-span-S routing without extra markers. */
export function queueConnectorPath(source: QueuePoint, target: QueuePoint, side: QueueDockSide): string {
  if (side === 'bottom') {
    if (Math.abs(source.x - target.x) < 0.01) return `M ${source.x} ${source.y} L ${target.x} ${target.y}`;
    const reach = Math.max(12, Math.abs(target.y - source.y) * 0.5);
    return `M ${source.x} ${source.y} C ${source.x} ${source.y + reach} ${target.x} ${target.y - reach} ${target.x} ${target.y}`;
  }
  if (Math.abs(source.y - target.y) < 0.01) return `M ${source.x} ${source.y} L ${target.x} ${target.y}`;
  const direction = side === 'left' ? -1 : 1;
  const reach = Math.max(12, Math.abs(target.x - source.x) * 0.46) * direction;
  return `M ${source.x} ${source.y} C ${source.x + reach} ${source.y} ${target.x - reach} ${target.y} ${target.x} ${target.y}`;
}

/** Camera translation in screen pixels. Call once after an explicit summon/drop.
 * Streaming and ResizeObserver height notifications must never call this. */
export function revealQueueTranslation(
  boundsOnScreen: QueueRect, canvasOnScreen: QueueRect, paddingPx = 12,
): { delta: QueuePoint; fits: boolean } {
  const inner = {
    x: canvasOnScreen.x + paddingPx, y: canvasOnScreen.y + paddingPx,
    width: Math.max(0, canvasOnScreen.width - 2 * paddingPx),
    height: Math.max(0, canvasOnScreen.height - 2 * paddingPx),
  };
  const fitAxis = (start: number, length: number, low: number, available: number) => {
    if (length > available) return low - start;
    if (start < low) return low - start;
    if (start + length > low + available) return low + available - start - length;
    return 0;
  };
  return {
    delta: {
      x: fitAxis(boundsOnScreen.x, boundsOnScreen.width, inner.x, inner.width),
      y: fitAxis(boundsOnScreen.y, boundsOnScreen.height, inner.y, inner.height),
    },
    fits: boundsOnScreen.width <= inner.width && boundsOnScreen.height <= inner.height,
  };
}

/** Preserve a side dock's drop position relative to its owner's translation. */
export function translateQueueWithOwner(origin: QueuePoint, previous: QueuePoint, next: QueuePoint): QueuePoint {
  return { x: origin.x + next.x - previous.x, y: origin.y + next.y - previous.y };
}

export function queueOverlapsNode(bounds: QueueRect, node: QueueRect, margin = 8): boolean {
  return bounds.x < right(node) + margin && right(bounds) > node.x - margin
    && bounds.y < bottom(node) + margin && bottom(bounds) > node.y - margin;
}

/** Reorder uses actual measured row centers, so multiline rows remain magnetic. */
export function insertionIndex(pointerY: number, rows: readonly QueueRect[]): number {
  const index = rows.findIndex(row => pointerY < row.y + row.height / 2);
  return index < 0 ? rows.length : index;
}

/** Client-pixel hysteresis keeps diagonal reorder motions inside the list. */
export function isDetachedPointer(point: QueuePoint, listBounds: QueueRect, thresholdPx = 56): boolean {
  return point.x < listBounds.x - thresholdPx || point.x > right(listBounds) + thresholdPx
    || point.y < listBounds.y - thresholdPx || point.y > bottom(listBounds) + thresholdPx;
}
