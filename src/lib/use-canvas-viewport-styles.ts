import { useLayoutEffect } from 'react';
import { useStore } from '@xyflow/react';
import { canvasTypeVariables } from './canvas-typography';
import { useCanvasTypographyPreferences } from './canvas-typography-preferences';
import { useZoomTier } from './use-map-mode';

/** Publish camera-dependent styles once per React Flow viewport. */
export function useCanvasViewportStyles() {
  const tier = useZoomTier();
  const zoom = useStore(s => s.transform[2]);
  const canvas = useStore(s => s.domNode);
  const typography = useCanvasTypographyPreferences(s => s.settings);
  useLayoutEffect(() => {
    canvas?.setAttribute('data-zoom-tier', tier);
  }, [canvas, tier]);
  useLayoutEffect(() => {
    if (!canvas) return;
    canvas.style.setProperty('--tdag-zoom', String(zoom));
    const scales = canvasTypeVariables(typography, zoom);
    for (const [name, value] of Object.entries(scales)) {
      canvas.style.setProperty(name, String(value));
    }
  }, [canvas, zoom, typography]);
}
