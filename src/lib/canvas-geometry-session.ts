import { create } from 'zustand';
import type { AlignmentGuide } from './canvas-alignment';
import type { ResizeState } from './node-geometry';

type GeometrySession = {
  root: HTMLElement;
  canvasId?: string | null;
  members: ReadonlySet<string>;
  kind: 'move' | 'resize';
  assist: (held: boolean) => void;
  finish: (cancel: boolean) => void;
};

export const useCanvasGeometry = create<{
  session: GeometrySession | null;
  guides: AlignmentGuide[];
  sizes: ResizeState | null;
}>(() => ({ session: null, guides: [], sizes: null }));

export function beginCanvasGeometry(session: GeometrySession) {
  if (useCanvasGeometry.getState().session) return;
  useCanvasGeometry.setState({ session });
  const owns = () => useCanvasGeometry.getState().session === session;
  return {
    owns,
    publish(sizes: ResizeState | null, guides: AlignmentGuide[]) {
      if (!owns()) return;
      const old = useCanvasGeometry.getState();
      if (old.sizes === sizes && !old.guides.length && !guides.length) return;
      useCanvasGeometry.setState({ sizes, guides });
    },
    end() {
      if (owns()) useCanvasGeometry.setState({ session: null, guides: [], sizes: null });
    },
  };
}

export function finishCanvasGeometry(cancel: boolean, canvasId?: string | null) {
  const session = useCanvasGeometry.getState().session;
  if (session && (canvasId === undefined || session.canvasId === canvasId)) session.finish(cancel);
}

export function ownsResizeMeasurement(element: Element | null, id: string) {
  const { session } = useCanvasGeometry.getState();
  return session?.kind === 'resize' && session.members.has(id) && session.root.contains(element);
}

const rememberedPicks = new WeakMap<HTMLElement, string>();
export function rememberGeometryPick(root: HTMLElement | null, id: string) {
  if (root) rememberedPicks.set(root, id);
}
export function lastGeometryPick(root: HTMLElement) { return rememberedPicks.get(root); }
