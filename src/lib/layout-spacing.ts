import type { CanvasLayoutOptions } from './canvas-layout';

export const layoutSpacing = {
  compact: { gap: 48, crossGap: 40 },
  standard: { gap: 80, crossGap: 64 },
  relaxed: { gap: 128, crossGap: 96 },
} as const;

/** Minimum edge-to-edge clearance used by the automatic layout solver. */
export function layoutAxisGap(axis: 'x' | 'y', options: Pick<CanvasLayoutOptions, 'density' | 'direction'>) {
  const { gap, crossGap } = layoutSpacing[options.density];
  const primary = options.direction === 'vertical' ? 'y' : 'x';
  return axis === primary ? gap : crossGap;
}
