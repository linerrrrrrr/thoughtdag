import { useLayoutEffect, useState } from 'react';

type Obstacle = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
const chromeSelector = [
  '[data-content-palette]', '[data-timeline-bar]', '.react-flow__controls', '.react-flow__minimap',
  '[data-top-toolbar]', '[data-project-switcher]', '[data-selection-target-control]',
  '[data-selection-properties]', '[data-focus-panel]',
].join(',');

/** Cache screen-space chrome bounds. Panning and node measurements only move the anchor. */
export function useSelectionSizeObstacles(pane: HTMLElement | null | undefined) {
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
export function placeSelectionSizeControl(anchor: Point, viewportWidth: number, viewportHeight: number,
  control: { width: number; height: number }, gap: number, obstacles: Obstacle[]): Point {
  const right = Math.max(gap, viewportWidth - control.width - gap);
  const bottom = Math.max(gap, viewportHeight - control.height - gap);
  const origin = { x: Math.max(gap, Math.min(right, anchor.x)), y: Math.max(gap, Math.min(bottom, anchor.y)) };
  const overlap = (x: number, y: number) => obstacles.reduce((area, rect) => area
    + Math.max(0, Math.min(x + control.width, rect.right + gap) - Math.max(x, rect.left - gap))
    * Math.max(0, Math.min(y + control.height, rect.bottom + gap) - Math.max(y, rect.top - gap)), 0);
  let best = origin;
  let leastOverlap = overlap(origin.x, origin.y);
  let bestDistance = (origin.x - anchor.x) ** 2 + (origin.y - anchor.y) ** 2;
  if (!leastOverlap) return best;
  const xs = new Set([origin.x, gap, right]), ys = new Set([origin.y, gap, bottom]);
  for (const rect of obstacles) {
    xs.add(rect.left - control.width - gap).add(rect.right + gap);
    ys.add(rect.top - control.height - gap).add(rect.bottom + gap);
  }
  for (const x of xs) {
    if (x < gap || x > right) continue;
    for (const y of ys) {
      if (y < gap || y > bottom) continue;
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
