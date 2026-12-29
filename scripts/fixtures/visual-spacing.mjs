import assert from 'node:assert/strict';
import { pngPixels } from './png-pixels.mjs';

export function assertVisualGap(label, result, expected, tolerance) {
  const check = (part, actual, target) => {
    assert.ok(Math.abs(actual - target) <= tolerance,
      `${label}${part}: painted gap ${actual.toFixed(2)}px, expected ${target} ± ${tolerance}px`);
  };
  // A divider can separate a framed control from a heading with extra leading.
  const split = typeof expected === 'object';
  if (split) assert.ok('beforeLine' in result && 'afterLine' in result, label + ' requires a visible divider');
  check('', result.gap, split ? expected.beforeLine + expected.afterLine : expected);
  if ('beforeLine' in result) {
    check(' before divider', result.beforeLine, split ? expected.beforeLine : expected / 2);
    check(' after divider', result.afterLine, split ? expected.afterLine : expected / 2);
  }
}

// A stable line box can still cut off glyphs on both sides of a toggle.
// Compare the real label against its own unclipped paint, at the same
// baseline, scale and width. Use only for labels that should fit in full.
export async function assertUnclippedLabel(label, scenario) {
  const page = label.page();
  const state = await label.evaluate(el => {
    const box = el.getBoundingClientRect(), row = el.parentElement.getBoundingClientRect();
    const x = Math.floor(box.left), y = Math.floor(row.top);
    return { style: el.getAttribute('style'), overflow: el.scrollWidth - el.clientWidth,
      clip: { x, y, width: Math.ceil(box.right) - x, height: Math.ceil(row.bottom) - y } };
  });
  assert.ok(state.overflow <= 1, scenario + ' truncates horizontally');
  const capture = async () => pngPixels(await page.screenshot({ clip: state.clip, caret: 'hide', animations: 'disabled' }));
  const actual = await capture();
  try {
    await label.evaluate(el => {
      el.style.setProperty('overflow', 'visible', 'important');
      el.style.setProperty('clip-path', 'none', 'important');
    });
    const full = await capture();
    await label.evaluate(el => el.style.setProperty('visibility', 'hidden', 'important'));
    const empty = await capture();
    let ink = 0, missing = 0, first;
    for (let y = 0; y < full.height; y++) for (let x = 0; x < full.width; x++) {
      const pixel = full.color(x, y), bg = empty.color(x, y), seen = actual.color(x, y);
      if (!pixel.some((v, i) => Math.abs(v - bg[i]) >= 24)) continue;
      ink++;
      if (pixel.some((v, i) => Math.abs(v - seen[i]) >= 24)) {
        first ??= [x, y];
        missing++;
      }
    }
    assert.ok(ink > 0, scenario + ' has no visible text');
    assert.equal(missing, 0, scenario + ' clips painted text (' + missing + ' of ' + ink + ' pixels, first at ' + first + ' in ' + full.width + ' × ' + full.height + ')');
  } finally {
    await label.evaluate((el, style) => {
      if (style == null) el.removeAttribute('style');
      else el.setAttribute('style', style);
    }, state.style);
  }
}

