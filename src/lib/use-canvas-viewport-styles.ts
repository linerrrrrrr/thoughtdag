import { useLayoutEffect } from 'react';
import { useStore, useStoreApi } from '@xyflow/react';
import { canvasTypeVariables } from './canvas-typography';
import { useCanvasTypographyPreferences } from './canvas-typography-preferences';
import { useZoomTier } from './use-map-mode';

/** Publish camera-dependent styles once per React Flow viewport. */
export function useCanvasViewportStyles() {
  const tier = useZoomTier();
  const flow = useStoreApi();
  const canvas = useStore(s => s.domNode);
  const typography = useCanvasTypographyPreferences(s => s.settings);
  useLayoutEffect(() => {
    canvas?.setAttribute('data-zoom-tier', tier);
  }, [canvas, tier]);
  useLayoutEffect(() => {
    if (!canvas) return;
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingReadingScale: [string, string] | undefined;
    const finishWheel = () => {
      wheelTimer = undefined;
      // A pan can start before the final wheel delta has settled. The same
      // painted pages stay under the pointer until that drag is released.
      if (flow.getState().paneDragging) return;
      if (pendingReadingScale !== undefined) {
        canvas.style.setProperty(...pendingReadingScale);
        pendingReadingScale = undefined;
        canvas.removeAttribute('data-reading-zoom-pending');
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Node) || !canvas.contains(event.target)) return;
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(finishWheel, 140);
    };
    const publish = (zoom: number) => {
      if ((wheelTimer !== undefined || pendingReadingScale !== undefined) && !canvas.hasAttribute('data-reading-zoom-pending')) {
        canvas.setAttribute('data-reading-zoom-pending', '');
      }
      canvas.style.setProperty('--tdag-zoom', String(zoom));
      for (const [name, value] of Object.entries(canvasTypeVariables(typography, zoom))) {
        // The camera scales the painted page throughout a wheel gesture. Reflow
        // full cards at the final reading size once, including their PDF pages.
        if (name === '--canvas-conversation-scale' && (wheelTimer !== undefined || pendingReadingScale !== undefined)) pendingReadingScale = [name, String(value)];
        else canvas.style.setProperty(name, String(value));
      }
    };
    publish(flow.getState().transform[2]);
    // Observe the wheel before node scroll controls or the canvas consume it.
    const document = canvas.ownerDocument;
    document.addEventListener('wheel', onWheel, { capture: true, passive: true });
    const unsubscribe = flow.subscribe((state, previous) => {
      if (state.transform[2] !== previous.transform[2]) publish(state.transform[2]);
      if (previous.paneDragging && !state.paneDragging && wheelTimer === undefined) finishWheel();
    });
    return () => {
      canvas.removeAttribute('data-reading-zoom-pending');
      unsubscribe();
      clearTimeout(wheelTimer);
      document.removeEventListener('wheel', onWheel, true);
    };
  }, [canvas, flow, typography]);
}
