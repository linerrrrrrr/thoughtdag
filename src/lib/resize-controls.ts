import type { CSSProperties } from 'react';
import { RESIZE_HIT_SIZE, SHAPE_EDGE_HIT, SHAPE_CORNER_HIT } from './canvas-dimensions';
import { canvasZoom } from './ui-scale';

/** Screen-space targets stay usable independently of the visible grip. */
export { RESIZE_HIT_SIZE };
export const RESIZE_TARGET_GAP = 4;

export const resizeEdges = ['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type ResizeEdge = typeof resizeEdges[number];

export function resizeEdgeAxes(edge: ResizeEdge): { x: -1 | 0 | 1; y: -1 | 0 | 1 } {
  return {
    x: edge.endsWith('left') ? -1 : edge.endsWith('right') ? 1 : 0,
    y: edge.startsWith('top') ? -1 : edge.startsWith('bottom') ? 1 : 0,
  };
}

export function resizeControlStyle(zoom: number, canvasSpace = false): CSSProperties {
  return {
    '--resize-scale': canvasSpace ? canvasZoom(zoom) : 1,
    '--shape-edge-hit': `${SHAPE_EDGE_HIT}px`,
    '--shape-corner-hit': `${SHAPE_CORNER_HIT}px`,
    '--resize-hit-size': `${RESIZE_HIT_SIZE}px`,
  } as CSSProperties;
}
