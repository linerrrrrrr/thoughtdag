import type { ThoughtData, ThoughtNode } from '../types';
import type { NodeChange } from '@xyflow/react';
import { DEFAULT_NODE_WIDTH, NODE_CSS_WIDTH } from './constants';
import { estimateNodeHeight } from './layout';
import { isFrameNode, resolveCarriedNodeIds } from './frames';
import { FRAME_MIN_WIDTH, FRAME_MIN_HEIGHT } from './frame-sizing';
import { contentHeightKey, conversationMinHeight, getNodeContentHeightLimit, goldenRatio, intendedContentHeight, pixelDimension, recordedNodeWidth } from './node-content-height';
import { resizeEdgeAxes, type ResizeEdge } from './resize-controls';
import { topicHeight, topicInsets, topicMinWidth, topicPadding } from './mind-map-geometry';
import { useTopicBodyEdit } from './mind-map-editing';
import { attachmentOfficeFormat, type OfficeFile } from './office-formats';

interface GeometryFields {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  lockAspectRatio?: boolean;
  autoHeight?: boolean;
  fitContentHeight?: true;
}

// Placing two portrait golden rectangles side by side doubles their width.
export const nodeAspectRatios = { goldenRatio, pairedGoldenRatio: 2 / goldenRatio };
export const defaultFolderHeight = DEFAULT_NODE_WIDTH / goldenRatio;
type RatioPreset = keyof typeof nodeAspectRatios;
type Orientation = 'portrait' | 'landscape';

export type NodeGeometryPatch = GeometryFields
  | { heightPreset: RatioPreset; orientation: Orientation }
  | { heightPreset: 'toggleFit' };

const heightFields = ['keepOverviewHeight', 'contentHeightIntent', 'fitContentHeight', 'heightBeforeFit'] as const;
const resizeFields = [...heightFields, 'overviewResizeHeight'] as const;
const isMaterial = (kind: ThoughtData['stepKind']) => kind === 'markdown' || kind === 'file' || kind === 'link';
const positive = (value: number | undefined): value is number => value != null && Number.isFinite(value) && value > 0;

/** React Flow copies measured nodes even when remounting a card reports the same size. */
export function repeatsNodeMeasurements(changes: NodeChange[], before: ThoughtNode[], after: ThoughtNode[]): boolean {
  return changes.every(change => change.type === 'dimensions') && after.every((node, index) => {
    const prior = before[index];
    return node === prior || (node.measured?.width === prior.measured?.width && node.measured?.height === prior.measured?.height
      && node.width === prior.width && node.height === prior.height && node.resizing === prior.resizing);
  });
}

function restoreFields<T extends object>(live: T, original: T, keys: readonly (keyof T)[]): T {
  let result = live;
  for (const key of keys) {
    if (live[key] === original[key] && (key in live) === (key in original)) continue;
    if (result === live) result = { ...live };
    if (key in original) result[key] = original[key];
    else delete result[key];
  }
  return result;
}

/** Cancel geometry without replacing content or React Flow's latest measurements. */
export function restoreResizeGeometry(live: ThoughtNode, original: ThoughtNode): ThoughtNode {
  let data = restoreFields(live.data, original.data, resizeFields);
  if (data.mindMap && original.data.mindMap) {
    const mindMap = restoreFields(data.mindMap, original.data.mindMap, ['paddingY', 'fixedWidth', 'canvasHeight']);
    if (mindMap !== data.mindMap) data = { ...data, mindMap };
  }
  const sized = restoreFields(live, original, ['width', 'height']);
  const moved = live.position.x !== original.position.x || live.position.y !== original.position.y;
  return data !== live.data || moved ? { ...sized, data, position: moved ? original.position : live.position } : sized;
}

const conversationMinWidth = 360;
const materialMinHeight = 120;

/** Presentations start square and spreadsheets use the landscape preset. */
export function initialFileHeight(file: OfficeFile, width = DEFAULT_NODE_WIDTH): number | undefined {
  const format = attachmentOfficeFormat(file);
  if (format === 'pptx') return Math.max(materialMinHeight, width);
  if (format === 'xlsx') return Math.max(materialMinHeight, width / nodeAspectRatios.pairedGoldenRatio);
}

