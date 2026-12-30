export function localDay(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [String(d.getFullYear()).padStart(4, '0'), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
}
export function dayOffset(date: string, delta: number) {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  return localDay(d);
}
export const spanDays = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

export const trendDays = 30;

// Anchor at local noon so calendar steps also work across daylight saving changes.
export function weekStart(anchor: string, offset = 0) {
  const d = new Date(anchor + 'T12:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 * offset);
  return localDay(d);
}

export interface PinnedDay {
  day: string;
  from: string;
  anchor: string;
}

export function visibleDays(today: string, weeks: number, pin: PinnedDay | null) {
  const viewFrom = pin?.from ?? dayOffset(today, 1 - trendDays);
  const viewTo = dayOffset(viewFrom, trendDays - 1);
  const endWeek = pin?.anchor ?? weekStart(today);
  const preferred = dayOffset(endWeek, -7 * (Math.max(1, weeks) - 1));
  const start = pin && pin.day < preferred ? weekStart(pin.day) : preferred;
  const last = dayOffset(start, 7 * Math.max(1, weeks) - 1);
  const end = last > today ? today : last;
  // Keep the pinned week stable as the viewport gains or loses whole rows.
  const pivot = pin ? weekStart(pin.day) : endWeek;
  const prior = (spanDays(start, pivot) - 1) / 7;
  const rest = (spanDays(pivot, endWeek) - 1) / 7 + 1;
  return { viewFrom, viewTo, start, end, prior, rest };
}

export function pinDay(day: string, today: string, weeks: number, range: ReturnType<typeof visibleDays>): PinnedDay {
  const { start, end, viewFrom, viewTo } = range;
  // Only move the other view when the selected day falls outside its window.
  const from = day < viewFrom ? day : day > viewTo ? dayOffset(day, 1 - trendDays) : viewFrom;
  const latest = weekStart(today);
  const anchor = !weeks ? latest : day < start ? weekStart(day, weeks - 1) : weekStart(day > end ? day : end);
  return { day, from, anchor: anchor > latest ? latest : anchor };
}
