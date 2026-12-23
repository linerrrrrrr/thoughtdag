import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { uiRect, uiToScreen, uiViewport } from '../../lib/ui-scale';

const SHOW_DELAY_MS = 350;
const triggerSelector = '[data-tooltip], :is(button:not([role]), a[href], [role="button"], [role="menuitem"], [role="tab"])[aria-label]';
const normalize = (value: string | null | undefined) => value?.trim().replace(/\s+/g, ' ') ?? '';

function hasVisibleLabel(element: HTMLElement): boolean {
  if (!element.innerText?.trim()) return false;
  // A screen-reader label or a decorative glyph is not a visible caption.
  const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const parent = text.currentNode.parentElement;
    if (text.currentNode.textContent?.trim() && parent && !parent.closest('.sr-only, svg, [aria-hidden="true"]')
      && parent.checkVisibility({ visibilityProperty: true })) return true;
  }
  return false;
}

function hasClippedContent(element: HTMLElement): boolean {
  return [element, ...element.querySelectorAll<HTMLElement>('*')].some(candidate => {
    if (candidate.closest('.sr-only, svg, [aria-hidden="true"]') || !candidate.getClientRects().length) return false;
    const style = getComputedStyle(candidate);
    const clipsX = /hidden|clip/.test(style.overflowX)
      || (element.hasAttribute('data-tooltip-overflow') && /auto|scroll/.test(style.overflowX));
    const clipsY = /hidden|clip/.test(style.overflowY);
    return (clipsX && candidate.scrollWidth > candidate.clientWidth + 1)
      || (clipsY && candidate.scrollHeight > candidate.clientHeight + 1);
  });
}

function hintText(element: HTMLElement): string | undefined {
  const text = element.dataset.tooltip;
  if (text === undefined) {
    if (element.isContentEditable || element.hasAttribute('title') || hasVisibleLabel(element)) return;
    return element.getAttribute('aria-label')?.trim();
  }
  if (!text.trim()) return;
  const overflowOnly = element.hasAttribute('data-tooltip-overflow');
  const iconOnly = element.hasAttribute('data-tooltip-icon-only');
  // A compact control needs its action name. A clipped caption only needs its full text.
  if (iconOnly && !hasVisibleLabel(element)) return (overflowOnly && element.getAttribute('aria-label')?.trim()) || text;
  if (overflowOnly) return hasClippedContent(element) ? text : undefined;
  if (iconOnly) return;
  return normalize(element.innerText) !== normalize(text) || hasClippedContent(element) ? text : undefined;
}

function referencedText(element: HTMLElement, attribute: string): string {
  return (element.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean)
    .map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim();
}

function needsDescription(element: HTMLElement, text: string): boolean {
  // A short visual name may omit the item identified in its accessible name.
  if (element.hasAttribute('data-tooltip-icon-only') && element.getAttribute('aria-label') && !hasVisibleLabel(element)) return false;
  const name = normalize(referencedText(element, 'aria-labelledby') || element.getAttribute('aria-label') || element.textContent);
  const hint = normalize(text);
  if (name === hint || name.startsWith(hint + ' ') || (element.hasAttribute('data-tooltip-overflow') && name.includes(hint))) return false;
  const description = referencedText(element, 'aria-describedby') || element.getAttribute('aria-description');
  return normalize(description) !== hint;
}

type HoverBounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

interface Tip {
  text: string;
  x: number;
  top: number;
  bottom: number;
  above: boolean;
}

