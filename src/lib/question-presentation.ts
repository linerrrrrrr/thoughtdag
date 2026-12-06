import type { ThoughtData } from '../types';
import { awaitingInput } from '../utils';
import { useStore } from '../store';
import { setNodeDetail } from './node-detail';
import { isViewerMode } from './viewer';

export function showQuestionBubble(nodeId: string, revealFullCard = false) {
  if (isViewerMode) return;
  if (revealFullCard) setNodeDetail(nodeId, 'full');
  useStore.setState(state => ({
    nodes: state.nodes.map(node => {
      if (node.id !== nodeId || (node.data.questionBubbleVersion !== undefined && !node.data.isEditing)) return node;
      return { ...node, data: { ...node.data,
        isEditing: false, questionEditor: undefined, questionBubbleVersion: node.data.responseIndex ?? -1,
      } };
    }),
  }));
}

export function questionPresentation(data: ThoughtData, surface: 'canvas' | 'panel', draft: string, savedText: string) {
  const awaiting = awaitingInput(data);
  const editorSurface = data.questionEditor === 'panel' ? 'panel' : 'canvas';
  const editing = !isViewerMode && data.isEditing && editorSurface === surface;
  const bubble = data.questionBubbleVersion !== undefined;
  const showEditor = !isViewerMode && (editing || (!!awaiting && !bubble));
  const draftBubble = !isViewerMode && !data.isLoading && bubble && data.questionBubbleVersion === (data.responseIndex ?? -1)
    && (draft !== data.question || awaiting === 'ask' || awaiting === 'human');
  return { awaiting, editing, showEditor, draftBubble, bubbleText: draftBubble ? draft : savedText };
}
