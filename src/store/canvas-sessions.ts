import type { Mutate, StoreApi } from 'zustand';
import type { PersistedState, StoreState } from './types';

export type CanvasStore = Mutate<StoreApi<StoreState>, [['zustand/persist', PersistedState]]>;
type Get = CanvasStore['getState'];
type Session = { id: string; store: CanvasStore; holds: number };
const sessions = new Map<string, Session>();
const owners = new WeakMap<Get, Session>();
let visible: Session | undefined;
const backgroundListeners = new Set<(id: string, state: ReturnType<Get>) => void>();

/** Notify catalog and desktop indexes once, without streaming tokens into the UI. */
export function onBackgroundCanvasIdle(listener: (id: string, state: ReturnType<Get>) => void) {
  backgroundListeners.add(listener);
  return () => backgroundListeners.delete(listener);
}

export function getCanvasStore(projectId: string) {
  return sessions.get(projectId)?.store;
}

export function canvasIdFor(get: Get) {
  return owners.get(get)?.id;
}

// Once detached, even an old callback holding a slice action cannot write a
// stale graph over a newly opened copy, or resurrect a deleted canvas.
export function discardCanvas(id: string) {
  const session = sessions.get(id);
  if (!session || session === visible) return;
  sessions.delete(id);
  session.store.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
}

export function showCanvas(id: string, store: CanvasStore) {
  const previous = visible;
  visible = sessions.get(id) ?? { id, store, holds: 0 };
  sessions.set(id, visible);
  owners.set(store.getState, visible);
  if (previous && !previous.holds) discardCanvas(previous.id);
}

/** Keep exactly the foreground graph and graphs with unfinished work in memory. */
export function holdCanvas(get: Get) {
  const session = owners.get(get);
  if (session) session.holds++;
  return () => {
    if (!session) return;
    session.holds--;
    if (session.holds || session === visible || sessions.get(session.id) !== session) return;
    discardCanvas(session.id);
    backgroundListeners.forEach(listener => listener(session.id, get()));
  };
}
