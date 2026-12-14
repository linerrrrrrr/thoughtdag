import { pickLevel, type LadderLevel } from './ladder-core';
import { canvasZoom } from './ui-scale';

export type ZoomTier = 'work' | 'map' | 'glyph';

export interface SemanticZoomSnapshot {
  zoom: number;
  tier: ZoomTier;
  level: LadderLevel;
}

interface ZoomSource {
  getState: () => { transform: readonly [number, number, number] };
  subscribe: (listener: () => void) => () => void;
}

function nextTier(zoom: number, current: ZoomTier): ZoomTier {
  if (current === 'work') return zoom <= 0.32 ? 'glyph' : zoom <= 0.8 ? 'map' : 'work';
  if (current === 'map') return zoom >= 0.9 ? 'work' : zoom <= 0.32 ? 'glyph' : 'map';
  return zoom >= 0.9 ? 'work' : zoom >= 0.4 ? 'map' : 'glyph';
}

export function semanticZoomSnapshot(zoom: number, previous?: SemanticZoomSnapshot): SemanticZoomSnapshot {
  return { zoom, tier: nextTier(zoom, previous?.tier ?? 'work'), level: pickLevel(zoom, previous?.level ?? null) };
}

/** One hysteresis history per canvas, independent of which nodes are mounted. */
export function createSemanticZoomState(source: ZoomSource) {
  let snapshot = semanticZoomSnapshot(canvasZoom(source.getState().transform[2]));
  let published = snapshot;
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;

  const refresh = () => {
    const zoom = canvasZoom(source.getState().transform[2]);
    if (zoom === snapshot.zoom) return;
    snapshot = semanticZoomSnapshot(zoom, snapshot);
  };

  return {
    getSnapshot: () => {
      // Also catch the gap between render and subscription, including Strict Mode remounts.
      refresh();
      return snapshot;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (!unsubscribe) {
        unsubscribe = source.subscribe(() => {
          refresh();
          const changed = snapshot.tier !== published.tier || snapshot.level !== published.level;
          published = snapshot;
          if (changed) for (const notify of listeners) notify();
        });
        refresh();
        published = snapshot;
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          unsubscribe?.();
          unsubscribe = undefined;
        }
      };
    },
  };
}

type SemanticZoomState = ReturnType<typeof createSemanticZoomState>;
const canvasStates = new WeakMap<ZoomSource['getState'], SemanticZoomState>();

export function semanticZoomStateFor(source: ZoomSource): SemanticZoomState {
  // useStoreApi returns a new facade per hook; getState identifies the actual shared store.
  let state = canvasStates.get(source.getState);
  if (!state) {
    state = createSemanticZoomState(source);
    canvasStates.set(source.getState, state);
  }
  return state;
}
