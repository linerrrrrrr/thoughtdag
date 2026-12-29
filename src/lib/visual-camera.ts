import { useEffect, useRef, useState } from 'react';
import { getViewportForBounds, useReactFlow, useNodesInitialized, useStore, type ReactFlowInstance } from '@xyflow/react';
import { useDismissableLayer } from './use-dismissable-layer';
import type { PreviewFrame } from './visual-frame';

type Focus = (ids?: string[], duration?: number) => void;

// Wait for real node measurements, then hand the same camera to both preview
// hosts. Later edits and style changes must not reset the user's viewport.
export function VisualCamera({ ready }: { ready: (focus: Focus, flow: ReactFlowInstance) => void }) {
  const flow = useReactFlow();
  const measured = useNodesInitialized();
  const connected = useRef(false);
  useEffect(() => {
    if (connected.current || !flow.viewportInitialized || (!measured && flow.getNodes().length)) return;
    connected.current = true;
    ready((ids, duration = 280) => {
      const nodes = ids?.map(id => flow.getNode(id)).filter(node => !!node);
      if (nodes?.length === 0) return;
      void flow.fitView({ nodes, padding: ids ? 0.17 : 0.12, maxZoom: 1, duration });
    }, flow);
  }, [flow, measured, ready]);
  return null;
}

export function OverviewCamera({ owner }: { owner: NonNullable<PreviewFrame['overview']> }) {
  const root = useRef(document.getElementById('root'));
  useDismissableLayer({
    open: true, refs: [root], dismissOnOutside: false, restoreFocus: false,
    onDismiss: () => owner.close(),
  });
  const flow = useReactFlow();
  // Read-only nodes may lack connection handles. Wait only for their visible
  // bounds, then frame them once so later measurements never undo a pan.
  const [connected, setConnected] = useState(false);
  const measured = useStore(state => {
    if (connected) return true;
    if (!state.width || !state.height || !state.panZoom || !state.nodeLookup.size) return false;
    for (const node of state.nodeLookup.values()) {
      if (node.hidden) continue;
      if (!(node.measured?.width || node.width) || !(node.measured?.height || node.height)) return false;
    }
    return true;
  });
  useEffect(() => {
    if (connected || !measured || !flow.viewportInitialized) return;
    const focus = async () => {
      const ids = flow.getNodes().filter(node => !node.hidden).map(node => node.id);
      if (!ids.length) throw new Error('No visible overview nodes');
      const bounds = flow.getNodesBounds(ids);
      const view = getViewportForBounds(bounds, innerWidth, innerHeight, 0.04, 1, 0.12);
      await flow.setViewport(view);
    };
    const connect = async () => {
      setConnected(true);
      if (!owner.scene.center) await focus();
      const { x, y, zoom } = flow.getViewport();
      owner.ready({
        focus: () => { void focus().catch(owner.fail); },
        startPoint: owner.scene.center ? { ...owner.scene.center }
          : { x: (innerWidth / 2 - x) / zoom, y: (innerHeight / 2 - y) / zoom, zoom },
      });
    };
    const frame = requestAnimationFrame(() => { void connect().catch(owner.fail); });
    return () => cancelAnimationFrame(frame);
  }, [connected, flow, measured, owner]);
  return null;
}
