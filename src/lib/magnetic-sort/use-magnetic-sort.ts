import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { RefObject } from 'react';
import { screenToUi, uiScale } from '../ui-scale';
import { useDismissableLayer } from '../use-dismissable-layer';
import {
  containsPoint, edgeVelocity, gridInsertionIndex, listInsertionIndex, scrollportRect, previewPlacement, sameGroups,
  type MagneticGroup, type MagneticPlacement, type SortPoint, type SortRect,
} from './geometry';
import { animateCards, captureCards, MAGNETIC_DRAG_DETACH, MAGNETIC_DRAG_THRESHOLD, sortRect, settleAvatar } from './motion';
import './magnetic-sort.css';

export type { MagneticGroup, MagneticPlacement } from './geometry';

export interface MagneticSortOptions {
  /** Omit for a vertical list. Each item ID must be unique within this surface. */
  layout?: 'list' | 'grid';
  /** Changing the scope cancels a drag, even if the visible IDs did not change. */
  scopeKey?: string;
  groups: readonly MagneticGroup[];
  rootRef: RefObject<HTMLElement | null>;
  scrollRef?: RefObject<HTMLElement | null>;
  disabled?: boolean;
  onPlace: (intent: MagneticPlacement) => unknown | Promise<unknown>;
  onError?: (error: unknown) => void;
  /** A group header can accept a drop without moving underneath the pointer. */
  receiverAt?: (hit: Element, point: SortPoint) => { element: HTMLElement; id: string } | null;
  onHoverGroup?: (id: string) => void;
  ignoreHit?: (hit: Element) => boolean;
  canStart?: (hit: Element) => boolean;
  /** Override the visual source, e.g. carry just the title of a long section. */
  previewSource?: (card: HTMLElement) => HTMLElement;
  preparePreview?: (avatar: HTMLElement, clone: HTMLElement, source: HTMLElement) => void;
}
interface DragTarget {
  intent: MagneticPlacement;
  kind: 'slot' | 'group';
  receiver: HTMLElement;
}
interface Gesture {
  itemId: string;
  pointerId: number;
  scopeKey?: string;
  initialGroups: readonly MagneticGroup[];
  groups: readonly MagneticGroup[];
  capture: HTMLElement;
  source: HTMLElement;
  start: SortPoint;
  current: SortPoint;
  rect: SortRect;
  /** Screen pixels per local CSS pixel. The preview portal has its own scale. */
  scale: number;
  phase: 'pending' | 'dragging' | 'committing';
  target: DragTarget | null;
  avatar: HTMLElement | null;
}
const clientHit = (point: SortPoint) => point.x >= 0 && point.y >= 0 && point.x < innerWidth && point.y < innerHeight
  ? document.elementFromPoint(point.x, point.y) : null;
const scrollElement = (options: MagneticSortOptions) => (options.scrollRef ?? options.rootRef).current;
const readScrollport = (element: HTMLElement, scale: number) => scrollportRect(sortRect(element), {
  left: element.clientLeft, top: element.clientTop, width: element.clientWidth, height: element.clientHeight,
}, scale, { width: innerWidth, height: innerHeight });
const matches = (current: Gesture, options: MagneticSortOptions) =>
  !options.disabled && current.scopeKey === options.scopeKey && sameGroups(current.initialGroups, options.groups);

let avatarSequence = 0;
/** Use an inert DOM copy. Avoid mounting a second editor, loader or document
 * subscription, and rewrite SVG references so the preview owns its IDs. */
