import { useCallback, useLayoutEffect, useRef, useState, type HTMLAttributes, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type PointerEventHandler, type RefObject } from 'react';
import { screenToUi, uiScale } from './ui-scale';
import { useDismissableLayer } from './use-dismissable-layer';
import {
  libraryContainsPoint, libraryEdgeVelocity, libraryInsertionIndex, libraryListInsertionIndex, libraryScrollportRect, previewLibraryPlacement, sameLibraryGroups,
  type LibraryDragGroup, type LibraryPlacementIntent, type LibraryPoint, type LibraryRect,
} from './canvas-library-geometry';
import { animateLibraryCards, captureLibraryCards, LIBRARY_DRAG_DETACH, LIBRARY_DRAG_THRESHOLD, libraryRect, settleLibraryAvatar } from './canvas-library-motion';

export type { LibraryDragGroup, LibraryPlacementIntent } from './canvas-library-geometry';
export interface CanvasLibraryDragOptions {
  surface: 'main' | 'sidebar';
  scopeKey: string;
  groups: readonly LibraryDragGroup[];
  items: readonly { id: string; folderId?: string | null }[];
  rootRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  disabled?: boolean;
  onPlace: (intent: LibraryPlacementIntent) => unknown | Promise<unknown>;
  onError?: (error: unknown) => void;
  /** The raw folder key uses the existing sidebar convention: '' is unfiled. */
  onHoverFolder?: (folderId: string) => void;
}
export type CanvasLibraryCardDragProps = HTMLAttributes<HTMLElement> & {
  'data-cursor': string;
  onPointerDown: PointerEventHandler<HTMLElement>;
};
interface DragTarget {
  intent: LibraryPlacementIntent;
  kind: 'grid' | 'folder';
  receiver: HTMLElement;
}
interface LibraryGesture {
  projectId: string;
  pointerId: number;
  scopeKey: string;
  membership: string;
  initialGroups: readonly LibraryDragGroup[];
  groups: readonly LibraryDragGroup[];
  capture: HTMLElement;
  origin: HTMLElement;
  start: LibraryPoint;
  current: LibraryPoint;
  rect: LibraryRect;
  scale: number;
  phase: 'pending' | 'dragging' | 'committing';
  target: DragTarget | null;
  avatar: HTMLElement | null;
}
const membership = (items: CanvasLibraryDragOptions['items']) => JSON.stringify(items.map(item => [item.id, item.folderId ?? null]));
const clientHit = (point: LibraryPoint) => point.x >= 0 && point.y >= 0 && point.x < innerWidth && point.y < innerHeight ? document.elementFromPoint(point.x, point.y) : null;
const readScrollport = (element: HTMLElement) => libraryScrollportRect(libraryRect(element), {
  left: element.clientLeft, top: element.clientTop, width: element.clientWidth, height: element.clientHeight,
}, uiScale(), { width: innerWidth, height: innerHeight });
let avatarSequence = 0;

/** Clone pixels, not another React component: no duplicate preview loaders,
 * edit layers or catalog subscriptions. Rewrite SVG marker IDs with their uses. */
