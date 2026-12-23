import { uiRect, uiScale, uiViewport } from './ui-scale';

/** Place a measured context menu at a pointer or keyboard anchor in UI units. */
export function placeContextMenu(menu: HTMLElement, x: number, y: number, reserveSide = false) {
  const viewport = uiViewport(), rect = uiRect(menu);
  if (x + rect.width + 8 > viewport.width && x - rect.width >= 8) x -= rect.width;
  if (y + rect.height + 8 > viewport.height && y - rect.height >= 8) y -= rect.height;
  // Leave room for Open with before the pointer enters the menu so the
  // trigger stays still while the user moves into the adjacent submenu.
  if (reserveSide && x < rect.width + 8 && x + 2 * rect.width + 8 > viewport.width) {
    x = x + rect.width / 2 < viewport.width / 2 ? viewport.width - 2 * rect.width - 8 : rect.width + 8;
  }
  menu.style.left = Math.max(8, Math.min(x, viewport.width - rect.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, viewport.height - rect.height - 8)) + 'px';
}

type Alignment = 'start' | 'end' | ((rect: DOMRect, menuWidth: number, scale: number) => number);

function setLength(menu: HTMLElement, name: string, value: number) {
  const previous = Number.parseFloat(menu.style.getPropertyValue(name));
  if (!Number.isFinite(previous) || Math.abs(previous - value) > .005) menu.style.setProperty(name, value + 'px');
}

/** Place a fixed body portal or an absolute canvas portal in its own layout units. */
export function followAnchoredMenu(anchor: HTMLElement, menu: HTMLElement, align: Alignment, gap = 6,
  canvas?: { host: HTMLElement; onAnchorHidden: () => void }) {
  let frame = 0;
  const place = () => {
    const host = canvas?.host.getBoundingClientRect();
    const originX = host?.left ?? 0;
    const originY = host?.top ?? 0;
    const hostBottom = host?.bottom ?? window.innerHeight;
    const leftEdge = Math.max(0, originX), topEdge = Math.max(0, originY);
    const bottomEdge = Math.min(window.innerHeight, hostBottom);
    const rightEdge = Math.min(window.innerWidth, host?.right ?? Infinity);
    const scale = canvas && host
      ? (Number.parseFloat(getComputedStyle(menu).zoom) || 1) * (host.width / canvas.host.offsetWidth || 1)
      : uiScale();
    const inset = 8 * scale;
    const rect = anchor.getBoundingClientRect();
    if (canvas) {
      if (!rect.width || !rect.height || rightEdge <= leftEdge || bottomEdge <= topEdge
        || rect.right <= leftEdge || rect.left >= rightEdge || rect.bottom <= topEdge || rect.top >= bottomEdge) {
        canvas.onAnchorHidden();
        return;
      }
      setLength(menu, '--menu-available-width', Math.max(0, rightEdge - leftEdge - 2 * inset) / scale);
      setLength(menu, '--menu-viewport-height', Math.max(0, bottomEdge - topEdge) / scale);
    }
    const width = menu.getBoundingClientRect().width;
    const anchorLeft = typeof align === 'function' ? align(rect, width, scale)
      : align === 'end' ? rect.right - width : rect.left;
    const left = Math.max(leftEdge + inset, Math.min(anchorLeft, rightEdge - width - inset));

    // Pin the near edge first. Loading or navigating the menu can only grow it away from the anchor.
    const below = bottomEdge - rect.bottom >= rect.top - topEdge;
    const edge = below ? Math.max(topEdge + inset, rect.bottom + gap * scale)
      : Math.min(bottomEdge - inset, rect.top - gap * scale);
    menu.style.removeProperty(below ? 'bottom' : 'top');
    setLength(menu, below ? 'top' : 'bottom', (below ? edge - originY : hostBottom - edge) / scale);
    setLength(menu, 'left', (left - originX) / scale);
    setLength(menu, '--menu-available-height', Math.max(0, (below ? bottomEdge - edge : edge - topEdge) - inset) / scale);
    frame = requestAnimationFrame(place);
  };
  place();
  return () => cancelAnimationFrame(frame);
}
