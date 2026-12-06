import { useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { ReadingPoint } from './markdown-viewport';
import { isImeComposing } from '../utils';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { triggerParadigmCascade } from '../store/streaming';
import { saveContentNodeSource } from './content';
import { isStructuralEdge } from './graph';
import { useUiStore } from './ui-store';
import { nodeDraftKey } from './node-draft-key';

/** Make the reading surface itself the entry point while leaving embedded controls and text selection usable. */
export function useMarkdownEditSurface(label: string, gesture: 'click' | 'doubleClick', start: () => void) {
  const pointer = useRef<ReadingPoint | undefined>(undefined);
  const activate = (event: MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('a, button, input, textarea, select, summary, [role="button"], [role="link"], [contenteditable="true"]')) return;
    const selection = window.getSelection();
    if (gesture === 'click' && selection && !selection.isCollapsed) return;
    selection?.removeAllRanges();
    event.stopPropagation();
    const lastBlock = event.currentTarget.querySelector('[data-content-body], [data-reader-highlight-surface]')?.lastElementChild;
    pointer.current = { x: event.clientX, y: event.clientY, afterText: !!lastBlock && event.clientY >= lastBlock.getBoundingClientRect().bottom };
    start();
  };
  const previewProps = {
    'data-markdown-edit-surface': '',
    role: 'group', tabIndex: 0, 'aria-label': label, 'aria-keyshortcuts': 'Enter',
    ...(gesture === 'click' ? { onClick: activate } : { onDoubleClick: activate }),
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.target !== event.currentTarget || event.key !== 'Enter' || isImeComposing(event)
        || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      start();
    },
  };
  return { previewProps, point: pointer };
}

/** Canvas and reader edit one session draft. Only an explicit save can advance a waiting step. */
export function useMarkdownDraft(id: string, saved: string) {
  const projectId = useProjects(state => state.activeId);
  const key = nodeDraftKey('markdown', projectId, id);
  const retained = useUiStore(state => state.drafts[key]);
  const canContinueWorkflow = useStore(state => state.edges.some(edge =>
    edge.source === id && isStructuralEdge(edge) && state.nodes.some(node => node.id === edge.target
      && node.data.stepKind === 'prompt' && !node.data.response && !node.data.isLoading && !node.data.generationFailed)));
  const clear = () => useUiStore.getState().setDraft(key, '');
  const save = () => {
    const node = useStore.getState().nodes.find(item => item.id === id);
    if (!node || useProjects.getState().activeId !== projectId) return false;
    const draft = useUiStore.getState().drafts[key] ?? node.data.question;
    const source = draft.trim() ? draft : '';
    if (!saveContentNodeSource(id, 'markdown', source)) return false;
    clear();
    if (source !== node.data.question) triggerParadigmCascade(useStore.getState, id);
    return true;
  };
  return { key, value: retained ?? saved, hasDraft: retained !== undefined, canContinueWorkflow,
    change: (value: string) => useUiStore.getState().setDraft(key, value, true), clear, save };
}
