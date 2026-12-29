import assert from 'node:assert/strict';
import { pngPixels } from './png-pixels.mjs';

const near = (left, right, tolerance) => left.every((value, index) => Math.abs(value - right[index]) <= tolerance);
const paintedInk = (pixel, colors) => near(pixel, colors.ink, 58) || near(pixel, colors.muted, 32) || near(pixel, colors.faint, 24);

/** Identify the fixed toolbar by its stable glyph positions. Its card and ink
 * colors also occur in nodes behind it, so regional color totals alone cannot
 * distinguish a missing toolbar from an exposed node body. */
export function canvasToolbarInkMask(references, { viewport, regions, colors }) {
  assert.ok(references.length >= 2, 'Toolbar identity needs both settled references');
  const images = references.map(bytes => pngPixels(bytes));
  images.forEach((image, index) => assert.deepEqual({ width: image.width, height: image.height }, viewport,
    `Toolbar reference ${index}: capture raster mismatch`));
  const bounds = regions.toolbar, points = [];
  const left = Math.max(0, Math.ceil(bounds.x)), top = Math.max(0, Math.ceil(bounds.y));
  const right = Math.min(viewport.width, Math.floor(bounds.x + bounds.width));
  const bottom = Math.min(viewport.height, Math.floor(bounds.y + bounds.height));
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (images.every(image => paintedInk(image.color(x, y), colors))) points.push([x, y]);
    }
  }
  assert.ok(points.length >= 24, 'The toolbar fixture needs enough stable glyph pixels to establish its identity');
  return points;
}

function blendedInkCoverage(foreground, background) {
  const direction = foreground.map((value, index) => value - background[index]);
  const lengthSquared = direction.reduce((sum, value) => sum + value * value, 0);
  const cache = new Map();
  return pixel => {
    const key = pixel[0] * 65536 + pixel[1] * 256 + pixel[2];
    if (cache.has(key)) return cache.get(key);
    const alpha = pixel.reduce((sum, value, index) => sum + (value - background[index]) * direction[index], 0) / lengthSquared;
    const residual = Math.max(...pixel.map((value, index) => Math.abs(value - background[index] - alpha * direction[index])));
    const coverage = alpha >= .15 && alpha <= 1.03 && residual <= 4 ? Math.min(1, alpha) : 0;
    cache.set(key, coverage);
    return coverage;
  };
}

/** Count actual painted pixels in screen-space regions, independently of DOM
 * visibility and hit testing. The fixture uses dark, opaque product surfaces;
 * text, cards and wires have separate colors so a surviving bitmap or shell
 * cannot stand in for readable text. */
export function canvasPaintSample(bytes, { viewport, regions, colors, toolbarInkMask }) {
  const image = pngPixels(bytes);
  const scaleX = image.width / viewport.width, scaleY = image.height / viewport.height;
  const wireCoverage = blendedInkCoverage(colors.accent, colors.background);
  const sample = { raster: { width: image.width, height: image.height } };
  for (const [name, bounds] of Object.entries(regions)) {
    const left = Math.max(0, Math.ceil(bounds.x * scaleX));
    const top = Math.max(0, Math.ceil(bounds.y * scaleY));
    const right = Math.min(image.width, Math.floor((bounds.x + bounds.width) * scaleX));
    const bottom = Math.min(image.height, Math.floor((bounds.y + bounds.height) * scaleY));
    // Miniature nodes are themselves subpixel geometry. Their small region is
    // cheap to sample densely and must not alias against a 2 CSS-pixel grid.
    const stepX = name === 'minimap' ? 1 : Math.max(1, Math.round(scaleX * 2));
    const stepY = name === 'minimap' ? 1 : Math.max(1, Math.round(scaleY * 2));
    let text = 0, surface = 0, symbols = 0, area = 0;
    for (let y = top; y < bottom; y += stepY) {
      for (let x = left; x < right; x += stepX) {
        const pixel = image.color(x, y);
        area++;
        if (paintedInk(pixel, colors)) text++;
        if (near(pixel, colors.surfaces[name], 3)) surface++;
        if (colors.minimap.some(color => near(pixel, color, 6))) symbols++;
      }
    }
    sample[name] = { text: text / Math.max(1, area), surface: surface / Math.max(1, area), symbols: symbols / Math.max(1, area) };
    if (name === 'content') {
      // Compact wires can be narrower than a CSS pixel. Integrate their ink at
      // every raster pixel; a sparse grid or only fully opaque accent pixels
      // aliases when the camera moves or CDP downscales a high-DPR frame.
      // Canvas on opposite sides excludes accent controls inside node cards.
      const dx = Math.ceil(4 * scaleX), dy = Math.ceil(4 * scaleY);
      let wire = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const alpha = wireCoverage(image.color(x, y));
          if (!alpha) continue;
          const vertical = y >= dy && y + dy < image.height
            && near(image.color(x, y - dy), colors.background, 3) && near(image.color(x, y + dy), colors.background, 3);
          const horizontal = x >= dx && x + dx < image.width
            && near(image.color(x - dx, y), colors.background, 3) && near(image.color(x + dx, y), colors.background, 3);
          if (vertical || horizontal) wire += alpha;
        }
      }
      sample[name].wire = wire / Math.max(1, (right - left) * (bottom - top));
    }
  }
  if (toolbarInkMask) sample.toolbar.identity = toolbarInkMask.filter(([x, y]) => paintedInk(image.color(x, y), colors)).length / toolbarInkMask.length;
  return sample;
}