function makeAvatar(current: Gesture, options: MagneticSortOptions) {
  const { rect, source, scale } = current;
  const avatar = document.createElement('div');
  avatar.className = 'magnetic-drag-preview';
  avatar.inert = true;
  avatar.dataset.magneticLayout = options.layout ?? 'list';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.setAttribute('data-type-surface', 'portal');
  Object.assign(avatar.style, {
    left: screenToUi(rect.x) + 'px', top: screenToUi(rect.y) + 'px',
    width: screenToUi(rect.width) + 'px', height: screenToUi(rect.height) + 'px',
    color: getComputedStyle(source).color,
  });
  const clone = source.cloneNode(true) as HTMLElement, elements = [clone, ...clone.querySelectorAll<HTMLElement>('*')];
  options.preparePreview?.(avatar, clone, source);
  const ids = new Map<string, string>(), prefix = 'magnetic-drag-' + ++avatarSequence + '-';
  for (const element of elements) if (element.id) { const old = element.id, id = prefix + ids.size; ids.set(old, id); element.id = id; }
  for (const element of elements) {
    for (const attribute of [...element.attributes]) {
      if (attribute.name.startsWith('aria-') || attribute.name.startsWith('data-')) element.removeAttribute(attribute.name);
      else {
        let value = attribute.value;
        for (const [old, id] of ids) value = value.replaceAll('url(#' + old + ')', 'url(#' + id + ')')
          .replaceAll('url("#' + old + '")', 'url("#' + id + '")');
        if ((attribute.name === 'href' || attribute.name === 'xlink:href') && value.startsWith('#') && ids.has(value.slice(1))) {
          value = '#' + ids.get(value.slice(1));
        }
        if (value !== attribute.value) element.setAttribute(attribute.name, value);
      }
    }
    if (element.hasAttribute('tabindex') || element.matches('button,input,a,select,textarea')) element.setAttribute('tabindex', '-1');
  }
  Object.assign(clone.style, {
    width: rect.width / scale + 'px', height: rect.height / scale + 'px',
    margin: '0', visibility: 'visible', transformOrigin: 'top left', transform: 'scale(' + scale / uiScale() + ')',
  });
  avatar.append(clone);
  document.body.append(avatar);
  return avatar;
}

/** Slots stay in document order while the card inside animates. Render
 * previewGroups during a drag and commit the final intent only in onPlace. */
