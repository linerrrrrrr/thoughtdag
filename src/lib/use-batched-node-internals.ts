import { useCallback } from 'react';
import { useStoreApi, useUpdateNodeInternals } from '@xyflow/react';

const pending = new WeakMap<ReturnType<typeof useStoreApi>['getState'], Set<string>>();

/** A card, its ports and its ruler can all invalidate the same measurement.
 * Submit one ID list per canvas before React Flow schedules its next frame. */
export function useBatchedNodeInternals() {
  const { getState } = useStoreApi();
  const update = useUpdateNodeInternals();
  return useCallback((id: string) => {
    const batch = pending.get(getState);
    if (batch) {
      batch.add(id);
      return;
    }
    const ids = new Set([id]);
    pending.set(getState, ids);
    queueMicrotask(() => {
      pending.delete(getState);
      update([...ids]);
    });
  }, [getState, update]);
}
