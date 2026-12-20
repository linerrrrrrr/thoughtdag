import type { ReactFlowState, useStoreApi } from '@xyflow/react';
import type { ThoughtNode } from '../types';
import { alignmentBounds, alignmentInViewport, equalRect, indexAlignmentObjects, validAlignmentRect, type AlignmentObject, type Point } from './canvas-alignment';
import { isFrameNode, type Rect } from './frames';
import { pixelDimension } from './node-content-height';

export type CanvasFlowStore = ReturnType<typeof useStoreApi<ThoughtNode>>;
type FlowState = ReactFlowState<ThoughtNode>;

export function clientPoint(event: Pick<MouseEvent, 'clientX' | 'clientY'> | TouchEvent): Point | undefined {
  const point = 'changedTouches' in event ? event.changedTouches[0] : event;
  if (point) return { x: point.clientX, y: point.clientY };
}

export function canvasPoint(flow: FlowState, point: Point): Point {
  const bounds = flow.domNode?.getBoundingClientRect();
  const [x, y, scale] = flow.transform;
  return { x: (point.x - (bounds?.left ?? 0) - x) / scale, y: (point.y - (bounds?.top ?? 0) - y) / scale };
}

export function movingWithChildren(nodes: ThoughtNode[], moving: Set<string>) {
  if (!nodes.some(node => node.parentId)) return moving;
  const parents = new Map(nodes.map(node => [node.id, node.parentId]));
  const all = new Set(moving);
  for (const node of nodes) {
    const seen = new Set([node.id]);
    for (let parent = node.parentId; parent && !seen.has(parent); parent = parents.get(parent)) {
      if (moving.has(parent)) { all.add(node.id); break; }
      seen.add(parent);
    }
  }
  return all;
}

export function translateMovingNodes(nodes: ThoughtNode[], ids: ReadonlySet<string>, { x, y }: Point) {
  if ((!x && !y) || !Number.isFinite(x) || !Number.isFinite(y)) return nodes;
  return nodes.map(node => ids.has(node.id) && !(node.parentId && ids.has(node.parentId))
    ? { ...node, position: { x: node.position.x + x, y: node.position.y + y } } : node);
}

/** World positions for persisted owner-relative geometry. React Flow can
 * display a parent's translation without changing a child's local position. */
export function canvasNodePositions(nodes: ThoughtNode[]) {
  const positions = new Map<string, Point>();
  const byId = new Map(nodes.map(node => [node.id, node]));
  function world(node: ThoughtNode, visiting: Set<string>): Point {
    const cached = positions.get(node.id);
    if (cached) return cached;
    const parent = node.parentId && byId.get(node.parentId);
    const [ox, oy] = node.origin ?? [0, 0];
    let point = node.position;
    if (parent && !visiting.has(parent.id) || ox || oy) {
      visiting.add(node.id);
      const origin = parent && !visiting.has(parent.id) ? world(parent, visiting) : { x: 0, y: 0 };
      point = { x: node.position.x + origin.x - ox * (pixelDimension(node.width) ?? pixelDimension(node.measured?.width) ?? 0),
        y: node.position.y + origin.y - oy * (pixelDimension(node.height) ?? pixelDimension(node.measured?.height) ?? 0) };
      visiting.delete(node.id);
    }
    positions.set(node.id, point);
    return point;
  }
  for (const node of nodes) world(node, new Set());
  return positions;
}

function visibleViewport(root: HTMLElement, [x, y, z]: FlowState['transform']): Rect {
  const bounds = root.getBoundingClientRect();
  const panel = root.ownerDocument.querySelector('[data-edge-inspector], [data-focus-panel]')?.getBoundingClientRect();
  const right = panel && panel.left > bounds.left && panel.height > bounds.height / 2 ? Math.min(bounds.right, panel.left) : bounds.right;
  return { x: -x / z, y: -y / z, width: (right - bounds.left) / z, height: bounds.height / z };
}

