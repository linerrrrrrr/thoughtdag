import assert from 'node:assert/strict';
import { pngPixels } from './png-pixels.mjs';

// Subtract a second capture with only the divider paint suppressed. This
// excludes the fill transition itself even at fractional camera offsets.
export async function inspectReadingDividers(page, lines, label, theme, zoom) {
  const failures = [];
  const { rgb, dpr } = await page.evaluate(() => {
    const ink = document.createElement('canvas').getContext('2d');
    ink.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-ink');
    ink.fillRect(0, 0, 1, 1);
    return { rgb: [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3), dpr: window.devicePixelRatio };
  });
  // Keep the clip origin on device pixels, including at 125% display scale.
  const top = 4 * Math.floor((Math.min(...lines.map(l => l.y)) - 4) / 4);
  const clip = { x: 0, y: top, width: page.viewportSize().width, height: Math.ceil(Math.max(...lines.map(l => l.y))) - top + 4 };
  const shoot = async style => pngPixels(await page.screenshot({ clip, animations: 'disabled', caret: 'hide', style }));
  const image = await shoot();
  const base = await shoot(':root { --reading-divider-edge: transparent !important; --reading-divider-between: transparent !important; }');
  const initial = theme === 'light' ? .7 : .5;
  const canvas = [];
  for (const { surface, role, left, right, y, scale } of lines) {
    const target = surface === 'panel' ? initial :
      initial * Math.min(8 / 7, Math.max(6 / 7, zoom ** .2)) * Math.min(1, zoom * scale / .32);
    const alpha = role === 'rows' ? .19 : .16;
    const widths = [];
    const start = Math.ceil((left + (surface === 'start' ? Math.max(2, 3 * zoom) : 1)) * dpr);
    const end = Math.floor((right - 1) * dpr);
    assert.ok(end <= image.width && (y - top + 2) * dpr <= image.height && end - start > 20, label + ' must fit in the screenshot');
    for (let x = start; x < end; x++) {
      let width = 0;
      for (let row = Math.floor((y - top - 2) * dpr); row < Math.ceil((y - top + 2) * dpr); row++) {
        const before = base.color(x, row);
        const after = image.color(x, row);
        // Integrate the coverage of fractional pixels in the direction of the ink.
        const delta = after.reduce((sum, c, i) => sum + c - before[i], 0);
        const contrast = rgb.reduce((sum, c, i) => sum + c - before[i], 0);
        if (Math.abs(contrast) > 100) width += delta / contrast / alpha / dpr;
      }
      widths.push(width);
    }
    const name = [label, dpr + 'x', surface, role].join(' ');
    const gap = widths.findIndex(width => width < target * .2);
    if (gap >= 0) failures.push(name + ' gap at x=' + (start + gap) / dpr);
    widths.sort((a, b) => a - b);
    const median = widths[Math.floor(widths.length / 2)];
    if (surface !== 'panel') canvas.push(median);
    // Hold the two chosen reference weights to a tighter tolerance.
    const tolerance = surface === 'panel' || zoom === 1 ? .075 : .1;
    if (Math.abs(median - target) > tolerance || widths.at(-1) > target + tolerance + .08) {
      failures.push(name + ' expected ' + target.toFixed(3) + 'px, saw ' + median.toFixed(3) +
        'px (max ' + widths.at(-1).toFixed(3) + 'px)');
    }
  }
  const mean = canvas.length ? canvas.reduce((sum, width) => sum + width, 0) / canvas.length : undefined;
  return { failures, mean };
}
