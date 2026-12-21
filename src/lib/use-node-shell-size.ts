import { useStore as useFlowStore } from '@xyflow/react';
import { pixelDimension } from './node-content-height';

/** Read the same projection as the React Flow wrapper, including uncommitted
 * resize gestures. A measured auto height must never become a fixed height. */
export function useNodeShellSize(id: string) {
  const width = useFlowStore(state => {
    const node = state.nodeLookup.get(id);
    return node?.width ?? pixelDimension(node?.style?.width);
  });
  const height = useFlowStore(state => {
    const node = state.nodeLookup.get(id);
    return node?.height ?? pixelDimension(node?.style?.height);
  });
  return { width, height };
}
