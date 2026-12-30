import type { ThoughtEdge, ThoughtNode } from '../types';
import { sideAnchorOffset } from './canvas-dimensions';
import { LAYOUT_V_GAP } from './constants';
export { sideAnchorOffset } from './canvas-dimensions';
import type { ConnectionLayout } from './connection-layout-preferences';
import { referenceRangeHandle } from './graph';
import { isOverviewRulerHandle, rulerDisplay, resolveRulerHandle, rulerGeometry, type OverviewRulerTick } from './overview-ruler';
import { chapterLabels, rulerGlyph } from './ruler-glyph';
import { canvasRulerTicks } from './ruler-ports';
import { rulerDesign } from './ruler-design';
import { getRulerAppearance, type RulerAppearance } from './overview-ruler-style';
import { selectPortPair } from './edge-port-selection';
import { normalizeEdgeRoutingSettings, resolveEdgeRoute, type Card, type EdgeRoutingSettings } from './edge-path-geometry';
import { pixelDimension } from './node-content-height';

export type LayoutDirection = 'horizontal' | 'vertical';
export type AnchorSide = 'top' | 'right' | 'bottom' | 'left';

export interface EdgeAnchors {
  sourceHandle: string;
  targetHandle: string;
  sourceSide: AnchorSide;
  targetSide: AnchorSide;
  axis: LayoutDirection;
  sourceAnchor: { x: number; y: number };
  targetAnchor: { x: number; y: number };
}

type NodeCollection = readonly ThoughtNode[] | ReadonlyMap<string, ThoughtNode>;
interface NodeRect { x: number; y: number; width: number; height: number; centered?: boolean }

const SIDES = new Set<AnchorSide>(['top', 'right', 'bottom', 'left']);
const AXIS_BIAS = 48;

const FIXED_HORIZONTAL = { source: 'right', target: 'left' } as const;
const FIXED_VERTICAL = { source: 'bottom', target: 'top' } as const;
export const fixedConnectionSides = (layout: ConnectionLayout) => layout === 'top' ? FIXED_VERTICAL : FIXED_HORIZONTAL;
export const supportsFixedPorts = (stepKind: unknown) => stepKind !== 'frame';

function rect(node: ThoughtNode): NodeRect {
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.measured?.width || node.width || 520,
    height: node.measured?.height || node.height || 240,
    centered: !!node.data.mindMap,
  };
}

function findNode(nodes: NodeCollection, id: string): ThoughtNode | undefined {
  return Array.isArray(nodes) ? nodes.find((node) => node.id === id) : (nodes as ReadonlyMap<string, ThoughtNode>).get(id);
}

export function nodeLayoutDirection(node: ThoughtNode | undefined): LayoutDirection {
  return node?.data.layoutDirection === 'horizontal' ? 'horizontal' : 'vertical';
}

export function anchorHandle(type: 'source' | 'target', side: AnchorSide): string {
  return `${type === 'source' ? 'out' : 'in'}-${side}`;
}

/** Only ruler marks pin a wire. Ordinary ports continue to face the other node. */
export function rulerSourceHandle(handle: string | null | undefined): string | undefined {
  return handle && isOverviewRulerHandle(handle) ? handle : undefined;
}

/** Legacy IDs remain geometry aliases, never evidence of the edge's purpose. */
export function handleSide(handle: string | null | undefined): AnchorSide | undefined {
  if (isOverviewRulerHandle(handle)) return 'right';
  if (handle === 'continue') return 'bottom';
  if (handle === 'branch') return 'right';
  if (handle === 'top' || handle === 'left') return handle;
  const side = handle?.replace(/^(?:in|out)-/, '') as AnchorSide | undefined;
  return side && SIDES.has(side) ? side : undefined;
}

