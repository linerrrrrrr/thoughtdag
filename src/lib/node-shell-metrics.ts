import type { CSSProperties } from 'react';

/** React Flow measures the visible wrapper, including the natural height of an overview. */
export function nodeShellMetrics(width = 0, height = 0): CSSProperties {
  return {
    '--node-shell-width': width > 0 ? `${width}px` : undefined,
    '--node-short-side': width > 0 && height > 0 ? `${Math.min(width, height)}px` : undefined,
  } as CSSProperties;
}
