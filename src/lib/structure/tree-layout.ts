import { lineage, type ChapterTree } from './allocation';
import { boundary, clamp, type ReadingSurface } from './surface';

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
}
export interface Slot { column: number; y: number }
export interface TreePlan {
  slots: Map<string, Slot>;
  boxes: Map<string, Box>;
  width: number;
  minY: number;
  maxY: number;
  scale: number;
}
export interface Ribbon extends Box {
  start: number; end: number; rank: number; target: number; lo: number; hi: number;
  color: string; group: boolean; count: number; order: number;
}

export const railWidth = 30;
const units = (text: string) => Array.from(text).reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? .6 : 1), 0);

export function compactTitle(title: string) {
  return title.trim().replace(/^第([A-Z])大章\s*/u, '$1 ').replace(/^#([A-Z]+\d+[a-z]?)[.．]?\s*/u, '$1 ')
    .replace(/^(\w+)\s*-大补充/u, '$1 补充 · ').replace(/^（([一二三四五六七八九十]+)）\s*/u, '$1、').replace(/^(第[一二三四五六七八九十]+部分)\s*·\s*/u, '$1 ');
}

// Columns depend on the whole document. Branch visibility never changes a column width.
export function planTree(tree: ChapterTree, open: Set<string>, w: number, h: number, previous?: Map<string, Slot>): TreePlan {
  const widths = [138], columns = new Map<string, number>();
  for (const row of tree.nodes.values()) {
    const col = 1 + (columns.get(row.parentId) ?? 0);
    columns.set(row.id, col);
    widths[col] = Math.max(widths[col] ?? 0, clamp(26 + units(compactTitle(row.title)) * 8.8, 138, 222));
  }
  const gap = clamp(w * .031, 22, 44);
  const fitHeight = clamp((h - 142) / (Math.min(12, tree.roots.length || 1) * 90 - 14), .65, 1);
  // Allocate card widths in logical tree units, before the camera is fitted.
  const space = Math.max(0, (w - 24 - clamp(w * .21, 80, 244)) / fitHeight - gap * (widths.length - 1));
  // Reserve two lines for longer item titles before giving space to shorter columns.
  const minimum = widths.map((s, col) => !col ? 128 : Math.min(s, col >= widths.length - 2 ? 166 : 150));
  const sum = widths.reduce((n, k) => n + k, 0), min = minimum.reduce((n, k) => n + k, 0);
  const factor = clamp((space - min) / Math.max(1, sum - min), 0, 1);
  const extra = clamp((space - sum) / widths.length, 0, 50);
  const sizes = widths.map((s, i) => minimum[i] + (s - minimum[i]) * factor + extra);
  const left: number[] = [];
  let x = 0;
  for (const width of sizes) { left.push(x); x += width + gap; }
  const width = x - gap;
  const scale = clamp(Math.min((w - 24 - Math.max(w * .105, 40)) / width,
    fitHeight), .58, 1);
  const slots = new Map<string, Slot>(), boxes = new Map<string, Box>();
  const occupied = new Map<number, number[]>();
  const reserve = (id: string, col: number, y: number) => {
    slots.set(id, { column: col, y });
    const list = occupied.get(col) ?? [];
    list.push(y);
    occupied.set(col, list);
  };
  for (const [id, slot] of previous ?? []) {
    if (columns.get(id) === slot.column) reserve(id, slot.column, slot.y);
  }
  boxes.set('', { id: '', x: 0, y: 0, width: sizes[0], height: 74, depth: 0 });
  const place = (ids: string[], center: number, col: number) => {
    if (!ids.length) return;
    const peers = occupied.get(col) ?? [];
    const stride = col === 1 && ids.length < 6 ? 138 : 90;
    const missing = ids.filter(id => !slots.has(id));
    if (missing.length) {
      let start = center - (missing.length - 1) * stride / 2;
      if (col > 1 && missing.length > 5) start = center - stride * 1.5;
      const gap = (missing.length - 1) * stride;
      const candidates = [start, ...peers.flatMap(y => [y + stride, y - stride - gap])];
      const first = candidates.filter(y => peers.every(p => p <= y - 88 || p >= y + gap + 88))
        .sort((a, b) => Math.abs(a - start) - Math.abs(b - start))[0] ?? start;
      missing.forEach((id, i) => reserve(id, col, first + i * stride));
    }
    for (const id of ids) {
      const row = tree.nodes.get(id)!, y = slots.get(id)!.y;
      const needed = clamp(20 + units(compactTitle(row.title)) * 16, Math.max(124, sizes[col] - 30), sizes[col]);
      boxes.set(id, { id, depth: row.depth, x: left[col], y, width: needed, height: 74 });
      if (open.has(id)) place(row.children, y, col + 1);
    }
  };
  place(tree.roots, 0, 1);
  const ys = [...boxes.values()].map(b => b.y);
  return { slots, boxes, width, scale, minY: Math.min(...ys) - 37, maxY: Math.max(...ys) + 37 };
}

/** Pan only when needed. Higher priority cards stay visible even if the
 * entire branch no longer fits. No slot or user-selected zoom changes. */
export function frameBranch(plan: TreePlan, ids: string[], camera: { x: number; y: number; scale: number }, w: number, h: number) {
  const { scale } = camera;
  let x1 = -Infinity, x2 = Infinity, y1 = -Infinity, y2 = Infinity;
  const padding = Math.min(h * .15, 68);
  for (const id of ids) {
    const box = plan.boxes.get(id);
    if (!box) continue;
    const left = Math.max(x1, 16 - box.x * scale), right = Math.min(x2, w - 52 - (box.x + box.width) * scale);
    const top = Math.max(y1, padding - (box.y - box.height / 2) * scale);
    const bottom = Math.min(y2, h - padding - (box.y + box.height / 2) * scale);
    if (left <= right) { x1 = left; x2 = right; }
    if (top <= bottom) { y1 = top; y2 = bottom; }
  }
  return { scale, x: clamp(camera.x, x1, x2), y: clamp(camera.y, y1, y2) };
}

export function branch(parent: Box, child: Box) {
  const start = parent.x + parent.width - 1, end = child.x + 1;
  if (Math.abs(child.y - parent.y) < 1) return 'M' + start + ' ' + parent.y + 'H' + end;
  const mid = (start + end) * .5, sign = Math.sign(child.y - parent.y);
  const r = Math.min(13, Math.abs(child.y - parent.y) / 2, (end - start) * .31);
  return ['M', start, parent.y, 'H', mid - r, 'Q', mid, parent.y, mid, parent.y + sign * r, 'V',
    child.y - sign * r, 'Q', mid, child.y, mid + r, child.y, 'H', end].join(' ');
}

export function visibleOwner(tree: ChapterTree, open: Set<string>, id: string) {
  const path = lineage(tree, id);
  return path.find(key => !open.has(key)) ?? id;
}

/** Show the three deepest levels reaching the current page. No ancestor is
 * shortened to its own introduction and no child steals its parent's lane. */
export function project(tree: ChapterTree, view: ReadingSurface, open: Set<string>, scroll: number, height: number) {
  const ranges = [];
  const ranks = new Set<number>();
  for (const row of tree.nodes.values()) {
    if (row.disabled || visibleOwner(tree, open, row.id) !== row.id) continue;
    for (const range of row.ranges) {
      const start = boundary(view, range.start).y - scroll, end = boundary(view, range.end).y - scroll;
      if (start >= height - .25 || end <= .25 || end <= start) continue;
      ranges.push({ id: row.id, depth: row.depth, start: range.start, end: range.end, top: start, bottom: end });
      ranks.add(row.depth);
    }
  }
  const active = [...ranks].sort((a, b) => b - a).slice(0, 3);
  const tracks = ranges.filter(r => active.includes(r.depth)).map(r =>
    ({ ...r, x: railWidth - 1 - active.indexOf(r.depth) * 11 }));
  return tracks.sort((a, b) => a.depth - b.depth || a.top - b.top);
}

export type RangeTracks = ReturnType<typeof project>;
