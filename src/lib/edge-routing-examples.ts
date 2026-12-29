import { Position } from '@xyflow/react';
import type { ThoughtNode } from '../types';
import type { createEdgeAnchorResolver } from './edge-anchors';
import { normalizeEdgeRoutingSettings, routeEdge, type EdgeRouteMode, type EdgeRoutingContext, type EdgeRoutingSettings } from './edge-path';

const sampleWire = { id: 'sample', source: 'source', target: 'target', data: { mindMap: true, isBidirectional: true } };

export const routingPreview = {
  width: 304, height: 208,
  boxes: [
    { id: sampleWire.source, x: 14, y: 46, width: 46, height: 24 },
    { id: sampleWire.target, x: 244, y: 138, width: 46, height: 24 },
  ],
};

/** Isolated measured topics use the same automatic ports and path as the canvas. */
export function routingExample(boxes: typeof routingPreview.boxes, settings: EdgeRoutingSettings,
  resolver: ReturnType<typeof createEdgeAnchorResolver>, dragging?: string) {
  const nodes: ThoughtNode[] = boxes.map(({ id, x, y, width, height }) => ({
    id, type: 'thought', position: { x, y }, measured: { width, height }, dragging: id === dragging,
    data: {
      stepKind: 'markdown', mindMap: { color: 'currentColor' }, question: '', response: '', responses: [], responseIndex: -1,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 0,
      highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
    },
  }));
  const { sourceAnchor: start, targetAnchor: end, sourceSide, targetSide } =
    resolver.resolve(sampleWire, nodes, undefined, undefined, settings)!;
  const { path } = routeEdge(start.x, start.y, sourceSide as Position, end.x, end.y, targetSide as Position,
    sampleWire.source, sampleWire.target, nodes, settings.defaultRoute, { settings });
  return { start, end, sourceSide, targetSide, path };
}

const source = { x: 8, y: 111, width: 96, height: 48 };
const target = { x: 536, y: 111, width: 96, height: 48 };
const obstacle = { x: 242, y: 115, width: 156, height: 72 };
const start = { x: source.x + source.width, y: source.y + source.height / 2 };
const end = { x: target.x, y: target.y + target.height / 2 };

export const avoidanceExample = { viewBox: '0 8 640 188', source, target, obstacle, start, end };

// The drawing and the router share measured bounds in canvas units. This
// isolated edge has no sibling lanes and never needs live canvas nodes.
const cards = Object.entries({ source, target, obstacle }).map(([id, { x, y, width, height }]) => ({
  id, x1: x, x2: x + width, y1: y, y2: y + height,
}));
const lanes: EdgeRoutingContext['lanes'] = new Map();

export function avoidanceExamplePath(routeMode: Exclude<EdgeRouteMode, 'auto'>, obstacleClearance: number,
  preferences?: Partial<EdgeRoutingSettings>): string {
  const settings = normalizeEdgeRoutingSettings({ ...preferences, avoidObstacles: true, obstacleClearance });
  return routeEdge(start.x, start.y, Position.Right, end.x, end.y, Position.Left,
    'source', 'target', [], routeMode, { context: { settings, cards, lanes } }).path;
}
