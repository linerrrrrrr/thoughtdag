import { useLayoutEffect } from 'react';
import { useStoreApi } from '@xyflow/react';
import type { ThoughtNode } from '../types';
import { isEditableDocument } from './document-copy';
import { nodeRect, nodesRect } from './frames';

// Keep a bounded working set around a small document canvas. Larger graphs
// continue to use React Flow's visible-node and visible-edge rendering.
export function documentScene(nodes: ThoughtNode[], edgeCount: number, project: string | null) {
  if (nodes.length > 24 || edgeCount > 64) return null;
  const visible = nodes.filter(node => !node.hidden);
  // Relative child positions cannot be compared to a world-space viewport.
  if (visible.some(node => node.parentId)) return null;
  const files = visible.filter(node => node.data.stepKind === 'file' && node.data.attachments?.some(isEditableDocument));
  const ids = files.flatMap(node => node.data.attachments!.filter(isEditableDocument).map(file => [node.id, file.id]));
  if (!ids.length || ids.length > 4) return null;
  return { key: JSON.stringify([project, ids]), bounds: nodesRect(visible)!, files: files.map(nodeRect) };
}

export function useDocumentSceneRetention(scene: ReturnType<typeof documentScene>, retained: string | null, publish: (key: string | null) => void) {
  const flow = useStoreApi();
  useLayoutEffect(() => {
    if (!scene) {
      if (retained !== null) publish(null);
      return;
    }
    let published = retained;
    const check = () => {
      const { transform: [x, y, zoom], width, height } = flow.getState();
      if (!width || !height) return;
      const left = -x / zoom, top = -y / zoom, w = width / zoom, h = height / zoom;
      const b = scene.bounds;
      // Separate entry and exit distances avoid toggling the renderer at a boundary.
      const active = published === scene.key;
      const margin = active ? 1 : 0.75;
      const near = b.x >= left - margin * w && b.y >= top - margin * h &&
        b.x + b.width <= left + (1 + margin) * w && b.y + b.height <= top + (1 + margin) * h;
      // Never start a cold offscreen document just to fill the margin.
      const next = near && (active || scene.files.every(f => f.x < left + w && f.x + f.width > left &&
        f.y < top + h && f.y + f.height > top));
      const key = next ? scene.key : null;
      if (key !== published) { published = key; publish(key); }
    };
    check();
    return flow.subscribe((s, prev) => {
      if (s.transform !== prev.transform || s.width !== prev.width || s.height !== prev.height) check();
    });
  }, [flow, scene, retained, publish]);
}
