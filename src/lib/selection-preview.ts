import { selectionMoveRoots, targetIds, type SelectionRegion, type SelectionTarget } from './canvas-selection';
import { canvasZoom } from './ui-scale';

export function selectionHits(region: SelectionRegion, target: SelectionTarget) {
  return targetIds({ nodes: region.nodeIds, frames: region.frameIds, edges: region.edgeIds }, target);
}

/** Paint only membership changes. The graph, inspector and history do not subscribe. */
export function selectionPreview(root: Element, target: SelectionTarget, zoom: number) {
  const selector = target === 'edges' ? '.react-flow__edge' : '.react-flow__node';
  const marked = new Map<string, HTMLElement | SVGElement>();
  const unmark = (element: HTMLElement | SVGElement) => {
    element.removeAttribute('data-selection-preview');
    if (target === 'edges') element.style.removeProperty('--canvas-selection-preview-stroke');
  };
  let frame = 0;
  const clear = () => {
    cancelAnimationFrame(frame);
    root.removeAttribute('data-previewing-selection');
    for (const element of marked.values()) unmark(element);
    marked.clear();
  };
  return {
    update(region: SelectionRegion) {
      root.toggleAttribute('data-previewing-selection', true);
      const hits = new Set(target === 'edges' ? region.edgeIds
        : selectionMoveRoots({ nodes: region.nodeIds, frames: region.frameIds }, target));
      for (const [id, element] of marked) {
        if (hits.has(id) && element.isConnected) continue;
        unmark(element);
        marked.delete(id);
      }
      for (const id of hits) {
        if (marked.has(id)) continue;
        const element = root.querySelector<HTMLElement | SVGElement>(selector + '[data-id="' + CSS.escape(id) + '"]');
        if (element) {
          if (target === 'edges') element.style.setProperty('--canvas-selection-preview-stroke', 2 / canvasZoom(zoom) + 'px');
          element.setAttribute('data-selection-preview', '');
          marked.set(id, element);
        }
      }
    },
    schedule(paint: () => void) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    },
    clear,
  };
}
