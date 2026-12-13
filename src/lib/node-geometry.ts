import type { ThoughtData, ThoughtNode } from '../types';
import type { NodeChange } from '@xyflow/react';
import { DEFAULT_NODE_WIDTH, NODE_CSS_WIDTH } from './constants';
import { canvasNodeKind } from './canvas-search';
import { estimateNodeHeight } from './layout';
import { isFrameNode, resolveCarriedNodeIds } from './frames';
import { FRAME_MIN_WIDTH, FRAME_MIN_HEIGHT } from './frame-sizing';
import { contentHeightKey, getNodeContentHeightLimit, intendedContentHeight, pixelDimension, recordedNodeWidth } from './node-content-height';
import { resizeEdgeAxes, type ResizeEdge } from './resize-controls';

export interface NodeGeometryPatch {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  lockAspectRatio?: boolean;
  autoHeight?: boolean;
  fitContentHeight?: true;
}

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
  const data = restoreFields(live.data, original.data, ['keepOverviewHeight', 'overviewResizeHeight', 'contentHeightIntent', 'fitContentHeight']);
  const sized = restoreFields(live, original, ['width', 'height']);
  const moved = live.position.x !== original.position.x || live.position.y !== original.position.y;
  return data !== live.data || moved ? { ...sized, data, position: moved ? original.position : live.position } : sized;
}

const materialLimits = { minWidth: 340, minHeight: 120, maxWidth: 860 };
const conversationLimits = { minWidth: 360, minHeight: 240, maxWidth: Infinity };
const frameLimits = { minWidth: FRAME_MIN_WIDTH, minHeight: FRAME_MIN_HEIGHT, maxWidth: Infinity };

function geometryLimits(kind: ThoughtData['stepKind']) {
  if (kind === 'frame') return frameLimits;
  return isMaterial(kind) ? materialLimits : conversationLimits;
}

function effectiveNodeWidth(node: ThoughtNode): number {
  return recordedNodeWidth(node) ?? (isFrameNode(node) ? 640 : NODE_CSS_WIDTH);
}

/** A legacy material wrapper can be narrower than the working card inside it. */
export function workingCardWidth(node: ThoughtNode): number {
  const width = effectiveNodeWidth(node);
  return isMaterial(node.data.stepKind) ? Math.max(materialLimits.minWidth, width) : width;
}

/** Average the same kind across the entire canvas, including offscreen cards. */
export function newNodeWidth(nodes: readonly ThoughtNode[], kind: Exclude<ReturnType<typeof canvasNodeKind>, 'frame'> = 'qa'): number {
  let total = 0, count = 0;
  for (const node of nodes) {
    if (canvasNodeKind(node) !== kind) continue;
    total += workingCardWidth(node);
    count++;
  }
  if (!count) return DEFAULT_NODE_WIDTH;
  const mean = total / count;
  // Conversations can inherit a material card's width below the manual resize minimum.
  if (kind === 'qa' || kind === 'distill') return mean;
  const { minWidth, maxWidth } = geometryLimits(kind);
  return Math.min(maxWidth, Math.max(minWidth, mean));
}

/** Stored sizes describe the working card, even when semantic zoom changes its preview. */
export function effectiveNodeGeometry(node: ThoughtNode): { width: number; height: number } {
  const styleHeight = pixelDimension(node.style?.height);
  return {
    width: effectiveNodeWidth(node),
    height: positive(node.height) ? node.height : styleHeight ?? (positive(node.measured?.height) ? node.measured.height : isFrameNode(node) ? 420 : isMaterial(node.data.stepKind) ? 240 : estimateNodeHeight(node)),
  };
}

export function nodeGeometryMinimum(node: ThoughtNode): { width: number; height: number } {
  const { minWidth, minHeight } = geometryLimits(node.data.stepKind);
  return { width: minWidth, height: minHeight };
}

