import { revealListItem } from './option-list';
import { browserZoom, uiRect, uiScale, uiViewport } from './ui-scale';

type Point = { x: number; y: number };
type Obstacle = { left: number; top: number; right: number; bottom: number };

/** The nearest clear point lies on the anchor's axis or an obstacle's padded edge. */
export function placeCanvasTool(anchor: Point, width: number, height: number, size: number, gap: number, obstacles: Obstacle[]): Point {
  const overlap = (x: number, y: number) => obstacles.reduce((area, rect) => area
    + Math.max(0, Math.min(x + size, rect.right + gap) - Math.max(x, rect.left - gap))
    * Math.max(0, Math.min(y + size, rect.bottom + gap) - Math.max(y, rect.top - gap)), 0);
  let best = anchor;
  let leastOverlap = overlap(anchor.x, anchor.y);
  let bestDistance = 0;
  if (!leastOverlap) return best;
  const xs = new Set([anchor.x, gap, width - size - gap]), ys = new Set([anchor.y, gap, height - size - gap]);
  for (const rect of obstacles) {
    xs.add(rect.left - size - gap).add(rect.right + gap);
    ys.add(rect.top - size - gap).add(rect.bottom + gap);
  }
  for (const x of xs) {
    if (x < gap || x + size + gap > width) continue;
    for (const y of ys) {
      if (y < gap || y + size + gap > height) continue;
      const covered = overlap(x, y);
      const distance = (x - anchor.x) ** 2 + (y - anchor.y) ** 2;
      if (covered < leastOverlap || (covered === leastOverlap && distance < bestDistance)) {
        best = { x, y };
        leastOverlap = covered;
        bestDistance = distance;
      }
    }
  }
  return best;
}

const block = (left: number, top: number, width: number, height: number): Obstacle =>
  ({ left, top, right: left + width, bottom: top + height });
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const px = (value: number) => Math.round(value * 100) / 100 + 'px';

/** Canvas tools use interface units. Reconcile only tool mounts and size changes,
 * never node mutations, viewport transforms or pointer movement. */
export function followCanvasTools(boundary: HTMLElement) {
  const canvas = boundary.closest<HTMLElement>('.react-flow');
  const pane = canvas?.closest<HTMLElement>('[data-canvas-pane]');
  if (!canvas || !pane) return;
  const controls = boundary.querySelector<HTMLElement>('.react-flow__controls');
  if (!controls) return;
  const place = () => {
    const header = pane.querySelector<HTMLElement>('[data-canvas-header]');
    const palette = pane.querySelector<HTMLElement>('[data-content-palette]:not([data-landing])');
    const continueButton = canvas.querySelector<HTMLElement>('[data-continue-pill]');
    const timeline = canvas.querySelector<HTMLElement>('[data-timeline-bar]');
    const map = boundary.querySelector<HTMLElement>('.canvas-pannable-minimap');
    const origin = uiRect(canvas);
    const { width, height } = origin;
    if (width <= 0 || height <= 0) return;
    const style = getComputedStyle(pane);
    const inset = parseFloat(style.getPropertyValue('--spacing-canvas-inset'));
    const gap = parseFloat(style.getPropertyValue('--spacing-related'));
    const size = parseFloat(style.getPropertyValue('--spacing-control-size'));
    const right = width - inset, bottom = height - inset;
    const top = header ? uiRect(header).bottom - origin.top + gap : inset;
    const resumeHeight = continueButton ? uiRect(continueButton).height : 0;
    const availableHeight = Math.max(size, bottom - top);
    controls.style.maxHeight = px(availableHeight);
    const rail = uiRect(controls);
    const tools = block(rail.left - origin.left, rail.top - origin.top, rail.width, rail.height);
    const obstacles = [tools, block(0, 0, width, top - gap)];
    const left = tools.right + gap;

    // Keep a full target for each bottom-row action. When the groups cannot
    // stack, scroll inside each group rather than shrinking its buttons.
    let paletteBox: Obstacle | undefined;
    if (palette) {
      const reserve = timeline || map || resumeHeight ? Math.max(size, resumeHeight) + gap : 0;
      palette.style.maxHeight = px(Math.max(size, availableHeight - reserve));
      const p = uiRect(palette);
      const lastTop = tools.top - gap - p.height;
      const x = lastTop < top ? left : inset;
      paletteBox = block(x, clamp(height * .38 - p.height / 2, top, lastTop), p.width, p.height);
      obstacles.push(paletteBox);
    }

    // A narrow palette can also leave room to its right for the overview.
    const side = paletteBox && paletteBox.left >= left ? paletteBox : undefined;
    const reserveOverview = timeline && side && side.right + size + gap > right
      && bottom - side.bottom < size + Math.max(resumeHeight, size) + 2 * gap;
    const startX = left + (reserveOverview ? size + gap : 0);
    const scale = uiScale();
    const mapWidth = map ? parseFloat(map.style.width) / scale : 0;
    const mapHeight = map ? parseFloat(map.style.height) / scale : 0;
    const mapTop = side ? side.bottom + gap : top;
    const room = right - startX - (continueButton ? resumeHeight + gap : 0);
    const ratio = mapWidth && mapHeight ? clamp(Math.min(room / mapWidth, (bottom - mapTop) / mapHeight), 0, 1) : 0;
    const mapBox = block(right - mapWidth * ratio, bottom - mapHeight * ratio, mapWidth * ratio, mapHeight * ratio);
    if (map) obstacles.push(mapBox);
    if (continueButton) {
      const label = continueButton.querySelector('span'), icon = continueButton.querySelector('svg');
      const padding = parseFloat(style.getPropertyValue('--spacing-surface-inset'));
      const natural = label && icon ? uiRect(label).width + uiRect(icon).width + gap + 2 * padding : resumeHeight;
      const end = map ? mapBox.left - gap : right;
      const compact = natural > end - startX;
      const w = compact ? resumeHeight : natural;
      const x = clamp((width - w) / 2, startX, end - w);
      obstacles.push(block(x, bottom - resumeHeight, w, resumeHeight));
      continueButton.toggleAttribute('data-compact', compact);
      continueButton.style.left = px(x + w / 2);
    }
    if (palette && paletteBox) {
      palette.style.setProperty('--palette-top', px(paletteBox.top));
      palette.style.setProperty('--palette-left', px(paletteBox.left));
    }

    // A short remnant is not a scrollable list. Keep the overview command
    // and return keyboard focus to it before the rows leave the tab order.
    if (timeline) {
      const start = paletteBox ? paletteBox.bottom + gap : top;
      const available = tools.top - gap - start;
      const compact = available < 2 * size + gap;
      const y = reserveOverview ? bottom - (size + Math.max(resumeHeight, size)) / 2 : clamp(start, top, bottom - size);
      const anchor = { x: tools.left + (rail.width - size) / 2, y };
      const point = compact ? placeCanvasTool(anchor, width, height, size, gap, obstacles) : { x: tools.left, y: start };
      const list = timeline.querySelector<HTMLElement>('[data-timeline-entries]');
      if (compact && list?.contains(document.activeElement)) {
        timeline.querySelector<HTMLButtonElement>('[data-timeline-overview-btn]')?.focus({ preventScroll: true });
      }
      timeline.toggleAttribute('data-compact', compact);
      timeline.style.left = px(point.x);
      timeline.style.top = px(point.y);
      timeline.style.maxHeight = px(compact ? size : available);
      const focused = document.activeElement;
      if (!compact && list && focused instanceof HTMLElement && list.contains(focused)) revealListItem(list, focused);
      obstacles.push(block(point.x, point.y, compact ? size : timeline.offsetWidth, compact ? size : available));
    }
    if (map) {
      map.style.maxWidth = px(mapWidth * ratio * scale);
      map.toggleAttribute('data-fit', ratio < 1);
      // Expansion is optional. Protect both the bottom row and the side rail.
      const hover = parseFloat(getComputedStyle(map).getPropertyValue('--minimap-hover-scale'));
      const canExpand = ratio === 1 && obstacles.every(rect => rect === mapBox
        || rect.right + gap <= right - mapWidth * hover || rect.bottom + gap <= bottom - mapHeight * hover);
      map.toggleAttribute('data-static', !canExpand);
    }
  };

  const resize = new ResizeObserver(place);
  const track = () => {
    resize.disconnect();
    for (const el of [canvas, controls, pane.querySelector('[data-canvas-header]'), pane.querySelector('[data-content-palette]'),
      canvas.querySelector('[data-continue-pill] span')]) if (el) resize.observe(el);
    place();
  };
  const mounts = new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
      node instanceof Element && node.matches('[data-content-palette],[data-timeline-bar],[data-continue-pill],.canvas-pannable-minimap')))) track();
  });
  for (const host of [canvas, pane, boundary]) mounts.observe(host, { childList: true });
  track();
  const stopZoom = browserZoom.subscribe(place);
  return () => {
    stopZoom();
    mounts.disconnect();
    resize.disconnect();
    const palette = pane.querySelector<HTMLElement>('[data-content-palette]');
    palette?.style.removeProperty('--palette-top');
    palette?.style.removeProperty('--palette-left');
    palette?.style.removeProperty('max-height');
    controls.style.removeProperty('max-height');
  };
}

