import { flushSync } from 'react-dom';
import { useStore } from '../store';
import type { ThoughtNode } from '../types';
import { canvasPoint, type CanvasFlowStore } from './canvas-alignment-scene';
import { type Point } from './canvas-alignment';
import { createResizeAlignment } from './canvas-resize-alignment';
import { openAlignmentGesture } from './canvas-geometry-interaction';
import { createResizeGesture, renderResizeNodes } from './node-geometry';
import type { ResizeEdge } from './resize-controls';

const zero: Point = { x: 0, y: 0 };

export function resizePointerSamples(event: PointerEvent): Point[] {
  const samples = event.getCoalescedEvents?.() ?? [];
  return [...samples, event].map(sample => ({ x: sample.clientX, y: sample.clientY }));
}

export function startCanvasResize(options: {
  flow: CanvasFlowStore;
  originals: ThoughtNode[];
  overviewIds?: ReadonlySet<string>;
  edge: ResizeEdge;
  primaryId: string;
  grid?: [number, number];
  pointer?: Point;
  onEngage?: () => void;
  flushInput?: () => void;
  finish: (cancel: boolean) => void;
}) {
  const { flow, originals, overviewIds, edge, grid, pointer } = options;
  const main = originals.find(node => node.id === options.primaryId);
  if (!main) return;
  const state = flow.getState();
  const geometry = createResizeGesture(originals, edge, overviewIds);
  const parent = main.parentId ? state.nodeLookup.get(main.parentId)?.internals.positionAbsolute : undefined;
  const resize = createResizeAlignment(geometry, main, parent ?? zero, undefined, !pointer);
  const ids = new Set(originals.map(node => node.id));
  let origin = pointer ? canvasPoint(state, pointer) : zero;
  let current = origin;
  let last = zero;
  let quantized = zero;
  let gridSize = geometry.initial.get(main.id)!;
  let lastPointer = pointer;
  let incrementalGrid = false;
  let engaged = false;
  let assist = false;
  const owner = openAlignmentGesture({ flow, originals, kind: 'resize', assist: setAssist, refresh, finish });
  if (!owner) return;
  const { x, y } = geometry.axes;
  const projection = () => {
    const graph = useStore.getState();
    const live = new Map(graph.nodes.filter(node => ids.has(node.id)).map(node => [node.id, node]));
    if (!live.has(main.id)) { finish(true); return; }
    const scene = assist ? owner.scene.read(graph.nodes) : undefined;
    if (scene) owner.observeScene();
    return resize.batch(live, scene);
  };
  function publish(result?: ReturnType<typeof resize.apply>) {
    if (result) owner?.publish(result.sizes, result.guides);
  }

  function setAssist(held: boolean) {
    if (!owner?.owns() || assist === held) return;
    // The pad integrates elapsed motion using the preceding modifier state.
    options.flushInput?.();
    assist = held;
    if (!engaged) return;
    if (held) publish(projection()?.(zero, zero));
    else {
      resize.rebase(owner.scene.read(useStore.getState().nodes).revision);
      origin = current;
      last = quantized = zero;
      incrementalGrid = true;
      gridSize = resize.sizes.get(main!.id)!;
      owner.publish(resize.sizes, []);
    }
  }

  function step(point: Point, state: ReturnType<typeof flow.getState>, bounds: DOMRect | undefined) {
    if (!pointer) return;
    lastPointer = point;
    if (!engaged && Math.hypot(point.x - pointer.x, point.y - pointer.y) < 3) return;
    current = canvasPoint(state, point, bounds);
    const travel = { x: x ? current.x - origin.x : 0, y: y ? current.y - origin.y : 0 };
    const raw = { x: travel.x - last.x, y: travel.y - last.y };
    if (!raw.x && !raw.y) return;
    if (!engaged) {
      engaged = true;
      options.onEngage?.();
    }
    const size = incrementalGrid ? { width: 0, height: 0 } : gridSize;
    const next = grid ? {
      x: x && travel.x ? x * (Math.round((size.width + x * travel.x) / grid[0]) * grid[0] - size.width) : 0,
      y: y && travel.y ? y * (Math.round((size.height + y * travel.y) / grid[1]) * grid[1] - size.height) : 0,
    } : travel;
    const natural = { x: next.x - quantized.x, y: next.y - quantized.y };
    last = travel;
    quantized = next;
    return { raw, natural };
  }

  function samples(points: Point[]) {
    if (!owner?.owns() || !pointer) return;
    const state = flow.getState();
    const bounds = state.domNode?.getBoundingClientRect();
    // Preserve reversals at size limits while reading the graph and layout
    // once per event. No intermediate sample is painted.
    let project;
    let latest;
    for (const point of points) {
      const input = step(point, state, bounds);
      if (!input) continue;
      project ??= projection();
      if (!project) return;
      latest = project(input.raw, input.natural);
    }
    publish(latest);
  }

  function refresh(cameraMoved: boolean) {
    if (!owner || !engaged) return;
    if (cameraMoved && lastPointer) { samples([lastPointer]); return; }
    if (!assist) return;
    const scene = owner.scene.read(useStore.getState().nodes, true);
    const element = [...owner.root.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')].find(node => node.dataset.id === main!.id);
    const bounds = element?.getBoundingClientRect();
    const point = bounds && canvasPoint(flow.getState(), bounds);
    const actual = bounds && point && { ...point, width: bounds.width / scene.scale, height: bounds.height / scene.scale };
    owner.publish(resize.sizes, resize.validate(scene, actual));
  }

  function finish(cancel: boolean) {
    if (!owner?.owns()) return;
    if (!cancel) options.flushInput?.();
    const commit = () => {
      owner.close();
      const graph = useStore.getState();
      if (!cancel && engaged) {
        const nodes = renderResizeNodes(graph.nodes, resize.sizes);
        if (nodes !== graph.nodes) {
          graph.pushHistory();
          graph.setNodes(nodes);
          graph.pushHistory();
        }
      }
      options.finish(cancel);
    };
    if (cancel) commit(); else flushSync(commit);
  }

  return { samples, finish, padStep(dx: number, dy: number, direction: Point) {
    if (!owner.owns() || !dx && !dy) return;
    engaged = true;
    const input = { x: dx, y: dy };
    publish(projection()?.(input, input, direction));
  } };
}
