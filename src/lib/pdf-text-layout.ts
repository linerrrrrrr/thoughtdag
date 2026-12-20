/** Some searchable pages bound a hidden line by its visible ink. A full-width
 * opening or closing mark then loses up to half a cell of side bearing. Use
 * the gaps between the printed characters as independent evidence. */
function fitPrintedCells(image: ImageData, x: number, y: number, width: number, height: number, count: number) {
  const cell = width / count;
  const left = Math.floor(x), right = Math.ceil(x + width);
  const top = Math.floor(y), bottom = Math.ceil(y + height);
  if (left < 0 || right > image.width || top < 0 || bottom > image.height) return;
  const columns = new Float32Array(right - left);
  let total = 0;
  for (let row = top; row < bottom; row++) {
    for (let col = left; col < right; col++) {
      const p = (row * image.width + col) * 4;
      const ink = 255 - (image.data[p] + 2 * image.data[p + 1] + image.data[p + 2]) / 4;
      columns[col - left] += ink;
      total += ink;
    }
  }
  const mean = total / columns.length;
  if (mean < 255 * height * .04 || mean > 255 * height * .45) return;

  // Score the ink crossed by internal cell boundaries, relative to the
  // average column. Keep the declared geometry on weak or ambiguous pages.
  const score = (start: number, end: number) => {
    const advance = (width + end - start) / count;
    let ink = 0;
    for (let i = 1; i < count; i++) {
      const at = x - left + start + advance * i - .5;
      const j = Math.floor(at);
      ink += columns[j] + (columns[j + 1] - columns[j]) * (at - j);
    }
    return ink / ((count - 1) * mean);
  };
  const initial = score(0, 0);
  if (initial < .45) return;
  // Search outwards by up to half a cell, allowing a tenth of a cell
  // inwards for rounding. Penalize displacement to prefer the nearest gaps.
  const divisions = 20;
  let best = initial, start = 0, end = 0;
  for (let i = -divisions / 2; i <= divisions / 10; i++) {
    for (let j = -divisions / 10; j <= divisions / 2; j++) {
      const a = cell * i / divisions, b = cell * j / divisions;
      const cost = score(a, b) + .15 * (i * i + j * j) / (divisions * divisions);
      if (cost < best) { best = cost; start = a; end = b; }
    }
  }
  if (best < .5 && best < initial * .6 && x + start >= 0 && x + width + end <= image.width) {
    return { left: x + start, width: width + end - start };
  }
}

/** Limit pixel readback to plausible, horizontal, uniformly spaced CJK
 * recognition lines. Never request another render or an operator list. */
export function pdfInkAlignment(canvas: HTMLCanvasElement, width: number, height: number) {
  let pixels: ImageData | null | undefined;
  return (span: HTMLElement, text: string, advance: number, fontHeight: number) => {
    if (text.length < 8 || text.length > 160 || canvas.width * canvas.height > 4_000_000
      || !/^[【（《「『]|[，。、；：！？]$/u.test(text) || !/^[\p{Script=Han}【】（），。、；：！？《》「」『』]+$/u.test(text)
      || !span.style.left.endsWith('%') || !span.style.top.endsWith('%')) return advance;
    const count = Array.from(text).length;
    const cell = advance / count;
    // Normal square CJK type and very small previews provide no reliable
    // evidence for moving the line's endpoints.
    if (count < 8 || cell < fontHeight * 1.04 || cell > fontHeight * 1.4 || cell * canvas.width / width < 6) return advance;
    if (pixels === undefined) {
      try { pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height) ?? null; }
      catch { pixels = null; }
    }
    if (!pixels) return advance;
    const fit = fitPrintedCells(pixels, parseFloat(span.style.left) * canvas.width / 100,
      parseFloat(span.style.top) * canvas.height / 100, advance * canvas.width / width,
      fontHeight * canvas.height / height, count);
    if (!fit) return advance;
    span.style.left = `${100 * fit.left / canvas.width}%`;
    return fit.width * width / canvas.width;
  };
}

/** PDF.js measures a canvas font at device scale. A hinted fallback font in
 * the DOM can have a different advance, especially at small CJK sizes. Fit
 * the actual text in its host, keeping the original rotation and Y scale.
 * Never cache a host's correction on the detached layer shared by both views.
 */
export function fitPdfTextRuns(layer: HTMLElement) {
  const changes: [HTMLElement, string][] = [];
  for (const span of layer.querySelectorAll<HTMLElement>('[data-pdf-advance]')) {
    const expected = Number(span.dataset.pdfAdvance);
    const style = getComputedStyle(span);
    const width = parseFloat(style.width);
    if (!(width > 0 && expected > 0)) continue;
    const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
    const actual = width * Math.hypot(matrix.a, matrix.b);
    if (!(actual > 0) || Math.abs(actual - expected) < .05) continue;
    changes.push([span, matrix.scale(expected / actual, 1).toString()]);
  }
  // One layout read phase per page, even on PDFs with a run for every glyph.
  for (const [span, transform] of changes) span.style.transform = transform;
}
