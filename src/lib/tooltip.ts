import { browserZoom, uiRect, uiToScreen, uiViewport } from './ui-scale';

const SHOW_DELAY_MS = 350;
const triggerSelector = '[data-tooltip], :is(button:not([role]), a[href], [role="button"], [role="menuitem"], [role="tab"])[aria-label]';
const normalize = (value: string | null | undefined) => value?.trim().replace(/\s+/g, ' ') ?? '';

function visibleLabels(element: HTMLElement): Node[] {
  const labels: Node[] = [];
  if (!element.innerText?.trim()) return labels;
  // A screen-reader label or a decorative glyph is not a visible caption.
  const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const parent = text.currentNode.parentElement;
    if (text.currentNode.textContent?.trim() && parent && !parent.closest('.sr-only, svg, [aria-hidden="true"]')
      && parent.checkVisibility({ visibilityProperty: true })) labels.push(text.currentNode);
  }
  return labels;
}

function hasClippedContent(labels: Node[], hint: string): boolean {
  // A row can also contain a count, badge or status with its own overflow.
  const exact = labels.find(label => normalize(label.textContent) === hint);
  const matching = exact ? [exact] : labels.filter(label => {
    const value = normalize(label.textContent);
    return hint.includes(value) || value.includes(hint);
  });
  const range = document.createRange();
  return (matching.length ? matching : labels).some(label => {
    range.selectNodeContents(label);
    const rect = range.getBoundingClientRect();
    if (rect.left < -1 || rect.right > innerWidth + 1 || rect.top < -1 || rect.bottom > innerHeight + 1) return true;
    // The clipping boundary can be outside the trigger, e.g. a narrow toolbar.
    for (let box = label.parentElement; box; box = box.parentElement) {
      const clipsX = box.scrollWidth > box.clientWidth + 1;
      const clipsY = box.scrollHeight > box.clientHeight + 1;
      if (!clipsX && !clipsY) continue;
      const style = getComputedStyle(box);
      // An ellipsis replaces text at the content edge, inside the padding.
      if (clipsX && style.textOverflow === 'ellipsis' && style.overflowX !== 'visible'
        && normalize(box.textContent) === normalize(label.textContent)) return true;
      const bounds = box.getBoundingClientRect();
      if (clipsX && style.overflowX !== 'visible' && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) return true;
      if (clipsY && style.overflowY !== 'visible' && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) return true;
    }
    return false;
  });
}

function references(element: HTMLElement, attribute: string) {
  return (element.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean)
    .map(id => document.getElementById(id)).filter((node): node is HTMLElement => !!node);
}

function visibleNote(note: HTMLElement): boolean {
  if (note.closest('.sr-only') || !note.checkVisibility({ visibilityProperty: true })) return false;
  // Check the text only when revealing a hint. A mounted note can be clipped by
  // the window, a scrolling pane or another canvas surface.
  const range = document.createRange();
  range.selectNodeContents(note);
  const lines = range.getClientRects();
  return lines.length > 0 && Array.from(lines).every(line =>
    note.contains(document.elementFromPoint(line.left + 1, line.top + 1))
    && note.contains(document.elementFromPoint(line.right - 1, line.bottom - 1)));
}

function hintText(element: HTMLElement): string | undefined {
  const text = element.dataset.tooltip;
  if (text === undefined) {
    if (element.isContentEditable || element.hasAttribute('title') || visibleLabels(element).length) return;
    return element.getAttribute('aria-label')?.trim();
  }
  const hint = normalize(text);
  if (!hint) return;
  if (!element.hasAttribute('data-tooltip-toggle') && references(element, 'aria-describedby').some(
    note => normalize(note.textContent) === hint && visibleNote(note))) return;
  const overflowOnly = element.hasAttribute('data-tooltip-overflow');
  const iconOnly = element.hasAttribute('data-tooltip-icon-only');
  const labels = visibleLabels(element);
  // A compact control needs its action name. A clipped caption only needs its full text.
  if (iconOnly && !labels.length) return (overflowOnly && element.getAttribute('aria-label')?.trim()) || text;
  if (!overflowOnly) {
    if (iconOnly) return;
    if (normalize(element.innerText) !== hint && normalize(labels.map(node => node.textContent).join(' ')) !== hint) return text;
  }
  return hasClippedContent(labels, hint) ? text : undefined;
}

function needsDescription(element: HTMLElement, text: string): boolean {
  // A short visual name may omit the item identified in its accessible name.
  if (element.hasAttribute('data-tooltip-icon-only') && element.getAttribute('aria-label') && !visibleLabels(element).length) return false;
  const labelledBy = references(element, 'aria-labelledby').map(el => el.textContent).join(' ');
  const name = normalize(labelledBy || element.getAttribute('aria-label') || element.textContent);
  const hint = normalize(text);
  if (name === hint || name.startsWith(hint + ' ') || (element.hasAttribute('data-tooltip-overflow') && name.includes(hint))) return false;
  const notes = references(element, 'aria-describedby').map(note => normalize(note.textContent));
  return !notes.includes(hint) && normalize(notes.join(' ') || element.getAttribute('aria-description')) !== hint;
}

type HoverBounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

export interface Tip {
  text: string;
  place: (element: HTMLElement) => void;
  help?: { button: HTMLElement; pinned: boolean; dismiss: () => void };
}

// Measure at the final wrapping width before placing the box.
function positionTooltip(el: HTMLElement, anchor: ReturnType<typeof uiRect>, gap: number, preferAbove: boolean,
  menu?: ReturnType<typeof uiRect>, inlineEnd?: number): HoverBounds {
  el.removeAttribute('data-scrollable');
  el.style.removeProperty('max-height');
  el.style.removeProperty('max-width');
  el.removeAttribute('tabindex');
  const viewport = uiViewport();
  const natural = uiRect(el);
  const inset = 12;
  // Use spare space between the help button and the switch without covering adjacent rows.
  if (inlineEnd !== undefined) {
    const room = Math.min(inlineEnd, viewport.width - inset) - anchor.right;
    if (room > 0) {
      if (room < natural.width) el.style.maxWidth = `${room}px`;
      const size = room < natural.width ? uiRect(el) : natural;
      const top = anchor.top + (anchor.height - size.height) / 2;
      if (size.height <= 2 * anchor.height && top >= inset && top + size.height <= viewport.height - inset) {
        el.style.left = `${anchor.right}px`;
        el.style.top = `${top}px`;
        return el.getBoundingClientRect();
      }
      el.style.removeProperty('max-width');
    }
  }
  // A hint for one menu command must leave the other commands visible.
  // Prefer the row's side and fall back to an edge of the entire menu.
  if (menu) {
    const before = menu.left - gap - natural.width;
    const after = menu.right + gap;
    if (before >= inset || after + natural.width <= viewport.width - inset) {
      const top = anchor.top + (anchor.height - natural.height) / 2;
      el.style.left = `${before >= inset ? before : after}px`;
      el.style.top = `${Math.max(inset, Math.min(top, viewport.height - natural.height - inset))}px`;
      return el.getBoundingClientRect();
    }
    anchor = menu;
    preferAbove = true;
  }
  const below = viewport.height - inset - anchor.bottom - gap;
  const above = anchor.top - gap - inset;
  const placeBelow = !(preferAbove && natural.height <= above) && (natural.height <= below || below > above);
  // File paths and user-authored titles can exceed both sides at high zoom.
  // Leave room for the trigger, unless the trigger itself fills the window.
  const side = Math.max(above, below);
  const limit = side >= 3 * parseFloat(getComputedStyle(el).lineHeight) ? side : viewport.height - 2 * inset;
  const height = Math.min(natural.height, limit);
  if (height < natural.height) {
    el.style.maxHeight = `${height}px`;
    el.setAttribute('data-scrollable', '');
    el.tabIndex = -1;
    el.scrollTop = 0;
  }
  const width = height < natural.height ? uiRect(el).width : natural.width;
  const left = anchor.left + (anchor.width - width) / 2;
  const top = placeBelow ? anchor.bottom + gap : anchor.top - height - gap;
  el.style.left = `${Math.max(inset, Math.min(left, viewport.width - width - inset))}px`;
  el.style.top = `${Math.max(inset, Math.min(top, viewport.height - height - inset))}px`;
  const box = el.getBoundingClientRect();
  return { left: box.left, right: box.right,
    top: placeBelow ? Math.min(box.top, uiToScreen(anchor.bottom)) : box.top,
    bottom: placeBelow ? box.bottom : Math.max(box.bottom, uiToScreen(anchor.top)) };
}

