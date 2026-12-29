export function localDay(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [String(d.getFullYear()).padStart(4, '0'), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
}
export const today = localDay(new Date());
export function dayOffset(date: string, delta: number) {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  return localDay(d);
}
export const spanDays = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
