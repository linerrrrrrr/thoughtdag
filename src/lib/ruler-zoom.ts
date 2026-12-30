import { COMPACT_MIN_ZOOM, SUMMARY_MIN_ZOOM } from './canvas-typography.ts';
import { rulerGeometry } from './canvas-dimensions.ts';
import { rulerRail, type RulerGlyph } from './ruler-glyph.ts';
import { rulerLane, rulerNumberScale, rulerSizeDefaults, type RulerDesign } from './ruler-design.ts';
import type { OverviewRulerTick } from './overview-ruler';

export type RulerOverview = 'compact' | 'summary';
interface Card {
  id: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  measured?: { width?: number; height?: number };
  hidden?: boolean;
  data: Record<string, unknown>;
}

const width = (n: Card) => n.measured?.width ?? n.width ?? 0;
const height = (n: Card) => n.measured?.height ?? n.height ?? 0;
const index = new WeakMap<readonly Card[], { ordered: Card[]; reach: number[]; gaps: Map<string, number> }>();

/** Canvas units to the closest right-hand card in the same vertical span.
 * Share one immutable snapshot across rulers. Panning/zooming never scans the graph. */
export function rulerRoom(cards: readonly Card[], owner: Card): number {
  let entry = index.get(cards);
  if (!entry) {
    const ordered = cards.filter(n => !n.hidden && n.data.stepKind !== 'frame')
      .sort((a, b) => a.position.x - b.position.x);
    let furthest = -Infinity;
    const reach = ordered.map(n => {
      furthest = Math.max(furthest, n.position.x + width(n));
      return furthest;
    });
    entry = { ordered, reach, gaps: new Map() };
    index.set(cards, entry);
  }
  const { ordered, reach, gaps } = entry;
  const known = gaps.get(owner.id);
  if (known !== undefined) return known;
  const right = owner.position.x + width(owner);
  const top = owner.position.y, bottom = top + height(owner);
  let lo = 0, hi = ordered.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ordered[mid].position.x < right) lo = mid + 1;
    else hi = mid;
  }
  let gap = Infinity;
  // A manually placed card may already cross this right edge. Inspect
  // only the preceding intervals that can still extend into the gutter.
  while (lo && reach[lo - 1] > right) lo--;
  for (let i = lo; i < ordered.length; i++) {
    const other = ordered[i];
    if (other.position.x - right > maxRoom) break;
    if (other.id !== owner.id && other.position.x + width(other) > right &&
        other.position.y < bottom && other.position.y + height(other) > top) {
      gap = Math.max(0, other.position.x - right);
      break;
    }
  }
  gaps.set(owner.id, gap);
  return gap;
}

// Allow the adjacent card's resize band to extend past its left edge.
export const RULER_RESIZE_BAND = 7;
// The widest screen-space reach at the minimum canvas zoom, plus the
// maximum saved gutter. A more distant neighbor cannot affect the rail.
const maxRoom = (rulerGeometry.hitWidth + RULER_RESIZE_BAND) / .04 + 32;

/** Thin only the labels, never the ports. Reserve room for the last chapter
 * when the first and last numbers both fit in the available height. */
export function condensedChapters(ticks: OverviewRulerTick[], numberSize = rulerSizeDefaults.numberSize, scale = 1) {
  const spacing = Math.max(rulerGeometry.hitHeight, (numberSize + 3) * scale);
  const compact = new Set<string>();
  const chapters = ticks.filter(tick => tick.mark.chapter?.kind === 'chapter');
  const last = chapters.at(-1);
  if (!last) return compact;
  let previous = -Infinity;
  for (const tick of chapters) {
    if (tick.top - previous < spacing ||
      (tick !== chapters[0] && tick !== last && last.top - tick.top < spacing)) {
      compact.add(tick.mark.id);
    } else previous = tick.top;
  }
  return compact;
}

/** Only the drawing is compensated. Keep the user's gutter in canvas units.
 * Never mutate the preset or change the list, identity or ordering of ports. */
export function projectRuler(design: RulerDesign, digits: number, level: RulerOverview | undefined,
  zoom: number, room: number, summaryExponent = 0) {
  const project = (drawing: RulerDesign, scale: number) => ({
    drawing, scale, room, ...rulerRail(drawing, digits),
    inset: Math.min(drawing.nodeGap * scale, rulerGeometry.axisOffset - rulerGeometry.tickWidth / 2),
  });
  if (!level) return project(design, 1);
  const scale = Math.max(1, level === 'summary' ? Math.max(zoom, SUMMARY_MIN_ZOOM) ** (summaryExponent - 1)
    : 1 / Math.max(zoom, COMPACT_MIN_ZOOM));
  const gap = Math.min(design.nodeGap, room * .15);
  const nodeGap = gap / scale;
  const original = { ...design, nodeGap };
  // Cap the detail budget at the normal reading distance even on the last
  // card in a row. Less space can only reduce detail, never enlarge it.
  const budget = Math.min(scale > 1 ? 80 - gap - 3 / zoom : Infinity,
    room - RULER_RESIZE_BAND / zoom, room - gap - 2 / zoom);
  const preferred = project(original, scale);
  if (preferred.outer * scale <= budget) return preferred;
  if (design.mark === 'dash') {
    const numbered = project({ ...original, mark: 'number' }, scale);
    if (numbered.outer * scale <= budget) return numbered;
  }
  // Preserve distinct lanes and wire handles on narrow or crowded cards.
  const ticks: RulerDesign = { ...original, mark: 'ticks', width: Math.min(6, design.width),
    align: 'end', spans: false, lines: false, reading: false,
    chapterLength: 100, chapterWeight: 42, sectionLength: 68, sectionWeight: 42 };
  const simple = project(ticks, scale);
  const ink = simple.outer - nodeGap;
  // Below the width of the resize band retain a small visible tick near
  // the owner. Its transparent hit extension is independently clipped.
  const available = Math.max(0, room - gap - Math.max(gap, Math.min(room * .65, RULER_RESIZE_BAND / zoom)));
  if (ink * scale <= available) return simple;
  const fitted = available / ink;
  return project({ ...ticks, nodeGap: fitted ? gap / fitted : 0 }, fitted);
}