export function workingCardWidth(node: ThoughtNode): number {
  return recordedNodeWidth(node) ?? (isFrameNode(node) ? 640 : NODE_CSS_WIDTH);
}

/** Follow-ups inherit the source's working width, including narrow material cards. */
export function newQuestionWidth(parent?: ThoughtNode): number {
  return parent ? workingCardWidth(parent) : DEFAULT_NODE_WIDTH;
}

/** Stored sizes describe the working card, even when semantic zoom changes its preview. */
export function effectiveNodeGeometry(node: ThoughtNode): { width: number; height: number } {
  if (node.data.mindMap) return { width: workingCardWidth(node), height: topicHeight(node) };
  const styleHeight = pixelDimension(node.style?.height);
  return {
    width: workingCardWidth(node),
    height: positive(node.height) ? node.height : styleHeight ?? (positive(node.measured?.height) ? node.measured.height : isFrameNode(node) ? 420 : isMaterial(node.data.stepKind) ? 240 : estimateNodeHeight(node)),
  };
}

function hasTopicPage(node: ThoughtNode) {
  const topic = node.data.mindMap;
  return topic && (!!topic.body && !topic.bodyFolded || useTopicBodyEdit.getState().session?.id === node.id);
}

export function nodeGeometryMinimum(node: ThoughtNode): { width: number; height: number } {
  if (hasTopicPage(node)) {
    const topic = node.data.mindMap!;
    const font = (topic.layout ? 18 : 16) + (topic.size === 'large' ? 2 : topic.size === 'small' ? -2 : 0);
    return { width: topicMinWidth, height: Math.ceil(font * 1.375) + 48 + 2 * ((topic.paddingY ?? topicInsets.y) + (topic.layout ? 3 : 2)) };
  }
  if (node.data.mindMap) return { width: topicMinWidth,
    height: topicHeight(node) + 2 * (topicInsets.minY - (node.data.mindMap.paddingY ?? topicInsets.y)) };
  if (isFrameNode(node)) return { width: FRAME_MIN_WIDTH, height: FRAME_MIN_HEIGHT };
  if (isMaterial(node.data.stepKind)) return { width: 0, height: materialMinHeight };
  return { width: conversationMinWidth, height: conversationMinHeight };
}

function presetHeight(node: ThoughtNode, preset: RatioPreset, orientation: Orientation): number {
  const width = workingCardWidth(node);
  const ratio = nodeAspectRatios[preset];
  return Math.max(nodeGeometryMinimum(node).height, orientation === 'landscape' ? width / ratio : width * ratio);
}

/** Toggle from the saved dimensions so undo, reselection and mixed sizes need no button state. */
export function nextRatioOrientation(nodes: ThoughtNode[], preset: RatioPreset): Orientation {
  const landscape = nodes.every(node => {
    const height = node.height ?? pixelDimension(node.style?.height);
    return !node.data.fitContentHeight && height != null && Math.abs(height - presetHeight(node, preset, 'landscape')) < 0.01;
  });
  return landscape ? 'portrait' : 'landscape';
}

type MeasureHeight = typeof getNodeContentHeightLimit;

export function nodeMaximumHeight(node: ThoughtNode, width?: number, measure: MeasureHeight = getNodeContentHeightLimit): number {
  if (hasTopicPage(node)) return Infinity;
  if (node.data.mindMap) return topicHeight(node) + 2 * (topicInsets.maxY - (node.data.mindMap.paddingY ?? topicInsets.y));
  if (isFrameNode(node)) return Infinity;
  const limit = measure(node.id, width);
  if (!positive(limit)) return Infinity;
  const intent = isMaterial(node.data.stepKind) ? undefined : intendedContentHeight(node.data, true);
  return Math.max(nodeGeometryMinimum(node).height, limit, intent ?? 0);
}

/** Apply deltas from a frozen drag snapshot without moving nodes or replacing live content. */
export function resizeSelectionBy(nodes: ThoughtNode[], originals: ThoughtNode[], dx: number | undefined, dy: number | undefined): ThoughtNode[] {
  return resizeFromEdge(nodes, originals, 'bottom-right', dx ?? 0, dy ?? 0);
}

