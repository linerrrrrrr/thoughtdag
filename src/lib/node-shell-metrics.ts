import type { CSSProperties } from 'react';
import { shellDimensionStyles } from './canvas-dimensions';

/** React Flow measures the visible wrapper, including the natural height of an overview. */
export function nodeShellMetrics(width = 0, height = 0): CSSProperties {
  return {
    ...shellDimensionStyles,
    '--node-shell-width': width > 0 ? `${width}px` : undefined,
    '--node-short-side': width > 0 && height > 0 ? `${Math.min(width, height)}px` : undefined,
  } as CSSProperties;
}
