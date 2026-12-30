import type { CanvasLayoutOptions } from './canvas-layout';

export const layoutSpacing = {
  compact: { gap: 48, crossGap: 40 },
  standard: { gap: 80, crossGap: 64 },
  relaxed: { gap: 128, crossGap: 96 },
} as const;

// At 25%, a 16 px tick target, a 7 px resize band and 3 px of clearance
// fit in 104 canvas units. Preserve the density steps and existing open space.
export function rulerLayoutOutset(gap: number) {
  return Math.min(24, Math.max(0, 104 - gap));
}

/** Minimum edge-to-edge clearance used by the automatic layout solver. */
export function layoutAxisGap(axis: 'x' | 'y', options: Pick<CanvasLayoutOptions, 'density' | 'direction'>) {
  const { gap, crossGap } = layoutSpacing[options.density];
  const primary = options.direction === 'vertical' ? 'y' : 'x';
  return axis === primary ? gap : crossGap;
}