/** Canvas pointer travel is measured from the drag start. Apply constraints
 * before positioning the moving edge so each object's opposite edge stays put. */
export function resizeFromEdge(nodes: ThoughtNode[], originals: ThoughtNode[], edge: ResizeEdge, dx: number, dy: number,
  overviewIds?: ReadonlySet<string>): ThoughtNode[] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return nodes;
  const axes = resizeEdgeAxes(edge);
  const widthDelta = axes.x * dx, heightDelta = axes.y * dy;
  const bases = new Map(originals.map(node => [node.id, node]));
  let changed = false;
  const result = nodes.map(live => {
    const node = bases.get(live.id);
    if (!node) return live;
    const overview = !node.data.mindMap && overviewIds?.has(node.id);
    const size = edgeSize(node, overview);
    const next = resizeEdgeNode(live, node, size, axes, overview, widthDelta || undefined, heightDelta || undefined);
    changed ||= next !== live;
    return next;
  });
  return changed ? result : nodes;
}

type Size = { width: number; height: number };
type Direction = { x: number; y: number };
type RatioLimit = { sign: number; contentHeight: number; data: ThoughtNode['data'] };
type ResizeItem = { node: ThoughtNode; width: number; height: number; measuredHeight: boolean; editedHeight: boolean; ratioLimit?: RatioLimit };
export type ResizeState = ReadonlyMap<string, ResizeItem>;

export function renderResizeNodes(nodes: ThoughtNode[], sizes: ResizeState | null, preview = true): ThoughtNode[] {
  if (!sizes) return nodes;
  let changed = false;
  const next = nodes.map(node => {
    const item = sizes.get(node.id);
    if (!item) return node;
    const resized = restoreResizeGeometry(node, item.node);
    if (resized === node) return node;
    changed = true;
    return preview ? { ...resized, measured: { ...node.measured, width: item.width,
      height: item.measuredHeight ? item.height : node.measured?.height } } : resized;
  });
  return changed ? next : nodes;
}

function scaledDimension(base: number, scale: number, minimum: number, requested?: number, maximum?: number) {
  if (scale === minimum / base) return minimum;
  if (maximum !== undefined && scale === maximum / base) return maximum;
  return requested !== undefined && scale === requested / base ? requested : base * scale;
}

function edgeSize(node: ThoughtNode, overview?: boolean): Size {
  const size = effectiveNodeGeometry(node);
  if (overview) {
    size.width = pixelDimension(node.measured?.width) ?? size.width;
    size.height = pixelDimension(node.measured?.height) ?? pixelDimension(node.data.overviewResizeHeight) ?? size.height;
  }
  return size;
}

/** All projections use the original geometry, aspect and opposite edge.
 * The optional direction is unquantized pointer travel in canvas coordinates. */
