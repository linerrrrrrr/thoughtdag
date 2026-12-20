import { flushSync } from 'react-dom';
import { useStore } from '../store';
import { useCanvasEditing, type SelectionRegionMode } from './canvas-editing';
import type { ThoughtNode } from '../types';
import type { SelectionRegion, SelectionTarget } from './canvas-selection';
import { alignmentAxes, alignmentCandidates, alignmentGuides, alignmentValue, sameAlignmentCoordinate, type AlignmentPair, type Point } from './canvas-alignment';
import { canvasPoint, movingWithChildren, translateMovingNodes, type CanvasFlowStore } from './canvas-alignment-scene';
import { openAlignmentGesture } from './canvas-geometry-interaction';
import { beginSelectionMove, type GroupOffset } from './selection-move';
import { deferCanvasAutosave } from './persistence';

const zero: Point = { x: 0, y: 0 };

export function startCanvasMove(options: {
  flow: CanvasFlowStore;
  roots: string[];
  anchor: ThoughtNode;
  pointer: Point;
  threshold: number;
  held: boolean;
  grid?: [number, number];
  region: SelectionRegion | null;
  regionMode: SelectionRegionMode;
  target: SelectionTarget;
  projectPositions?: (offset: GroupOffset | null) => void;
  finish: (cancel: boolean, engaged: boolean) => void;
}) {
  const { flow, anchor, grid, region, regionMode, target } = options;
  const graph = useStore.getState();
  const moving = movingWithChildren(graph.nodes, new Set(options.roots));
  const originals = graph.nodes.filter(node => moving.has(node.id));
  if (!originals.length) return;
  let input = options.pointer;
  let current = canvasPoint(flow.getState(), input);
  let origin = current;
  let engaged = options.threshold === 0;
  let assist = options.held;
  let offset = zero, segment = zero;
  let incrementalGrid = false;
  let pair: AlignmentPair = {};
  let released: { pair: AlignmentPair; revision: number; since: Point } | undefined;
  let preview: ReturnType<typeof beginSelectionMove> | undefined;
  const owner = openAlignmentGesture({ flow, originals, kind: 'move', assist: setAssist, refresh, finish });
  if (!owner) return;
  const resumeAutosave = deferCanvasAutosave();

  function paint(next: Point) {
    if (!owner || next.x === offset.x && next.y === offset.y) return;
    offset = next;
    const live = useStore.getState();
    preview ??= beginSelectionMove(owner.root, originals, live, options.projectPositions);
    // Boundary paths use React state while translated nodes use the DOM.
    // Present both before the pointer frame can be painted.
    flushSync(() => preview!.paint(next.x, next.y));
  }
  function solve() {
    if (!owner) return;
    const delta = { x: current.x - origin.x, y: current.y - origin.y };
    const natural = { x: segment.x + delta.x, y: segment.y + delta.y };
    if (grid) for (const [i, axis] of alignmentAxes.entries()) {
      const step = grid[i];
      const basis = incrementalGrid ? 0 : anchor.position[axis];
      natural[axis] = segment[axis] + Math.round((basis + delta[axis]) / step) * step - basis;
    }
    if (!assist) { paint(natural); return; }
    const scene = owner.scene.read(useStore.getState().nodes);
    const group = scene.group;
    owner.observeScene();
    if (!group) { paint(natural); pair = {}; owner.publish(null, []); return; }
    if (released?.revision === scene.revision && current.x === released.since.x && current.y === released.since.y) {
      pair = released.pair;
    } else {
      released = undefined;
      const raw = { ...group, x: group.x + segment.x + delta.x, y: group.y + segment.y + delta.y };
      const candidates = alignmentCandidates({ rect: raw }, scene.index, scene.scale, pair);
      pair = {};
      const next = { ...natural };
      for (const axis of alignmentAxes) {
        for (const item of candidates[axis]) {
          const correction = item.value - alignmentValue(group, item);
          if (!sameAlignmentCoordinate(alignmentValue({ ...group, [axis]: group[axis] + correction }, item), item.value, scene.scale)) continue;
          pair[axis] = item;
          next[axis] = correction;
          break;
        }
      }
      paint(next);
    }
    owner.publish(null, alignmentGuides(pair, { ...group, x: group.x + offset.x, y: group.y + offset.y }, scene.objects, scene.scale));
  }
  function setAssist(held: boolean) {
    if (!owner || assist === held) return;
    assist = held;
    if (!engaged) return;
    if (held) solve();
    else {
      const scene = owner.scene.read(useStore.getState().nodes);
      released = { pair, revision: scene.revision, since: current };
      pair = {};
      origin = current;
      segment = offset;
      incrementalGrid = true;
      owner.publish(null, []);
    }
  }
  function step(pointer: Point, force = false) {
    if (!owner?.owns()) return;
    const next = canvasPoint(flow.getState(), pointer);
    input = pointer;
    if (!force && next.x === current.x && next.y === current.y) return;
    current = next;
    if (!engaged && Math.hypot(pointer.x - options.pointer.x, pointer.y - options.pointer.y) < options.threshold) return;
    engaged = true;
    solve();
  }
  function refresh(cameraMoved: boolean) {
    if (!owner || !engaged) return;
    if (cameraMoved) { step(input, true); return; }
    if (!assist || !pair.x && !pair.y) return;
    const scene = owner.scene.read(useStore.getState().nodes, true);
    const group = scene.group;
    const guides = group ? alignmentGuides(pair, { ...group, x: group.x + offset.x, y: group.y + offset.y }, scene.objects, scene.scale) : [];
    pair = Object.fromEntries(guides.map(guide => [guide.axis, pair[guide.axis]]));
    owner.publish(null, guides);
  }
  function finish(cancel: boolean) {
    if (!owner?.owns()) return;
    owner.close();
    resumeAutosave();
    const editing = useCanvasEditing.getState();
    if (cancel) {
      preview?.clear();
      if (region && !editing.selectionRegion) {
        editing.setSelectionRegion(region, regionMode);
        editing.setSelectionTarget(target);
      }
    } else if (offset.x || offset.y) {
      flushSync(() => {
        const graph = useStore.getState();
        graph.pushHistory();
        if (region && editing.selectionRegion === region && regionMode === 'editing') {
          const rect = region.rect;
          editing.setSelectionRegion({ ...region, rect: { ...rect, x: rect.x + offset.x, y: rect.y + offset.y } }, editing.selectionRegionMode);
        }
        preview?.clear();
        graph.setNodes(translateMovingNodes(graph.nodes, moving, offset));
        graph.pushHistory();
      });
    } else preview?.clear();
    options.finish(cancel, engaged);
  }
  if (engaged && assist) solve();
  return { step, finish, get engaged() { return engaged; } };
}