function pointFor(box: NodeRect, side: AnchorSide): { x: number; y: number } {
  if (side === 'left' || side === 'right') {
    return { x: box.x + (side === 'right' ? box.width : 0), y: box.y + sideAnchorOffset(box.height, box.centered) };
  }
  return { x: box.x + box.width / 2, y: box.y + (side === 'bottom' ? box.height : 0) };
}

type RulerPort = Pick<OverviewRulerTick, 'mark' | 'top'> & { end: number };

function resultFor(source: NodeRect, target: NodeRect, sourceSide: AnchorSide, targetSide: AnchorSide,
  tick?: RulerPort): EdgeAnchors {
  return {
    sourceHandle: tick?.mark.id ?? anchorHandle('source', sourceSide), targetHandle: anchorHandle('target', targetSide),
    sourceSide, targetSide,
    axis: sourceSide === 'left' || sourceSide === 'right' ? 'horizontal' : 'vertical',
    sourceAnchor: tick ? { x: source.x + source.width + tick.end,
      y: source.y + rulerGeometry.inset + tick.top }
      : pointFor(source, sourceSide),
    targetAnchor: pointFor(target, targetSide),
  };
}

function sourceRulerTick(edge: ThoughtEdge, source: ThoughtNode, box: NodeRect, appearance?: RulerAppearance): RulerPort | undefined {
  const handle = resolveRulerHandle(source.data, referenceRangeHandle(edge) ?? edge.sourceHandle);
  if (!handle) return;
  const { visible } = rulerDisplay(source.data);
  const { digits, marks: numbered } = chapterLabels(visible);
  const pref = appearance ?? getRulerAppearance(), style = pref.style, design = rulerDesign(pref);
  const marks = design.mark === 'ticks' ? visible : numbered;
  const ticks = canvasRulerTicks(marks, Math.max(0, box.height - 2 * rulerGeometry.inset), style, undefined, design);
  for (const tick of ticks) {
    const mark = tick.mark.id === handle ? tick.mark : tick.members?.find(item => item.id === handle);
    if (!mark) continue;
    // The same painted port represents every member of a stack.
    const { end } = rulerGlyph(style, tick.mark.chapter?.kind ?? 'highlight',
      pref.trackWidth, digits, design);
    return { mark, top: tick.top, end };
  }
}

function routingCards(nodes: NodeCollection): Card[] {
  return [...nodes.values()].filter(node => !node.hidden && node.data.stepKind !== 'frame').map(node => {
    const box = rect(node);
    return { id: node.id, x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height, centered: box.centered };
  });
}

function effectiveRoutingSettings(edge: ThoughtEdge, source: ThoughtNode, preferences?: Partial<EdgeRoutingSettings>) {
  const settings = normalizeEdgeRoutingSettings(preferences);
  settings.defaultRoute = resolveEdgeRoute(edge.data?.route, source.data.edgeRouteDefault, settings.defaultRoute);
  return settings;
}