export function createResizeGesture(originals: ThoughtNode[], edge: ResizeEdge, overviewIds?: ReadonlySet<string>) {
  const axes = resizeEdgeAxes(edge);
  const bases = new Map(originals.map(node => {
    const overview = !node.data.mindMap && overviewIds?.has(node.id);
    return [node.id, { node, size: edgeSize(node, overview), overview }];
  }));
  const initial: ResizeState = new Map([...bases].map(([id, { node, size }]) => [id, {
    node, ...size, editedHeight: false, measuredHeight: true,
  }]));

  function project(previous: ResizeState, nodes: ReadonlyMap<string, ThoughtNode>, dx: number, dy: number,
    direction: Direction, measure: MeasureHeight = getNodeContentHeightLimit): ResizeState {
    if (![dx, dy, direction.x, direction.y].every(Number.isFinite)) return previous;
    const dw = axes.x * dx, dh = axes.y * dy;
    if (!dw && !dh) return previous;
    let changed = false;
    const next = new Map(previous);
    for (const [id, item] of previous) {
      const current = nodes.get(id);
      const basis = bases.get(id);
      if (!basis || !current) continue;
      const { node: original, size, overview } = basis;
      const live = restoreResizeGeometry(current, item.node);
      // Keep current content and the original ratio and fixed edges.
      const { question, response, responseIndex } = current.data;
      const node = question === original.data.question && response === original.data.response && responseIndex === original.data.responseIndex
        ? original : { ...original, data: { ...original.data, question, response, responseIndex } };
      let widthDelta: number | undefined = item.width !== size.width || dw ? item.width - size.width + dw : undefined;
      let heightDelta: number | undefined = dh || item.editedHeight ? item.height - size.height + dh : undefined;
      let ratioStep = 0;
      if (node.data.lockAspectRatio && !node.data.mindMap) {
        const byWidth = !axes.y || !!axes.x && Math.abs(direction.x / size.width) >= Math.abs(direction.y / size.height);
        ratioStep = byWidth ? dw : dh;
        if (!ratioStep) continue;
        const limit = item.ratioLimit;
        if (limit?.sign === Math.sign(ratioStep) && limit.data === current.data &&
          (overview || nodeMaximumHeight(node, item.width, measure) === limit.contentHeight)) continue;
        if (byWidth) heightDelta = undefined;
        else widthDelta = undefined;
      }
      // A round trip of fractional pixel steps can differ by machine epsilon.
      if (widthDelta !== undefined && Math.abs(widthDelta) < 1e-9) widthDelta = 0;
      if (heightDelta !== undefined && Math.abs(heightDelta) < 1e-9) heightDelta = 0;
      const resized = resizeEdgeNode(live, node, size, axes, overview, widthDelta, heightDelta, item.width, measure);
      const width = resized.width === node.width ? size.width : resized.width ?? size.width;
      const reducedHeight = resized.data.overviewResizeHeight;
      // At an inset limit the live node still has the pre-drag DOM measurement.
      // Keep the last projected height until the pointer reverses.
      const height = resized.data.mindMap ? (resized === live ? item.height : topicHeight(resized))
        : overview && reducedHeight === node.data.overviewResizeHeight ? size.height
        : (overview ? reducedHeight : resized.height) ?? size.height;
      const editedHeight = !!heightDelta && height !== size.height;
      const previousSize = widthDelta === undefined ? item.height : item.width;
      const attained = widthDelta === undefined ? height : width;
      const sign = Math.sign(ratioStep);
      const ratioLimit = ratioStep && sign * (ratioStep - (attained - previousSize)) > 1e-8 ? {
        sign, contentHeight: overview ? Infinity : nodeMaximumHeight(node, width, measure), data: current.data,
      } : undefined;
      const fixedHeight = overview ? reducedHeight : resized.height ?? pixelDimension(resized.style?.height);
      const measuredHeight = fixedHeight !== undefined || isFrameNode(node) || width === size.width || !!node.data.mindMap;
      // Compare against the projected geometry. Rebuilding it from the live
      // graph can allocate a copy even when the edge is still at its limit.
      if (resized !== live || width !== item.width || height !== item.height || editedHeight !== item.editedHeight
        || ratioLimit !== item.ratioLimit || measuredHeight !== item.measuredHeight) {
        next.set(id, { node: resized, width, height, editedHeight, ratioLimit, measuredHeight });
        changed = true;
      }
    }
    return changed ? next : previous;
  }

  let current = initial;
  return {
    initial,
    axes,
    project,
    ratioDriver(id: string, direction: Direction): 'x' | 'y' | undefined {
      const item = bases.get(id);
      if (!item?.node.data.lockAspectRatio || item.node.data.mindMap) return;
      return !axes.y || !!axes.x && Math.abs(direction.x / item.size.width) >= Math.abs(direction.y / item.size.height) ? 'x' : 'y';
    },
    advance(nodes: ThoughtNode[], dx: number, dy: number, direction: Direction = { x: dx, y: dy }): ThoughtNode[] {
      current = project(current, new Map(nodes.filter(node => bases.has(node.id)).map(node => [node.id, node])), dx, dy, direction);
      return renderResizeNodes(nodes, current, false);
    },
  };
}