type Projection = ReturnType<typeof projectRuler>;

/** Only marks on the same track compete for the vertical space of a stack. */
export function rulerStackRoom(ticks: OverviewRulerTick[], index: number, design: RulerDesign) {
  const here = ticks[index];
  const lane = rulerLane(design, here.mark.chapter?.kind ?? 'highlight');
  const distance = (step: number) => {
    for (let i = index + step; ticks[i]; i += step) {
      const other = ticks[i];
      if (rulerLane(design, other.mark.chapter?.kind ?? 'highlight') === lane) return Math.abs(other.top - here.top);
    }
    return Infinity;
  };
  return Math.min(distance(-1), distance(1));
}

/** Use the same label clearance and split hit areas in the app and in HTML. */
export function projectRulerRows(ticks: OverviewRulerTick[], projection: Projection, reduced: boolean) {
  const { drawing, scale, glyphs } = projection;
  const compact = drawing.mark !== 'ticks' ? condensedChapters(ticks, drawing.numberSize, scale) : undefined;
  const labels = scale > 1 && drawing.mark === 'dash'
    ? ticks.filter(t => t.mark.chapter?.kind === 'chapter' && !compact?.has(t.mark.id)) : [];
  let label = 0;
  return ticks.map((tick, i) => {
    const kind = tick.mark.chapter?.kind ?? 'highlight';
    const lane = rulerLane(drawing, kind);
    let glyph = glyphs[kind];
    // Shorten only the inner end of a line that would cross a nearby digit.
    while (label + 1 < labels.length && Math.abs(tick.top - labels[label + 1].top) < Math.abs(tick.top - labels[label].top)) label++;
    if (!lane && labels.length && kind !== 'chapter' && glyph.left < glyphs.chapter.left &&
        Math.abs(labels[label].top - tick.top) < (drawing.numberSize + glyph.height + 2) * scale / 2) {
      const left = Math.min(glyphs.chapter.left, glyph.end - 2);
      glyph = { ...glyph, left, width: glyph.end - left };
    }
    const paired = drawing.lanes !== 'shared' && [ticks[i - 1], ticks[i + 1]].some(other =>
      other && lane !== rulerLane(drawing, other.mark.chapter?.kind ?? 'highlight')
        && Math.abs(tick.top - other.top) < rulerGeometry.hitHeight * 2 * scale);
    const nearest = Math.min(tick.top - (ticks[i - 1]?.top ?? -Infinity), (ticks[i + 1]?.top ?? Infinity) - tick.top);
    const gap = reduced || compact?.size ? nearest : Infinity;
    return { kind, glyph, lane, paired, nearest, gap, condensed: compact?.has(tick.mark.id) } as const;
  });
}

/** Shared CSS geometry for the live canvas and the standalone HTML viewer. */
export function rulerDrawingStyle({ drawing, scale }: Projection, trackWidth: number) {
  return {
    '--ruler-resize-band': RULER_RESIZE_BAND + 'px',
    '--ruler-drawing-scale': scale,
    '--ruler-track-width': trackWidth * scale + 'px',
    '--ruler-number-scale': rulerNumberScale(drawing) * scale,
    '--ruler-highlight-scale': drawing.highlightWeight / 100 * scale,
    '--ruler-dot-radius': 2.05 * drawing.highlightWeight / 100 * scale + 'px',
  };
}

export function rulerMarkStyle({ columns, drawing, outer, inset, scale, room }: Projection,
  glyph: RulerGlyph, lane: number, paired: boolean, gap: number) {
  const splitLeft = paired && lane < columns.length - 1;
  const start = paired && lane ? columns[lane].left - 2 : Math.max(1, drawing.nodeGap - 4);
  const end = splitLeft ? columns[lane].right + 2 : outer + 4;
  return {
    left: glyph.left * scale - inset + 'px', width: glyph.width * scale + 'px',
    '--ruler-tick-height': glyph.height * scale + 'px',
    '--ruler-tick-width': glyph.width * scale + 'px',
    '--ruler-hit-start': (start - glyph.left) * scale + 'px',
    '--ruler-hit-room': Number.isFinite(room) ? (room - start * scale) + 'px' : undefined,
    '--ruler-row-width': (end - start) * scale + 'px',
    '--ruler-hit-width': splitLeft ? '0px' : undefined,
    '--ruler-neighbor-gap': gap > 0 && Number.isFinite(gap) ? gap + 'px' : undefined,
    '--ruler-number-x': glyph.labelX === undefined ? undefined : (glyph.labelX - glyph.left) * scale + 'px',
  };
}
