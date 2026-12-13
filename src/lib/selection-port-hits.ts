import { useMemo } from 'react';
import { useStore as useFlowStore } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import { RESIZE_HIT_SIZE } from './resize-controls';
import type { Rect } from './frames';
import { canvasZoom, screenZoom } from './ui-scale';

// Clip only the transparent selection surfaces. The real React Flow handle
// receives the original mouse or touch event, including at overlapping ports.
function portClip(bounds: Rect, ports: Rect[], zoom: number) {
  const margin = RESIZE_HIT_SIZE / canvasZoom(zoom);
  const surface = { x: bounds.x - margin, y: bounds.y - margin,
    width: bounds.width + 2 * margin, height: bounds.height + 2 * margin };
  let parts = [surface];
  for (const port of ports) {
    if (port.x + port.width <= surface.x || port.x >= surface.x + surface.width
      || port.y + port.height <= surface.y || port.y >= surface.y + surface.height) continue;
    parts = parts.flatMap(part => {
      const right = part.x + part.width, bottom = part.y + part.height;
      const x1 = Math.max(part.x, port.x), x2 = Math.min(right, port.x + port.width);
      const y1 = Math.max(part.y, port.y), y2 = Math.min(bottom, port.y + port.height);
      if (x2 <= x1 || y2 <= y1) return [part];
      return [
        { ...part, height: y1 - part.y }, { ...part, y: y2, height: bottom - y2 },
        { x: part.x, y: y1, width: x1 - part.x, height: y2 - y1 },
        { x: x2, y: y1, width: right - x2, height: y2 - y1 },
      ].filter(rect => rect.width > 0 && rect.height > 0);
    });
  }
  if (parts[0] === surface) return undefined;
  return `path("${parts.map(r => `M${r.x - bounds.x} ${r.y - bounds.y}h${r.width}v${r.height}h${-r.width}Z`).join('') || 'M0 0Z'}")`;
}

export function useSelectionPortClips(ids: string[], enabled: boolean, bounds: Rect | null | undefined, zoom: number, includeMembers = false) {
  const members = useFlowStore(state => {
    if (!enabled || !state.nodesConnectable) return [];
    const [panX, panY, zoom] = state.transform;
    const margin = screenZoom(RESIZE_HIT_SIZE);
    return ids.flatMap(id => {
      const node = state.nodeLookup.get(id);
      if (!node || node.hidden) return [];
      const { x, y } = node.internals.positionAbsolute;
      const left = panX + x * zoom, top = panY + y * zoom;
      return left + (node.measured.width ?? 0) * zoom < -margin || left > state.width + margin
        || top + (node.measured.height ?? 0) * zoom < -margin || top > state.height + margin ? [] : [node];
    });
  }, shallow);
  const x = bounds?.x, y = bounds?.y, width = bounds?.width, height = bounds?.height;
  // Panning keeps the same canvas-space projection while these members stay visible.
  return useMemo(() => {
    const ports = members.flatMap(node => {
      if (node.connectable === false) return [];
      const origin = node.internals.positionAbsolute;
      return (node.internals.handleBounds?.source ?? []).filter(handle => handle.id?.startsWith('out-'))
        .map(handle => ({ x: origin.x + handle.x, y: origin.y + handle.y, width: handle.width, height: handle.height }));
    });
    const byMember = new Map<string, string | undefined>();
    if (!ports.length || x == null || y == null || width == null || height == null) return { byMember, surface: undefined };
    if (includeMembers) for (const node of members) {
      const { width, height } = node.measured;
      if (width && height) byMember.set(node.id, portClip({ ...node.internals.positionAbsolute, width, height }, ports, zoom));
    }
    return { byMember, surface: portClip({ x, y, width, height }, ports, zoom) };
  }, [members, x, y, width, height, zoom, includeMembers]);
}