/** Pure geometry resolution. Edge semantics do not affect port placement. */
export function resolveEdgeAnchors(
  edge: ThoughtEdge,
  nodes: NodeCollection,
  preference?: LayoutDirection,
  previous?: EdgeAnchors,
  fixedLayout?: ConnectionLayout,
  routingSettings?: Partial<EdgeRoutingSettings>,
  sceneCards?: readonly Card[],
  rulerAppearance?: RulerAppearance,
): EdgeAnchors | null {
  const source = findNode(nodes, edge.source), target = findNode(nodes, edge.target);
  if (!source || !target || source.id === target.id || source.data.stepKind === 'frame'
    || target.data.stepKind === 'frame') return null;
  const a = rect(source), b = rect(target);
  // Hierarchy determines parentage, not port direction. Topics mount all
  // four sides even when ordinary cards have a fixed input layout.
  const branch = !!(edge.data?.mindMap && source.data.mindMap && target.data.mindMap);
  const tick = sourceRulerTick(edge, source, a, rulerAppearance);
  const fixed = fixedLayout && fixedConnectionSides(fixedLayout);
  const out = tick ? 'right' : !source.data.mindMap && supportsFixedPorts(source.data.stepKind) ? fixed?.source : undefined;
  const input = !target.data.mindMap && supportsFixedPorts(target.data.stepKind) ? fixed?.target : undefined;
  if (out && input) return resultFor(a, b, out, input, tick);
  const preferred = preference ?? (branch || source.data.layoutDirection === 'horizontal' || target.data.layoutDirection === 'horizontal'
    ? 'horizontal' : 'vertical');
  // Source and target faces are independent choices. In particular, a card
  // below and to the right can be reached from bottom to left without the
  // long side-to-side bend produced by choosing one shared axis first.
  const outputs = out ? [out] : [...SIDES], inputs = input ? [input] : [...SIDES];
  const candidates = outputs.flatMap(sourceSide => inputs.map(targetSide => resultFor(a, b, sourceSide, targetSide, tick)));
  return selectPortPair(candidates, sceneCards ?? routingCards(nodes), source.id, target.id, preferred, previous,
    effectiveRoutingSettings(edge, source, routingSettings), !!tick);
}

/** Place a new card with its rendered input at the released wire tip. */
export function positionNodeAtConnectionEnd(
  source: ThoughtNode, target: ThoughtNode, end: { x: number; y: number },
  targetHandles?: readonly { id?: string | null; x: number; y: number; width: number; height: number }[],
  fixedLayout?: ConnectionLayout,
  sourceHandle?: string | null,
  routingSettings?: Partial<EdgeRoutingSettings>,
): { x: number; y: number } {
  const box = { ...rect(target), x: 0, y: 0 };
  const origin = rect(source);
  const edge: ThoughtEdge = { id: '', source: source.id, target: target.id, sourceHandle };
  const preferred = nodeLayoutDirection(source);
  const offsetFor = (side: AnchorSide) => {
    const handle = targetHandles?.find(item => item.id === anchorHandle('target', side));
    // React Flow ends a line at the outer edge of its measured handle.
    // Include the real border and port dimensions once the card has mounted.
    return handle ? {
      x: handle.x + (side === 'left' ? 0 : side === 'right' ? handle.width : handle.width / 2),
      y: handle.y + (side === 'top' ? 0 : side === 'bottom' ? handle.height : handle.height / 2),
    } : pointFor(box, side);
  };
  if (fixedLayout && !target.data.mindMap && supportsFixedPorts(target.data.stepKind)) {
    const offset = offsetFor(fixedConnectionSides(fixedLayout).target);
    return { x: end.x - offset.x, y: end.y - offset.y };
  }
  const candidates = (['top', 'left', 'bottom', 'right'] as const).map(side => {
    const offset = offsetFor(side);
    const position = { x: end.x - offset.x, y: end.y - offset.y };
    const anchors = resolveEdgeAnchors(edge, [source, { ...target, position }], undefined, undefined, fixedLayout, routingSettings)!;
    const resolvedOffset = offsetFor(anchors.targetSide);
    return {
      position,
      // Compare in card coordinates so subtracting and re-adding a fractional
      // height cannot break a tie between two ports that both hit the tip.
      error: Math.hypot(resolvedOffset.x - offset.x, resolvedOffset.y - offset.y),
      // A taller draft can reach the same tip from a side while covering its parent.
      overlaps: position.x < origin.x + origin.width && position.x + box.width > origin.x
        && position.y < origin.y + origin.height && position.y + box.height > origin.y,
      cost: Math.abs(anchors.sourceAnchor.x - end.x) + Math.abs(anchors.sourceAnchor.y - end.y)
        + (anchors.axis === preferred ? 0 : AXIS_BIAS),
    };
  });
  // Resolve each candidate through the normal facing rules; placement never
  // pins an edge to a port or changes its continuation/reference meaning.
  candidates.sort((a, b) => a.error - b.error || a.cost - b.cost || Number(a.overlaps) - Number(b.overlaps));
  return candidates[0].position;
}

