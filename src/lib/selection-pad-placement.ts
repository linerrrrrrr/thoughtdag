import { useLayoutEffect, useState } from 'react';

type Obstacle = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
const chromeSelector = [
  '[data-content-palette]', '[data-timeline-bar]', '.react-flow__controls', '.react-flow__minimap',
  '[data-top-toolbar]', '[data-project-switcher]', '[data-selection-target-control]',
  '[data-selection-properties]', '[data-focus-panel]',
].join(',');

/** Cache screen-space chrome bounds. Panning and node measurements only move the anchor. */
export function useSelectionPadObstacles(pane: HTMLElement | null | undefined) {
  const [obstacles, setObstacles] = useState<Obstacle[]>([]);
  useLayoutEffect(() => {
    const workspace = pane?.closest('[data-canvas-workspace]');
    if (!pane || !workspace) return;
    let elements: Element[] = [];
    const measure = () => {
      const origin = pane.getBoundingClientRect();
      setObstacles(elements.map(element => element.getBoundingClientRect())
        .filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => ({ left: rect.left - origin.left, right: rect.right - origin.left,
          top: rect.top - origin.top, bottom: rect.bottom - origin.top })));
    };
    const sizes = new ResizeObserver(measure);
    const changes = new MutationObserver(records => {
      if (records.some(record => record.type === 'childList')) track();
      else measure();
    });
    const track = () => {
      sizes.disconnect();
      changes.disconnect();
      elements = [...workspace.querySelectorAll(chromeSelector)];
      // Inspect direct overlay mounts, including the delayed inspector. Never
      // subscribe to the graph subtree or its per-frame viewport transform.
      for (const host of [workspace, pane.closest('.react-flow'), pane.parentElement]) {
        if (host) changes.observe(host, { childList: true });
      }
      sizes.observe(pane);
      for (const element of elements) {
        sizes.observe(element);
        changes.observe(element, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
      }
      measure();
    };
    track();
    return () => { sizes.disconnect(); changes.disconnect(); };
  }, [pane]);
  return pane ? obstacles : [];
}

/** The nearest clear point lies on the anchor's axis or an obstacle's padded edge. */
export function placeSelectionPad(anchor: Point, width: number, height: number, size: number, gap: number, obstacles: Obstacle[]): Point {
  const overlap = (x: number, y: number) => obstacles.reduce((area, rect) => area
    + Math.max(0, Math.min(x + size, rect.right + gap) - Math.max(x, rect.left - gap))
    * Math.max(0, Math.min(y + size, rect.bottom + gap) - Math.max(y, rect.top - gap)), 0);
  let best = anchor;
  let leastOverlap = overlap(anchor.x, anchor.y);
  let bestDistance = 0;
  if (!leastOverlap) return best;
  const xs = new Set([anchor.x, gap, width - size - gap]), ys = new Set([anchor.y, gap, height - size - gap]);
  for (const rect of obstacles) {
    xs.add(rect.left - size - gap).add(rect.right + gap);
    ys.add(rect.top - size - gap).add(rect.bottom + gap);
  }
  for (const x of xs) {
    if (x < gap || x + size + gap > width) continue;
    for (const y of ys) {
      if (y < gap || y + size + gap > height) continue;
      const covered = overlap(x, y);
      const distance = (x - anchor.x) ** 2 + (y - anchor.y) ** 2;
      if (covered < leastOverlap || (covered === leastOverlap && distance < bestDistance)) {
        best = { x, y };
        leastOverlap = covered;
        bestDistance = distance;
      }
    }
  }
  return best;
}
