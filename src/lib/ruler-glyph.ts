import { rulerColumns, rulerLane, rulerNumberWidth, rulerNumberScale, rulerPreset, type OverviewRulerStyle, type RulerDesign } from './ruler-design.ts';
import type { OverviewRulerMark } from './overview-ruler';

export type RulerKind = 'chapter' | 'section' | 'highlight';
export interface RulerGlyph {
  /** Canvas coordinates measured outward from the right edge of the card. */
  left: number;
  width: number;
  height: number;
  end: number;
  labelX?: number;
}

/** Stacks share a single measured outlet. Fit their ink between neighboring
 * rows on this lane, never changing the port or moving the chapter label. */
export function rulerStack(design: RulerDesign, glyph: RulerGlyph, kind: RulerKind,
  count: number, room: number, scale: number) {
  const rows = Math.min(count, 5);
  const numberOnly = kind === 'chapter' && design.mark === 'number';
  const point = kind === 'section' ? design.section === 'point' : kind === 'highlight' && design.point;
  // Fractional camera offsets can distribute a thin stroke over two pixels.
  // Leave a visible interval even then, within the available row height.
  const pitch = Math.min(2.5 * scale, room / rows);
  const height = Math.min(pitch * (point ? .68 : .45),
    (numberOnly ? design.numberSize * .07 : glyph.height) * scale);
  // The number-only rail has no dash slot. Use the inner part of the
  // four-unit gutter, leaving the adjacent highlight lane untouched.
  const width = point ? height : (numberOnly ? Math.min(2, design.numberSize * .25) : glyph.width) * scale;
  return { rows, pitch, height, width, inkHeight: height + (rows - 1) * pitch };
}

export function rulerRail(design: RulerDesign, digits = 2) {
  const columns = rulerColumns(design, digits);
  const glyphs = {
    chapter: sizedGlyph('chapter', digits, design),
    section: sizedGlyph('section', digits, design),
    highlight: sizedGlyph('highlight', digits, design),
  };
  const outer = Math.max(columns[columns.length - 1].right,
    glyphs.chapter.end, glyphs.section.end, glyphs.highlight.end);
  return { columns, outer, glyphs };
}

/** Number visible chapters in document order, before packing shared PDF
 * ports. Picking a different member of a stack must not renumber its peers. */
const indices = new WeakMap<OverviewRulerMark[], { numbers: Map<string, string>; digits: number; marks: OverviewRulerMark[] }>();
export function chapterLabels(marks: OverviewRulerMark[]) {
  const cached = indices.get(marks);
  if (cached) return cached;
  const numbers = new Map<string, string>();
  let digits = 2, ordinal = 0, painted = marks;
  for (const [i, mark] of marks.entries()) {
    const { chapter } = mark;
    if (!chapter) continue;
    if (chapter.kind === 'chapter') ordinal++;
    else if (chapter.label) {
      // Use a number slot without changing hierarchy or subsequent chapter numbers.
      if (painted === marks) painted = marks.slice();
      painted[i] = { ...mark, chapter: { ...chapter, kind: 'chapter' } };
    } else continue;
    const label = chapter.label ?? String(ordinal).padStart(2, '0');
    numbers.set(mark.id, label);
    digits = Math.max(digits, label.length);
  }
  const result = { numbers, digits, marks: painted };
  indices.set(marks, result);
  return result;
}

export function chapterNumbers(marks: OverviewRulerMark[]) {
  return chapterLabels(marks).numbers;
}

/** The painted tick and the source anchor share an endpoint, also when a
 * detached highlight dot changes into a short line during a drag. */
export function rulerGlyph(style: OverviewRulerStyle, kind: RulerKind, trackWidth = 6, digits = 2,
  design: RulerDesign = rulerPreset(style, trackWidth)): RulerGlyph {
  return sizedGlyph(kind, digits, design);
}

