// These functions are serialized directly by Playwright's frame.evaluate().
// Keep every dependency inside the function; all editor APIs used here are getters.

/** Locate a fully visible, two-column fixture table from its rendered borders. */
export function nativeTableGeometry({ tableIndex = 0 } = {}) {
  const api = window.AscBuilder?.Word?.Api || window.Api;
  let tables;
  try { tables = api?.GetDocument?.()?.GetAllTables?.(); }
  catch { return null; }
  if (!Array.isArray(tables) || !Number.isInteger(tableIndex) || !tables[tableIndex]) return null;

  const describe = (table, index) => {
    const rows = table.GetRowsCount(), columns = table.GetColumnsCount();
    const rowCellCounts = Array.from({ length: rows }, (_, row) => table.GetRow(row).GetCellsCount());
    return { index, id: table.GetInternalId(), rows, columns, rowCellCounts,
      widths: Array.from({ length: columns }, (_, column) => table.GetColumnWidth(column)),
      cells: rowCellCounts.map((count, row) => Array.from({ length: count }, (_, cell) => table.GetRow(row).GetCell(cell).GetText())) };
  };
  let models;
  try { models = tables.map(describe); }
  catch { return null; }
  const table = models[tableIndex];
  if (table.columns !== 2 || table.rows < 2 || table.rows > 4
    || table.widths.some(width => !Number.isFinite(width) || width <= 0)) return null;
  const dragRow = table.rowCellCounts.findIndex(count => count === 2);
  if (dragRow < 0) return null;

  const canvas = document.getElementById('id_viewer');
  if (!(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  let pixels;
  try { pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; }
  catch { return null; }
  const width = canvas.width, height = canvas.height;
  const scaleX = width / rect.width, scaleY = height / rect.height;
  const dark = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const offset = (y * width + x) * 4;
    return pixels[offset + 3] > 200 && pixels[offset] < 100 && pixels[offset + 1] < 100 && pixels[offset + 2] < 100;
  };
  const minWidth = Math.max(80 * scaleX, width * .1);
  const joinGap = Math.max(1, Math.round(scaleX));
  const lineTolerance = Math.max(3, Math.ceil(2 * scaleX));
  const horizontal = [];
  for (let y = 2; y < height - 2; y++) {
    let start = -1, last = -1;
    const finish = () => {
      if (start < 0 || last - start + 1 < minWidth) return;
      const previous = horizontal.findLast(line => y - line.bottom <= Math.max(1, Math.ceil(scaleY))
        && Math.abs(line.left - start) <= lineTolerance && Math.abs(line.right - last) <= lineTolerance);
      if (previous) {
        previous.bottom = y;
        previous.left = Math.min(previous.left, start);
        previous.right = Math.max(previous.right, last);
      } else horizontal.push({ left: start, right: last, top: y, bottom: y });
    };
    for (let x = 2; x < width - 2; x++) {
      if (dark(x, y)) {
        if (start < 0) start = x;
        last = x;
      } else if (start >= 0 && x - last > joinGap) {
        finish();
        start = -1;
      }
    }
    finish();
  }
  const lines = horizontal.map(line => ({ ...line, y: (line.top + line.bottom) / 2 }));
  const radius = Math.max(1, Math.round(scaleX));
  const coverage = (x, from, to) => {
    const start = Math.max(0, Math.ceil(from)), end = Math.min(height - 1, Math.floor(to));
    if (end < start) return 0;
    let hits = 0;
    for (let y = start; y <= end; y++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dark(Math.round(x) + dx, y)) { hits++; break; }
      }
    }
    return hits / (end - start + 1);
  };
  const findVertical = (fromX, toX, fromY, toY, expectedX) => {
    let best = null;
    for (let x = Math.ceil(fromX); x <= Math.floor(toX); x++) {
      const amount = coverage(x, fromY, toY);
      const score = amount - Math.abs(x - expectedX) / width * .05;
      if (!best || score > best.score) best = { x, amount, score };
    }
    return best;
  };
  const padding = Math.max(2, Math.ceil(2 * scaleY));
  const outside = Math.max(5, Math.ceil(5 * scaleY));
  const matches = [];
  for (let first = 0; first < lines.length; first++) {
    const top = lines[first];
    const group = [top];
    for (let next = first + 1; next < lines.length && group.length <= table.rows; next++) {
      const line = lines[next];
      if (Math.abs(line.left - top.left) <= lineTolerance && Math.abs(line.right - top.right) <= lineTolerance) group.push(line);
    }
    if (group.length !== table.rows + 1) continue;
    const bottom = group[group.length - 1];
    if (top.top < outside + padding || bottom.bottom >= height - outside - padding
      || group.some((line, index) => index > 0 && line.top - group[index - 1].bottom < 6 * scaleY)) continue;
    const left = findVertical(top.left - lineTolerance, top.left + lineTolerance, top.bottom + padding, bottom.top - padding, top.left);
    const right = findVertical(top.right - lineTolerance, top.right + lineTolerance, top.bottom + padding, bottom.top - padding, top.right);
    if (!left || !right || left.amount < .85 || right.amount < .85) continue;
    // A clipped table's remaining rows must not impersonate a smaller table.
    if ([left.x, right.x].some(x => coverage(x, top.top - outside - padding, top.top - padding) > .6
      || coverage(x, bottom.bottom + padding, bottom.bottom + padding + outside) > .6)) continue;

    const fromY = group[dragRow].bottom + padding, toY = group[dragRow + 1].top - padding;
    const expected = left.x + (right.x - left.x) * table.widths[0] / (table.widths[0] + table.widths[1]);
    const edgeGap = Math.max(5 * scaleX, (right.x - left.x) * .04);
    const divider = findVertical(left.x + edgeGap, right.x - edgeGap, fromY, toY, expected);
    if (!divider || divider.amount < .85) continue;
    if (group.some((line, row) => row < table.rows && table.rowCellCounts[row] === 2
      && coverage(divider.x, line.bottom + padding, group[row + 1].top - padding) < .8)) continue;
    if (group.some((line, row) => row < table.rows && table.rowCellCounts[row] === 1
      && coverage(divider.x, line.bottom + padding, group[row + 1].top - padding) > .8)) continue;
    if (matches.some(match => Math.abs(match.top.y - top.y) < padding && Math.abs(match.left.x - left.x) < lineTolerance)) continue;
    matches.push({ top, bottom, group, left, right, divider, fromY, toY });
  }
  const peers = models.filter(model => model.columns === table.columns && model.rows === table.rows
    && model.rowCellCounts.join(',') === table.rowCellCounts.join(','));
  // Identical table shapes can only be ordered when all of those tables are visible.
  if (!matches.length || matches.length !== peers.length) return null;
  matches.sort((a, b) => a.top.y - b.top.y || a.left.x - b.left.x);
  const match = matches[peers.findIndex(model => model.index === tableIndex)];
  if (!match) return null;
  let lastDividerRow = dragRow;
  while (lastDividerRow + 1 < table.rows && table.rowCellCounts[lastDividerRow + 1] === 2) lastDividerRow++;
  const cssX = x => rect.left + x / scaleX, cssY = y => rect.top + y / scaleY;
  return {
    table,
    canvas: { left: rect.left, top: rect.top, width: rect.width, height: rect.height, pixelsWide: width, pixelsHigh: height },
    documentWidth: innerWidth, documentHeight: innerHeight,
    borders: { leftX: cssX(match.left.x), dividerX: cssX(match.divider.x), rightX: cssX(match.right.x),
      topY: cssY(match.top.y), middleY: cssY(match.group[1].y), bottomY: cssY(match.bottom.y),
      horizontalYs: match.group.map(line => cssY(line.y)), dragRow,
      dividerTopY: cssY(match.group[dragRow].y), dividerBottomY: cssY(match.group[lastDividerRow + 1].y) },
    dragPoint: { x: cssX(match.divider.x), y: cssY((match.fromY + match.toY) / 2) },
    ink: { left: match.left.x, right: match.right.x, top: match.top.y, bottom: match.bottom.y,
      horizontal: match.group, divider: { x: match.divider.x, top: match.group[dragRow].y, bottom: match.group[lastDividerRow + 1].y } },
  };
}

