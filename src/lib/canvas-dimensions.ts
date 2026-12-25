/** Numeric samples and CSS formulas share one definition. CSS evaluates the
 * local column, border and zoom after layout, including in exported canvases. */
interface DimensionMath<T> {
  divide(value: T, divisor: T): T;
  multiply(value: T, factor: number): T;
  subtract(a: T, b: T): T;
  min(a: T, b: T): T;
  max(a: T, b: T): T;
  roundUp(value: T, step: T): T;
  scalar(value: number): T;
  zeroLength: T;
}

const cornerRatio = 0.06;
export const EDGE_STROKE_MIN_ZOOM = .32;
export const EDGE_ORDER_MIN_ZOOM = .6;
export const SELECTED_EDGE_WIDTH = 2.5;
const defaultEdgeHitWidth = 20;
const minimumEdgeHitWidth = 14;
export const EDGE_HIT_MIN_ZOOM = minimumEdgeHitWidth / defaultEdgeHitWidth;
function dimensionRules<T>(math: DimensionMath<T>) {
  const { divide, multiply, subtract, min, max, roundUp, scalar, zeroLength } = math;
  return {
    inset: (width: T, minimum: T, step: T, maximum: T) =>
      max(minimum, min(maximum, roundUp(divide(width, scalar(32)), step))),
    outerRadius: (shortSide: T, limit: T) => min(limit, multiply(shortSide, cornerRatio)),
    innerRadius: (radius: T, stroke: T, scale: T) => max(zeroLength, divide(subtract(radius, stroke), scale)),
    edgeStroke: (zoom: T) => max(scalar(1), divide(scalar(EDGE_STROKE_MIN_ZOOM), zoom)),
    edgeLabel: (zoom: T) => divide(scalar(1), max(scalar(1), zoom)),
    edgeOrder: (zoom: T) => divide(scalar(1), max(scalar(EDGE_ORDER_MIN_ZOOM), zoom)),
  };
}

const numbers = dimensionRules<number>({
  divide: (a, b) => a / b, multiply: (a, b) => a * b, subtract: (a, b) => a - b,
  min: Math.min, max: Math.max, roundUp: (n, step) => Math.ceil(n / step) * step,
  scalar: n => n, zeroLength: 0,
});
const css = dimensionRules<string>({
  divide: (a, b) => `calc(${a} / ${b})`, multiply: (a, b) => `calc(${a} * ${b})`,
  subtract: (a, b) => `calc(${a} - ${b})`, min: (a, b) => `min(${a}, ${b})`,
  max: (a, b) => `max(${a}, ${b})`, roundUp: (n, step) => `round(up, ${n}, ${step})`,
  scalar: String, zeroLength: '0px',
});

export const projectLength = (worldLength: number, zoom: number) => worldLength * zoom;

/** Only highlight ticks follow the selected edge's zoom floor. Hit minima are in screen pixels. */
export const rulerGeometry = {
  inset: 8, axisOffset: 18, tickWidth: 20, tickHeight: 1, highlightHeight: SELECTED_EDGE_WIDTH, trackWidth: 2,
  hitWidth: 16, hitHeight: 14,
} as const;

/** Side ports share a header-height baseline, even when card bodies differ. */
export const sideAnchorOffset = (height: number, centered = false) =>
  centered ? height / 2 : Math.min(56, Math.max(0, height - 12));

export function projectedBounds(bounds: { x: number; y: number; width: number; height: number }, cameraX: number, cameraY: number, zoom: number) {
  return {
    left: cameraX + projectLength(bounds.x, zoom), top: cameraY + projectLength(bounds.y, zoom),
    width: projectLength(bounds.width, zoom), height: projectLength(bounds.height, zoom),
  };
}

export function canvasBoundsStyle(rect: { x: number; y: number; width: number; height: number }) {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
}

export const nodeHorizontalInset = (logicalWidth: number, minimum = 8, step = 4, maximum = 16) =>
  numbers.inset(logicalWidth, minimum, step, maximum);
export const nodeOuterRadius = (shortSide: number, limit = 14) => numbers.outerRadius(shortSide, limit);
export const nodeInnerRadius = numbers.innerRadius;
export const edgeStrokeScale = numbers.edgeStroke;
export const edgeLabelScale = numbers.edgeLabel;
export const edgeOrderScale = numbers.edgeOrder;
export const edgeHitWidth = (zoom: number, base = defaultEdgeHitWidth) => Math.max(base, minimumEdgeHitWidth / zoom);
export const SHAPE_EDGE_HIT = 10;
export const SHAPE_CORNER_HIT = 16;
export const RESIZE_HIT_SIZE = 32;

const camera = 'var(--tdag-zoom, 1)';
const strokeScale = `var(--function-edge-stroke, ${css.edgeStroke(camera)})`;
// A 2-unit contour and a saved 3-unit branch share one scale at every zoom.
// Keep a half-pixel minimum on the line so curves remain continuous in overview.
export const topicStrokeScale = `calc(clamp(0.5, 0.6 * sqrt(${camera}), 0.6) / (3 * ${camera}))`;
export const branchStrokeScale = {
  normal: `var(--function-edge-stroke, ${topicStrokeScale})`,
  emphasized: `var(--function-edge-stroke, calc(5 / ${SELECTED_EDGE_WIDTH} * ${topicStrokeScale}))`,
};
const interior = 'var(--node-interior-scale, 1)';
export const shellDimensionStyles = {
  '--node-inset': css.inset('var(--node-layout-width)', 'var(--spacing-toolbar-inset)', 'var(--spacing-control-gap)', 'var(--spacing-surface-inset)'),
  '--node-outer-radius': css.outerRadius('var(--node-short-side, 240px)', 'var(--radius-node)'),
  '--node-inner-radius': css.innerRadius('var(--node-outer-radius)', 'var(--node-shell-stroke, 1px)', interior),
};
export const dockDimensionStyles = {
  '--dock-radius': css.outerRadius('max(0px, var(--node-content-column))', 'var(--node-outer-radius, var(--radius-node))'),
  '--node-inner-radius': css.innerRadius('var(--dock-radius)', 'calc(1px * var(--dock-scale, 1))', interior),
};
export const edgeDimensionStyles = {
  '--edge-stroke-scale': strokeScale,
  '--edge-label-scale': `var(--function-edge-label, ${css.edgeLabel(camera)})`,
  '--edge-order-scale': `var(--function-edge-order, ${css.edgeOrder(camera)})`,
};
export const rulerDimensionStyles = {
  '--ruler-tick-height': `${rulerGeometry.tickHeight}px`,
  '--ruler-highlight-height': `calc(${rulerGeometry.highlightHeight}px * ${strokeScale})`,
  '--ruler-track-width': `${rulerGeometry.trackWidth}px`,
  '--ruler-hit-width': `${rulerGeometry.hitWidth}px`,
  '--ruler-hit-height': `${rulerGeometry.hitHeight}px`,
};
