import type { ReactFlowInstance } from '@xyflow/react';
import type { ThoughtNode, ThoughtEdge } from '../../types';
import type { ArrangeRect } from '../arrange-selection';

type Binding = {
  id: string;
  flow: () => ReactFlowInstance<ThoughtNode, ThoughtEdge> | null;
  rect: () => ArrangeRect | undefined;
};
let mounted: Binding | undefined;
let openLibrary: (() => void) | undefined;

export function bindProjectLibrary(open: () => void) {
  openLibrary = open;
  return () => { if (openLibrary === open) openLibrary = undefined; };
}

export function showProjectLibrary() {
  if (!openLibrary) throw new Error('The project library is unavailable.');
  openLibrary();
}

// No subscriptions to pan, zoom or selection. Sample only on a tool request.
export function bindCanvasView(binding: Binding) {
  mounted = binding;
  return () => { if (mounted === binding) mounted = undefined; };
}

export function canvasView(id: string) {
  const flow = mounted?.id === id && mounted.flow();
  const rect = mounted?.rect();
  if (!flow || !rect) throw new Error('The foreground canvas viewport is unavailable.');
  return { flow, rect, zoom: flow.getZoom() };
}
