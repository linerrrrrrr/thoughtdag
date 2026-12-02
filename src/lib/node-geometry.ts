import type { ThoughtNode } from '../types';
import { estimateNodeHeight } from './layout';
import { isFrameNode, resolveCarriedNodeIds } from './frames';
import { contentHeightKey, getNodeContentHeightLimit, intendedContentHeight, pixelDimension } from './node-content-height';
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

const isMaterial = (node: ThoughtNode) => ['note', 'file', 'link'].includes(node.data.stepKind ?? '');
const positive = (value: number | undefined): value is number => value != null && Number.isFinite(value) && value > 0;
const maximumNodeWidth = (node: ThoughtNode) => isMaterial(node) ? 860 : Infinity;

/** Stored sizes describe the working card, even when semantic zoom changes its preview. */
export function effectiveNodeGeometry(node: ThoughtNode): { width: number; height: number } {
  const styleWidth = pixelDimension(node.style?.width), styleHeight = pixelDimension(node.style?.height);
  return {
    width: positive(node.width) ? node.width : styleWidth ?? (positive(node.measured?.width) ? node.measured.width : isFrameNode(node) ? 640 : 520),
    height: positive(node.height) ? node.height : styleHeight ?? (positive(node.measured?.height) ? node.measured.height : isFrameNode(node) ? 420 : isMaterial(node) ? 240 : estimateNodeHeight(node)),
  };
}

export function nodeGeometryMinimum(node: ThoughtNode): { width: number; height: number } {
  if (isFrameNode(node)) return { width: 280, height: 180 };
  // Material cards have a 340px CSS floor in every zoom tier.
  return isMaterial(node) ? { width: 340, height: 120 } : { width: 360, height: 240 };
}

export function nodeGeometryMaximum(node: ThoughtNode, width?: number): { width: number; height: number } {
  const limit = isFrameNode(node) || isMaterial(node) ? undefined : getNodeContentHeightLimit(node.id, width);
  const intended = intendedContentHeight(node.data);
  return { width: maximumNodeWidth(node),
    height: Math.max(nodeGeometryMinimum(node).height, positive(limit) ? Math.max(limit, intended ?? 0) : Infinity) };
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
    const size = effectiveNodeGeometry(node);
    if (overview) {
      size.width = pixelDimension(node.measured?.width) ?? size.width;
      size.height = pixelDimension(node.measured?.height) ?? pixelDimension(node.data.overviewResizeHeight) ?? size.height;
    }
    const patch: NodeGeometryPatch = {
      ...(widthDelta ? { width: Math.max(1, size.width + widthDelta) } : {}),
      ...(heightDelta ? { height: Math.max(1, size.height + heightDelta) } : {}),
    };
    // Corner drags must respond to the dominant axis, including mostly
    // vertical gestures. Each locked card keeps its own original ratio.
    if (node.data.lockAspectRatio && widthDelta && heightDelta) {
      if (Math.abs(widthDelta / size.width) >= Math.abs(heightDelta / size.height)) delete patch.height;
      else delete patch.width;
    }
    let width = node.width, height = live.height, displayedHeight = size.height, data = live.data;
    if (overview) {
      const reduced = resizeOverview(node, size, patch);
      width = reduced.width;
      if (reduced.height !== data.overviewResizeHeight) data = { ...data, overviewResizeHeight: reduced.height };
      if (reduced.height !== node.data.overviewResizeHeight) displayedHeight = reduced.height ?? size.height;
    } else {
      // Returning to the drag origin restores even a legacy size above today's cap.
      const resized = patch.width === undefined && patch.height === undefined
        ? node : applySelectionGeometry([node], [node.id], patch)[0];
      width = resized.width;
      height = resized.height;
      displayedHeight = height ?? size.height;
      const keepOverviewHeight = node.data.keepOverviewHeight || height !== node.height;
      const { contentHeightIntent, fitContentHeight } = resized.data;
      if (!!keepOverviewHeight !== !!data.keepOverviewHeight || fitContentHeight !== data.fitContentHeight
        || contentHeightIntent?.height !== data.contentHeightIntent?.height || contentHeightIntent?.content !== data.contentHeightIntent?.content) {
        data = { ...data, keepOverviewHeight: keepOverviewHeight || undefined, contentHeightIntent, fitContentHeight };
      }
    }
    const displayedWidth = width === node.width ? size.width : width ?? size.width;
    const x = axes.x < 0 ? node.position.x + (size.width - displayedWidth) : live.position.x;
    const y = axes.y < 0 ? node.position.y + (size.height - displayedHeight) : live.position.y;
    const moved = x !== live.position.x || y !== live.position.y;
    if (!moved && width === live.width && height === live.height && data === live.data) return live;
    changed = true;
    return { ...live, width, height, position: moved ? { x, y } : live.position, data };
  });
  return changed ? result : nodes;
}

/** Reduced cards share the normal width but own a separate optional visible height. */
function resizeOverview(node: ThoughtNode, size: { width: number; height: number }, patch: NodeGeometryPatch) {
  const minWidth = nodeGeometryMinimum(node).width, maxWidth = maximumNodeWidth(node);
  const minHeight = Math.min(32, size.height);
  let width = patch.width === undefined ? size.width : Math.max(minWidth, Math.min(maxWidth, patch.width));
  let height = patch.height === undefined ? size.height : Math.max(minHeight, patch.height);
  if (node.data.lockAspectRatio && (patch.width !== undefined || patch.height !== undefined)) {
    const scale = patch.width !== undefined ? patch.width / size.width : height / size.height;
    const bounded = Math.min(maxWidth / size.width, Math.max(minWidth / size.width, minHeight / size.height, scale));
    width = size.width * bounded;
    height = size.height * bounded;
  }
  return { width: width === size.width ? node.width : width,
    height: height === size.height ? node.data.overviewResizeHeight : height };
}

/** One local formatting operation uses the exact selection; only a single
 * selected object has coordinates. Moving a carrying frame uses the same
 * membership snapshot as dragging it, whereas resizing never moves contents. */
export function applySelectionGeometry(nodes: ThoughtNode[], nodeIds: string[], patch: NodeGeometryPatch): ThoughtNode[] {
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
          // Constant limits resolve exactly with two reads. Reflow can raise
          // the cap at this narrower width; only then search the fit boundary.
          if (!correctedBounds && lowerMaximum > maximumHeight) {
            let upper = scale;
            for (let iteration = 0; iteration < 14 && (upper - lower) * current.height > 0.25; iteration++) {
              const midpoint = (lower + upper) / 2;
              const allowed = nodeGeometryMaximum(node, current.width * midpoint).height;
              if (current.height * midpoint <= allowed) lower = midpoint;
              else upper = midpoint;
            }
          }
          if (!correctedBounds) scale = lower;
        }
        if (!correctedBounds) {
          width = current.width * scale;
          height = current.height * scale;
        }
      }
      // Locking a fitted card holds its current ratio across subsequent content changes.
      if (node.data.fitContentHeight && locked && height === undefined) height = current.height;
      if ((width !== undefined && width !== node.width) || (height !== undefined && height !== node.height)) {
        next = { ...next, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
      }
      if (!autoHeight && height !== undefined && height !== node.height
        && (patch.height !== undefined || (locked && patch.width !== undefined))
        && !isFrameNode(node) && !isMaterial(node)) {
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