/** Use the least-painted settled reference across the same traversal. The
 * frame must retain visible content, without asserting exact antialiasing,
 * line wrapping, or identical node counts at the viewport boundary. */
export function canvasPaintFloor(references) {
  const minimum = (region, key) => Math.min(...references.map(sample => sample[region][key]));
  assert.ok(references.length >= 2, 'Paint checks need both ends of the traversal');
  const floors = {
    content: { text: minimum('content', 'text') * .3, surface: minimum('content', 'surface') * .3,
      wire: minimum('content', 'wire') * .3 },
    toolbar: { text: minimum('toolbar', 'text') * .6, surface: minimum('toolbar', 'surface') * .6,
      identity: minimum('toolbar', 'identity') * .8 },
    // The mask covers the minimap background. Require its miniature nodes;
    // a full-size card behind a missing minimap has the same background color.
    minimap: { symbols: minimum('minimap', 'symbols') * .6 },
  };
  // Reject a weak fixture instead of letting an already blank baseline pass.
  assert.ok(floors.content.text > .00015, 'The canvas fixture must contain readable painted text');
  assert.ok(floors.content.surface > .003, 'The canvas fixture must contain painted card bodies');
  assert.ok(floors.content.wire > .00002, 'The canvas fixture must contain resolvable painted wires');
  assert.ok(floors.toolbar.text > .001, 'The toolbar fixture must contain painted controls');
  assert.ok(floors.toolbar.surface > .01, 'The toolbar fixture must have an opaque surface');
  assert.ok(floors.minimap.symbols > .01, 'The minimap fixture must contain painted miniature nodes');
  return floors;
}

export function assertCanvasPaint(sample, floors, label) {
  for (const [region, components] of Object.entries(floors)) {
    for (const [component, floor] of Object.entries(components)) {
      assert.ok(sample[region][component] >= floor,
        `${label}: ${region} lost painted ${component} (${sample[region][component].toFixed(5)} < ${floor.toFixed(5)})`);
    }
  }
}

/** Screencast captures presented frames while trusted input is still moving
 * the camera. A later screenshot or a DOM-only visibility check cannot prove
 * that an intermediate frame was painted. Decode after the gesture so pixel
 * analysis does not compete with its input/render work. */
export async function recordCanvasFrames(page, run) {
  const viewport = page.viewportSize();
  assert.ok(viewport, 'Canvas motion capture requires a fixed viewport');
  const cdp = await page.context().newCDPSession(page);
  const frames = [], acknowledgements = [];
  const collect = event => {
    frames.push({ bytes: Buffer.from(event.data, 'base64'), timestamp: event.metadata.timestamp ?? Date.now() / 1000 });
    acknowledgements.push(cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {}));
  };
  cdp.on('Page.screencastFrame', collect);
  try {
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1,
      maxWidth: viewport.width, maxHeight: viewport.height });
    const startedAt = Date.now() / 1000;
    const result = await run();
    const endedAt = Date.now() / 1000;
    await cdp.send('Page.stopScreencast');
    await Promise.all(acknowledgements);
    const captureWindow = result.paintWindow ?? { start: startedAt, end: endedAt };
    return { result, frames: frames.filter(frame => frame.timestamp >= captureWindow.start && frame.timestamp <= captureWindow.end) };
  } finally {
    cdp.off('Page.screencastFrame', collect);
    await cdp.detach();
  }
}
