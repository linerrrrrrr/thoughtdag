import type { ThoughtEdge, ThoughtNode } from '../../types';
import { validAlignmentRect } from '../canvas-alignment';
import { canvasNodePositions } from '../canvas-alignment-scene';
import type { AnchorSide } from '../edge-anchors';
import { isFrameNode } from '../frames';
import { edgeRelation } from '../graph';
import { pixelDimension } from '../node-content-height';
import { effectiveNodeGeometry } from '../node-geometry';

function dimensionSource(node: ThoughtNode, axis: 'width' | 'height') {
  if (pixelDimension(node[axis]) || pixelDimension(node.style?.[axis])) return 'stored';
  return pixelDimension(node.measured?.[axis]) ? 'measured' : 'estimated';
}

/** Scope all indexes to one canvas snapshot. No layout work runs during ordinary turns. */
export function createCanvasSpatial(nodes: ThoughtNode[]) {
  let positions: ReturnType<typeof canvasNodePositions> | undefined;
  let byId: Map<string, ThoughtNode> | undefined;

  function rect(node: ThoughtNode) {
    positions ??= canvasNodePositions(nodes);
    const point = positions.get(node.id);
    if (!point) throw new Error('The node is no longer available.');
    const box = { x: point.x, y: point.y, ...effectiveNodeGeometry(node) };
    if (!validAlignmentRect(box)) throw new Error('Canvas geometry is unavailable.');
    return box;
  }

  function geometry(node: ThoughtNode) {
    const { x, y, width, height } = rect(node);
    return {
      x, y, width, height, right: x + width, bottom: y + height,
      center: { x: x + width / 2, y: y + height / 2 },
      widthSource: dimensionSource(node, 'width'), heightSource: dimensionSource(node, 'height'),
    };
  }

  function placement(anchor: ThoughtNode, width: number, side: AnchorSide, gap: number) {
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(gap) || gap < 0) {
      throw new Error('Supply a positive width and a nonnegative gap.');
    }
    // Reserve chrome, question and a full answer (215 + 180 + 400 in estimateNodeHeight).
    // Keep that reservation for earlier unsent drafts during batch placement.
    const draftHeight = 800;
    function footprint(node: ThoughtNode) {
      const box = rect(node);
      if (node.data.initialDraftText !== undefined && dimensionSource(node, 'height') !== 'stored') {
        box.height = Math.max(box.height, draftHeight);
      }
      return box;
    }
    const base = footprint(anchor);
    const draft = { x: base.x, y: base.y, width, height: draftHeight };
    const horizontal = side === 'left' || side === 'right';
    const forward = side === 'right' || side === 'bottom';
    const axis = horizontal ? 'x' : 'y';
    const size = horizontal ? 'width' : 'height';
    const cross = horizontal ? 'y' : 'x';
    const crossSize = horizontal ? 'height' : 'width';
    draft[axis] += forward ? base[size] + gap : -draft[size] - gap;

    // As in positionNodeFromOutput, scan blockers in travel order. Here the
    // near edges stay aligned, regardless of port offsets or card sizes.
    const blockers = nodes.filter(n => n.id !== anchor.id && !n.hidden && !isFrameNode(n)).map(footprint)
      .filter(b => b[cross] < draft[cross] + draft[crossSize] && b[cross] + b[crossSize] > draft[cross])
      .sort((a, b) => forward ? a[axis] - b[axis] : (b[axis] + b[size]) - (a[axis] + a[size]));
    for (const b of blockers) {
      if (draft[axis] < b[axis] + b[size] + gap && draft[axis] + draft[size] + gap > b[axis]) {
        draft[axis] = forward ? b[axis] + b[size] + gap : b[axis] - draft[size] - gap;
      }
    }
    if (!validAlignmentRect(draft)) throw new Error('No valid placement found.');
    return draft;
  }

  function relations(node: ThoughtNode, edges: ThoughtEdge[], visible: (n: ThoughtNode) => boolean, offset: number) {
    byId ??= new Map(nodes.map(n => [n.id, n]));
    const page = [];
    let skipped = 0;
    for (const edge of edges) {
      if (edge.source !== node.id && edge.target !== node.id) continue;
      const source = byId.get(edge.source), target = byId.get(edge.target);
      if (!source?.data.nodeNumber || !target?.data.nodeNumber || !visible(source) || !visible(target)) continue;
      if (skipped++ < offset) continue;
      if (page.length === 20) return { edges: page, nextOffset: offset + page.length };
      const order = edge.data?.contextOrder;
      page.push({ source: source.data.nodeNumber, target: target.data.nodeNumber,
        ...(edge.data?.label && { label: edge.data.label }), ...(edge.data?.route && { route: edge.data.route }),
        ...(edge.data?.highlightPrompt && { hasHighlightPrompt: true }),
        relation: edgeRelation(edge), ...(Number.isFinite(order) && { contextOrder: order }) });
    }
    return { edges: page };
  }

  return { geometry, placement, relations };
}
