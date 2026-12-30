import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { useDismissableLayer } from './use-dismissable-layer';
import { rulerLinkHandle, rulerWires, type RulerStack, type RulerStacks } from './ruler-branches';
import type { ThoughtEdge } from '../types';

type Point = { x: number; y: number };
export interface RulerSourceMenu {
  source: string;
  anchor: HTMLElement;
  entries: RulerStack;
  marks: RulerStack;
}
export interface RulerOrigin extends RulerSourceMenu { chosen?: RulerStack }
export interface RulerDrop extends RulerSourceMenu {
  point: Point;
  destination?: string;
  existing: Set<string>;
  commit: (rows: RulerStack) => void;
}

interface RulerBridge {
  register: (id: string, stacks: RulerStacks) => () => void;
  arm: (origin: RulerOrigin) => void;
}
export const RulerWiring = createContext<RulerBridge | null>(null);

/** A drag from a list already has a selection. A drag from the rail waits
 * until release to choose a subset, without creating a provisional node. */
export function useRulerWiring(edges: ThoughtEdge[], cancel: () => void) {
  const [sources, setSources] = useState(() => new Map<string, RulerStacks>());
  const armed = useRef<RulerOrigin | null>(null);
  // React Flow can still deliver a final mouseup after cancellation.
  const active = useRef<RulerOrigin | 'cancelled' | null>(null);
  const [dragging, setDragging] = useState<HTMLElement | null>(null);
  const [drop, setDrop] = useState<RulerDrop | null>(null);
  const bridge = useMemo<RulerBridge>(() => ({
    register(id, stacks) {
      setSources(prev => new Map(prev).set(id, stacks));
      return () => setSources(prev => {
        if (prev.get(id) !== stacks) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    },
    arm(origin) { armed.current = origin; },
  }), []);
  const start = useCallback((id?: string | null, handle?: string | null) => {
    const origin = armed.current;
    armed.current = null;
    const match = origin?.source === id && origin?.anchor.isConnected &&
      origin.entries.some(row => row.id === handle) ? origin : null;
    // A single tick keeps the normal connection/drop path. Both kinds of
    // tick own Escape while dragging, ahead of the open reading card.
    active.current = match && (match.chosen || match.entries.length > 1) ? match : null;
    setDragging(match && !match.chosen ? match.anchor : null);
  }, []);
  const finish = useCallback(() => {
    const origin = active.current;
    active.current = null;
    setDragging(null);
    return origin;
  }, []);
  const dismiss = useCallback(() => setDrop(null), []);
  const abort = useCallback(() => {
    if ((dragging || active.current) && active.current !== 'cancelled') {
      active.current = 'cancelled';
      setDragging(null);
      cancel();
      document.body.classList.remove('tdag-connecting');
    }
    dismiss();
  }, [cancel, dismiss, dragging]);
  useDismissableLayer({ open: !!dragging, refs: [{ current: dragging }], priority: 30, onDismiss: abort, restoreFocus: false });
  useEffect(() => {
    if (!dragging && !drop) return;
    const end = () => abort();
    const wheel = (e: WheelEvent) => { if (drop && !(e.target as Element)?.closest?.('[data-drop-picker]')) dismiss(); };
    window.addEventListener('blur', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('wheel', wheel, true);
    return () => {
      window.removeEventListener('blur', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('wheel', wheel, true);
    };
  }, [dragging, drop, dismiss, abort]);
  const release = useCallback((origin: RulerOrigin, point: { x: number; y: number }, destination: string | undefined,
    commit: (rows: RulerStack) => void) => {
    if (origin.chosen) { commit(origin.chosen); return; }
    const existing = new Set<string>();
    for (const edge of useStore.getState().edges) {
      const handle = rulerLinkHandle(edge);
      if (handle && edge.source === origin.source && edge.target === destination) existing.add(handle);
    }
    const entries = origin.entries;
    setDrop({ ...origin, point, destination, existing: new Set(entries.filter(m => existing.has(m.id)).map(m => m.id)),
      commit(rows) { dismiss(); if (origin.anchor.isConnected) commit(rows); } });
  }, [dismiss]);
  const projected = useMemo(() => rulerWires(edges, sources), [edges, sources]);
  const wireIds = useCallback((id: string) => projected.groups.get(id) ?? [id], [projected.groups]);
  return { bridge, start, finish, active, release, drop, dismiss, wireIds, wires: projected.edges };
}
