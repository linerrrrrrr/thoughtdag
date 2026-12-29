import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

type ReadingSize = { height: number; identity: readonly unknown[]; width: number | undefined };

/** Hold an automatic card's current footprint while the person uses its UI.
 * Committed content or detail changes invalidate the hold; width changes
 * release it once editing ends. The held height is never written into the graph. */
export function useStableNodeViewHeight(root: RefObject<HTMLElement | null>, enabled: boolean, identity: readonly unknown[],
  width: number | undefined, retainDuringEdit: boolean, holdOnlyWhileEditing = false,
  preview?: { open: boolean; measured?: number }) {
  // A click in a fitted card can start an edit, but its reading size must
  // not replace the automatic preview to restore with a disclosure open.
  const mode = holdOnlyWhileEditing ? 'fit' : 'preview';
  const [sizes, setSizes] = useState<{ fit?: ReadingSize; preview?: ReadingSize }>();
  const snapshot = sizes?.[mode];
  const matches = !!snapshot && snapshot.identity.length === identity.length
    && snapshot.identity.every((value, index) => Object.is(value, identity[index]))
    && (retainDuringEdit || Object.is(snapshot.width, width));
  const hold = retainDuringEdit || (!holdOnlyWhileEditing && (preview?.open ?? true));
  const height = enabled && matches && hold ? snapshot.height : undefined;
  // The inspector can switch directly from preview to fit without a click
  // inside the node. Keep the last settled React Flow measurement for a
  // subsequent restore with a disclosure open. Never measure the whole canvas.
  const lastPreview = useRef<ReadingSize | undefined>(undefined);
  useLayoutEffect(() => {
    if (!preview) return;
    if (!enabled) lastPreview.current = undefined;
    else if (mode === 'preview' && !hold && preview.measured) {
      lastPreview.current = { height: preview.measured, identity, width };
    } else if (mode === 'fit' && lastPreview.current) {
      const previous = lastPreview.current;
      lastPreview.current = undefined;
      setSizes(sizes => ({ ...sizes, preview: previous }));
    }
  }, [preview, enabled, mode, hold, identity, width]);
  const capture = () => {
    if (!enabled || height !== undefined || !root.current?.isConnected) return;
    const current = root.current.offsetHeight;
    if (current > 0 && !(matches && current === snapshot.height)) {
      setSizes(previous => ({ ...previous, [mode]: { height: current, identity, width } }));
    }
  };
  return { height, capture };
}