/** Follow the visible output and pass any cards already in the same row or column. */
export function positionNodeFromOutput(source: ThoughtNode, target: ThoughtNode, nodes: readonly ThoughtNode[], side: AnchorSide) {
  const horizontal = side === 'left' || side === 'right';
  const forward = side === 'right' || side === 'bottom';
  const axis = horizontal ? 'x' : 'y';
  const cross = horizontal ? 'y' : 'x';
  const size = horizontal ? 'width' : 'height';
  const crossSize = horizontal ? 'height' : 'width';
  const draft = rect(target);
  const at = pointFor(rect(source), side);
  const gap = LAYOUT_V_GAP;
  at[cross] -= horizontal ? sideAnchorOffset(draft.height) : draft.width / 2;
  at[axis] += forward ? gap : -draft[size] - gap;

  const blockers = nodes.filter(node => node.id !== source.id && node.data.stepKind !== 'frame').map(rect)
    .filter(box => box[cross] < at[cross] + draft[crossSize] && box[cross] + box[crossSize] > at[cross])
    .sort((a, b) => forward ? a[axis] - b[axis] : (b[axis] + b[size]) - (a[axis] + a[size]));
  for (const box of blockers) {
    if (at[axis] < box[axis] + box[size] + gap && at[axis] + draft[size] + gap > box[axis]) {
      at[axis] = forward ? box[axis] + box[size] + gap : box[axis] - draft[size] - gap;
    }
  }
  return at;
}

interface CachedAnchors {
  sourceId: string; targetId: string;
  sx: number; sy: number; tx: number; ty: number;
  preference: string;
  scene: string;
  dragging: boolean;
  measured: boolean;
  anchors: EdgeAnchors;
}