/** A creation menu is anchored to the entire tool group, including when
 * its buttons scroll. Only the open menu needs to track these bounds. */
export function followCreationMenu(menu: HTMLElement) {
  const palette = menu.closest<HTMLElement>('[data-content-palette]');
  if (!palette) return;
  const pane = palette.closest<HTMLElement>('[data-canvas-pane]');
  const place = () => {
    const viewport = uiViewport();
    const bounds = pane ? uiRect(pane) : { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
    const style = getComputedStyle(palette);
    const inset = parseFloat(style.getPropertyValue('--spacing-canvas-inset'));
    const gap = parseFloat(style.getPropertyValue('--spacing-related'));
    const anchor = uiRect(palette);
    const left = bounds.left + inset, right = bounds.right - inset;
    const top = bounds.top + inset, bottom = bounds.bottom - inset;
    menu.style.maxWidth = px(right - left);
    const width = uiRect(menu).width;
    const beside = anchor.right + gap + width <= right;
    const up = beside ? anchor.height > anchor.width : anchor.top - top > bottom - anchor.bottom;
    const edge = beside ? (up ? anchor.bottom : anchor.top) : (up ? anchor.top - gap : anchor.bottom + gap);
    menu.style.left = px(beside ? anchor.right + gap : clamp(anchor.left, left, right - width));
    menu.style.removeProperty(up ? 'top' : 'bottom');
    menu.style.setProperty(up ? 'bottom' : 'top', px(up ? viewport.height - edge : edge));
    menu.style.maxHeight = px(Math.max(0, up ? edge - top : bottom - edge));
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && menu.contains(focused)) revealListItem(menu, focused);
  };
  const resize = new ResizeObserver(place);
  resize.observe(palette);
  if (pane) resize.observe(pane);
  const moves = new MutationObserver(place);
  moves.observe(palette, { attributes: true, attributeFilter: ['style', 'data-landing'] });
  window.addEventListener('resize', place);
  place();
  return () => {
    moves.disconnect();
    resize.disconnect();
    window.removeEventListener('resize', place);
  };
}