// Measure the painted fill and the actual ink separately from the hit box.
// Repainting a rounded corner can change a few antialiased pixels even when
// its edge stays put. Count changes as text only where the isolated label
// also paints, with the fill hidden. No geometrical inset is assumed.
export async function actionPaint(button, field, scale, quiet) {
  const page = button.page();
  const [rect, box, peer] = await Promise.all([button.boundingBox(), field.boundingBox(), quiet?.boundingBox()]);
  assert.ok(rect && box && scale > 0 && (!quiet || peer), 'Expected adjacent visible controls');
  const x = Math.floor(peer?.x ?? rect.x), y = Math.floor(Math.max(box.y, box.y + box.height - 20));
  const clip = { x, y, width: Math.ceil(Math.max(rect.x + rect.width, box.x + box.width)) - x,
    height: Math.ceil(rect.y + rect.height) - y };
  const capture = async style => pngPixels(await page.screenshot({ clip, style, animations: 'disabled', caret: 'hide' }));
  const buttons = quiet ? [button, quiet] : [button];
  try {
    await field.evaluate(el => el.setAttribute('data-paint-probe', 'field'));
    for (const target of buttons) await target.evaluate(el => el.setAttribute('data-paint-probe', 'button'));
    const visible = await capture();
    const solid = await capture('[data-paint-probe="button"] { color: transparent !important; }');
    const empty = await capture('[data-paint-probe] { opacity: 0 !important; transition: none !important; }');
    const labels = await capture(`
      [data-paint-probe="button"]::after { visibility: hidden !important; }
      [data-paint-probe="button"] { -webkit-text-fill-color: var(--color-ink) !important; }
    `);
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    const start = Math.round((rect.y - y) * dpr);
    const split = Math.round((rect.x - x) * dpr);
    const bounds = (a, b, from, to, threshold, lo = 0, hi = a.width, ink = false) => {
      let left = a.width, right = -1, top = a.height, bottom = -1;
      for (let row = from; row < to; row++) for (let col = lo; col < hi; col++) {
        const bg = b.color(col, row);
        if (!a.color(col, row).some((v, i) => Math.abs(v - bg[i]) >= threshold)) continue;
        if (ink) {
          const paper = empty.color(col, row);
          if (!labels.color(col, row).some((v, i) => Math.abs(v - paper[i]) >= threshold)) continue;
        }
        left = Math.min(left, col);
        right = Math.max(right, col);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      }
      assert.ok(right >= left, 'Missing button paint, label or field edge');
      return { left, right, top, bottom };
    };
    const input = bounds(solid, empty, 0, start, 8);
    const fill = bounds(solid, empty, start, visible.height, 20, split);
    const text = bounds(visible, solid, start, visible.height, 20, split, visible.width, true);
    const other = peer && bounds(visible, solid, start, visible.height, 20, 0, split, true);
    const unit = scale * dpr;
    return {
      left: (text.left - fill.left) / unit, right: (fill.right - text.right) / unit,
      top: (text.top - fill.top) / unit, bottom: (fill.bottom - text.bottom) / unit,
      height: (fill.bottom - fill.top + 1) / unit, edgeDelta: (fill.right - input.right) / dpr,
      ...(other && { labelDelta: (text.top + text.bottom - other.top - other.bottom) / (2 * unit) }),
    };
  } finally {
    await Promise.all([field, ...buttons].map(target => target.evaluate(el => el.removeAttribute('data-paint-probe'))));
  }
}

export function assertInlinePrimaryPaint(surface, inset, scale) {
  assert.ok(Math.abs(inset.height - 20) * scale <= 1, surface + ' Save fill height: ' + inset.height);
  for (const edge of ['left', 'right']) {
    assert.ok(Math.abs(inset[edge] - 12) <= 1.5, surface + ' Save label ' + edge + ': ' + inset[edge]);
  }
  assert.ok(Math.min(inset.top, inset.bottom) >= 3 && Math.abs(inset.top - inset.bottom) <= 2,
    surface + ' Save vertical insets ' + JSON.stringify(inset));
  assert.ok(Math.abs(inset.edgeDelta) <= 1, surface + ' Save fill must line up with the summary');
  assert.ok(Math.abs(inset.labelDelta) <= 1.5, surface + ' Cancel and Save ink centers differ by ' + inset.labelDelta);
}

