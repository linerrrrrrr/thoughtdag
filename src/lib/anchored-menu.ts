import { useLayoutEffect, type RefObject } from 'react';
import { browserZoom, uiRect, uiScale, uiViewport } from './ui-scale';

interface ContextPoint { x: number; y: number }
type MenuRef = RefObject<HTMLElement | null>;
interface ContextOptions { reserveSide?: boolean; submenu?: MenuRef; trigger?: MenuRef }

function clamp(position: number, size: number, available: number, inset: number) {
  return Math.max(inset, Math.min(position, available - size - inset));
}

/** Pointer and keyboard anchors are client coordinates. Measure after the
 * portal's width and max-height have taken effect, including translated text. */
function placeContextMenu(menu: HTMLElement, point: ContextPoint, reserveSide: boolean,
  submenu?: HTMLElement | null, trigger?: HTMLElement | null) {
  const viewport = uiViewport(), rect = uiRect(menu);
  const scale = uiScale();
  const inset = parseFloat(getComputedStyle(menu).getPropertyValue('--context-menu-inset'));
  let x = point.x / scale, y = point.y / scale;
  if (x + rect.width + inset > viewport.width && x - rect.width >= inset) x -= rect.width;
  if (y + rect.height + inset > viewport.height && y - rect.height >= inset) y -= rect.height;
  // Reserve a whole neighbouring column before hover, so the opener
  // stays under the pointer when its submenu appears.
  if (reserveSide && x < rect.width + inset && x + 2 * rect.width + inset > viewport.width) {
    x = x + rect.width / 2 < viewport.width / 2 ? viewport.width - 2 * rect.width - inset : rect.width + inset;
  }
  setLength(menu, 'left', clamp(x, rect.width, viewport.width, inset));
  setLength(menu, 'top', clamp(y, rect.height, viewport.height, inset));
  if (submenu && trigger) {
    const parent = uiRect(menu), child = uiRect(submenu);
    const left = parent.right + child.width <= viewport.width - inset + 1 ? parent.right : parent.left - child.width;
    const top = uiRect(trigger).top - parseFloat(getComputedStyle(submenu).paddingTop) - submenu.clientTop;
    setLength(submenu, 'left', clamp(left, child.width, viewport.width, inset));
    setLength(submenu, 'top', clamp(top, child.height, viewport.height, inset));
  }
}

/** Re-measure open point menus only. A content change (e.g. rename)
 * never needs an estimated height or a frame loop on the canvas. */
export function useContextMenuPosition(ref: MenuRef, point: ContextPoint | null,
  { reserveSide = false, submenu, trigger }: ContextOptions = {}) {
  const x = point?.x, y = point?.y;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || x == null || y == null) return;
    // The dismissal stack restores focus without scrolling the canvas.
    // A shorter nested form can have reset the menu's own scroll position.
    const revealFocus = () => {
      const active = document.activeElement;
      if (active && active !== menu && menu.contains(active) && menu.scrollHeight > menu.clientHeight) {
        active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    const place = () => {
      placeContextMenu(menu, { x, y }, reserveSide, submenu?.current, trigger?.current);
      revealFocus();
    };
    place();
    menu.addEventListener('focusin', revealFocus);
    const observer = new ResizeObserver(place);
    observer.observe(menu, { box: 'border-box' });
    if (submenu?.current) observer.observe(submenu.current, { box: 'border-box' });
    window.addEventListener('resize', place);
    const unsubscribe = browserZoom.subscribe(place);
    return () => {
      unsubscribe();
      observer.disconnect();
      menu.removeEventListener('focusin', revealFocus);
      window.removeEventListener('resize', place);
    };
  }, [ref, x, y, reserveSide, submenu, trigger]);
}

type Alignment = 'start' | 'end' | ((rect: DOMRect, menuWidth: number, scale: number) => number);

function setLength(menu: HTMLElement, name: string, value: number) {
  const previous = Number.parseFloat(menu.style.getPropertyValue(name));
  if (!Number.isFinite(previous) || Math.abs(previous - value) > .005) menu.style.setProperty(name, value + 'px');
}

/** Place a fixed body portal or an absolute canvas portal in its own layout units. */
export function followAnchoredMenu(anchor: HTMLElement, menu: HTMLElement, align: Alignment, gap = 6,
  boundary?: { host?: HTMLElement; onAnchorHidden: () => void }) {
  const canvas = boundary?.host ? { host: boundary.host, onAnchorHidden: boundary.onAnchorHidden } : undefined;
  // Viewport bounds alone cannot detect clipping by an inner reading pane.
  const observer = boundary && !canvas ? new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || !entry.boundingClientRect.width || !entry.boundingClientRect.height) boundary.onAnchorHidden();
  }) : undefined;
  observer?.observe(anchor);
  const menuInset = parseFloat(getComputedStyle(menu).getPropertyValue('--context-menu-inset'));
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
    const inset = menuInset * scale;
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
  return () => { observer?.disconnect(); cancelAnimationFrame(frame); };
}
