export function duration(s: number, en: boolean) {
  const n = Math.round(s),
    hours = Math.floor(n / 3600),
    mins = Math.floor((n % 3600) / 60),
    secs = n % 60;
  const parts = [];
  if (hours) parts.push([hours, en ? 'h' : '小时'] as const);
  if (mins || hours) parts.push([mins, en ? 'm' : '分'] as const);
  if (!hours && (!mins || secs)) parts.push([!n && s > 0 ? +s.toFixed(1) : secs, en ? 's' : '秒'] as const);
  return parts;
}