// Element rectangles locate the search windows, never the visible edges.
export async function visualGap(before, after, {
  axis = 'y', divider, scale, scroll, glyphOverhang = true, firstTrack = false, secondTrack = false, minChannelDelta = 10,
} = {}) {
  const page = before.page();
  const vertical = axis === 'y';
  assert.ok(Number.isFinite(minChannelDelta) && minChannelDelta > 0 && minChannelDelta <= 255);
  assert.ok(Number.isFinite(scale) && scale > 0, 'Supply the active UI or canvas scale');
  assert.ok(vertical || (axis === 'x' && !divider && !firstTrack && !secondTrack));
  const [a, b] = await Promise.all([before.elementHandle(), after.elementHandle()]);
  const separator = divider && await divider.elementHandle();
  const scroller = scroll && await scroll.elementHandle();
  try {
    const region = await page.evaluate(async ({ a, b, scroller, separator, scale, vertical, glyphOverhang }) => {
      const rect = el => el.getBoundingClientRect().toJSON();
      await document.fonts.ready;
      if (scroller && vertical) {
        const view = rect(scroller);
        const start = rect(a).bottom, end = rect(b).top;
        if (start < view.top + 56 || end > view.bottom - 56) {
          scroller.scrollTop += ((start + end) - (view.top + view.bottom)) / (2 * scale);
        }
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Cap-height trimming can leave CJK strokes outside the element. Expand
      // only the vertical search window for trimmed labels, never their hit area.
      const searchBox = el => {
        const box = rect(el);
        if (glyphOverhang && vertical && getComputedStyle(el).textBoxTrim?.startsWith('trim-')) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          if (text.height) {
            box.top = Math.min(box.top, text.top);
            box.bottom = Math.max(box.bottom, text.bottom);
          }
        }
        return box;
      };
      const bounds = [searchBox(a), searchBox(b)];
      const [first, second] = bounds;
      const side = vertical ? 'top' : 'left', far = vertical ? 'bottom' : 'right';
      const across = vertical ? 'left' : 'top', end = vertical ? 'right' : 'bottom';
      const extent = vertical ? innerHeight : innerWidth;
      const view = scroller ? rect(scroller) : { [side]: 0, [far]: extent };
      const startPx = Math.floor(Math.max(0, view[side], first[far] - 80));
      const endPx = Math.ceil(Math.min(extent, view[far], second[side] + 80));
      const low = Math.floor(Math.max(0, Math.min(first[across], second[across])));
      const high = Math.ceil(Math.min(vertical ? innerWidth : innerHeight, Math.max(first[end], second[end])));
      if (startPx >= first[far] || endPx <= second[side] || high <= low) throw Error('Spacing anchors outside the visible area');
      const clip = vertical ? { x: low, y: startPx, width: high - low, height: endPx - startPx }
        : { x: startPx, y: low, width: endPx - startPx, height: high - low };
      a.setAttribute('data-spacing-probe', 'first');
      b.setAttribute('data-spacing-probe', 'last');
      separator?.setAttribute('data-spacing-divider', '');
      // Touching targets can share a rasterized pixel at fractional zoom.
      // Hiding both at once would count the next field's border as button ink.
      return { clip, bounds, dpr: window.devicePixelRatio, line: separator && rect(separator), overlap: first[far] >= second[side] - 1 };
    }, { a, b, scroller, separator, scale, vertical, glyphOverhang });
    const options = { clip: region.clip, caret: 'hide', animations: 'disabled' };
    const visible = pngPixels(await page.screenshot(options));
    async function suppress(selector) {
      const image = pngPixels(await page.screenshot({ ...options,
        style: selector + ' { opacity: 0 !important; transition: none !important; }' +
          '[data-spacing-divider] { border-top-color: transparent !important; --reading-divider-between: transparent !important; }' }));
      assert.equal(visible.width, image.width);
      assert.equal(visible.height, image.height);
      return image;
    }
    // A transparent hit area may extend over another element's ink.
    const firstImage = await suppress(region.overlap ? '[data-spacing-probe="first"]' : '[data-spacing-probe]');
    const lastImage = region.overlap ? await suppress('[data-spacing-probe="last"]') : firstImage;
    // A fractional device scale rounds the screenshot to whole physical pixels.
    const { dpr } = region;
    const start = vertical ? region.clip.y : region.clip.x;
    const toPx = pos => Math.round((pos - start) * dpr);
    const side = vertical ? 'top' : 'left', far = vertical ? 'bottom' : 'right';
    function edge(box, first, track, empty) {
      const low = Math.max(0, toPx(box[side]));
      const high = Math.min(vertical ? visible.height : visible.width, toPx(box[far]));
      const origin = vertical ? region.clip.x : region.clip.y;
      const lo = Math.max(0, Math.round(((vertical ? box.left : box.top) - origin) * dpr));
      const hi = Math.min(vertical ? visible.width : visible.height, Math.round(((vertical ? box.right : box.bottom) - origin) * dpr));
      // Only a continuous rail spans much of the width. The movable thumb
      // must not change the measured separation when its value changes.
      const minimum = track ? (hi - lo) / 3 : 2;
      for (let p = first ? high - 1 : low; p >= low && p < high; p += first ? -1 : 1) {
        let painted = 0;
        for (let q = lo; q < hi; q++) {
          const x = vertical ? q : p, y = vertical ? p : q;
          const rgb = visible.color(x, y), bg = empty.color(x, y);
          if (rgb.some((v, i) => Math.abs(v - bg[i]) >= minChannelDelta) && ++painted >= minimum) return first ? p + 1 : p;
        }
      }
      throw Error('No visible pixels for ' + (first ? before : after));
    }
    const from = edge(region.bounds[0], true, firstTrack, firstImage);
    const to = edge(region.bounds[1], false, secondTrack, lastImage);
    const unit = dpr * scale;
    if (!separator) return { gap: (to - from) / unit };
    // Scan the painted separator itself. A transparent or missing border
    // with the right computed thickness must fail this check.
    const line = { ...region.line, top: region.line.top - 1, bottom: region.line.top + 3 };
    const beforeLine = (edge(line, false, true, firstImage) - from) / unit;
    const afterLine = (to - edge(line, true, true, firstImage)) / unit;
    return { gap: beforeLine + afterLine, beforeLine, afterLine };
  } finally {
    await page.evaluate(([a, b, separator]) => {
      a.removeAttribute('data-spacing-probe');
      b.removeAttribute('data-spacing-probe');
      separator?.removeAttribute('data-spacing-divider');
    }, [a, b, separator]);
    await Promise.all([a, b, separator, scroller].filter(Boolean).map(el => el.dispose()));
  }
}