/** A topic with content owns a viewport. A title alone keeps its natural height. */
function resizeTopic(live: ThoughtNode, node: ThoughtNode, size: Size, patch: GeometryFields, axes?: Direction) {
  const topic = node.data.mindMap!;
  const width = Math.max(topicMinWidth, patch.width ?? size.width);
  const page = hasTopicPage(node);
  const original = topic.paddingY ?? topicInsets.y;
  const paddingY = page ? original : topicPadding(topic, (patch.height ?? size.height) - size.height);
  // An explicit number pins even the current natural height. A drag returning
  // to its origin must instead restore the original sizing mode.
  const manual = page && patch.height !== undefined && (!axes || patch.height !== size.height);
  const height = manual ? Math.max(nodeGeometryMinimum(node).height, patch.height!) : size.height + 2 * (paddingY - original);
  const canvasHeight = patch.autoHeight ? undefined : manual ? height : topic.canvasHeight;
  const y = axes && axes.y < 0 ? node.position.y + size.height - height : live.position.y;
  const x = axes && axes.x < 0 ? node.position.x + size.width - width : live.position.x;
  const saved = paddingY === original ? topic.paddingY : paddingY;
  if (live.width === width && live.height === undefined && live.data.mindMap?.paddingY === saved
    && live.data.mindMap?.canvasHeight === canvasHeight && live.position.x === x && live.position.y === y) return live;
  const mindMap = { ...live.data.mindMap! };
  if (canvasHeight === undefined) delete mindMap.canvasHeight;
  else mindMap.canvasHeight = canvasHeight;
  if (width !== size.width) mindMap.fixedWidth = true;
  else if (!topic.fixedWidth) delete mindMap.fixedWidth;
  if (saved === undefined) delete mindMap.paddingY;
  else mindMap.paddingY = saved;
  return { ...live, width, height: undefined, measured: { width, height }, position: { x, y },
    data: { ...live.data, mindMap } };
}

function resizeEdgeNode(live: ThoughtNode, node: ThoughtNode, size: Size, axes: Direction, overview: boolean | undefined,
  widthDelta?: number, heightDelta?: number, previousWidth?: number, measure?: MeasureHeight): ThoughtNode {
  const patch: GeometryFields = {
    ...(widthDelta !== undefined ? { width: Math.max(1, size.width + widthDelta) } : {}),
    ...(heightDelta !== undefined ? { height: Math.max(1, size.height + heightDelta) } : {}),
  };
  if (node.data.mindMap) return resizeTopic(live, node, size, patch, axes);
  // Corner drags must respond to the dominant axis, including mostly
  // vertical gestures. Each locked card keeps its own original ratio.
  if (node.data.lockAspectRatio && widthDelta && heightDelta) {
    if (Math.abs(widthDelta / size.width) >= Math.abs(heightDelta / size.height)) delete patch.height;
    else delete patch.width;
  }
  let width = node.width, height = live.height, displayedHeight = size.height, data = live.data;
  if (overview) {
    const reduced = resizeOverview(node, size, patch, previousWidth);
    width = reduced.width;
    if (reduced.height === node.data.overviewResizeHeight) data = restoreFields(data, node.data, ['overviewResizeHeight']);
    else {
      displayedHeight = reduced.height ?? size.height;
      if (reduced.height !== data.overviewResizeHeight) data = { ...data, overviewResizeHeight: reduced.height };
    }
  } else {
    // Restore the original geometry when the gesture returns to its origin.
    const resized = patch.width === undefined && patch.height === undefined
      ? node : applyGeometry([node], [node.id], patch, previousWidth, measure)[0];
    width = resized.width;
    // The pointer starts at a fractional DOMRect, but the content limit is
    // rounded to CSS pixels. Pulling an already fitted card outward must not
    // silently pin its height or switch to the shorter fixed-height header.
    const atFittedEnd = node.data.fitContentHeight && !widthDelta && (heightDelta ?? 0) > 0
      && resized.height !== undefined && resized.height <= size.height + 1;
    height = resized.height === size.height || atFittedEnd ? node.height : resized.height;
    displayedHeight = height ?? size.height;
    const keepOverviewHeight = node.data.keepOverviewHeight || height !== node.height;
    const { contentHeightIntent, fitContentHeight, heightBeforeFit } = resized.data;
    if (height === node.height) data = restoreFields(data, node.data, heightFields);
    else if (!!keepOverviewHeight !== !!data.keepOverviewHeight || fitContentHeight !== data.fitContentHeight
      || contentHeightIntent?.height !== data.contentHeightIntent?.height || contentHeightIntent?.content !== data.contentHeightIntent?.content) {
      data = { ...data, keepOverviewHeight: keepOverviewHeight || undefined, contentHeightIntent, fitContentHeight, heightBeforeFit };
    }
  }
  if (width === size.width) width = node.width;
  const displayedWidth = width === node.width ? size.width : width ?? size.width;
  const [originX, originY] = node.origin ?? [0, 0];
  const x = axes.x < 0 || originX ? node.position.x + (size.width - displayedWidth) * (Number(axes.x < 0) - originX) : live.position.x;
  const y = axes.y < 0 || originY ? node.position.y + (size.height - displayedHeight) * (Number(axes.y < 0) - originY) : live.position.y;
  const moved = x !== live.position.x || y !== live.position.y;
  if (!moved && width === live.width && height === live.height && data === live.data) return live;
  const next = { ...live, position: moved ? { x, y } : live.position, data };
  if (width !== live.width) {
    if (width === undefined && !('width' in node)) delete next.width;
    else next.width = width;
  }
  if (height !== live.height) {
    if (height === undefined && !('height' in node)) delete next.height;
    else next.height = height;
  }
  return next;
}