function makeAvatar(source: HTMLElement, rect: LibraryRect, surface: CanvasLibraryDragOptions['surface']): HTMLElement {
  const avatar = document.createElement('div');
  avatar.className = 'canvas-library-drag-preview text-control'; avatar.inert = true;
  avatar.dataset.libraryDragSurface = surface;
  avatar.setAttribute('aria-hidden', 'true'); avatar.setAttribute('data-type-surface', 'portal'); avatar.setAttribute('data-page-profile', 'collection');
  Object.assign(avatar.style, { position: 'fixed', left: `${screenToUi(rect.x)}px`, top: `${screenToUi(rect.y)}px`,
    width: `${screenToUi(rect.width)}px`, height: `${screenToUi(rect.height)}px`, pointerEvents: 'none', zIndex: '60' });
  const computed = getComputedStyle(source);
  for (const property of computed) if (property.startsWith('--library-') || property.startsWith('--collection-')) avatar.style.setProperty(property, computed.getPropertyValue(property));
  avatar.style.color = computed.color;
  const clone = source.cloneNode(true) as HTMLElement, elements = [clone, ...clone.querySelectorAll<HTMLElement>('*')];
  const ids = new Map<string, string>(), prefix = `library-drag-${++avatarSequence}-`;
  for (const element of elements) if (element.id) { const old = element.id, id = prefix + ids.size; ids.set(old, id); element.id = id; }
  for (const element of elements) {
    if (surface === 'sidebar' && element.matches('.canvas-library-nav-row[aria-current="page"]')) element.classList.add('is-selected');
    for (const attribute of [...element.attributes]) {
      if (attribute.name.startsWith('data-library-') || attribute.name === 'data-canvas-library-card' || attribute.name.startsWith('aria-')) element.removeAttribute(attribute.name);
      else {
        let value = attribute.value;
        for (const [old, id] of ids) value = value.replaceAll(`url(#${old})`, `url(#${id})`).replaceAll(`url("#${old}")`, `url("#${id}")`);
        if ((attribute.name === 'href' || attribute.name === 'xlink:href') && value.startsWith('#') && ids.has(value.slice(1))) value = '#' + ids.get(value.slice(1));
        if (value !== attribute.value) element.setAttribute(attribute.name, value);
      }
    }
    if (element.hasAttribute('tabindex') || element.matches('button,input,a,select,textarea')) element.setAttribute('tabindex', '-1');
  }
  Object.assign(clone.style, { width: '100%', height: '100%', margin: '0', visibility: 'visible', transform: 'none', pointerEvents: 'none' });
  avatar.append(clone); document.body.append(avatar); return avatar;
}

/** Each surface owns one reversible pointer preview and its element registry.
 * Catalog edits happen only through onPlace; cancellation never replays stale
 * project metadata or a saved DOM snapshot. */
