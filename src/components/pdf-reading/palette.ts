import { ramps } from './heat-colors';
export const names = ['Viridis', 'Cividis', 'Plasma', 'Magma', 'Inferno', 'Turbo', 'YlOrRd', 'YlGnBu', 'Blues', '阅读紫'];
const colors: Record<string, string[]> = ramps;
export function validPalette(config: Palette) {
  return (
    names.includes(config.name) &&
    typeof config.rev === 'boolean' &&
    Number.isFinite(config.opacity) &&
    config.opacity >= 10 &&
    config.opacity <= 50
  );
}
export function gradient(name: string, rev: boolean) {
  const col = name === '阅读紫' ? ['#f3f2ff', '#6b5ce7'] : colors[name].filter((_, i) => i % 8 === 0);
  return 'linear-gradient(' + (rev ? '270deg' : '90deg') + ',' + col.join(',') + ')';
}
export function colorAt(v: number, { name, rev, opacity }: Palette, map = false) {
  if (!v) return 'transparent';
  const norm = rev ? 1 - v : v;
  let hex, alpha;
  if (name === '阅读紫') {
    hex = '#6b5ce7';
    alpha = map ? 0.3 + 0.7 * norm : ((0.09 + norm ** 0.72) * opacity) / 100;
  } else {
    hex = colors[name][Math.round(norm * 128)];
    alpha = map ? 0.77 + 0.23 * v : opacity / 100;
  }
  return (
    hex +
    Math.round(Math.min(1, alpha) * 255)
      .toString(16)
      .padStart(2, '0')
  );
}
export type Palette = { name: string; rev: boolean; opacity: number };