/** Locate the first body line below the first formula on the fixture's first page. */
export function nativeBodyTextGeometry() {
  const api = window.AscBuilder?.Word?.Api || window.Api;
  let paragraphs, paragraphText = null, sawMath = false;
  try {
    paragraphs = api?.GetDocument?.()?.GetAllParagraphs?.();
    for (const paragraph of paragraphs || []) {
      let hasMath = false;
      for (let index = 0; index < paragraph.GetElementsCount(); index++) {
        if (paragraph.GetElement(index)?.GetClassType?.() === 'math') hasMath = true;
      }
      const text = paragraph.GetText({ Math: false }).trim();
      if (sawMath && !hasMath && text) { paragraphText = text; break; }
      sawMath ||= hasMath;
    }
  } catch { return null; }
  if (!paragraphText) return null;
  const canvas = document.getElementById('id_viewer');
  if (!(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  let pixels;
  try { pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; }
  catch { return null; }
  const width = canvas.width, height = canvas.height, scaleX = width / rect.width, scaleY = height / rect.height;
  const dark = (x, y) => {
    const offset = (y * width + x) * 4;
    return pixels[offset + 3] > 200 && pixels[offset] < 100 && pixels[offset + 1] < 100 && pixels[offset + 2] < 100;
  };
  let firstInk = null, candidate = null, blank = 0;
  const bands = [];
  for (let y = 2; y < height - 2; y++) {
    let left = width, right = -1, count = 0, continuous = 0, longest = 0;
    for (let x = 3; x < width - 3; x++) {
      if (dark(x, y)) { left = Math.min(left, x); right = x; count++; longest = Math.max(longest, ++continuous); }
      else continuous = 0;
    }
    const span = right - left + 1;
    const textRow = count >= 3 && span < width * .9 && count / span > .08
      && !(longest > 50 * scaleX && longest > span * .7);
    if (textRow) {
      firstInk ??= { left, right, top: y };
      candidate ??= { left, right, top: y, bottom: y, rows: 0 };
      candidate.left = Math.min(candidate.left, left); candidate.right = Math.max(candidate.right, right);
      candidate.bottom = y; candidate.rows++; blank = 0;
    } else if (candidate && ++blank > Math.max(2, Math.ceil(2 * scaleY))) {
      bands.push(candidate); candidate = null; blank = 0;
    }
  }
  if (candidate) bands.push(candidate);
  if (!firstInk || bands.length < 2) return null;
  const firstWidth = bands[0].right - bands[0].left + 1;
  const minimumBodyWidth = Math.max(40 * scaleX, firstWidth * 2);
  const band = bands.find((item, index) => index > 0 && item.rows >= 3 * scaleY
    && item.right - item.left + 1 >= minimumBodyWidth && item.top > bands[0].bottom + 2 * scaleY);
  if (!band) return null;
  const x = band.left + Math.min(8 * scaleX, (band.right - band.left) * .15);
  const y = (band.top + band.bottom) / 2;
  return { paragraphText, target: { x: rect.left + x / scaleX, y: rect.top + y / scaleY }, ink: band,
    canvas: { left: rect.left, top: rect.top, width: rect.width, height: rect.height, pixelsWide: width, pixelsHigh: height },
    documentWidth: innerWidth, documentHeight: innerHeight };
}

/** Locate the denominator of the fixture's first, simple stacked fraction. */
export function nativeFractionGeometry() {
  const api = window.AscBuilder?.Word?.Api || window.Api;
  let equation = null;
  try {
    for (const paragraph of api?.GetDocument?.()?.GetAllParagraphs?.() || []) {
      for (let index = 0; index < paragraph.GetElementsCount(); index++) {
        const element = paragraph.GetElement(index);
        if (element?.GetClassType?.() === 'math') { equation = element.GetText('unicode'); break; }
      }
      if (equation !== null) break;
    }
  } catch { return null; }
  if (equation === null) return null;
  const canvas = document.getElementById('id_viewer');
  if (!(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  let pixels;
  try { pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; }
  catch { return null; }
  const width = canvas.width, height = canvas.height, scaleX = width / rect.width, scaleY = height / rect.height;
  const dark = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return false;
    const offset = (y * width + x) * 4;
    return pixels[offset + 3] > 200 && pixels[offset] < 100 && pixels[offset + 1] < 100 && pixels[offset + 2] < 100;
  };
  let first = null;
  for (let y = 3; y < height - 3 && !first; y++) {
    let left = width, right = -1, count = 0;
    for (let x = 3; x < width - 3; x++) if (dark(x, y)) { left = Math.min(left, x); right = x; count++; }
    if (count >= 2 && right - left < width * .2) first = { left, right, top: y };
  }
  if (!first) return null;
  const left = Math.max(2, Math.floor(first.left - 16 * scaleX));
  const right = Math.min(width - 3, Math.ceil(first.right + 32 * scaleX));
  const bottom = Math.min(height - 3, Math.ceil(first.top + 50 * scaleY));
  const bars = [];
  for (let y = first.top + 1; y < bottom; y++) {
    let start = -1;
    for (let x = left; x <= right + 1; x++) {
      if (x <= right && dark(x, y)) { if (start < 0) start = x; }
      else if (start >= 0) {
        if (x - start >= Math.max(5, 5 * scaleX)) bars.push({ left: start, right: x - 1, y, length: x - start });
        start = -1;
      }
    }
  }
  const inkBand = (x1, x2, y1, y2) => {
    let band = null, blank = 0;
    for (let y = Math.ceil(y1); y <= Math.floor(y2); y++) {
      let minX = width, maxX = -1, count = 0;
      for (let x = Math.floor(x1); x <= Math.ceil(x2); x++) if (dark(x, y)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); count++; }
      if (count) {
        band ??= { left: minX, right: maxX, top: y, bottom: y };
        band.left = Math.min(band.left, minX); band.right = Math.max(band.right, maxX); band.bottom = y; blank = 0;
      } else if (band && ++blank > Math.max(2, Math.ceil(2 * scaleY))) break;
    }
    return band;
  };
  bars.sort((a, b) => b.length - a.length || a.y - b.y);
  for (const bar of bars) {
    let barTop = bar.y, barBottom = bar.y;
    const solid = y => {
      let hits = 0;
      for (let x = bar.left; x <= bar.right; x++) if (dark(x, y)) hits++;
      return hits / bar.length > .8;
    };
    while (barTop > first.top && solid(barTop - 1)) barTop--;
    while (barBottom < bottom && solid(barBottom + 1)) barBottom++;
    if (barBottom - barTop + 1 > 3 * scaleY) continue;
    const numerator = inkBand(bar.left - scaleX, bar.right + scaleX, first.top, barTop - 1);
    const denominator = inkBand(bar.left - scaleX, bar.right + scaleX, barBottom + 1, Math.min(bottom, barBottom + 22 * scaleY));
    if (!numerator || !denominator || numerator.bottom >= barTop || denominator.top <= barBottom
      || numerator.bottom - numerator.top < 3 * scaleY || denominator.bottom - denominator.top < 3 * scaleY) continue;
    const point = band => ({ x: rect.left + (band.left + band.right) / 2 / scaleX,
      y: rect.top + (band.top + band.bottom) / 2 / scaleY });
    return { equation, target: point(denominator), denominator: point(denominator), numerator: point(numerator),
      bar: { left: rect.left + bar.left / scaleX, right: rect.left + bar.right / scaleX,
        top: rect.top + barTop / scaleY, bottom: rect.top + barBottom / scaleY },
      ink: { numerator, denominator, bar: { left: bar.left, right: bar.right, top: barTop, bottom: barBottom } },
      canvas: { left: rect.left, top: rect.top, width: rect.width, height: rect.height, pixelsWide: width, pixelsHigh: height },
      documentWidth: innerWidth, documentHeight: innerHeight };
  }
  return null;
}
