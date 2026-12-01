import type { CSSProperties } from 'react';
import { RESIZE_HIT_SIZE, resizeMarkSize } from './canvas-dimensions';

/** Screen-space targets stay usable independently of the visible grip. */
export { RESIZE_HIT_SIZE };
export const RESIZE_TARGET_GAP = 4;

export function resizeControlStyle(zoom: number, canvasSpace = false): CSSProperties {
  return {
    '--resize-scale': canvasSpace ? zoom : 1,
    '--resize-mark-size': `${resizeMarkSize(zoom)}px`,
    '--resize-hit-size': `${RESIZE_HIT_SIZE}px`,
  } as CSSProperties;
}