export function nodeGeometryMaximum(node: ThoughtNode, width?: number): { width: number; height: number } {
  const { minHeight, maxWidth } = geometryLimits(node.data.stepKind);
  const limit = isFrameNode(node) || isMaterial(node.data.stepKind) ? undefined : getNodeContentHeightLimit(node.id, width);
  const intended = intendedContentHeight(node.data);
  return { width: maxWidth, height: Math.max(minHeight, positive(limit) ? Math.max(limit, intended ?? 0) : Infinity) };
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
    const overview = overviewIds?.has(node.id);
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

function scaledDimension(base: number, scale: number, minimum: number, maximum: number, requested?: number) {
  if (scale === minimum / base) return minimum;
  if (scale === maximum / base) return maximum;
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

/** The displayed width stops at the card's limit. Within one gesture, reverse
 * travel first consumes the excess, including when height drives a locked ratio. */
function stepAtWidthLimit(item: { width: number; maxWidth: number; excessWidth: number }, step: number, widthPerUnit: number) {
  if (item.width !== item.maxWidth || !step || (step < 0 && !item.excessWidth)) return step;
  const remaining = item.excessWidth + step * widthPerUnit;
  item.excessWidth = Math.max(0, remaining);
  return Math.min(0, remaining) / widthPerUnit;
}

/** All projections use the original geometry, aspect and opposite edge.
 * The optional direction is unquantized pointer travel in canvas coordinates. */
export function createResizeGesture(originals: ThoughtNode[], edge: ResizeEdge, overviewIds?: ReadonlySet<string>) {
  const axes = resizeEdgeAxes(edge);
  const objects = new Map(originals.map(node => {
    const overview = overviewIds?.has(node.id);
    const size = edgeSize(node, overview);
    return [node.id, { node, size, overview, width: size.width, height: size.height, maxWidth: geometryLimits(node.data.stepKind).maxWidth,
      excessWidth: 0, editedHeight: false, ratioLimit: undefined as RatioLimit | undefined }];
  }));
  return {
    advance(nodes: ThoughtNode[], dx: number, dy: number, direction: Direction = { x: dx, y: dy }): ThoughtNode[] {
      if (![dx, dy, direction.x, direction.y].every(Number.isFinite)) return nodes;
      const dw = axes.x * dx, dh = axes.y * dy;
      if (!dw && !dh) return nodes;
      let changed = false;
      const next = nodes.map(live => {
        const item = objects.get(live.id);
        if (!item) return live;
        const { node: original, size, overview } = item;
        // Content-height intentions belong to one answer. A live stream can
        // replace its text while the geometry and ratio basis stay frozen.
        const { question, response, responseIndex } = live.data;
        const node = question === original.data.question && response === original.data.response && responseIndex === original.data.responseIndex
          ? original : { ...original, data: { ...original.data, question, response, responseIndex } };
        const byWidth = !node.data.lockAspectRatio || !axes.y || !!axes.x && Math.abs(direction.x / size.width) >= Math.abs(direction.y / size.height);
        const widthStep = byWidth ? stepAtWidthLimit(item, dw, 1) : dw;
        const heightStep = byWidth ? dh : stepAtWidthLimit(item, dh, size.width / size.height);
        if (!widthStep && !heightStep) return live;
        let widthDelta: number | undefined = item.width !== size.width || widthStep ? item.width - size.width + widthStep : undefined;
        // A width-only reflow can cap a saved height without becoming an explicit height edit.
        let heightDelta: number | undefined = heightStep || item.editedHeight ? item.height - size.height + heightStep : undefined;
        let ratioStep = 0;
        if (node.data.lockAspectRatio) {
          ratioStep = byWidth ? widthStep : heightStep;
          if (!ratioStep) return live;
          const limit = item.ratioLimit;
          if (limit?.sign === Math.sign(ratioStep) && limit.data === live.data &&
            (overview || nodeGeometryMaximum(node, item.width).height === limit.contentHeight)) return live;
          if (byWidth) heightDelta = undefined;
          else widthDelta = undefined;
        }
        // A round trip of fractional pixel steps can differ by machine epsilon.
        if (widthDelta !== undefined && Math.abs(widthDelta) < 1e-9) widthDelta = 0;
        if (heightDelta !== undefined && Math.abs(heightDelta) < 1e-9) heightDelta = 0;
        const previousWidth = item.width;
        const resized = resizeEdgeNode(live, node, size, axes, overview, widthDelta, heightDelta, previousWidth);
        const previous = widthDelta === undefined ? item.height : item.width;
        item.width = resized.width === node.width ? size.width : resized.width ?? size.width;
        // Let the normal constraint solver establish which limit we actually hit.
        if (previousWidth < item.maxWidth && item.width === item.maxWidth) {
          const requestedGrowth = byWidth ? dw : dh * (size.width / size.height);
          item.excessWidth = Math.max(0, requestedGrowth - (item.width - previousWidth));
        }
        const reducedHeight = resized.data.overviewResizeHeight;
        item.height = overview && reducedHeight === node.data.overviewResizeHeight ? size.height :
          (overview ? reducedHeight : resized.height) ?? size.height;
        item.editedHeight = !!heightDelta && item.height !== size.height;
        if (ratioStep) {
          const attained = widthDelta === undefined ? item.height : item.width;
          // Rechecking only the limit at the current width avoids repeated reflow searches
          // while the pointer presses a boundary. New content or a reversal reopens it.
          const sign = Math.sign(ratioStep);
          item.ratioLimit = sign * (ratioStep - (attained - previous)) > 1e-8 ? {
            sign, contentHeight: overview ? Infinity : nodeGeometryMaximum(node, item.width).height,
            data: resized.data,
          } : undefined;
        }
        changed ||= resized !== live;
        return resized;
      });
      return changed ? next : nodes;
    },
  };
}

function resizeEdgeNode(live: ThoughtNode, node: ThoughtNode, size: Size, axes: Direction, overview: boolean | undefined,
  widthDelta?: number, heightDelta?: number, previousWidth?: number): ThoughtNode {
  const patch: NodeGeometryPatch = {
    ...(widthDelta !== undefined ? { width: Math.max(1, size.width + widthDelta) } : {}),
    ...(heightDelta !== undefined ? { height: Math.max(1, size.height + heightDelta) } : {}),
  };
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
    // Returning to the drag origin restores even a legacy size above today's cap.
    const resized = patch.width === undefined && patch.height === undefined
      ? node : applyGeometry([node], [node.id], patch, previousWidth)[0];
    width = resized.width;
    height = resized.height === size.height ? node.height : resized.height;
    displayedHeight = height ?? size.height;
    const keepOverviewHeight = node.data.keepOverviewHeight || height !== node.height;
    const { contentHeightIntent, fitContentHeight } = resized.data;
    if (height === node.height) data = restoreFields(data, node.data, ['keepOverviewHeight', 'contentHeightIntent', 'fitContentHeight']);
    else if (!!keepOverviewHeight !== !!data.keepOverviewHeight || fitContentHeight !== data.fitContentHeight
      || contentHeightIntent?.height !== data.contentHeightIntent?.height || contentHeightIntent?.content !== data.contentHeightIntent?.content) {
      data = { ...data, keepOverviewHeight: keepOverviewHeight || undefined, contentHeightIntent, fitContentHeight };
    }
  }
  if (width === size.width) width = node.width;
  const displayedWidth = width === node.width ? size.width : width ?? size.width;
  const x = axes.x < 0 ? node.position.x + (size.width - displayedWidth) : live.position.x;
  const y = axes.y < 0 ? node.position.y + (size.height - displayedHeight) : live.position.y;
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
function resizeOverview(node: ThoughtNode, size: Size, patch: NodeGeometryPatch, previousWidth?: number) {
  const minWidth = Math.min(nodeGeometryMinimum(node).width, previousWidth ?? Infinity);
  const maxWidth = Math.max(geometryLimits(node.data.stepKind).maxWidth, previousWidth ?? 0);
  const minHeight = Math.min(32, size.height);
  let width = patch.width === undefined ? size.width : Math.max(minWidth, Math.min(maxWidth, patch.width));
  let height = patch.height === undefined ? size.height : Math.max(minHeight, patch.height);
  if (node.data.lockAspectRatio && (patch.width !== undefined || patch.height !== undefined)) {
    const scale = patch.width !== undefined ? patch.width / size.width : height / size.height;
    const bounded = Math.min(maxWidth / size.width, Math.max(minWidth / size.width, minHeight / size.height, scale));
    width = scaledDimension(size.width, bounded, minWidth, maxWidth, patch.width);
    height = scaledDimension(size.height, bounded, minHeight, Infinity, patch.width === undefined ? patch.height : undefined);
  }
  return { width: width === size.width ? node.width : width,
    height: height === size.height ? node.data.overviewResizeHeight : height };
}

/** One local formatting operation uses the exact selection; only a single
 * selected object has coordinates. Moving a carrying frame uses the same
 * membership snapshot as dragging it, whereas resizing never moves contents. */
export function applySelectionGeometry(nodes: ThoughtNode[], nodeIds: string[], patch: NodeGeometryPatch): ThoughtNode[] {
  return applyGeometry(nodes, nodeIds, patch);
}

function applyGeometry(nodes: ThoughtNode[], nodeIds: string[], patch: NodeGeometryPatch, previousWidth?: number): ThoughtNode[] {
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
    if (ids.has(node.id)) {
      const current = effectiveNodeGeometry(node);
      const min = nodeGeometryMinimum(node);
      // A legacy width can travel toward today's range without jumping to it or farther outside it.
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
      const max = nodeGeometryMaximum(node, candidateWidth);
      max.width = Math.max(max.width, previousWidth ?? 0);
      const maximumHeight = max.height;
      let width = patch.width === undefined ? undefined : Math.min(max.width, Math.max(min.width, patch.width));
      let height = autoHeight || patch.height === undefined ? undefined : Math.min(maximumHeight, Math.max(min.height, patch.height));
      // A saved oversized height must not bypass the current content cap,
      // including width-only edits that change text wrapping.
      if (!autoHeight && height === undefined && node.height !== undefined && current.height > maximumHeight) height = maximumHeight;
      if (locked && (width !== undefined || height !== undefined)) {
        // If a caller supplies both axes, width is the source. The editor can
        // send only its last edited axis to make that choice explicit.
        const maximumWidthScale = max.width / current.width;
        if (minimumScale > maximumWidthScale) return node;
        let scale = Math.min(maximumWidthScale, Math.max(minimumScale, requestedScale ?? 1));
        let correctedBounds = false;
        if (current.height * scale > maximumHeight) {
          let lower = Math.max(minimumScale, maximumHeight / current.height);
          const lowerMaximum = nodeGeometryMaximum(node, current.width * lower).height;
          if (current.height * lower > lowerMaximum) {
            // An inherited extreme ratio may have no solution within both
            // the minimum width and content height. Enforce those bounds
            // once; subsequent locked edits use the corrected card ratio.
            width = Math.min(max.width, Math.max(min.width, patch.width ?? current.width));
            height = Math.min(nodeGeometryMaximum(node, width).height, Math.max(min.height, patch.height ?? current.height));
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
              const allowed = nodeGeometryMaximum(node, current.width * (candidateHeight / current.height)).height;
              if (candidateHeight <= allowed) low = middle;
              else high = middle - 1;
            }
            lower = Math.max(minimumScale, low / 4 / current.height);
          }
          if (!correctedBounds) scale = lower;
        }
        if (!correctedBounds) {
          width = scaledDimension(current.width, scale, min.width, max.width, patch.width);
          height = scaledDimension(current.height, scale, min.height, maximumHeight, patch.width === undefined ? patch.height : undefined);
        }
      }
      // Locking a fitted card holds its current ratio across subsequent content changes.
      if (node.data.fitContentHeight && locked && height === undefined) height = current.height;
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
        next = { ...next, height: undefined,
          ...(node.style?.height != null ? { style: { ...node.style, height: undefined } } : {}),
          data: { ...next.data, keepOverviewHeight: undefined, lockAspectRatio: false, contentHeightIntent: undefined,
            fitContentHeight: patch.fitContentHeight } };
      } else if (!autoHeight && patch.lockAspectRatio !== undefined && patch.lockAspectRatio !== !!node.data.lockAspectRatio) {
        next = { ...next, data: { ...next.data, lockAspectRatio: patch.lockAspectRatio } };
      }
      if (node.data.fitContentHeight && !autoHeight && height !== undefined) {
        next = { ...next, data: { ...next.data, fitContentHeight: undefined } };
      }
    }
    if (moving.has(node.id)) next = { ...next, position: { x: node.position.x + dx, y: node.position.y + dy } };
    changed ||= next !== node;
    return next;
  });
  return changed ? result : nodes;
}