export function useMagneticSort(options: MagneticSortOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const lists = useRef(new Map<string, HTMLElement>()), slots = useRef(new Map<string, HTMLElement>()), cards = useRef(new Map<string, HTMLElement>());
  const gesture = useRef<Gesture | null>(null), frame = useRef<number | null>(null), scrollFrame = useRef<number | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null), hovered = useRef<string | null>(null);
  const before = useRef<Map<string, SortRect> | null>(null), stopAnimations = useRef<() => void>(() => undefined);
  const suppressPointerClick = useRef(false), mounted = useRef(true);
  const [pressed, setPressed] = useState(false), [active, setActive] = useState(false), [committing, setCommitting] = useState(false);
  const [previewGroups, setPreviewGroups] = useState<readonly MagneticGroup[] | null>(null);
  const [hiddenId, setHiddenId] = useState<string | null>(null), [hoverGroupId, setHoverGroupId] = useState<string | null>(null);
  const [revealedGroupId, setRevealedGroupId] = useState<string | null>(null);

  const clearHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null; hovered.current = null;
    if (mounted.current) { setHoverGroupId(null); setRevealedGroupId(null); }
  }, []);
  const clear = useCallback(() => {
    const old = gesture.current; gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    frame.current = null; scrollFrame.current = null; clearHover(); stopAnimations.current(); before.current = null;
    old?.avatar?.remove();
    if (old) try { if (old.capture.hasPointerCapture(old.pointerId)) old.capture.releasePointerCapture(old.pointerId); } catch { /* Capture may already be lost. */ }
    if (mounted.current) { setPressed(false); setActive(false); setCommitting(false); setPreviewGroups(null); setHiddenId(null); }
    return old;
  }, [clearHover]);
  const cancel = useCallback(() => {
    if (gesture.current?.phase === 'committing') return;
    // Esc can cancel before the drag threshold while the pointer remains down
    // for an arbitrary time. Suppress that release click until a fresh press.
    if (gesture.current) suppressPointerClick.current = true;
    clear();
  }, [clear]);
  useDismissableLayer({ open: pressed, refs: [options.rootRef], priority: 10, dismissOnOutside: false,
    dismissOnEscape: !committing, restoreFocus: false, onDismiss: cancel });

  useLayoutEffect(() => {
    if (!before.current) return;
    stopAnimations.current();
    stopAnimations.current = animateCards(before.current, cards.current, slots.current, gesture.current?.scale ?? uiScale(), hiddenId ?? undefined);
    before.current = null;
  }, [previewGroups, hiddenId]);
  useLayoutEffect(() => {
    const current = gesture.current;
    if (!current || current.phase === 'committing') return;
    if (matches(current, options)) return;
    const next = requestAnimationFrame(cancel); return () => cancelAnimationFrame(next);
  }, [options, cancel]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clear(); };
  }, [clear]);
  useLayoutEffect(() => {
    if (!pressed) return;
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    return () => { window.removeEventListener('blur', cancel); window.removeEventListener('resize', cancel); };
  }, [pressed, cancel]);

  const changePreview = useCallback((current: Gesture, next: readonly MagneticGroup[]) => {
    if (sameGroups(current.groups, next)) return;
    before.current = captureCards(cards.current, current.itemId); stopAnimations.current();
    current.groups = next; setPreviewGroups(next);
  }, []);
  const hoverGroup = useCallback((key: string | null) => {
    if (hovered.current === key) return;
    clearHover(); if (key === null) return;
    hovered.current = key; setHoverGroupId(key);
    hoverTimer.current = setTimeout(() => {
      if (gesture.current?.phase === 'dragging' && hovered.current === key) {
        setRevealedGroupId(key);
        latest.current.onHoverGroup?.(key);
      }
    }, 650);
  }, [clearHover]);
  const showSlot = useCallback((current: Gesture, group: MagneticGroup, grid: HTMLElement, index: number) => {
    const result = previewPlacement(current.initialGroups, current.itemId, group.id, index);
    if (!result) return;
    current.target = { intent: result.intent, kind: 'slot', receiver: grid }; changePreview(current, result.groups);
  }, [changePreview]);

  const processPoint = useCallback(() => {
    frame.current = null;
    const current = gesture.current;
    if (!current || current.phase !== 'dragging') return;
    if (current.avatar) {
      current.avatar.style.left = `${screenToUi(current.rect.x + current.current.x - current.start.x)}px`;
      current.avatar.style.top = `${screenToUi(current.rect.y + current.current.y - current.start.y)}px`;
    }
    const root = latest.current.rootRef.current, hit = clientHit(current.current);
    const park = () => { current.target = null; hoverGroup(null); changePreview(current, current.initialGroups); };
    if (!root || !hit || !root.contains(hit)) { park(); return; }
    const pane = scrollElement(latest.current);
    if (!pane || !pane.contains(hit) || latest.current.ignoreHit?.(hit)
      || !containsPoint(readScrollport(pane, current.scale), current.current)) { park(); return; }
    const isList = latest.current.layout !== 'grid';
    const receiver = latest.current.receiverAt?.(hit, current.current);
    if (receiver) {
      const { element, id } = receiver;
      hoverGroup(id);
      const intent: MagneticPlacement = { itemId: current.itemId, groupId: id, targetId: null, placement: 'end' };
      const group = current.initialGroups.find(item => item.id === id);
      // Moving a row during header hover would move that header under a
      // stationary pointer, changing the destination on release.
      const preview = !isList && group && previewPlacement(current.initialGroups, current.itemId, id, group.ids.length);
      changePreview(current, preview ? preview.groups : current.initialGroups);
      current.target = { intent, kind: 'group', receiver: element };
      return;
    }
    if (isList) {
      const group = current.initialGroups.find(g => lists.current.get(g.id)?.contains(hit));
      const list = group && lists.current.get(group.id);
      if (!group || !list) { park(); return; }
      const ids = group.ids.filter(id => id !== current.itemId);
      hoverGroup(group.id);
      // Empty and collapsed lists have no row slots. Avoid shrinking the
      // source group and shifting the target out from under the pointer.
      if (!ids.some(id => slots.current.get(id)?.isConnected)) {
        changePreview(current, current.initialGroups);
        current.target = { intent: { itemId: current.itemId, groupId: group.id, targetId: null, placement: 'end' },
          kind: 'group', receiver: list };
        return;
      }
      const positions = new Map(ids.map((id, index) => [id, index]));
      const layout = current.groups.find(item => item.id === group.id)?.ids.flatMap(id => {
        const slot = slots.current.get(id);
        if (!slot?.isConnected) return [];
        const rect = sortRect(slot);
        const card = cards.current.get(id);
        // For expandable rows the heading defines the crossover point. Its
        // height is stable even while the inner card animates between slots.
        if (card && latest.current.previewSource) rect.height = sortRect(latest.current.previewSource(card)).height;
        return [{ ...rect, otherIndex: positions.get(id) ?? -1 }];
      }) ?? [];
      const centerY = current.rect.y + current.rect.height / 2 + current.current.y - current.start.y;
      showSlot(current, group, list, listInsertionIndex(centerY, layout));
      return;
    }
    hoverGroup(null);
    const entries = current.initialGroups.map(group => ({ group, grid: lists.current.get(group.id) })).filter((entry): entry is { group: MagneticGroup; grid: HTMLElement } => !!entry.grid?.isConnected);
    let chosen = entries.find(({ grid }) => grid.contains(hit) || grid.parentElement?.contains(hit));
    if (!chosen) {
      // Natural blank space after the last result remains a drop target. Empty
      // directories do not need a visible target box or an artificial card.
      const { y } = current.current;
      let firstTop = Infinity, nearest = Infinity;
      for (const entry of entries) {
        const r = sortRect(entry.grid);
        firstTop = Math.min(firstTop, r.y);
        const distance = Math.max(r.y - y, y - r.y - r.height, 0);
        if (distance < nearest) { chosen = entry; nearest = distance; }
      }
      if (y < firstTop - MAGNETIC_DRAG_DETACH) { park(); return; }
    }
    if (!chosen) { park(); return; }
    const ids = chosen.group.ids.filter(id => id !== current.itemId), slotIds = new Map([...slots.current].map(([id, slot]) => [slot, id]));
    const layout = [...chosen.grid.children].flatMap(child => {
      const id = slotIds.get(child as HTMLElement);
      return id ? [{ ...sortRect(child), otherIndex: id === current.itemId ? -1 : ids.indexOf(id) }] : [];
    });
    const center = { x: current.rect.x + current.rect.width / 2 + current.current.x - current.start.x,
      y: current.rect.y + current.rect.height / 2 + current.current.y - current.start.y };
    showSlot(current, chosen.group, chosen.grid, gridInsertionIndex(center, layout));
  }, [changePreview, hoverGroup, showSlot]);
  const schedule = useCallback(() => { if (frame.current === null) frame.current = requestAnimationFrame(processPoint); }, [processPoint]);
  const scrollTick = useCallback(function tick() {
    const current = gesture.current;
    if (!current || current.phase !== 'dragging') { scrollFrame.current = null; return; }
    const hit = clientHit(current.current), root = latest.current.rootRef.current;
    const scrollport = scrollElement(latest.current);
    const pane = root && hit && root.contains(hit) && scrollport?.contains(hit)
      && !latest.current.ignoreHit?.(hit) ? scrollport : null;
    if (pane) {
      const rect = readScrollport(pane, current.scale);
      if (containsPoint(rect, current.current)) {
        const dx = latest.current.layout === 'grid' ? edgeVelocity(current.current.x, rect.x, rect.x + rect.width) : 0;
        const dy = edgeVelocity(current.current.y, rect.y, rect.y + rect.height);
        const left = pane.scrollLeft, top = pane.scrollTop;
        pane.scrollLeft += dx / current.scale; pane.scrollTop += dy / current.scale;
        if (left !== pane.scrollLeft || top !== pane.scrollTop) schedule();
      }
    }
    scrollFrame.current = requestAnimationFrame(tick);
  }, [schedule]);

  const updatePoint = useCallback((event: ReactPointerEvent<HTMLElement>, final = false) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId || current.phase === 'committing') return;
    if (!final && event.buttons === 0) { cancel(); return; }
    current.current = { x: event.clientX, y: event.clientY };
    if (current.phase === 'pending') {
      if (Math.hypot(current.current.x - current.start.x, current.current.y - current.start.y) < MAGNETIC_DRAG_THRESHOLD) return;
      const root = latest.current.rootRef.current;
      if (!root) { cancel(); return; }
      if (!current.source.isConnected || !matches(current, latest.current)) { cancel(); return; }
      current.avatar = makeAvatar(current, latest.current);
      current.phase = 'dragging';
      // Source controls preserve ordinary clicks before the threshold. Only
      // an actual drag transfers capture to its stable surface across reorders.
      current.capture = root;
      try { root.setPointerCapture(event.pointerId); } catch { cancel(); return; }
      setActive(true); setHiddenId(current.itemId); setPreviewGroups(current.groups);
      scrollFrame.current = requestAnimationFrame(scrollTick);
    }
    event.preventDefault(); event.stopPropagation();
    if (final) {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null; processPoint();
    } else schedule();
  }, [cancel, processPoint, schedule, scrollTick]);

  const finish = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const initial = gesture.current;
    if (!initial || initial.pointerId !== event.pointerId || initial.phase === 'committing') return;
    updatePoint(event, true);
    const current = gesture.current; if (!current) return;
    if (current.phase === 'pending') { clear(); return; }
    suppressPointerClick.current = true;
    if (!current.target || !matches(current, latest.current)) { cancel(); return; }
    const group = current.initialGroups.find(g => g.id === current.target?.intent.groupId);
    if (current.target.kind === 'slot' && group?.ids.includes(current.itemId)
      && sameGroups(current.groups, current.initialGroups)) { clear(); return; }
    current.phase = 'committing'; setCommitting(true); clearHover();
    if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null;
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current); scrollFrame.current = null;
    try { if (current.capture.hasPointerCapture(current.pointerId)) current.capture.releasePointerCapture(current.pointerId); } catch { /* The pointer may have released itself. */ }
    const target = current.target;
    const settle = new Promise<void>(resolve => requestAnimationFrame(() => {
      const slot = slots.current.get(current.itemId);
      const card = cards.current.get(current.itemId);
      const title = card?.isConnected && latest.current.previewSource?.(card);
      const receiver = target.kind === 'slot' && slot?.isConnected ? title || slot : target.receiver;
      if (!current.avatar || !receiver.isConnected) { resolve(); return; }
      void settleAvatar(current.avatar, sortRect(receiver), uiScale()).then(resolve);
    }));
    void (async () => {
      try { await Promise.all([Promise.resolve(latest.current.onPlace(target.intent)), settle]); }
      catch (error) { latest.current.onError?.(error); }
      finally { if (gesture.current === current) clear(); }
    })();
  }, [cancel, clear, clearHover, updatePoint]);

  const handleProps = useCallback((itemId: string) => ({
    'data-cursor': options.disabled ? 'neutral' : hiddenId === itemId ? 'dragging' : 'draggable',
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !event.isPrimary || latest.current.disabled || gesture.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('input,textarea,select,[contenteditable="true"]')) return;
      if (latest.current.canStart && !latest.current.canStart(target)) return;
      const capture = target.closest<HTMLElement>('button,a') ?? event.currentTarget;
      const card = cards.current.get(itemId) ?? capture;
      if (card.querySelector('input:not([type="checkbox"]),textarea,[contenteditable="true"]')) return;
      const pane = scrollElement(latest.current);
      if (!pane?.offsetWidth || !latest.current.groups.some(group => group.ids.includes(itemId))) return;
      const scale = pane.getBoundingClientRect().width / pane.offsetWidth;
      if (!Number.isFinite(scale) || scale <= 0) return;
      const source = latest.current.previewSource?.(card) ?? card;
      const start = { x: event.clientX, y: event.clientY };
      const groups = latest.current.groups.map(group => ({ ...group, ids: [...group.ids] }));
      gesture.current = { itemId, pointerId: event.pointerId, scopeKey: latest.current.scopeKey,
        initialGroups: groups, groups, capture, source, start, current: start, rect: sortRect(source),
        scale, phase: 'pending', target: null, avatar: null };
      suppressPointerClick.current = false; event.preventDefault(); event.stopPropagation(); capture.focus({ preventScroll: true });
      try { capture.setPointerCapture(event.pointerId); } catch { clear(); return; }
      setPressed(true);
    },
  }), [hiddenId, clear, options.disabled]);
  const registerList = useCallback((id: string, element: HTMLElement | null) => { if (element) lists.current.set(id, element); else lists.current.delete(id); }, []);
  const registerSlot = useCallback((id: string, element: HTMLElement | null) => { if (element) slots.current.set(id, element); else slots.current.delete(id); }, []);
  const registerCard = useCallback((id: string, element: HTMLElement | null) => { if (element) cards.current.set(id, element); else cards.current.delete(id); }, []);

  return {
    registerList, registerSlot, registerCard, handleProps, previewGroups, hiddenId, hoverGroupId, revealedGroupId, active, committing, cancel,
    pointerHandlers: {
      'data-magnetic-dragging': hiddenId ?? undefined,
      onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => { if (event.isPrimary && event.button === 0) suppressPointerClick.current = false; },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => updatePoint(event), onPointerUp: finish,
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => { if (gesture.current?.pointerId === event.pointerId) cancel(); },
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => { if (gesture.current?.pointerId === event.pointerId && gesture.current.capture === event.target) cancel(); },
      onScrollCapture: () => { if (gesture.current?.phase === 'dragging') schedule(); },
      onClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
        if (gesture.current?.phase === 'dragging' || gesture.current?.phase === 'committing' || event.detail > 0 && suppressPointerClick.current) {
          event.preventDefault(); event.stopPropagation(); suppressPointerClick.current = false;
        }
      },
    },
  };
}
