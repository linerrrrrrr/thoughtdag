import type { SideChatThread } from '../types';
import { getCanvasStore, useStore } from './index';

/** Only complete edits enter node history. Streaming text and local input stay in the editor. */
export function editSideChats(projectId: string | null, nodeId: string,
  edit: (chats: SideChatThread[]) => SideChatThread[]) {
  const store = projectId ? getCanvasStore(projectId) : useStore;
  if (!store || store.getState() !== useStore.getState()) return false;
  const node = store.getState().nodes.find(n => n.id === nodeId);
  if (!node) return false;
  const before = node.data.sideChats ?? [];
  const after = edit(before);
  if (after === before) return false;
  store.getState().pushHistory();
  store.setState(state => ({
    nodes: state.nodes.map(n => n.id === nodeId
      ? { ...n, data: { ...n.data, sideChats: after.length ? after : undefined } } : n),
  }));
  store.getState().pushHistory();
  return true;
}
