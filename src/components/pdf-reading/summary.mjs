import { combine } from './combine.mjs';

export function day(at) {
  const d = new Date(at);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
function split(at, ms, fn) {
  while (ms > 0) {
    const d = new Date(at);
    const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const n = Math.min(ms, end - at);
    if (!(n > 0)) break;
    fn(day(at), n);
    at += n;
    ms -= n;
  }
}
const located = (s) => s[0] > 0 && ((s[1] != null && s[2] > s[1]) || Array.isArray(s[3]));
const weights = (s) => (s[1] == null ? 1 : s[2] - s[1]);
// Both views use one clock for each document. Walk the measured intervals
// once and allocate only the uncovered portions of each estimate.
function allocate({ measured, estimates }, emit) {
  measured.sort((a, b) => a[0] - b[0]);
  let index = 0,
    through = -Infinity;
  for (const { at, ms, spans } of estimates) {
    const end = at + ms;
    let start = Math.max(at, through);
    if (start >= end) continue;
    through = end;
    while (index < measured.length) {
      const [from, to] = measured[index];
      if (from >= end) break;
      if (from > start) emit(start, from - start, spans);
      start = Math.max(start, to);
      if (start >= end) break;
      index++;
    }
    if (start < end) emit(start, end - start, spans);
  }
}
const timingParts = () => ({ advance: 0, frame: 0, tip: 0, 'wave-rest': 0, inferred: 0 });
const behaviorCounts = () => ({ drag: 0, select: 0, pen: 0, tip: 0, 'wave-rest': 0, frame: 0 });
export function daily(entries, collectHeat = true) {
  const { contacts, rests, revisits } = combine(entries);
  const days = new Map(),
    windows = new Map();
  function row(date) {
    if (!days.has(date)) days.set(date, { date, items: [], parts: timingParts(), counts: behaviorCounts(), count: 0, revisits: 0, ms: 0 });
    return days.get(date);
  }
  function add(date, kind, ms, spans) {
    const bucket = row(date);
    if (kind === 'count') bucket.count++;
    else {
      bucket.parts[kind] += ms;
      if (kind !== 'inferred') bucket.ms += ms;
    }
    if (collectHeat) bucket.items.push({ kind, ms, spans });
  }
  function locations(spans) {
    if (!spans?.length) return [];
    if (collectHeat) return spans.filter(located);
    return spans.some(located) ? spans : [];
  }
  function elapsed(book, at, { kind, ms, spans }) {
    const hit = locations(spans);
    if (!hit.length || !Number.isFinite(ms) || ms <= 0) return;
    if (kind === 'inferred') {
      if (!windows.has(book)) windows.set(book, { measured: [], estimates: [] });
      windows.get(book).estimates.push({ at, ms, spans: hit });
      return;
    }
    // A pause belongs to the day it started, even when its duration spans midnight.
    if (kind !== 'advance') row(day(at)).counts[kind]++;
    windows.get(book)?.measured.push([at, at + ms]);
    split(at, ms, (date, n) => add(date, kind, n, hit));
  }
  for (const r of contacts) {
    // A drag or keyboard selection is counted once, even after an annotation.
    if (r.kind === 'advance') continue;
    const spans = locations(r.spans);
    if (spans.length) {
      const date = day(r.at);
      row(date).counts[r.kind]++;
      add(date, 'count', 0, spans);
    }
  }
  // One return trajectory may cover multiple fragments of the same drag.
  for (const r of revisits) if (r.spans?.some(located)) row(day(r.at)).revisits++;
  // Index estimates first. Books without estimates need no interval storage.
  for (const r of rests) if (r.kind === 'inferred') elapsed(r.book, r.at, r);
  // Time of a long keypress belongs to the actual chunk, not the entire run.
  for (const [[book, at], event] of entries) if (event.kind === 'advance') elapsed(book, at, event);
  // Keep older after-selection and viewport records in the journal only.
  for (const r of rests) if (['tip', 'frame', 'wave-rest'].includes(r.kind)) elapsed(r.book, r.at, r);
  for (const window of windows.values())
    allocate(window, (at, ms, spans) => {
      split(at, ms, (date, n) => add(date, 'inferred', n, spans));
    });
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
export function totals(days, period, includeInferred = false) {
  const rows = [],
    items = [],
    counts = behaviorCounts(),
    parts = timingParts();
  let ms = 0,
    count = 0,
    active = 0,
    revisits = 0;
  for (const r of days) {
    const value = r.ms + (includeInferred ? r.parts.inferred : 0);
    if (value || r.count) rows.push({ date: r.date, seconds: value / 1000, count: r.count });
    if (period.from && (r.date < period.from || r.date > period.to)) continue;
    if (value || r.count) active++;
    count += r.count;
    ms += value;
    revisits += r.revisits;
    for (const kind in counts) counts[kind] += r.counts[kind];
    for (const kind in parts) parts[kind] += r.parts[kind];
    for (const item of r.items) {
      if (includeInferred || item.kind !== 'inferred') items.push(item);
    }
  }
  return { rows, items, parts, counts, count, revisits, seconds: ms / 1000, active };
}
// Store half-open segments. Time is shared across text in a frame, never multiplied by its length.
export function project(items, time) {
  const points = new Map(),
    rects = new Map(),
    pages = new Map();
  let peak = 0;
  const tick = (m, x, delta) => m.set(x, (m.get(x) || 0) + delta);
  for (const { kind, ms, spans } of items) {
    if ((kind === 'count') === time) continue;
    const per = time ? ms / 1000 / spans.reduce((n, s) => n + weights(s), 0) : 1;
    for (const s of spans) {
      const [p, lo, hi, a, b] = s;
      if (lo == null) {
        const key = JSON.stringify([p, a, b]),
          r = rects.get(key) || { p, a, b, value: 0 };
        r.value += per;
        rects.set(key, r);
        peak = Math.max(peak, r.value);
        continue;
      }
      if (!points.has(p)) points.set(p, new Map());
      const m = points.get(p);
      tick(m, lo, per);
      tick(m, hi, -per);
    }
  }
  for (const [page, edges] of points) {
    const parts = [];
    let start = 0,
      v = 0;
    for (const x of [...edges.keys()].sort((a, b) => a - b)) {
      if (x > start && v > 1e-9) {
        const last = parts.at(-1);
        if (last && last.end === start && Math.abs(last.value - v) < 1e-9) last.end = x;
        else parts.push({ start, end: x, value: v });
        peak = Math.max(peak, v);
      }
      v += edges.get(x);
      start = x;
    }
    pages.set(page, parts);
  }
  const top = time ? (peak > 0 ? Math.max(0.01, Number(peak.toPrecision(2))) : 1) : Math.max(2, peak);
  return { pages, rects, peak, top, time };
}
export function intensity(value, model) {
  if (!value) return 0;
  const v = Math.min(1, value / model.top);
  return model.time ? Math.sqrt(v) : v;
}