function sizedGlyph(kind: RulerKind, digits: number, design: RulerDesign): RulerGlyph {
  const glyph = baseGlyph(kind, digits, design);
  if (kind === 'chapter' && design.mark === 'number') return glyph;
  const col = rulerColumns(design, digits)[rulerLane(design, kind)];
  const point = kind === 'section' && design.section === 'point';
  const weight = design[`${kind}Weight`] / 100;
  const height = (point ? 3.5 : glyph.height) * weight;
  const length = kind === 'section' && design.section === 'long'
    ? Math.max(glyph.width, Math.min(col.width, glyph.width * 1.55)) : glyph.width;
  const centered = design.align === 'center' && (design.mark === 'ticks' || rulerLane(design, kind) !== 0);
  const desired = point ? height : length * design[`${kind}Length`] / 100;
  // Size the line from its actual outlet. Keep the opposite end out of
  // the adjacent lane even on the narrowest multi-track layouts.
  const width = Math.min(desired, col.width + (centered ? 3 : 2));
  let end = centered ? (col.left + col.right + width) / 2 : glyph.end;
  if (kind === 'section' && design.section !== 'short' && !centered) {
    end = Math.min(col.right, Math.max(glyph.end, col.left + width));
  }
  if (!centered) end = Math.max(end, col.left - 1 + width);
  // A dot needs its full diameter even when its connected line is shorter.
  if (point || (kind === 'highlight' && design.point)) end = Math.max(end, height);
  // At a zero gutter even the widest stroke must stay outside the card.
  const visibleWidth = Math.min(width, end);
  return { ...glyph, left: end - visibleWidth, width: visibleWidth, end, height };
}

/** Use the same line inset and width in the settings sample and canvas.
 * Altering the miniature never displaces the chapter or connection ports. */
export function rulerMapSize(design: RulerDesign, width: number) {
  const available = Math.max(2, width - Math.min(6, width * .4));
  const length = Math.min(width, available * design.mapWidth / 100);
  return { left: Math.min(Math.min(3, width / 5), width - length), length,
    weight: (design.step <= 3 ? 1 : 1.35) * design.mapWeight / 100 };
}

function baseGlyph(kind: RulerKind, digits: number, design: RulerDesign): RulerGlyph {
  const chapter = kind === 'chapter', highlight = kind === 'highlight';
  const lane = rulerLane(design, kind);
  const col = rulerColumns(design, digits)[lane];
  const center = col.left + col.width / 2;
  if (lane || design.mark === 'ticks') {
    const centered = design.align === 'center', out = design.align === 'out';
    const w = col.width;
    const width = centered ? (highlight ? w * .86 : chapter ? w + 2 : w * .72)
      : out ? (highlight ? w * .8125 : chapter ? w : w * .68)
      : (highlight ? w * .8 : chapter ? w : Math.max(2.6, w * .48));
    const end = centered ? center + width / 2 : col.right + (out ? chapter || highlight ? 2 : -1 : 0);
    const height = centered ? (highlight ? 8 : chapter ? 3.8 : 2.6)
      : highlight ? 3.45 : chapter ? 2.85 : 1.9;
    return { left: end - width, width, end, height: highlight && design.point ? 4.1 : height };
  }
  const numberWidth = rulerNumberWidth(design, digits);
  if (design.mark === 'number') {
    if (chapter) {
      const scale = rulerNumberScale(design);
      const width = numberWidth - 2 * scale;
      const end = center + numberWidth / 2 - .25 * scale;
      return { left: end - width, width, height: design.numberSize, end, labelX: center };
    }
    const width = highlight ? 5 : 7, end = center + (highlight ? 2.05 : 3.5);
    return { left: end - width, width, end, height: highlight ? design.point ? 4.1 : 2.5 : 1.2 };
  }
  const end = col.right, width = chapter ? 12 : highlight ? 15 : 9;
  return { left: end - width, width, end, height: chapter ? 1.6 : highlight ? 2.6 : 1.2,
    ...(chapter && { labelX: col.left + numberWidth / 2 }) };
}
