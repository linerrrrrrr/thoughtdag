import { overviewRulerTicks, rulerGeometry, type OverviewRulerMark, type OverviewRulerTick } from './overview-ruler';
import { rulerLane, rulerPreset, rulerSizeDefaults, type OverviewRulerStyle, type RulerDesign } from './ruler-design.ts';

const dualTracks = new WeakMap<OverviewRulerMark[], { height: number; ticks: OverviewRulerTick[] }>();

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

export interface RulerLine { top: number; length: number }
export interface RulerSource { from: number; to: number }

/** Fix the coordinate system before deciding how many layers will paint it.
 * The source is the measured body viewport or the whole document projection.
 * A line sample, annotation or reading cue can never enlarge the domain. */
export function rulerPositions(marks: OverviewRulerMark[], height: number, style: OverviewRulerStyle,
  measured?: ReadonlyMap<string, number>, design = rulerPreset(style), lines: RulerLine[] = [], source?: RulerSource) {
  const body = source && source.to > source.from + .5 ? source : { from: 0, to: height };
  const length = body.to - body.from;
  const y = (mark: OverviewRulerMark) => measured?.get(mark.id) ?? body.from + mark.fraction * length;
  const chapters = marks.filter(m => m.chapter?.kind === 'chapter')
    .map(m => ({ id: m.id, start: y(m) })).sort((a, b) => a.start - b.start);
  const pad = rulerGeometry.hitHeight / 2;
  const inset = design.fillRange && length > .5 && height > 2 * pad ? pad : 0;
  const span = height - 2 * inset;
  const project = (raw: number) => inset
    ? inset + span * Math.max(0, Math.min(1, (raw - body.from) / length)) : raw;
  const tops = inset || source
    ? new Map(marks.map(mark => [mark.id, project(y(mark)) - inset])) : measured;
  const packed = packTracks(marks, span, design, tops);
  const ticks = inset ? packed.map(t => ({ ...t, top: t.top + inset })) : packed;
  const samples = !design.lines ? [] : inset
    ? lines.map(l => ({ ...l, top: project(l.top) })) : lines;
  const chapterSpans = chapters.map(({ start, id }, i) =>
    ({ id, top: project(start), bottom: project(chapters[i + 1]?.start ?? body.to) }));

  // Only a document without a measured viewport needs the outermost marks
  // as a hint for the reading range. A single mark still permits scrolling.
  const first = ticks[0]?.top, last = ticks.at(-1)?.top;
  const bounded = !source && !inset && last !== undefined && last > first + .5;
  const from = inset ? 0 : bounded ? Math.max(0, first - pad) : body.from;
  const to = inset ? height : bounded ? Math.min(height, last + pad) : body.to;
  return { ticks, lines: samples, from, to, active: to > from, project, chapterSpans,
    start: bounded ? first : project(body.from), end: bounded ? last : project(body.to) };
}

const projectedTracks = new WeakMap<OverviewRulerMark[], { key: string; ticks: OverviewRulerTick[] }>();
export function canvasRulerTicks(marks: OverviewRulerMark[], height: number, style: OverviewRulerStyle,
  measured?: ReadonlyMap<string, number>, design = rulerPreset(style)): OverviewRulerTick[] {
  if (!design.fillRange) return packTracks(marks, height, design, measured);
  const key = [height, design.lanes].join('/');
  const previous = measured?.size ? undefined : projectedTracks.get(marks);
  if (previous?.key === key) return previous.ticks;
  const { ticks } = rulerPositions(marks, height, style, measured, design);
  if (!measured?.size) projectedTracks.set(marks, { key, ticks });
  return ticks;
}

/** A heading and a highlight can occupy exactly the same row in different
 * lanes. Pack each lane independently, keeping DOM and keyboard order vertical. */
function packTracks(marks: OverviewRulerMark[], height: number, design: RulerDesign, measured?: ReadonlyMap<string, number>) {
  if (design.lanes === 'shared') return overviewRulerTicks(marks, height, measured);
  const previous = !measured?.size ? dualTracks.get(marks) : undefined;
  if (previous?.height === height) return previous.ticks;
  const lanes: OverviewRulerMark[][] = [[], []];
  for (const mark of marks) lanes[rulerLane(design, mark.chapter?.kind ?? 'highlight')].push(mark);
  const ticks = lanes.flatMap(lane => overviewRulerTicks(lane, height, measured)).sort((a,b) => a.top - b.top);
  if (!measured?.size) dualTracks.set(marks, { height, ticks });
  return ticks;
}