/** One delegated hint layer for both the application and the standalone canvas. */
export function bindTooltips(tipId: string, setTip: (tip: Tip | null) => void) {
  let bounds: HoverBounds | null = null;
  let timer = 0;
  let current: HTMLElement | null = null;
  let help: Tip['help'];
  let keyboardNavigation = false;
  const triggerOnly = () => current?.hasAttribute('data-tooltip-trigger-only');
  const overHint = (event: MouseEvent) => {
    const box = bounds;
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
    anchorObserver.disconnect();
    document.removeEventListener('mousemove', followPointer, true);
    if (current?.hasAttribute('data-tooltip-revealed')) {
      current.removeAttribute('data-tooltip-revealed');
      current.style.removeProperty('--tooltip-room');
    }
    bounds = null;
    clearDescription();
    help?.button.setAttribute('aria-expanded', 'false');
    help = undefined;
    current = null;
    setTip(null);
  };
  // Canvas movement and menu disclosure can invalidate a hint without a focus change.
  const anchorObserver = new MutationObserver(clear);

  const show = (target: EventTarget | null, mode: 'hover' | 'focus' | 'toggle' = 'hover') => {
    const el = (target as Element | null)?.closest?.<HTMLElement>(triggerSelector);
    if (!el || (mode !== 'toggle' && (el === current || help?.pinned))) return;
    clear();
    current = el;
    const canvas = el.closest('.react-flow__viewport');
    if (canvas) anchorObserver.observe(canvas, { attributes: true, attributeFilter: ['style'] });
    const reveal = () => {
      if (current !== el) return;
      // An expanding button shows its own caption with the same delay and dismissal as a hint.
      if (el.isConnected && el.hasAttribute('data-tooltip-reveal')) {
        const box = el.getBoundingClientRect();
        if (!box.width) return clear();
        const right = Math.min(innerWidth, canvas?.closest('.react-flow')?.getBoundingClientRect().right ?? innerWidth);
        const room = (right - box.left - 8) * el.offsetWidth / box.width;
        el.style.setProperty('--tooltip-room', Math.max(el.offsetWidth, room) + 'px');
        el.setAttribute('data-tooltip-revealed', '');
        document.addEventListener('mousemove', followPointer, true);
        return;
      }
      const text = el.isConnected && hintText(el);
      if (!text) return clear();
      if (el.getAttribute('aria-haspopup') === 'menu') {
        anchorObserver.observe(el, { attributes: true, attributeFilter: ['aria-expanded'] });
      } else if (el.hasAttribute('aria-pressed')) {
        // A keyboard toggle keeps focus but invalidates the previous state's hint.
        anchorObserver.observe(el, { attributes: true, attributeFilter: ['data-tooltip'] });
      }
      if (needsDescription(el, text)) {
        const descriptions = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
        el.setAttribute('aria-describedby', [...descriptions, tipId].join(' '));
      }
      if (el.hasAttribute('data-tooltip-toggle')) {
        help = { button: el, pinned: mode === 'toggle', dismiss: clear };
        el.setAttribute('aria-expanded', 'true');
      }
      if (!help?.pinned) document.addEventListener('mousemove', followPointer, true);
      const rect = uiRect(el);
      const gap = help ? 0 : 8;
      const menu = el.closest<HTMLElement>('[data-node-header-overflow]');
      const inline = help && el.closest<HTMLElement>('[data-tooltip-inline]');
      setTip({ text, help, place: box => {
        bounds = positionTooltip(box, rect, gap, el.hasAttribute('data-tooltip-above'),
          menu ? uiRect(menu) : undefined, inline ? uiRect(inline).right : undefined);
      } });
    };
    if (mode === 'toggle') reveal();
    else timer = window.setTimeout(reveal, mode === 'focus' ? 0 : SHOW_DELAY_MS);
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
    if (keyboardNavigation) show(e.target, 'focus');
  };

  const out = (e: MouseEvent) => {
    if (!current || help?.pinned) return;
    const to = e.relatedTarget;
    if (to instanceof Node && (current.contains(to) || overHint(e))) return;
    if (e.target instanceof Node && (current === e.target || current.contains(e.target))) clear();
  };
  const blur = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Element && e.relatedTarget.id === tipId) return;
    if (current && !(e.relatedTarget instanceof Node && current.contains(e.relatedTarget))) clear();
  };
  const key = (e: KeyboardEvent) => {
    if (e.type === 'keyup') { keyboardNavigation = false; return; }
    if (e.isComposing || e.keyCode === 229) return;
    keyboardNavigation = e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End'
      || e.key === 'PageUp' || e.key === 'PageDown';
    if (e.key === 'Escape' && !help) clear();
  };

  const down = (e: Event) => {
    keyboardNavigation = false;
    if (e.target instanceof Element && e.target.id === tipId) return;
    // Keep the expanded hit target under the pointer until the click lands.
    if (e.type === 'pointerdown' && current?.hasAttribute('data-tooltip-revealed')
      && e.target instanceof Node && current.contains(e.target)) return;
    // The help layer owns outside presses for both the trigger and its portal.
    if (help && e.type === 'pointerdown') return;
    clear();
  };
  const scroll = (e: Event) => {
    // Only scrolls in the trigger's own chain can displace this anchor.
    // Other cards can restore their reading position while the toolbar stays put.
    if (!current || (e.target instanceof Element && e.target.id === tipId)) return;
    if (!current.isConnected || e.target === document
      || (e.target instanceof Element && (e.target.contains(current) || current.contains(e.target)))) clear();
  };
  const toggle = (e: MouseEvent) => {
    if (current?.hasAttribute('data-tooltip-revealed')) clear();
    const button = e.target instanceof Element && e.target.closest('button[data-tooltip-toggle]');
    if (!button) return;
    if (help?.pinned && button === help.button) clear();
    else show(button, 'toggle');
  };

  document.addEventListener('mouseover', over, true);
  document.addEventListener('mouseout', out, true);
  document.addEventListener('focusin', focus, true);
  document.addEventListener('focusout', blur, true);
  document.addEventListener('keydown', key, true);
  document.addEventListener('keyup', key, true);
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('click', toggle, true);
  document.addEventListener('scroll', scroll, true);
  const unsubscribeZoom = browserZoom.subscribe(clear);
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
    document.removeEventListener('click', toggle, true);
    document.removeEventListener('scroll', scroll, true);
    unsubscribeZoom();
    window.removeEventListener('resize', clear);
    window.removeEventListener('blur', down);
  };
}
