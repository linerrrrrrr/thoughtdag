import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { observeDialogLayout } from './dialog-layout';

// Selecting a node can mount its properties after the initiating editor.
// Neither automatic surface should take Escape from the editor or its menus.
export const selectionLayerPriority = { selection: -100, properties: -1 } as const;

export type DismissReason = 'outside' | 'escape';
export interface DismissableLayerOptions {
  open: boolean;
  onDismiss: (reason: DismissReason) => void;
  refs: ReadonlyArray<RefObject<HTMLElement | null>>;
  dismissOnOutside?: boolean;
  /** Replace a context menu on the next right click without settling its parent. */
  dismissOnRightClickOutside?: boolean;
  dismissOnEscape?: boolean;
  dismissOnFocusOutside?: boolean;
  ignoreFocusOutside?: (target: EventTarget | null) => boolean;
  /** Canvas selections can clear while unrelated non-modal work panels stay open. */
  independentOutside?: boolean;
  restoreFocus?: boolean;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  priority?: number;
  ignoreOutside?: (event: PointerEvent) => boolean;
  /** Modal layers keep Tab in their content and block canvas shortcuts. */
  modal?: boolean;
}

interface Layer {
  options: () => DismissableLayerOptions;
  opener: HTMLElement | null;
  order: number;
  dismissedBy?: DismissReason;
}
const layers = new Set<Layer>();
let order = 0;
let observers = 0;
const focusHistory: HTMLElement[] = [];
function rememberFocus(event: FocusEvent) {
  if (!(event.target instanceof HTMLElement)) return;
  const previous = focusHistory.indexOf(event.target);
  if (previous >= 0) focusHistory.splice(previous, 1);
  focusHistory.push(event.target);
  if (focusHistory.length > 20) focusHistory.shift();
}
const roots = (layer: Layer) => layer.options().refs.flatMap(ref => ref.current && !ref.current.closest('[inert]') ? [ref.current] : []);
const contains = (layer: Layer, target: Node | null) => !!target && roots(layer).some(root => root.contains(target));

function orderedLayers(): Layer[] {
  return [...layers].filter(layer => roots(layer).length).sort((a, b) => {
    // Child effects may register before their parent's effect on first mount.
    const aContainsB = roots(b).some(root => contains(a, root));
    const bContainsA = roots(a).some(root => contains(b, root));
    if (aContainsB !== bContainsA) return aContainsB ? -1 : 1;
    return (a.options().priority ?? 0) - (b.options().priority ?? 0) || a.order - b.order;
  });
}
function topLayer(): Layer | undefined { return orderedLayers().at(-1); }

// Portals can put the top dialog earlier in DOM order. Reuse the dismissal
// order and suppress only redundant paint, leaving hit targets and focus intact.
function syncModalScrims() {
  const covered = new Set<Node>();
  // Native dialogs are above every portal. Inspect only registered layers at
  // open/close time, without a document-wide :has() on the interactive page.
  const scrims = orderedLayers().reverse().flatMap(layer => {
    const scrim = roots(layer)[0]?.closest<HTMLElement>('[data-scrim]');
    if (!scrim || scrim.dataset.scrim === 'none') return [];
    const native = scrim.matches('dialog:modal');
    return native || layer.options().modal ? [{ scrim, native }] : [];
  });
  for (const { scrim } of scrims.sort((a, b) => Number(b.native) - Number(a.native))) {
    const viewport = scrim.ownerDocument;
    const scope = scrim.dataset.scrim === 'surface' ? scrim.parentElement : viewport;
    if (!scope) continue;
    scrim.toggleAttribute('data-scrim-covered', covered.has(viewport) || covered.has(scope));
    covered.add(scope);
  }
}

export function hasDismissableLayer(): boolean { return !!topLayer(); }
export function hasModalDismissableLayer(): boolean {
  return [...layers].some(layer => layer.options().modal && roots(layer).length > 0);
}

