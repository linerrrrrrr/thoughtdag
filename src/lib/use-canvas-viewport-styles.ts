import { useLayoutEffect } from 'react';
import { useStore } from '@xyflow/react';
import { canvasTypeVariables } from './canvas-typography';
import { useCanvasTypographyPreferences } from './canvas-typography-preferences';
import { uiToScreen } from './ui-scale';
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
    const overviewTargetSize = uiToScreen(32);
    canvas.style.setProperty('--tdag-zoom', String(zoom));
    const scales = canvasTypeVariables(typography, zoom);
    for (const [name, value] of Object.entries(scales)) {
      canvas.style.setProperty(name, String(value));
    }
    // Selected or focused nodes expose screen-space commands for undersized controls.
    const smallTargets = [
      [28 * scales['--canvas-conversation-scale'], 'full'],
      [overviewTargetSize * scales['--canvas-summary-compensation'], 'summary'],
      [overviewTargetSize * scales['--canvas-compact-compensation'], 'compact'],
    ] as const;
    const levels = smallTargets.filter(([size]) => size * zoom < 23.99).map(([, tier]) => tier).join(' ');
    if (levels !== canvas.dataset.smallNodeTargets) canvas.setAttribute('data-small-node-targets', levels);
  }, [canvas, zoom, typography]);
}
