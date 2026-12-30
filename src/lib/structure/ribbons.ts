import type { ChapterTree, Run } from './allocation';
import { boundary, type ReadingSurface } from './surface';
import { railWidth, type Box, type RangeTracks } from './tree-layout';

interface Origin extends Run {
  box: Box;
  rank: number;
  lo: number;
  hi: number;
  order: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

// The open path starts with one horizontal stroke. Its two contours meet
// back at the fork, so SVG fills only the fan and never retraces the stem.
function contour(x: number, y: number, fork: number, target: number, lo: number, hi: number) {
  const a = round(fork + (target - fork) * .44), b = round(target - (target - fork) * .38);
  return 'M' + x + ' ' + y + 'H' + fork + 'C' + a + ' ' + y + ' ' + b + ' ' + lo + ' ' + target + ' ' + lo
    + 'L' + target + ' ' + hi + 'C' + b + ' ' + hi + ' ' + a + ' ' + y + ' ' + fork + ' ' + y;
}

export function ribbons(tree: ChapterTree, bands: Run[], tracks: RangeTracks, boxes: Map<string, Box>,
  view: ReadingSurface, scroll: number, width: number, height: number, titleId?: string) {
  // The rail still spans whole chapters. Only the non-overlapping runs of
  // the reading surface feed the ribbons, including rolled-up descendants.
  const active = new Set(tracks.map(r => r.id));
  const target = width + railWidth - 1;
  let edge = 0;
  for (const box of boxes.values()) {
    const x = box.x + box.width;
    if (x < target) edge = Math.max(edge, x);
  }
  // Even the last column gets a straight lead. A shared fork and horizontal
  // controls keep ordered ribbons apart while the source scrolls.
  const fork = round(edge + (target - edge) * .28);
  const items: Origin[] = [], counts = new Map<Box, number>();
  for (const band of bands) {
    if (!active.has(band.id) || (band.id === titleId && active.size > 1)) continue;
    const row = tree.nodes.get(band.id)!;
    // A pending selection has no card until it is confirmed.
    const box = boxes.get(band.id) ?? boxes.get(row.parentId) ?? boxes.get('')!;
    if (box.x + box.width >= target) continue;
    const top = boundary(view, band.start).y - scroll, bottom = boundary(view, band.end).y - scroll;
    if (top >= height || bottom <= 0 || bottom <= top) continue;
    const gap = Math.min(3, (bottom - top) * .16);
    const lo = round(Math.max(-12, top) + gap), hi = round(Math.min(height + 12, bottom) - gap);
    const order = counts.get(box) ?? 0;
    counts.set(box, order + 1);
    items.push({ ...band, box, rank: row.depth, lo, hi, order });
  }
  return items.map(({ id, start, rank, box, order, lo, hi }) => {
    const count = counts.get(box)!;
    const parent = tree.nodes.get(box.id)?.children.some(child => boxes.has(child));
    const pitch = Math.min(12, box.height * (parent ? .32 : .64) / count);
    const y = box.y - (parent ? box.height * .22 : 0) + (order - (count - 1) / 2) * pitch;
    const d = contour(round(box.x + box.width), round(y), fork, target, lo, hi);
    return { id, start, rank, lo, hi, target, d };
  });
}