export default function GlobalTooltip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const tipId = useId();
  const boundsRef = useRef<HoverBounds | null>(null);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    let keyboardNavigation = false;
    const triggerOnly = () => current?.hasAttribute('data-tooltip-trigger-only');
    const overHint = (event: MouseEvent) => {
      const box = boundsRef.current;
      return box && !triggerOnly() && event.clientX >= box.left && event.clientX <= box.right
        && event.clientY >= box.top && event.clientY <= box.bottom;
    };
    const clearDescription = () => {
      if (current?.getAttribute('aria-describedby')?.split(/\s+/).includes(tipId)) {
        const descriptions = (current.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== tipId);
        if (descriptions.length) current.setAttribute('aria-describedby', descriptions.join(' '));
        else current.removeAttribute('aria-describedby');
      }
    };
    const clear = () => {
      window.clearTimeout(timer);
      viewportObserver.disconnect();
      document.removeEventListener('mousemove', followPointer, true);
      boundsRef.current = null;
      clearDescription();
      current = null;
      setTip(null);
    };
    // Canvas pan and zoom transform the viewport without scrolling. Watch only
    // the owning viewport, and only while its hint is pending or visible.
    const viewportObserver = new MutationObserver(clear);

    const show = (target: EventTarget | null, keyboard = false) => {
      const el = (target as Element | null)?.closest?.<HTMLElement>(triggerSelector);
      if (!el || el === current) return;
      clear();
      current = el;
      const canvas = el.closest('.react-flow__viewport');
      if (canvas) viewportObserver.observe(canvas, { attributes: true, attributeFilter: ['style'] });
      timer = window.setTimeout(() => {
        if (current !== el) return;
        const text = el.isConnected && hintText(el);
        if (!text) return clear();
        if (needsDescription(el, text)) {
          const descriptions = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
          el.setAttribute('aria-describedby', [...descriptions, tipId].join(' '));
        }
        document.addEventListener('mousemove', followPointer, true);
        const rect = uiRect(el);
        const viewport = uiViewport();
        const above = rect.bottom > viewport.height - 96;
        setTip({
          text,
          x: Math.max(12, Math.min(rect.left + rect.width / 2, viewport.width - 12)),
          top: rect.top,
          bottom: rect.bottom,
          above,
        });
      }, keyboard ? 0 : SHOW_DELAY_MS);
    };
    const over = (e: MouseEvent) => { if (e.buttons === 0 && !overHint(e)) show(e.target); };
    // Once the pointer moves, focus alone must not pin a hint on screen.
    function followPointer(e: MouseEvent) {
      if (e.buttons || overHint(e) || (e.target instanceof Node && current?.contains(e.target))) return;
      clear();
      show(e.target);
    }
    const focus = (e: FocusEvent) => {
      // One click can focus both an opener and the first control in its dialog.
      // Only keyboard navigation requests a hint, never automatic focus restoration.
      if (keyboardNavigation) show(e.target, true);
    };

    const out = (e: MouseEvent) => {
      if (!current) return;
      const to = e.relatedTarget;
      if (to instanceof Node && (current.contains(to) || overHint(e))) return;
      if (e.target instanceof Node && (current === e.target || current.contains(e.target))) clear();
    };
    const blur = (e: FocusEvent) => {
      if (current && !(e.relatedTarget instanceof Node && current.contains(e.relatedTarget))) clear();
    };
    // The tooltip never consumes Escape; the active editor/layer still owns it.
    const key = (e: KeyboardEvent) => {
      if (e.type === 'keyup') { keyboardNavigation = false; return; }
      if (e.isComposing || e.keyCode === 229) return;
      keyboardNavigation = e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End'
        || e.key === 'PageUp' || e.key === 'PageDown';
      if (e.key === 'Escape') clear();
    };

    const down = () => {
      keyboardNavigation = false;
      clear();
    };

    document.addEventListener('mouseover', over, true);
    document.addEventListener('mouseout', out, true);
    document.addEventListener('focusin', focus, true);
    document.addEventListener('focusout', blur, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('keyup', key, true);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    window.addEventListener('blur', down);
    return () => {
      clear();
      document.removeEventListener('mouseover', over, true);
      document.removeEventListener('mouseout', out, true);
      document.removeEventListener('focusin', focus, true);
      document.removeEventListener('focusout', blur, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('keyup', key, true);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
      window.removeEventListener('blur', down);
    };
  }, [tipId]);

  if (!tip) return null;
  return <TipBox tip={tip} id={tipId} boundsRef={boundsRef} />;
}

// Measured clamping: centering on the anchor alone lets long tips bleed
// off-screen for edge buttons (left palette, right rail). Render, measure,
// shove the box fully back inside — before paint, so nothing flashes.
function TipBox({ tip, id, boundsRef }: { tip: Tip; id: string; boundsRef: RefObject<HoverBounds | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  // measure, then write the clamped position straight onto the element:
  // still before paint, and without a second render
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const viewport = uiViewport();
    const half = el.offsetWidth / 2;
    el.style.left = `${Math.max(12 + half, Math.min(tip.x, viewport.width - 12 - half))}px`;
    const height = el.offsetHeight;
    const fitsBelow = tip.bottom + 8 + height <= viewport.height - 12;
    const top = fitsBelow ? tip.bottom + 8 : tip.top - height - 8;
    el.style.top = `${Math.max(12, Math.min(top, viewport.height - height - 12))}px`;
    el.style.transform = 'translateX(-50%)';
    const box = el.getBoundingClientRect();
    boundsRef.current = { left: box.left, right: box.right,
      top: fitsBelow ? Math.min(box.top, uiToScreen(tip.bottom)) : box.top,
      bottom: fitsBelow ? box.bottom : Math.max(box.bottom, uiToScreen(tip.top)) };
  }, [tip, boundsRef]);
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      data-type-surface="portal" className="tdag-tooltip"
      style={{
        left: tip.x,
        top: tip.above ? tip.top - 8 : tip.bottom + 8,
        transform: `translate(-50%, ${tip.above ? '-100%' : '0'})`,
      }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
