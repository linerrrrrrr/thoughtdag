import { useLayoutEffect } from 'react';
import { useStore, useStoreApi } from '@xyflow/react';
import { canvasFunctionStyles } from './canvas-function-styles';
import { observeDesignRuleTokens, readDesignRuleTokens } from './design-rule-tokens';
import { useCanvasTypographyPreferences } from './canvas-typography-preferences';
import { useZoomTier } from './use-map-mode';
import { canvasZoom } from './ui-scale';
import { useCanvasStateAttribute } from './use-canvas-state-attribute';

/** Publish camera-dependent styles once per React Flow viewport. */
export function useCanvasViewportStyles() {
  const tier = useZoomTier();
  const flow = useStoreApi();
  const canvas = useStore(s => s.domNode);
  const snapped = useStore(s => s.connection.inProgress && s.connection.isValid === true);
  useCanvasStateAttribute(canvas, 'data-connection-snapped', snapped);
  const typography = useCanvasTypographyPreferences(s => s.document);
  useLayoutEffect(() => {
    canvas?.setAttribute('data-zoom-tier', tier);
  }, [canvas, tier]);
  useLayoutEffect(() => {
    if (!canvas) return;
    const customized = Object.keys(typography.overrides).length > 0;
    const snapshot = () => canvasFunctionStyles(typography, customized ? {
      tokens: readDesignRuleTokens(canvas), width: canvas.clientWidth, height: canvas.clientHeight,
    } : undefined);
    let variables = snapshot();
    let zoomTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingReading: ['--canvas-conversation-scale', string] | undefined;
    const finishZoom = () => {
      zoomTimer = undefined;
      // A pan can start before the final zoom step has settled. The same
      // painted pages stay under the pointer until that drag is released.
      if (flow.getState().paneDragging) return;
      if (pendingReading !== undefined) {
        canvas.style.setProperty(...pendingReading);
        pendingReading = undefined;
        canvas.removeAttribute('data-reading-zoom-pending');
      }
    };
    const deferReadingScale = () => {
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(finishZoom, 140);
    };
    const onWheel = (event: WheelEvent) => {
      if (pendingReading && event.target instanceof Node && canvas.contains(event.target)) deferReadingScale();
    };
    const publish = (projectedZoom: number, changing = false) => {
      const zoom = canvasZoom(projectedZoom);
      if (changing && !canvas.hasAttribute('data-reading-zoom-pending')) {
        canvas.setAttribute('data-reading-zoom-pending', '');
      }
      canvas.style.setProperty('--tdag-zoom', String(zoom));
      const styles = variables(zoom);
      for (const [name, value] of Object.entries(styles)) {
        // This is the only deferred property. Never republish controls at rest.
        if (changing && name === '--canvas-conversation-scale') {
          pendingReading = [name, String(value)];
          continue;
        }
        canvas.style.setProperty(name, String(value));
      }
      if (changing) deferReadingScale();
    };
    publish(flow.getState().transform[2]);
    // Observe the wheel before node scroll controls or the canvas consume it.
    const document = canvas.ownerDocument;
    document.addEventListener('wheel', onWheel, { capture: true, passive: true });
    const stopObservingTokens = customized ? observeDesignRuleTokens(document.documentElement, () => {
      variables = snapshot();
      publish(flow.getState().transform[2], !!pendingReading);
    }) : undefined;
    const unsubscribe = flow.subscribe((state, previous) => {
      if (state.transform[2] !== previous.transform[2]) publish(state.transform[2], true);
      if (previous.paneDragging && !state.paneDragging && zoomTimer === undefined) finishZoom();
    });
    return () => {
      canvas.removeAttribute('data-reading-zoom-pending');
      stopObservingTokens?.();
      for (const name of ['stroke', 'label', 'order', 'hit']) canvas.style.removeProperty('--function-edge-' + name);
      unsubscribe();
      clearTimeout(zoomTimer);
      document.removeEventListener('wheel', onWheel, true);
    };
  }, [canvas, flow, typography]);
}