export function useCanvasLibraryDrag(options: CanvasLibraryDragOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const grids = useRef(new Map<string, HTMLElement>()), slots = useRef(new Map<string, HTMLElement>()), cards = useRef(new Map<string, HTMLElement>());
  const gesture = useRef<LibraryGesture | null>(null), frame = useRef<number | null>(null), scrollFrame = useRef<number | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null), hovered = useRef<string | null>(null);
  const before = useRef<Map<string, LibraryRect> | null>(null), stopAnimations = useRef<() => void>(() => undefined);
  const suppressPointerClick = useRef(false), mounted = useRef(true);
  const [pressed, setPressed] = useState(false), [active, setActive] = useState(false), [committing, setCommitting] = useState(false);
  const [previewGroups, setPreviewGroups] = useState<readonly LibraryDragGroup[] | null>(null);
  const [hiddenId, setHiddenId] = useState<string | null>(null), [hoverFolderId, setHoverFolderId] = useState<string | null>(null);

  const clearHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null; hovered.current = null; if (mounted.current) setHoverFolderId(null);
  }, []);
  const clear = useCallback(() => {
    const old = gesture.current; gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    frame.current = null; scrollFrame.current = null; clearHover(); stopAnimations.current(); before.current = null;
    old?.avatar?.remove();
    if (old) try { if (old.capture.hasPointerCapture(old.pointerId)) old.capture.releasePointerCapture(old.pointerId); } catch { /* Capture may already be lost. */ }
    latest.current.rootRef.current?.removeAttribute('data-library-dragging');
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
    stopAnimations.current = animateLibraryCards(before.current, cards.current, slots.current, uiScale(), hiddenId ?? undefined);
    before.current = null;
  }, [previewGroups, hiddenId]);
  useLayoutEffect(() => {
    const current = gesture.current;
    if (!current || current.phase === 'committing') return;
    if (!options.disabled && current.scopeKey === options.scopeKey && current.membership === membership(options.items)
      && sameLibraryGroups(current.initialGroups, options.groups)) return;
    const next = requestAnimationFrame(cancel); return () => cancelAnimationFrame(next);
  }, [options.disabled, options.scopeKey, options.items, options.groups, cancel]);
  useLayoutEffect(() => {
    mounted.current = true;
    window.addEventListener('blur', cancel); window.addEventListener('resize', cancel);
    return () => { mounted.current = false; window.removeEventListener('blur', cancel); window.removeEventListener('resize', cancel); clear(); };
  }, [cancel, clear]);

  const changePreview = useCallback((current: LibraryGesture, next: readonly LibraryDragGroup[]) => {
    if (sameLibraryGroups(current.groups, next)) return;
    before.current = captureLibraryCards(cards.current, current.projectId); stopAnimations.current();
    current.groups = next; setPreviewGroups(next);
  }, []);
  const hoverFolder = useCallback((key: string | null) => {
    if (hovered.current === key) return;
    clearHover(); if (key === null) return;
    hovered.current = key; setHoverFolderId(key);
    hoverTimer.current = setTimeout(() => {
      if (gesture.current?.phase === 'dragging' && hovered.current === key) latest.current.onHoverFolder?.(key);
    }, 650);
  }, [clearHover]);
  const showGridTarget = useCallback((current: LibraryGesture, group: LibraryDragGroup, grid: HTMLElement, index: number) => {
    const result = previewLibraryPlacement(current.initialGroups, current.projectId, group.id, index);
    if (!result) return;
    current.target = { intent: result.intent, kind: 'grid', receiver: grid }; changePreview(current, result.groups);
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
    const park = () => { current.target = null; hoverFolder(null); changePreview(current, current.initialGroups); };
    if (!root || !hit || !root.contains(hit)) { park(); return; }
    const pane = latest.current.scrollRef.current;
    if (!pane || !pane.contains(hit) || !libraryContainsPoint(readScrollport(pane), current.current)) { park(); return; }
    const row = hit.closest<HTMLElement>('[data-library-folder-row]');
    if (latest.current.surface === 'sidebar' && !row) {
      const list = hit.closest<HTMLElement>('[data-library-sidebar-group]');
      const group = list && current.initialGroups.find(item => item.id === list.dataset.librarySidebarGroup);
      if (!list || !group) { park(); return; }
      const ids = group.ids.filter(id => id !== current.projectId);
      hoverFolder(group.id);
      // An empty directory has a text hint, not a row-sized slot. Replacing
      // that hint during a cross-folder preview would move it out of reach.
      if (!ids.length) {
        changePreview(current, current.initialGroups);
        current.target = { intent: { projectId: current.projectId, folderId: group.folderId, targetId: null, placement: 'end' }, kind: 'folder', receiver: list };
        return;
      }
      const layout = current.groups.find(item => item.id === group.id)?.ids.flatMap(id => {
        const slot = slots.current.get(id);
        return slot?.isConnected ? [{ ...libraryRect(slot), otherIndex: id === current.projectId ? -1 : ids.indexOf(id) }] : [];
      }) ?? [];
      const centerY = current.rect.y + current.rect.height / 2 + current.current.y - current.start.y;
      showGridTarget(current, group, list, libraryListInsertionIndex(centerY, layout));
      return;
    }
    if (row) {
      const key = row.dataset.libraryFolderRow ?? '';
      hoverFolder(key);
      const folderId = key || null;
      const intent: LibraryPlacementIntent = { projectId: current.projectId, folderId, targetId: null, placement: 'end' };
      const group = current.initialGroups.find(item => item.folderId === folderId);
      // Moving a row while hovering a directory header would shift that
      // header under a stationary pointer, changing the destination on release.
      if (latest.current.surface === 'sidebar') changePreview(current, current.initialGroups);
      else if (group) {
        const preview = previewLibraryPlacement(current.initialGroups, current.projectId, group.id, group.ids.filter(id => id !== current.projectId).length);
        if (preview) changePreview(current, preview.groups);
      } else changePreview(current, current.initialGroups);
      current.target = { intent, kind: 'folder', receiver: row }; return;
    }
    hoverFolder(null);
    const main = latest.current.scrollRef.current;
    if (!main || !main.contains(hit) || !libraryContainsPoint(readScrollport(main), current.current)
      || hit.closest('.canvas-library-header,.canvas-library-path')) { park(); return; }
    const entries = current.initialGroups.map(group => ({ group, grid: grids.current.get(group.id) })).filter((entry): entry is { group: LibraryDragGroup; grid: HTMLElement } => !!entry.grid?.isConnected);
    let chosen = entries.find(({ grid }) => grid.contains(hit) || grid.parentElement?.contains(hit));
    if (!chosen) {
      // Natural blank space after the last result remains a drop target. Empty
      // directories do not need a visible target box or an artificial card.
      const firstTop = Math.min(...entries.map(({ grid }) => libraryRect(grid).y));
      if (current.current.y < firstTop - LIBRARY_DRAG_DETACH) { park(); return; }
      chosen = entries.reduce<{ group: LibraryDragGroup; grid: HTMLElement } | undefined>((nearest, entry) => {
        const r = libraryRect(entry.grid), distance = Math.max(r.y - current.current.y, current.current.y - r.y - r.height, 0);
        if (!nearest) return entry;
        const n = libraryRect(nearest.grid), previous = Math.max(n.y - current.current.y, current.current.y - n.y - n.height, 0);
        return distance < previous ? entry : nearest;
      }, undefined);
    }
    if (!chosen) { park(); return; }
    const ids = chosen.group.ids.filter(id => id !== current.projectId), slotIds = new Map([...slots.current].map(([id, slot]) => [slot, id]));
    const layout = [...chosen.grid.children].flatMap(child => {
      const id = slotIds.get(child as HTMLElement);
      return id ? [{ ...libraryRect(child), otherIndex: id === current.projectId ? -1 : ids.indexOf(id) }] : [];
    });
    const center = { x: current.rect.x + current.rect.width / 2 + current.current.x - current.start.x,
      y: current.rect.y + current.rect.height / 2 + current.current.y - current.start.y };
    showGridTarget(current, chosen.group, chosen.grid, libraryInsertionIndex(center, layout));
  }, [changePreview, hoverFolder, showGridTarget]);
  const schedule = useCallback(() => { if (frame.current === null) frame.current = requestAnimationFrame(processPoint); }, [processPoint]);
  const scrollTick = useCallback(function tick() {
    const current = gesture.current;
    if (!current || current.phase !== 'dragging') { scrollFrame.current = null; return; }
    const hit = clientHit(current.current), root = latest.current.rootRef.current;
    const scrollport = latest.current.scrollRef.current;
    const pane = root && hit && root.contains(hit) && scrollport?.contains(hit)
      && !hit.closest('.canvas-library-header,.canvas-library-path') ? scrollport : null;
    if (pane) {
      const rect = readScrollport(pane);
      if (libraryContainsPoint(rect, current.current)) {
        const dx = latest.current.surface === 'main' ? libraryEdgeVelocity(current.current.x, rect.x, rect.x + rect.width) : 0;
        const dy = libraryEdgeVelocity(current.current.y, rect.y, rect.y + rect.height);
        const left = pane.scrollLeft, top = pane.scrollTop;
        pane.scrollLeft += screenToUi(dx); pane.scrollTop += screenToUi(dy);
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
      if (Math.hypot(current.current.x - current.start.x, current.current.y - current.start.y) < LIBRARY_DRAG_THRESHOLD) return;
      const root = latest.current.rootRef.current;
      if (!root) { cancel(); return; }
      const source = cards.current.get(current.projectId) ?? current.origin;
      current.avatar = makeAvatar(source, current.rect, latest.current.surface); current.phase = 'dragging';
      // Source controls preserve ordinary clicks before the threshold. Only
      // an actual drag transfers capture to its stable surface across reorders.
      current.capture = root;
      try { root.setPointerCapture(event.pointerId); } catch { cancel(); return; }
      root.setAttribute('data-library-dragging', current.projectId);
      setActive(true); setHiddenId(current.projectId); setPreviewGroups(current.groups);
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
    if (!current.target || latest.current.disabled || current.scopeKey !== latest.current.scopeKey
      || current.membership !== membership(latest.current.items) || !sameLibraryGroups(current.initialGroups, latest.current.groups)) { cancel(); return; }
    const sourceFolder = latest.current.items.find(item => item.id === current.projectId)?.folderId ?? null;
    if (current.target.kind === 'grid' && sameLibraryGroups(current.groups, current.initialGroups)
      && (current.target.intent.folderId === undefined || current.target.intent.folderId === sourceFolder)) { clear(); return; }
    current.phase = 'committing'; setCommitting(true); clearHover();
    if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null;
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current); scrollFrame.current = null;
    try { if (current.capture.hasPointerCapture(current.pointerId)) current.capture.releasePointerCapture(current.pointerId); } catch { /* The pointer may have released itself. */ }
    const target = current.target;
    const settle = new Promise<void>(resolve => requestAnimationFrame(() => {
      const slot = slots.current.get(current.projectId);
      const receiver = target.kind === 'grid' && slot?.isConnected ? slot : target.receiver;
      if (!current.avatar || !receiver.isConnected) { resolve(); return; }
      void settleLibraryAvatar(current.avatar, libraryRect(receiver), current.scale).then(resolve);
    }));
    void (async () => {
      try { await Promise.all([Promise.resolve(latest.current.onPlace(target.intent)), settle]); }
      catch (error) { latest.current.onError?.(error); }
      finally { if (gesture.current === current) clear(); }
    })();
  }, [cancel, clear, clearHover, updatePoint]);

  const cardDragProps = useCallback((projectId: string): CanvasLibraryCardDragProps => ({
    'data-cursor': options.disabled ? 'neutral' : active && gesture.current?.projectId === projectId ? 'dragging' : 'draggable',
    onPointerDown: event => {
      if (event.button !== 0 || !event.isPrimary || latest.current.disabled || gesture.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('input,textarea,select,[contenteditable="true"]')) return;
      const button = target.closest<HTMLElement>('button,a');
      if (latest.current.surface === 'main' && button && !button.matches('.canvas-library-card-open,[data-library-drag-handle]')) return;
      const card = cards.current.get(projectId);
      if (card?.querySelector('input,textarea,[contenteditable="true"]') || !latest.current.items.some(item => item.id === projectId)) return;
      const capture = button ?? event.currentTarget, start = { x: event.clientX, y: event.clientY };
      const rect = libraryRect(card ?? capture);
      const groups = latest.current.groups.map(group => ({ ...group, ids: [...group.ids] }));
      gesture.current = { projectId, pointerId: event.pointerId, scopeKey: latest.current.scopeKey, membership: membership(latest.current.items),
        initialGroups: groups, groups, capture, origin: capture, start, current: start, rect, scale: uiScale(), phase: 'pending', target: null, avatar: null };
      suppressPointerClick.current = false; event.preventDefault(); event.stopPropagation(); capture.focus({ preventScroll: true });
      try { capture.setPointerCapture(event.pointerId); } catch { clear(); return; }
      setPressed(true);
    },
  }), [active, clear, options.disabled]);
  const registerGrid = useCallback((id: string, element: HTMLElement | null) => { if (element) grids.current.set(id, element); else grids.current.delete(id); }, []);
  const registerSlot = useCallback((id: string, element: HTMLElement | null) => { if (element) slots.current.set(id, element); else slots.current.delete(id); }, []);
  const registerCard = useCallback((id: string, element: HTMLElement | null) => { if (element) cards.current.set(id, element); else cards.current.delete(id); }, []);

  return {
    registerGrid, registerSlot, registerCard, cardDragProps, previewGroups, hiddenId, hoverFolderId, active, committing, cancel,
    pointerHandlers: {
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