/** One resolver per mounted canvas. Clear on project changes; no global state. */
export function createEdgeAnchorResolver() {
  const cache = new Map<string, CachedAnchors>();
  let lastNodes: NodeCollection | undefined, scene = '';
  let cards: Card[] | undefined;
  type GeometrySample = {
    width?: number; height?: number; overviewHeight?: number;
    heightMode: string; measured: string;
  };
  let samples = new Map<string, GeometrySample>();
  const pendingMeasurements = new Map<string, string>();
  let measuredResizeRevision = 0;
  const sceneKey = (nodes: NodeCollection) => {
    if (nodes !== lastNodes) {
      lastNodes = nodes;
      cards = undefined;
      // Measured dimensions can change during semantic zoom. Explicit stored
      // sizes, positions, visibility and membership are geometry decisions.
      const nextSamples = new Map<string, GeometrySample>();
      const entries = [...nodes.values()].filter(node => !node.hidden && node.data.stepKind !== 'frame').map(node => {
        const sample: GeometrySample = {
          width: pixelDimension(node.width) ?? pixelDimension(node.style?.width),
          height: pixelDimension(node.height) ?? pixelDimension(node.style?.height),
          overviewHeight: pixelDimension(node.data.overviewResizeHeight),
          heightMode: `${!!node.data.keepOverviewHeight}:${!!node.data.fitContentHeight}`,
          measured: `${node.measured?.width}:${node.measured?.height}`,
        };
        const prior = samples.get(node.id);
        if (prior && (prior.width !== sample.width || prior.height !== sample.height
          || prior.overviewHeight !== sample.overviewHeight || prior.heightMode !== sample.heightMode)) {
          const awaitingSize = (prior.width !== sample.width && sample.width !== node.measured?.width)
            || (prior.height !== sample.height && sample.height !== node.measured?.height)
            || (prior.overviewHeight !== sample.overviewHeight && sample.overviewHeight !== node.measured?.height)
            || prior.heightMode !== sample.heightMode;
          // A resize commit can arrive before its ResizeObserver delivery.
          // Remember that delivery instead of freezing the route computed
          // against the old measured box. Already measured edits need no wait.
          if (awaitingSize && prior.measured === sample.measured) pendingMeasurements.set(node.id, sample.measured);
          else pendingMeasurements.delete(node.id);
        }
        const pending = pendingMeasurements.get(node.id);
        if (pending !== undefined && pending !== sample.measured) {
          pendingMeasurements.delete(node.id);
          measuredResizeRevision++;
        }
        nextSamples.set(node.id, sample);
        // Topics have a single representation. Wrapping or formatting can
        // change their real bounds without setting an explicit height.
        return [node.id, node.position.x, node.position.y, sample.width, sample.height,
          sample.overviewHeight, sample.heightMode, node.data.mindMap ? sample.measured : ''].join(':');
      });
      for (const id of pendingMeasurements.keys()) if (!nextSamples.has(id)) pendingMeasurements.delete(id);
      samples = nextSamples;
      scene = `${measuredResizeRevision}|${entries.sort().join('|')}`;
    }
    return scene;
  };
  return {
    clear() {
      cache.clear(); samples.clear(); pendingMeasurements.clear();
      lastNodes = undefined; cards = undefined; scene = ''; measuredResizeRevision = 0;
    },
    prune(edges: readonly ThoughtEdge[]) {
      const live = new Set(edges.map((edge) => edge.id));
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    },
    resolve(edge: ThoughtEdge, nodes: NodeCollection, preference?: LayoutDirection, fixedLayout?: ConnectionLayout,
      routingSettings?: Partial<EdgeRoutingSettings>): EdgeAnchors | null {
      const source = findNode(nodes, edge.source), target = findNode(nodes, edge.target);
      if (!source || !target) { cache.delete(edge.id); return null; }
      const prior = cache.get(edge.id);
      const settings = effectiveRoutingSettings(edge, source, routingSettings);
      const tick = sourceRulerTick(edge, source, rect(source));
      const preferenceKey = [fixedLayout, preference, source?.data.layoutDirection, target?.data.layoutDirection,
        source.data.stepKind, target.data.stepKind, !!source.data.mindMap, !!target.data.mindMap, !!edge.data?.mindMap, tick?.mark.id,
        settings.defaultRoute, settings.avoidObstacles, settings.obstacleClearance, settings.leadLength].join(':');
      const compatible = !!prior && prior.sourceId === edge.source && prior.targetId === edge.target && prior.preference === preferenceKey;
      const dragging = !!source.dragging || !!target.dragging;
      const measured = !!source.measured?.width && !!source.measured?.height && !!target.measured?.width && !!target.measured?.height;
      const unmoved = compatible && prior.sx === source.position.x && prior.sy === source.position.y
        && prior.tx === target.position.x && prior.ty === target.position.y;
      // ResizeObserver/semantic zoom may change the body height, but should
      // not rotate the wire. Drag release is an explicit geometry decision.
      const currentScene = sceneKey(nodes);
      const preserveSides = compatible && (dragging
        || (unmoved && prior.scene === currentScene && !prior.dragging && (prior.measured || !measured)));
      // Cached display changes update endpoints without running the candidate
      // router again. Release, explicit sizing and moved obstacles re-evaluate.
      const anchors = preserveSides ? resultFor(rect(source), rect(target), prior.anchors.sourceSide, prior.anchors.targetSide, tick)
        : resolveEdgeAnchors(edge, nodes, preference, compatible ? prior.anchors : undefined, fixedLayout, settings,
          cards ??= routingCards(nodes));
      if (!anchors) { cache.delete(edge.id); return null; }
      cache.set(edge.id, { sourceId: edge.source, targetId: edge.target,
        sx: source.position.x, sy: source.position.y, tx: target.position.x, ty: target.position.y,
        preference: preferenceKey, scene: currentScene, dragging, measured, anchors });
      return anchors;
    },
  };
}
