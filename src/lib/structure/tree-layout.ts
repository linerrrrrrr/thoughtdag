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
  branches: { id: string; colorId: string; d: string }[];
  titleId?: string;
  width: number;
  minY: number;
  maxY: number;
  scale: number;
}
export const railWidth = 30;

export function compactTitle(title: string) {
  return title.trim().replace(/^第([A-Z])大章\s*/u, '$1 ').replace(/^#([A-Z]+\d+[a-z]?)[.．]?\s*/u, '$1 ')
    .replace(/^(\w+)\s*-大补充/u, '$1 补充 · ').replace(/^（([一二三四五六七八九十]+)）\s*/u, '$1、').replace(/^(第[一二三四五六七八九十]+部分)\s*·\s*/u, '$1 ');
}

// A document title with chapters and sections shares the file spine. Other
// roots start their own staircase, even when the source skips heading levels.
export function planTree(tree: ChapterTree, open: Set<string>, w: number, h: number, previous?: Map<string, Slot>, focus?: string): TreePlan {
  const root = tree.roots.length === 1 ? tree.nodes.get(tree.roots[0]) : undefined;
  const titleId = root?.children.some(id => tree.nodes.get(id)!.children.length) ? root.id : undefined;
  const stack = !!titleId && w < 874;
  const gap = clamp(w * .058, 47, 73);
  const widths = stack ? [158, 158] : titleId ? [133, 166] : [133];
  const left = stack ? [0, 0] : titleId ? [0, 133 + gap - 25] : [0];
  const first = widths.length;
  const columns = new Map<string, number>();
  for (const row of tree.nodes.values()) {
    const col = 1 + (columns.get(row.parentId) ?? 0);
    columns.set(row.id, col);
    if (col < first) continue;
    widths[col] = col === first ? 165 : col === first + 1 ? 208 : 180;
    left[col] = left[col - 1] + widths[col - 1] + gap + (titleId && !stack && col === first ? 25 : 0);
  }
  const width = left.at(-1)! + widths.at(-1)!;
  const scale = clamp((w - Math.max(115, w * .175) - 20) / width, .54, 1.12);
  const boxes = new Map<string, Box>(), slots = new Map<string, Slot>();
  const branches: TreePlan['branches'] = [];
  const put = (id: string, col: number, y: number) => {
    const height = col > first ? 70 : 74;
    const box = { id, x: left[col], y, width: widths[col], height, depth: col };
    boxes.set(id, box);
    return box;
  };
  // Reserve the whole outline if it fits. On long documents reserve only
  // visited rows, so folding and reopening do not move neighboring chapters.
  const reserveAll = (tree.nodes.size * 100 + 50) * scale <= h - 136;
  let cursor = 0;
  const place = (id: string, visible: boolean) => {
    const col = columns.get(id)!;
    if (!visible && !reserveAll && previous?.get(id)?.column !== col) return;
    const row = tree.nodes.get(id)!;
    const y = cursor;
    slots.set(id, { column: col, y });
    if (visible) put(id, col, y);
    const expanded = visible && open.has(id);
    const hasRows = row.children.length && (expanded || reserveAll || previous?.has(row.children[0]));
    cursor += hasRows ? 79 : 87;
    if (hasRows) {
      for (const child of row.children) place(child, expanded);
      cursor += 24;
    }
  };
  const file = put('', 0, 0);
  const spine = titleId ? put(titleId, 1, 0) : file;
  const chapters = titleId ? tree.nodes.get(titleId)!.children : tree.roots;
  for (const id of chapters) place(id, !titleId || open.has(titleId));
  // Keep the document spine beside the chapter being read in a long outline.
  const active = focus && !reserveAll ? lineage(tree, focus)[titleId ? 1 : 0] : undefined;
  const pivot = active ? chapters.indexOf(active) : -1;
  const middle = pivot >= 0 ? pivot : Math.floor((chapters.length - 1) / 2);
  spine.y = boxes.get(chapters[middle])?.y ?? (titleId ? previous?.get(titleId)?.y : undefined) ?? 0;
  file.y = spine.y - (stack ? 112 : 0);
  if (titleId) slots.set(titleId, { column: 1, y: spine.y });

  let minY = Infinity, maxY = -Infinity;
  for (const box of boxes.values()) {
    minY = Math.min(minY, box.y - box.height / 2);
    maxY = Math.max(maxY, box.y + box.height / 2);
    const children = box.id ? tree.nodes.get(box.id)!.children : tree.roots;
    if (!children.length || !boxes.has(children[0])) continue;
    // All children except those of the spine are below their parent.
    const center = box === spine ? middle : box === file ? 0 : -1;
    children.forEach((id, i) => {
      const count = i < center ? center : children.length - center - 1;
      const d = branch(box, boxes.get(id)!, Math.abs(i - center), count);
      branches.push({ id, colorId: box === spine ? id : box.id, d });
    });
  }
  return { slots, boxes, branches, titleId, width, scale, minY, maxY };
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

// Fan out from separate ports. The longest branches turn first, leaving
// the lanes next to the children free for the shorter connections.
function branch(parent: Box, child: Box, distance: number, count: number) {
  if (parent.x === child.x) {
    return 'M' + (parent.x + parent.width / 2) + ' ' + (parent.y + parent.height / 2) + 'V' + (child.y - child.height / 2);
  }
  const start = parent.x + parent.width, end = child.x;
  const side = Math.sign(child.y - parent.y);
  if (!side) return 'M' + start + ' ' + parent.y + 'H' + end;
  const span = Math.max(1, count - 1);
  const pitch = Math.min(13, (end - start - 30) / span);
  const x = (start + end) / 2 + ((count + 1) / 2 - distance) * pitch;
  const y = parent.y + side * (7 + (distance - 1) * Math.min(10, 20 / span));
  const r = Math.min(9, (end - start) * .19, Math.abs(child.y - y) / 2);
  return ['M', start, y, 'H', x - r, 'Q', x, y, x, y + side * r, 'V',
    child.y - side * r, 'Q', x, child.y, x + r, child.y, 'H', end].join(' ');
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
