import type { ReactFlowInstance, XYPosition } from '@xyflow/react';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { LAYOUT_H_GAP, LAYOUT_V_GAP } from './constants';
import { isFrameNode, type Rect } from './frames';
import { nodeHeight } from './layout';
import { workingCardWidth } from './node-geometry';
import { uiToScreen } from './ui-scale';

/** Resolve clicks against the live graph just before insertion. Pointer
 * drops capture their canvas coordinates on release. */
export type CanvasInsertion = (node: ThoughtNode, existing: readonly ThoughtNode[]) => XYPosition;
export type InsertionTarget = XYPosition | CanvasInsertion;

function footprint(node: ThoughtNode): Rect {
  // A newly attached file may still be measuring its document surface.
  const loadingFile = node.data.stepKind === 'file' && node.data.attachments?.length && !node.height && !node.measured?.height;
  return { ...node.position, width: workingCardWidth(node), height: loadingFile ? 620 : nodeHeight(node) };
}

// Keep the same outer margins on either side of a run of equal-size cards.
function gridInset(span: number, size: number, gap: number) {
  return (Math.max(span, size) + gap) % (size + gap) / 2;
}

/** Only independent palette cards use this packing order. Connected nodes
 * keep the graph's column/row rules. Frames share space with their contents. */
export function insertionPosition(node: ThoughtNode, existing: readonly ThoughtNode[], view: Rect, preferred?: XYPosition | null): XYPosition {
  const { width, height } = footprint(node);
  // A card wider or taller than the canvas keeps its top left accessible.
  const right = view.x + Math.max(view.width, width), bottom = view.y + Math.max(view.height, height);
  const rowStart = view.x + gridInset(view.width, width, LAYOUT_H_GAP);
  const boxes = existing.filter(n => !n.hidden && isFrameNode(n) === isFrameNode(node)).map(footprint)
    .filter(b => b.x < right + LAYOUT_H_GAP && b.x + b.width + LAYOUT_H_GAP > view.x);
  const nearby = boxes.filter(b => b.y < bottom + LAYOUT_V_GAP && b.y + b.height + LAYOUT_V_GAP > view.y);
  const last = nearby.filter(b => b.x < right && b.x + b.width > view.x && b.y < bottom && b.y + b.height > view.y).at(-1);
  const byX = nearby.sort((a, b) => a.x - b.x);
  const slot = (start: number, y: number) => {
    if (start < view.x - 1e-6 || y < view.y - 1e-6 || y + height > bottom + 1e-6) return;
    let x = start;
    for (const b of byX) {
      if (x + width + LAYOUT_H_GAP <= b.x) break;
      if (y + height + LAYOUT_V_GAP > b.y && y < b.y + b.height + LAYOUT_V_GAP) {
        x = Math.max(x, b.x + b.width + LAYOUT_H_GAP);
      }
    }
    if (x + width <= right + 1e-6) return { x, y };
  };

  if (preferred) {
    const at = slot(preferred.x, preferred.y);
    if (at?.x === preferred.x) return at;
  }
  if (last) {
    const next = slot(last.x + last.width + LAYOUT_H_GAP, last.y);
    if (next) return next;
  } else {
    const first = slot(rowStart, view.y + gridInset(view.height, height, LAYOUT_V_GAP));
    if (first) return first;
  }

  // Try a new row below the current one, then any remaining visible gaps.
  const rows = new Set<number>();
  if (last) {
    rows.add(Math.max(...byX.filter(b => b.y === last.y).map(b => b.y + b.height)) + LAYOUT_V_GAP);
    rows.add(last.y);
  }
  for (const b of byX) rows.add(b.y + b.height + LAYOUT_V_GAP);
  rows.add(view.y);
  for (const y of rows) {
    const available = slot(rowStart, y) ?? slot(view.x, y);
    if (available) return available;
  }

  // Prefer the next row. If a long column would take us more than one
  // row away, keep the nearest opening above the view as an alternative.
  const column = boxes.filter(b => rowStart + width + LAYOUT_H_GAP > b.x && rowStart < b.x + b.width + LAYOUT_H_GAP);
  let above = -Infinity, below = -Infinity;
  for (const b of column.sort((a, b) => a.y - b.y)) {
    const before = b.y - LAYOUT_V_GAP - height;
    if (before >= Math.max(view.y, below)) break;
    if (before >= below) above = before;
    below = Math.max(below, b.y + b.height + LAYOUT_V_GAP);
  }
  const overflow = below + height - bottom;
  return { x: rowStart, y: overflow > height + LAYOUT_V_GAP && view.y - above < overflow ? above : Math.max(view.y, below) };
}

export function insertInView(canvas: HTMLElement, flow: ReactFlowInstance<ThoughtNode, ThoughtEdge>,
  node: ThoughtNode, existing: readonly ThoughtNode[], preferred: XYPosition | null): XYPosition {
  const bounds = canvas.getBoundingClientRect();
  const { x, y, zoom } = flow.getViewport();
  const gap = uiToScreen(16);
  const tools = document.querySelector('[data-content-palette]')?.getBoundingClientRect();
  const files = document.querySelector('[data-canvas-files-panel]')?.getBoundingClientRect();
  const header = document.querySelector('[data-canvas-header]')?.getBoundingClientRect();
  const mini = canvas.querySelector('.react-flow__minimap')?.getBoundingClientRect();
  const left = Math.max(bounds.left, tools?.right ?? 0, files && files.right < bounds.right - gap ? files.right : 0) + gap;
  const top = Math.max(bounds.top, header?.bottom ?? 0) + gap;
  const view = {
    x: (left - bounds.left - x) / zoom, y: (top - bounds.top - y) / zoom,
    width: Math.max(0, bounds.right - gap - left) / zoom,
    height: Math.max(0, (mini?.height ? mini.top : bounds.bottom) - gap - top) / zoom,
  };
  const at = insertionPosition(node, existing, view, preferred);
  const { height } = footprint(node);
  const dy = Math.max(view.y - at.y, Math.min(0, view.y + view.height - at.y - height));
  if (Math.abs(dy) > 1e-6) void flow.setViewport({ x, y: y + dy * zoom, zoom });
  return at;
}