/** Reduced cards share the normal width but own a separate optional visible height. */
function resizeOverview(node: ThoughtNode, size: Size, patch: GeometryFields, previousWidth?: number) {
  const minWidth = Math.min(nodeGeometryMinimum(node).width, previousWidth ?? Infinity);
  const minHeight = Math.min(32, size.height);
  let width = patch.width === undefined ? size.width : Math.max(minWidth, patch.width);
  let height = patch.height === undefined ? size.height : Math.max(minHeight, patch.height);
  if (node.data.lockAspectRatio && (patch.width !== undefined || patch.height !== undefined)) {
    const scale = patch.width !== undefined ? patch.width / size.width : height / size.height;
    const bounded = Math.max(minWidth / size.width, minHeight / size.height, scale);
    width = scaledDimension(size.width, bounded, minWidth, patch.width);
    height = scaledDimension(size.height, bounded, minHeight, patch.width === undefined ? patch.height : undefined);
  }
  return { width: width === size.width ? node.width : width,
    height: height === size.height ? node.data.overviewResizeHeight : height };
}

/** One local formatting operation uses the exact selection; only a single
 * selected object has coordinates. Moving a carrying frame uses the same
 * membership snapshot as dragging it, whereas resizing never moves contents. */
export function applySelectionGeometry(nodes: ThoughtNode[], nodeIds: string[], patch: NodeGeometryPatch): ThoughtNode[] {
  if (!('heightPreset' in patch)) return applyGeometry(nodes, nodeIds, patch);
  const ids = new Set(nodeIds);
  const selected = nodes.filter(node => ids.has(node.id) && !isFrameNode(node) && !node.data.mindMap);
  if (!selected.length) return nodes;
  if (patch.heightPreset === 'toggleFit' && !selected.every(node => node.data.fitContentHeight)) {
    // In a mixed selection, leave already fitted cards and their return heights alone.
    return applyGeometry(nodes, nodeIds, { fitContentHeight: true });
  }
  let changed = false;
  const result = nodes.map(node => {
    if (!ids.has(node.id) || isFrameNode(node) || node.data.mindMap) return node;
    if (patch.heightPreset === 'toggleFit') {
      // Older fitted cards have no snapshot. Return them to automatic height.
      const saved = node.data.heightBeforeFit;
      changed = true;
      return { ...node, height: saved?.height,
        ...(saved?.styleHeight != null ? { style: { ...node.style, height: saved.styleHeight } } : {}),
        data: { ...node.data, fitContentHeight: undefined, heightBeforeFit: undefined,
          lockAspectRatio: saved?.lockAspectRatio, keepOverviewHeight: saved?.keepOverviewHeight,
          contentHeightIntent: saved?.contentHeightIntent } };
    }
    // A preset deliberately replaces the old aspect while retaining the lock for future edits.
    const height = presetHeight(node, patch.heightPreset, patch.orientation);
    if (height === node.height && !node.data.fitContentHeight) return node;
    changed = true;
    return { ...node, height, data: { ...node.data, fitContentHeight: undefined, heightBeforeFit: undefined,
      contentHeightIntent: isMaterial(node.data.stepKind) ? undefined : { content: contentHeightKey(node.data), height } } };
  });
  return changed ? result : nodes;
}

