import { useLayoutEffect } from 'react';

/**
 * Publish a cross-object state on its own viewport, once per transition.
 * Each attribute has a single owner. No document listeners or descendant scans:
 * otherwise focusing a local field can invalidate every node on the canvas.
 */
export function useCanvasStateAttribute(root: HTMLElement | null, name: `data-${string}`, value: string | boolean) {
  useLayoutEffect(() => {
    if (!root || value === false) return;
    root.setAttribute(name, value === true ? '' : value);
    return () => root.removeAttribute(name);
  }, [root, name, value]);
}