/** Measurements cached per input while resolving and verifying constraints. */
export function createAlignmentScene(flow: CanvasFlowStore, root: HTMLElement, members: ReadonlySet<string>) {
  let previous: AlignmentObject[] = [];
  let previousById = new Map<string, AlignmentObject>();
  let index = indexAlignmentObjects(previous);
  let previousGroup: Rect | undefined;
  let elements = new Map<string, HTMLElement>();
  const sizes = new WeakMap<HTMLElement, Pick<Rect, 'width' | 'height'>>();
  let observed = false;
  let boxes: Map<string, Rect> | undefined;
  let cachedNodes: ThoughtNode[] | undefined;
  let cachedLookup: FlowState['nodeLookup'] | undefined;
  let cachedTransform: FlowState['transform'] | undefined;
  let revision = 0;
  const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
    for (const { target } of entries) sizes.delete(target as HTMLElement);
    boxes = undefined;
    onChange?.();
  });
  let onChange: (() => void) | undefined;

  function read(nodes: ThoughtNode[], force = false) {
    const state = flow.getState();
    const scale = state.transform[2];
    const viewport = visibleViewport(root, state.transform);
    if (!Number.isFinite(scale) || scale <= 0 || !validAlignmentRect(viewport)) {
      return { objects: [], index: indexAlignmentObjects([]), scale, revision, group: undefined };
    }
    if (force || !boxes || cachedNodes !== nodes || cachedLookup !== state.nodeLookup || cachedTransform !== state.transform) {
      const byId = new Map(nodes.map(node => [node.id, node]));
      const nextElements = new Map(Array.from(root.querySelectorAll<HTMLElement>('.react-flow__node[data-id]'), element => [element.dataset.id!, element]));
      if (observed) {
        for (const [id, element] of elements) if (nextElements.get(id) !== element) watch?.unobserve(element);
        for (const [id, element] of nextElements) if (elements.get(id) !== element) watch?.observe(element);
      }
      elements = nextElements;
      const origin = (node: ThoughtNode) => node.origin ?? state.nodeOrigin;
      const next = new Map<string, Rect>();
      const visit = (node: ThoughtNode, visiting = new Set<string>()): Rect | undefined => {
        const ready = next.get(node.id);
        if (ready) return ready;
        if (visiting.has(node.id)) return;
        visiting.add(node.id);
        const internal = state.nodeLookup.get(node.id);
        const element = elements.get(node.id);
        // React Flow rounds offsetWidth/offsetHeight. Use the painted border box
        // when mounted so fractional anchors stay exact at any CSS zoom.
        let measured = element && sizes.get(element);
        if (element && !measured) {
          const bounds = element.getBoundingClientRect();
          measured = { width: bounds.width / scale, height: bounds.height / scale };
          sizes.set(element, measured);
        }
        const width = measured?.width ?? pixelDimension(internal?.measured.width ?? node.measured?.width);
        const height = measured?.height ?? pixelDimension(internal?.measured.height ?? node.measured?.height);
        const parent = node.parentId ? byId.get(node.parentId) : undefined;
        const parentRect = parent && visit(parent, visiting);
        if (!width || !height || parent && !parentRect) return;
        const [ox, oy] = origin(node);
        const rect = { x: node.position.x + (parentRect?.x ?? 0) - ox * width,
          y: node.position.y + (parentRect?.y ?? 0) - oy * height, width, height };
        if (!validAlignmentRect(rect)) return;
        next.set(node.id, rect);
        return rect;
      };
      for (const node of nodes) if (!node.hidden && !state.nodeLookup.get(node.id)?.hidden) visit(node);
      boxes = next;
      cachedNodes = nodes;
      cachedLookup = state.nodeLookup;
      cachedTransform = state.transform;
    }
    const measured = boxes;
    const objects = nodes.flatMap(node => {
      const rect = measured.get(node.id);
      return rect && !members.has(node.id) && !node.hidden && !state.nodeLookup.get(node.id)?.hidden && alignmentInViewport(rect, viewport, scale)
        ? [{ id: node.id, rect, frame: isFrameNode(node) }] : [];
    });
    const group = alignmentBounds(nodes.flatMap(node => {
      const rect = measured.get(node.id);
      return rect && members.has(node.id) && !node.hidden && !state.nodeLookup.get(node.id)?.hidden ? [rect] : [];
    }));
    if (objects.length !== previous.length || objects.some(item => {
      const before = previousById.get(item.id);
      return !before || before.frame !== item.frame || !equalRect(item.rect, before.rect);
    })) {
      revision++;
      previous = objects;
      previousById = new Map(objects.map(item => [item.id, item]));
      index = indexAlignmentObjects(objects);
    }
    if (group && previousGroup ? !equalRect(group, previousGroup) : group !== previousGroup) {
      revision++;
      previousGroup = group;
    }
    return { objects: previous, index, scale, revision, group };
  }

  return {
    read,
    observe(callback: () => void) {
      onChange = callback;
      if (observed) return;
      observed = true;
      for (const element of elements.values()) watch?.observe(element);
    },
    dispose: () => watch?.disconnect(),
  };
}