/** Explicit navigation to a document may originate above settings or the
 * canvas library. Use their outside-dismiss behavior to preserve drafts. */
export function dismissModalsForNavigation(origin: HTMLElement | null): boolean {
  const modals = orderedLayers().reverse().filter(layer => layer.options().modal && !contains(layer, origin));
  if (modals.some(layer => layer.options().dismissOnEscape === false)) return false;
  for (const layer of modals) dismiss(layer, 'outside');
  return true;
}

function focusableElements(focusRoots: HTMLElement[]) {
  return [...new Set(focusRoots.flatMap(root => [...root.querySelectorAll<HTMLElement>(
    'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )]))].filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[inert]'));
}

function focusModal(layer: Layer) {
  if (contains(layer, document.activeElement)) return;
  const focusRoots = roots(layer);
  (focusableElements(focusRoots)[0] ?? focusRoots[0])?.focus({ preventScroll: true });
}

function dismiss(layer: Layer, reason: DismissReason) {
  layer.dismissedBy = reason;
  layer.options().onDismiss(reason);
  if (reason === 'escape' && layer.options().restoreFocus !== false) {
    queueMicrotask(() => {
      // Escape may dismiss only a step (reader thread, discard confirmation)
      // or be refused while saving. Keep focus inside a surviving modal.
      if (layer.options().modal && layer.options().open && layers.has(layer) && roots(layer).length) {
        if (topLayer() === layer) focusModal(layer);
        return;
      }
      const target = layer.options().restoreFocusRef?.current ?? layer.opener;
      if (target?.isConnected) target.focus({ preventScroll: true });
    });
  }
}

function onFocusIn(event: FocusEvent) {
  const target = event.target as Node;
  // A child portal/modal may autoFocus before its opening effect registers.
  // Let that registration settle before evaluating the complete focus boundary.
  setTimeout(() => {
    if (document.activeElement !== target) return;
    for (const layer of orderedLayers().reverse()) {
      const options = layer.options();
      if (contains(layer, target) || !options.dismissOnFocusOutside || options.ignoreFocusOutside?.(target)) break;
      dismiss(layer, 'outside');
    }
  }, 0);
}

function onPointerDown(event: PointerEvent) {
  if (event.button === 2) {
    const current = topLayer();
    if (current?.options().dismissOnRightClickOutside && !contains(current, event.target as Node)) dismiss(current, 'outside');
    return;
  }
  if (event.button > 0) return;
  const ordered = orderedLayers().reverse();
  // Settle the nested chain once, stopping at the surface that owns the click.
  // A working panel or a protected form remains the interaction boundary.
  for (const layer of ordered) {
    if (layer.options().independentOutside) continue;
    if (contains(layer, event.target as Node)) break;
    const options = layer.options();
    if (options.dismissOnOutside === false || options.ignoreOutside?.(event)) break;
    dismiss(layer, 'outside');
  }
  // A persistent work panel is not the owner of another canvas selection.
  // Modal dialogs still protect their background until explicitly dismissed.
  if (!ordered.some(layer => layer.options().modal)) {
    for (const layer of ordered) {
      const options = layer.options();
      // A child may render outside its editor in a portal. Its trigger still
      // belongs to this editor, so a click in that child is not an outside click.
      const insideChild = ordered.some(child => child !== layer
        && roots(child).some(root => contains(layer, root)) && contains(child, event.target as Node));
      if (options.independentOutside && options.dismissOnOutside !== false
        && !contains(layer, event.target as Node) && !insideChild && !options.ignoreOutside?.(event)) dismiss(layer, 'outside');
    }
  }
  // Do not cancel the pointer event: its intended target still receives the click.
}

/** Canvas controls can route Escape here before React Flow consumes it. */
export function handleDismissableLayerKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const layer = topLayer();
  if (!layer) return;
  const options = layer.options();
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (options.dismissOnEscape !== false) dismiss(layer, 'escape');
    return;
  }
  const modalLayer = orderedLayers().filter(candidate => candidate.options().modal).at(-1);
  if (!modalLayer) return;
  if (event.key === 'Tab') {
    // Include a child popup rendered in a portal, while keeping background
    // canvas controls outside the modal's focus cycle.
    const focusRoots = [...new Set([...roots(modalLayer), ...roots(layer)])];
    const candidates = focusableElements(focusRoots);
    const active = document.activeElement;
    const inside = active instanceof Node && focusRoots.some(root => root.contains(active));
    const first = candidates[0], last = candidates.at(-1);
    if (!first) { event.preventDefault(); roots(modalLayer)[0]?.focus(); }
    else if (event.shiftKey && (active === first || !inside)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && (active === last || !inside)) { event.preventDefault(); first.focus(); }
  }
  // Local text editing still works; only the global canvas shortcut is blocked.
  event.stopPropagation();
}

/** One stack owns outside-click and Escape for every temporary interaction. */
export function useDismissableLayer(options: DismissableLayerOptions): { isTopLayer: () => boolean } {
  // Capture before React mounts autoFocus inputs. An opening transition is a
  // render-time state sync; capturing in an effect would already be too late.
  const [activation, setActivation] = useState(() => ({ open: options.open, opener: document.activeElement instanceof HTMLElement ? document.activeElement : null }));
  if (activation.open !== options.open) {
    setActivation({ open: options.open, opener: document.activeElement instanceof HTMLElement ? document.activeElement : null });
  }
  const latest = useRef(options);
  const opener = useRef(activation.opener);
  const registered = useRef<Layer | null>(null);
  useLayoutEffect(() => { latest.current = options; opener.current = activation.opener; });
  // Track focus even while closed: React autoFocus runs before this layer's
  // opening effect, so document.activeElement alone would lose its trigger.
  useEffect(() => {
    if (++observers === 1) document.addEventListener('focusin', rememberFocus, true);
    return () => { if (--observers === 0) document.removeEventListener('focusin', rememberFocus, true); };
  }, []);
  useEffect(() => {
    if (!options.open) return;
    const layer: Layer = {
      options: () => latest.current,
      opener: opener.current,
      order: ++order,
    };
    if (!layer.opener?.isConnected) {
      layer.opener = [...focusHistory].reverse().find(element => element.isConnected && !contains(layer, element)) ?? null;
    }
    registered.current = layer;
    if (!layers.size) {
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', handleDismissableLayerKeyDown);
      document.addEventListener('focusin', onFocusIn);
    }
    layers.add(layer);
    if (layer.options().modal) focusModal(layer);
    return () => {
      const focusWasInside = contains(layer, document.activeElement);
      layers.delete(layer);
      registered.current = null;
      if (layer.dismissedBy !== 'outside' && layer.options().restoreFocus !== false) {
        queueMicrotask(() => {
          const target = layer.options().restoreFocusRef?.current ?? layer.opener;
          if (target?.isConnected && (focusWasInside || document.activeElement === document.body)) target.focus({ preventScroll: true });
        });
      }
      if (!layers.size) {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', handleDismissableLayerKeyDown);
        document.removeEventListener('focusin', onFocusIn);
      }
    };
  }, [options.open]);
  useLayoutEffect(() => {
    if (!options.open || !options.modal) return;
    const panel = latest.current.refs.find(ref => ref.current?.hasAttribute('data-dialog-layout'))?.current;
    if (panel) return observeDialogLayout(panel);
  }, [options.open, options.modal]);
  useEffect(() => {
    if (!options.open || (!options.modal && !latest.current.refs.some(ref => ref.current?.closest('dialog[data-scrim]')))) return;
    syncModalScrims();
    return syncModalScrims;
  }, [options.open, options.modal, options.priority]);
  return { isTopLayer: () => registered.current !== null && registered.current === topLayer() };
}
