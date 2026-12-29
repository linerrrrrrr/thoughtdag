import type { ReactFlowInstance, Viewport } from '@xyflow/react';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { ThoughtNode } from '../types';
import { nodeRect, type Rect } from './frames';
import { effectiveNodeGeometry } from './node-geometry';
import { panelShift } from './panel-shift';
import { motionDuration } from './motion';
import { semanticZoomSnapshot } from './semantic-zoom-state';
import { canvasZoom, uiToScreen } from './ui-scale';
import { useUiStore } from './ui-store';

type Camera = Pick<ReactFlowInstance, 'getViewport' | 'setViewport'>;
const flights = new WeakMap<HTMLElement, symbol>();
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

function arrival(canvas: HTMLElement, node: ThoughtNode, rect: Rect, zoom: number): Viewport {
  const pane = canvas.getBoundingClientRect();
  const gap = uiToScreen(16);
  const workspace = canvas.closest('[data-canvas-pane]');
  const header = workspace?.querySelector('[data-canvas-header]')?.getBoundingClientRect();
  const palette = workspace?.querySelector('[data-content-palette]')?.getBoundingClientRect();
  const left = Math.max(0, (palette?.right ?? pane.left) - pane.left) + gap;
  const top = Math.max(0, (header?.bottom ?? pane.top) - pane.top) + gap;
  const width = pane.width - panelShift(node.id);
  // Keep the reading origin reachable when the whole card cannot fit.
  return {
    x: Math.max((width - rect.width * zoom) / 2, Math.min(width / 2, left)) - rect.x * zoom,
    y: Math.max((pane.height - rect.height * zoom) / 2, Math.min(pane.height / 2, top)) - rect.y * zoom,
    zoom,
  };
}

/** A delayed automatic fit or focus must yield even to a small user move. */
export function viewportUnchanged(flow: Pick<Camera, 'getViewport'> | null, start: Viewport | undefined) {
  const view = flow?.getViewport();
  return view?.x === start?.x && view?.y === start?.y && view?.zoom === start?.zoom;
}

function atTarget(flow: Camera, target: Viewport) {
  const current = flow.getViewport();
  return Math.abs(current.zoom - target.zoom) < 0.0001
    && Math.abs(current.x - target.x) < 1 && Math.abs(current.y - target.y) < 1;
}

/** Explicit navigation keeps the requested zoom. Node creation has a separate writing anchor. */
export async function locateCanvasNode(flow: Camera, id: string, { zoom = flow.getViewport().zoom, duration = 350 } = {}) {
  const travel = motionDuration(duration);
  const canvas = document.querySelector<HTMLElement>('.react-flow');
  const lookup = () => useStore.getState().nodes.find(node => node.id === id);
  const node = lookup();
  if (!canvas || !node) return false;
  const project = useProjects.getState().activeId;
  const flight = Symbol();
  flights.set(canvas, flight);
  const current = () => flights.get(canvas) === flight && canvas.isConnected && useProjects.getState().activeId === project;
  const changesZoom = flow.getViewport().zoom !== zoom;
  const revealsBody = changesZoom && canvas.dataset.zoomTier !== 'work'
    && semanticZoomSnapshot(canvasZoom(zoom)).tier === 'work'
    && !node.data.detailLevel && useUiStore.getState().canvasDetail === 'auto' && !node.data.isCollapsed;
  const rect = revealsBody ? { ...node.position, ...effectiveNodeGeometry(node) } : nodeRect(node);
  const target = arrival(canvas, node, rect, zoom);
  if (!await flow.setViewport(target, { duration: travel }) || !current() || !atTarget(flow, target)) return false;
  if (!changesZoom) return !!lookup();

  // Natural height is only known after the projected card and reading scale settle.
  // Give up the correction on a new command or pan. Never follow future edits.
  const deadline = performance.now() + 600;
  do {
    await nextFrame();
    if (!current() || !atTarget(flow, target)) return false;
    if (performance.now() > deadline) return !!lookup();
  } while (canvas.hasAttribute('data-reading-zoom-pending'));
  await nextFrame();
  const settled = lookup();
  if (!settled || !current() || !atTarget(flow, target)) return false;
  const final = arrival(canvas, settled, nodeRect(settled), zoom);
  if (!atTarget(flow, final)) {
    await flow.setViewport(final, { duration: Math.min(travel, 120) });
  }
  return current() && atTarget(flow, final) && !!lookup();
}
