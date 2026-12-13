import { useEffect, useMemo, useState, type RefObject } from 'react';
import { useStore } from '../store';
import type { ProjectMeta } from '../store/projects';
import { readStoredCanvas } from './canvas-library-files';
import { canvasLibraryPreview, type CanvasLibraryPreview } from './canvas-library-preview';

// Share in-flight reads between cards and their enlarged preview. The existing
// geometry/sampling function remains the single source for both surfaces.
const pending = new Map<string, Promise<CanvasLibraryPreview>>();
function readPreview(id: string, updatedAt: number) {
  const key = JSON.stringify([id, updatedAt]);
  const existing = pending.get(key);
  if (existing) return existing;
  const request = readStoredCanvas(id)
    .then(({ nodes, edges }) => canvasLibraryPreview(nodes, edges))
    .finally(() => { pending.delete(key); });
  pending.set(key, request);
  return request;
}

export function useLibraryPreviewVisible(ref: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !ref.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '160px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref, visible]);
  return visible;
}

export function useLibraryPreview(project: ProjectMeta, active: boolean, enabled: boolean) {
  const [loaded, setLoaded] = useState<{ id: string; updated: number; preview: CanvasLibraryPreview | null } | null>(null);
  const nodes = useStore(state => active && enabled ? state.nodes : null);
  const edges = useStore(state => active && enabled ? state.edges : null);
  const live = useMemo(() => nodes && edges ? canvasLibraryPreview(nodes, edges) : undefined, [nodes, edges]);
  useEffect(() => {
    if (active || !enabled) return;
    let current = true;
    const show = (value: CanvasLibraryPreview | null) => {
      if (current) setLoaded({ id: project.id, updated: project.updatedAt, preview: value });
    };
    void readPreview(project.id, project.updatedAt).then(show, () => show(null));
    return () => { current = false; };
  }, [active, enabled, project.id, project.updatedAt]);
  return active ? live : loaded?.id === project.id && loaded.updated === project.updatedAt ? loaded.preview : undefined;
}
