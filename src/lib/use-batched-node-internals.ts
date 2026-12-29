import { useCallback } from 'react';
import { useStoreApi, useUpdateNodeInternals } from '@xyflow/react';
import type { InternalNodeUpdate } from '@xyflow/system';

const pending = new WeakMap<ReturnType<typeof useStoreApi>['getState'], Map<string, HTMLElement | null>>();

/** A card, its ports and its ruler can all invalidate the same measurement.
 * A connected ruler needs its route measured in the same paint as its ticks.
 * Leave other cards on React Flow's normal frame schedule. */
export function useBatchedNodeInternals() {
  const { getState } = useStoreApi();
  const update = useUpdateNodeInternals();
  return useCallback((id: string, liveRuler?: HTMLElement | null) => {
    const batch = pending.get(getState);
    if (batch) {
      if (liveRuler || !batch.has(id)) batch.set(id, liveRuler ?? null);
      return;
    }
    const ids = new Map([[id, liveRuler ?? null]]);
    pending.set(getState, ids);
    queueMicrotask(() => {
      pending.delete(getState);
      const immediate = new Map<string, InternalNodeUpdate>();
      const scheduled: string[] = [];
      const { domNode, updateNodeInternals } = getState();
      for (const [key, ruler] of ids) {
        const nodeElement = ruler?.closest<HTMLDivElement>('.react-flow__node');
        if (nodeElement && nodeElement.dataset.id === key && domNode?.contains(nodeElement)) {
          immediate.set(key, { id: key, nodeElement, force: true });
        } else scheduled.push(key);
      }
      if (immediate.size) updateNodeInternals(immediate, { triggerFitView: false });
      if (scheduled.length) update(scheduled);
    });
  }, [getState, update]);
}
