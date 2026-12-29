import { useLayoutEffect, useState } from 'react';
import { SHAPE_CORNER_HIT } from './canvas-dimensions';
import { browserZoom } from './ui-scale';

type Obstacle = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
type ScreenRect = { left: number; top: number; width: number; height: number };
const chromeSelector = [
  '[data-content-palette]', '[data-timeline-bar]', '[data-continue-pill]', '.react-flow__controls', '.react-flow__minimap',
  '[data-top-toolbar]', '[data-project-switcher]', '[data-selection-target-control]',
  '[data-selection-properties]', '[data-research-panel]', '[data-focus-panel]',
].join(',');

/** Match the pad's page coordinates. Panning and node measurements only move the anchor. */
export function useSelectionPadObstacles(pane: HTMLElement | null | undefined) {
  const scale = browserZoom.getState();
  const [obstacles, setObstacles] = useState<Obstacle[]>([]);
  useLayoutEffect(() => {
    const workspace = pane?.closest('[data-canvas-workspace]');
    if (!pane || !workspace) return;
    let elements: Element[] = [];
    const measure = () => {
      const origin = pane.getBoundingClientRect();
      setObstacles(elements.map(element => element.getBoundingClientRect())
        .filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => ({ left: (rect.left - origin.left) / scale, right: (rect.right - origin.left) / scale,
          top: (rect.top - origin.top) / scale, bottom: (rect.bottom - origin.top) / scale })));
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
  }, [pane, scale]);
  return pane ? obstacles : [];
}

// Try only hand-reachable positions around the preferred corner, nearest first.
// The number of candidates is fixed even for a marquee containing thousands of nodes.
const offsets = [0, -8, 8, -16, 16, -32, 32, -48, 48, -64, 64, -80, 80, -96, 96];
const nearbyOffsets = offsets.flatMap(x => offsets.map(y => ({ x, y, distance: Math.hypot(x, y) })))
  .filter(point => point.distance > 0 && point.distance <= 96)
  .sort((a, b) => a.distance - b.distance);

export function avoidSelectionEdges(anchor: Point, width: number, height: number, size: number, gap: number,
  obstacles: readonly Obstacle[], boundary: ScreenRect, members: readonly ScreenRect[]): Point {
  const edgeReach = SHAPE_CORNER_HIT / 2;
  const local: Obstacle[] = [];
  const nearby = { left: anchor.x - 96, right: anchor.x + size + 96, top: anchor.y - 96, bottom: anchor.y + size + 96 };
  const add = (left: number, top: number, right: number, bottom: number) => {
    if (left <= nearby.right && right >= nearby.left && top <= nearby.bottom && bottom >= nearby.top) {
      local.push({ left, top, right, bottom });
    }
  };
  const addEdges = ({ left, top, width: w, height: h }: ScreenRect) => {
    const right = left + w, bottom = top + h;
    if (left - edgeReach > nearby.right || right + edgeReach < nearby.left || top - edgeReach > nearby.bottom || bottom + edgeReach < nearby.top) return;
    add(left - edgeReach, top - edgeReach, left + edgeReach, bottom + edgeReach);
    add(right - edgeReach, top - edgeReach, right + edgeReach, bottom + edgeReach);
    add(left - edgeReach, top - edgeReach, right + edgeReach, top + edgeReach);
    add(left - edgeReach, bottom - edgeReach, right + edgeReach, bottom + edgeReach);
  };
  const blocked = (list: readonly Obstacle[], x: number, y: number, space = 0) => list.some(rect =>
    x < rect.right + space && x + size > rect.left - space && y < rect.bottom + space && y + size > rect.top - space);
  addEdges(boundary);
  members.forEach(addEdges);
  if (!blocked(local, anchor.x, anchor.y)) return anchor;
  for (const offset of nearbyOffsets) {
    const x = anchor.x + offset.x, y = anchor.y + offset.y;
    if (x < gap || y < gap || x + size + gap > width || y + size + gap > height) continue;
    if (!blocked(local, x, y) && !blocked(obstacles, x, y, gap)) return { x, y };
  }
  return anchor;
}
