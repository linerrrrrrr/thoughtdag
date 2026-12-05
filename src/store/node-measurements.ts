import type { NodeChange } from '@xyflow/react';
import type { StoreApi } from 'zustand';
import type { ThoughtNode } from '../types';
import type { StoreState } from './types';

export function onlyObservedDimensions(changes: NodeChange[]) {
  return changes.every(change => change.type === 'dimensions' && !change.setAttributes && change.resizing === undefined);
}

// Give live geometry consumers the new size without scheduling a graph save.
export function createNodeMeasurements(setLive: StoreApi<StoreState>['setState']) {
  return {
    measurementRevision: 0,
    setMeasuredNodes: (nodes: ThoughtNode[]) => setLive(state => ({ nodes, measurementRevision: state.measurementRevision + 1 })),
  };
}

export function editedNodesChanged(state: StoreState, previous: StoreState) {
  return state.nodes !== previous.nodes && !(state.measurementRevision > previous.measurementRevision);
}
