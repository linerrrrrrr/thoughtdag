import type { PdfActivityEntry } from '../../lib/reading/pdf-journal';

type Span = NonNullable<PdfActivityEntry[1]['spans']>[number];
type Counts = Record<'drag' | 'select' | 'pen' | 'tip' | 'wave-rest' | 'frame', number>;
type Timing = 'tip' | 'frame' | 'advance' | 'wave-rest' | 'inferred';
type Item = { kind: Timing | 'count'; ms: number; spans: Span[] };
export interface DayBucket {
  date: string;
  count: number;
  revisits: number;
  ms: number;
  counts: Counts;
  parts: Record<Timing, number>;
  items: Item[];
}
export interface Summary {
  rows: { date: string; seconds: number; count: number }[];
  counts: Counts;
  parts: Record<Timing, number>;
  items: Item[];
  count: number;
  revisits: number;
  seconds: number;
  active: number;
}
export interface HeatSegment {
  start: number;
  end: number;
  value: number;
}
type Box = [number, number, number, number];
export interface HeatModel {
  pages: Map<number, HeatSegment[]>;
  rects: Map<string, { p: number; a: Box; b: Box; value: number }>;
  peak: number;
  top: number;
  time: boolean;
}

export function day(at: number): string;
export function daily(entries: PdfActivityEntry[], collectHeat?: boolean): DayBucket[];
export function totals(days: DayBucket[], period: { from: string; to: string }, includeInferred?: boolean): Summary;
export function project(items: Item[], time: boolean): HeatModel;
export function intensity(value: number, model: HeatModel): number;