function applyGeometry(nodes: ThoughtNode[], nodeIds: string[], patch: GeometryFields, previousWidth?: number, measure?: MeasureHeight): ThoughtNode[] {
  const fields = ['width', 'height', 'x', 'y'] as const;
  if (fields.some(key => patch[key] !== undefined && !Number.isFinite(patch[key]))) return nodes;
  if ((patch.width !== undefined && patch.width <= 0) || (patch.height !== undefined && patch.height <= 0)) return nodes;
  if (patch.lockAspectRatio !== undefined && typeof patch.lockAspectRatio !== 'boolean') return nodes;
  if (patch.autoHeight !== undefined && typeof patch.autoHeight !== 'boolean') return nodes;
  if (patch.fitContentHeight !== undefined && patch.fitContentHeight !== true) return nodes;
  const ids = new Set(nodeIds);
  const selected = nodes.filter(node => ids.has(node.id));
  if (!selected.length) return nodes;

  const single = selected.length === 1 ? selected[0] : undefined;
  const dx = single && patch.x !== undefined ? patch.x - single.position.x : 0;
  const dy = single && patch.y !== undefined ? patch.y - single.position.y : 0;
  const moving = dx || dy ? new Set(resolveCarriedNodeIds(nodes, [single!.id])) : new Set<string>();
  let changed = false;
  const result = nodes.map(node => {
    let next = node;
    if (ids.has(node.id) && node.data.mindMap) {
      if (patch.width !== undefined || patch.height !== undefined || patch.autoHeight) next = resizeTopic(node, node, effectiveNodeGeometry(node), patch);
    } else if (ids.has(node.id)) {
      const current = effectiveNodeGeometry(node);
      const min = nodeGeometryMinimum(node);
      // A narrow inherited conversation can grow gradually toward its manual minimum.
      min.width = Math.min(min.width, previousWidth ?? Infinity);
      // Natural content height cannot maintain a fixed geometric ratio.
      const autoHeight = (patch.autoHeight === true || patch.fitContentHeight === true) && !isFrameNode(node);
      const locked = autoHeight ? false : patch.lockAspectRatio ?? !!node.data.lockAspectRatio;
      const requestedScale = patch.width !== undefined ? patch.width / current.width
        : patch.height !== undefined ? patch.height / current.height : undefined;
      const minimumScale = Math.max(min.width / current.width, min.height / current.height);
      const candidateWidth = locked && requestedScale !== undefined
        ? current.width * Math.max(minimumScale, requestedScale)
        : patch.width !== undefined ? Math.max(min.width, patch.width) : undefined;
      // Moving a card or switching to a natural height must not resize it.
      // A width-only edit of an automatic card needs no height measurement.
      const needsLimit = !autoHeight && (patch.height !== undefined ||
        (patch.width !== undefined && (locked || node.height !== undefined || pixelDimension(node.style?.height) !== undefined)));
      const maximumHeight = needsLimit ? nodeMaximumHeight(node, candidateWidth, measure) : Infinity;
      let width = patch.width === undefined ? undefined : Math.max(min.width, patch.width);
      let height = autoHeight || patch.height === undefined ? undefined : Math.min(maximumHeight, Math.max(min.height, patch.height));
      // A saved oversized height must not bypass the current content cap,
      // including width-only edits that change text wrapping.
      if (height === undefined && current.height > maximumHeight && (node.height !== undefined || pixelDimension(node.style?.height) !== undefined)) height = maximumHeight;
      if (locked && (width !== undefined || height !== undefined)) {
        // If a caller supplies both axes, width is the source. The editor can
        // send only its last edited axis to make that choice explicit.
        let scale = Math.max(minimumScale, requestedScale ?? 1);
        let correctedBounds = false;
        if (current.height * scale > maximumHeight) {
          let lower = Math.max(minimumScale, maximumHeight / current.height);
          const lowerMaximum = nodeMaximumHeight(node, current.width * lower, measure);
          if (current.height * lower > lowerMaximum) {
            // An inherited extreme ratio may have no solution within both
            // the minimum width and content height. Enforce those bounds
            // once; subsequent locked edits use the corrected card ratio.
            width = Math.max(min.width, patch.width ?? current.width);
            height = Math.min(nodeMaximumHeight(node, width, measure), Math.max(min.height, patch.height ?? current.height));
            correctedBounds = true;
          }
          // Constant limits resolve exactly. With reflow, solve on the same
          // quarter-pixel height grid regardless of the amount of overshoot.
          if (!correctedBounds && lowerMaximum > maximumHeight) {
            let low = Math.floor(lower * current.height * 4);
            let high = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Math.min(scale * current.height, lowerMaximum) * 4));
            while (low < high) {
              const middle = low + Math.ceil((high - low) / 2);
              const candidateHeight = middle / 4;
              const allowed = nodeMaximumHeight(node, current.width * (candidateHeight / current.height), measure);
              if (candidateHeight <= allowed) low = middle;
              else high = middle - 1;
            }
            lower = Math.max(minimumScale, low / 4 / current.height);
          }
          if (!correctedBounds) scale = lower;
        }
        if (!correctedBounds) {
          width = scaledDimension(current.width, scale, min.width, patch.width);
          height = scaledDimension(current.height, scale, min.height, patch.width === undefined ? patch.height : undefined, maximumHeight);
        }
      }
      // Locking a fitted card holds its current ratio across subsequent content changes.
      if (node.data.fitContentHeight && locked && height === undefined) height = Math.max(min.height, current.height);
      if ((width !== undefined && width !== node.width) || (height !== undefined && height !== node.height)) {
        next = { ...next, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
      }
      if (!autoHeight && height !== undefined && height !== node.height
        && (patch.height !== undefined || (locked && patch.width !== undefined))
        && !isFrameNode(node) && !isMaterial(node.data.stepKind)) {
        next = { ...next, data: { ...next.data, contentHeightIntent: { content: contentHeightKey(node.data), height } } };
      }
      if (autoHeight && (node.height !== undefined || node.style?.height != null || node.data.keepOverviewHeight || node.data.lockAspectRatio
        || node.data.contentHeightIntent || node.data.fitContentHeight !== patch.fitContentHeight)) {
        const heightBeforeFit = patch.fitContentHeight ? {
          height: node.height, styleHeight: node.style?.height, lockAspectRatio: node.data.lockAspectRatio,
          keepOverviewHeight: node.data.keepOverviewHeight, contentHeightIntent: node.data.contentHeightIntent,
        } : undefined;
        next = { ...next, height: undefined,
          ...(node.style?.height != null ? { style: { ...node.style, height: undefined } } : {}),
          data: { ...next.data, keepOverviewHeight: undefined, lockAspectRatio: false, contentHeightIntent: undefined,
            fitContentHeight: patch.fitContentHeight, heightBeforeFit } };
      } else if (!autoHeight && patch.lockAspectRatio !== undefined && patch.lockAspectRatio !== !!node.data.lockAspectRatio) {
        next = { ...next, data: { ...next.data, lockAspectRatio: patch.lockAspectRatio } };
      }
      if (node.data.fitContentHeight && !autoHeight && height !== undefined) {
        next = { ...next, data: { ...next.data, fitContentHeight: undefined, heightBeforeFit: undefined } };
      }
    }
    if (moving.has(node.id)) next = { ...next, position: { x: node.position.x + dx, y: node.position.y + dy } };
    changed ||= next !== node;
    return next;
  });
  return changed ? result : nodes;
}
