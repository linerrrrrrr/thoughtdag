import { useState, type RefObject } from 'react';

type ReadingSize = { height: number; identity: readonly unknown[]; width: number | undefined };

/** Hold an automatic card's current footprint while the person uses its UI.
 * Committed content or detail changes invalidate the hold; width changes
 * release it once editing ends. The held height is never written into the graph. */
export function useStableNodeViewHeight(root: RefObject<HTMLElement | null>, enabled: boolean, identity: readonly unknown[],
  width: number | undefined, retainDuringEdit: boolean, holdOnlyWhileEditing = false) {
  // A click in a fitted card can start an edit, but its reading size must
  // not replace the automatic preview to restore with a disclosure open.
  const mode = holdOnlyWhileEditing ? 'fit' : 'preview';
  const [sizes, setSizes] = useState<{ fit?: ReadingSize; preview?: ReadingSize }>();
  const snapshot = sizes?.[mode];
  const matches = !!snapshot && snapshot.identity.length === identity.length
    && snapshot.identity.every((value, index) => Object.is(value, identity[index]))
    && (retainDuringEdit || Object.is(snapshot.width, width));
  const height = enabled && matches && (!holdOnlyWhileEditing || retainDuringEdit) ? snapshot.height : undefined;
  const capture = () => {
    if (!enabled || height !== undefined || !root.current?.isConnected) return;
    const current = root.current.offsetHeight;
    if (current > 0 && !(matches && current === snapshot.height)) {
      setSizes(previous => ({ ...previous, [mode]: { height: current, identity, width } }));
    }
  };
  return { height, capture };
}
