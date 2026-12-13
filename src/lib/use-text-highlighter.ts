import { useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { useStore } from '../store';
import type { ThoughtData } from '../types';
import { awaitingInput, generateId } from '../utils';
import { attachmentHighlights, conversationHighlights, visibleHighlights } from './highlight-match';
import { questionPassages } from './question-passages';
import { highlightedTextRuns } from './highlight-navigation';
import { useDismissableLayer } from './use-dismissable-layer';
import { isViewerMode } from './viewer';

export function conversationHighlightScope(id: string, data?: ThoughtData) {
  return JSON.stringify([id, data?.responseIndex, data && questionPassages(data), data?.response]);
}

export function hasConversationHighlightText(data: ThoughtData) {
  return !!data.response || (!!data.question && !awaitingInput(data));
}

export function canHighlightText(data: ThoughtData) {
  return !data.isLoading && !data.isEditingResponse;
}

export function canHighlightConversation(data: ThoughtData) {
  return hasConversationHighlightText(data) && !data.isEditing && canHighlightText(data);
}

export function useConversationHighlights(data: ThoughtData | undefined) {
  const highlights = data && visibleHighlights(data);
  return useMemo(() => ({
    highlights: highlights ?? [],
    questionHighlights: conversationHighlights(highlights, 'question'),
    responseHighlights: conversationHighlights(highlights, 'response'),
  }), [highlights]);
}

type Passage = { range: Range; text: string };

function selectedPassage(): Passage | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  return { range: selection.getRangeAt(0), text: selection.toString() };
}

function insideCodeBlock(range: Range, element: Element) {
  if (element.closest('pre')) return true;
  if (!element.querySelector('pre')) return false;
  // A drag just past the last line may end in the following paragraph.
  // Ignore whitespace-only endpoints when identifying the selected block.
  const runs = highlightedTextRuns(range).filter(({ text, from, to }) => text.data.slice(from, to).trim());
  const block = runs[0]?.text.parentElement?.closest('pre');
  return !!block && block.contains(runs.at(-1)!.text);
}

/** Both activating the pen on a selection and dragging with it active
 * use the same passage boundary. Outside clicks and Escape never commit. */
export function useTextHighlighter({ scopeKey, enabled, surfaceRef, nodeId, materialTurn }: {
  scopeKey: string;
  enabled: boolean;
  surfaceRef: RefObject<HTMLElement | null>;
  /** The discussion rail has multiple nodes, identified by their turn wrappers. */
  nodeId?: string;
  materialTurn?: 'question' | 'response';
}) {
  const [activeScope, setActiveScope] = useState<string | null>(null);
  const available = enabled && !isViewerMode;
  if (activeScope !== null && (!available || activeScope !== scopeKey)) setActiveScope(null);
  const active = available && activeScope === scopeKey;
  const buttonRef = useRef<HTMLButtonElement>(null);

  useDismissableLayer({
    open: active,
    refs: [surfaceRef, buttonRef],
    dismissOnOutside: false,
    restoreFocusRef: buttonRef,
    onDismiss: () => {
      setActiveScope(null);
      window.getSelection()?.removeAllRanges();
    },
  });

  const mark = (selection?: Passage) => {
    if (!available || !selection || selection.range.collapsed) return;
    const common = selection.range.commonAncestorContainer;
    const element = common instanceof Element ? common : common.parentElement;
    if (!element || !surfaceRef.current?.contains(element) || element.closest('button, input, textarea')) return;
    const passage = element.closest<HTMLElement>(materialTurn ? '[data-reader-highlight-content]' : '[data-highlight-turn]');
    if (!passage || !surfaceRef.current.contains(passage)) return;
    const id = nodeId ?? passage.closest<HTMLElement>('[data-reader-turn]')?.dataset.readerTurn;
    const text = selection.text.replace(/\s+/g, ' ').trim();
    if (!id || !text) return;
    const state = useStore.getState();
    const node = state.nodes.find(candidate => candidate.id === id);
    if (!node || !canHighlightText(node.data)) return;
    const turn = (materialTurn ?? passage.dataset.highlightTurn) === 'question' ? 'question' : 'response';
    const attachmentId = passage.dataset.readingAttachment;
    const guidanceId = passage.closest<HTMLElement>('[data-prompt-guidance-turn]')?.dataset.promptGuidanceTurn;
    if (guidanceId && !questionPassages(node.data).some(part => part.guidanceId === guidanceId)) return;
    if (attachmentId && !node.data.attachments?.some(attachment => attachment.id === attachmentId)) return;
    const codeBlock = insideCodeBlock(selection.range, element);
    const candidates = attachmentId ? attachmentHighlights(node.data, attachmentId)
      : conversationHighlights(visibleHighlights(node.data), turn, guidanceId);
    const matching = candidates.filter(item => !!item.codeBlock === codeBlock && item.text.replace(/\s+/g, ' ').trim() === text);
    const existing = matching.find(item => item.attachmentId === attachmentId) ?? matching[0];
    if (existing) state.removeHighlight(id, existing.id);
    else state.addHighlight(id, { id: generateId(), text, ...(codeBlock && { codeBlock }),
      ...(turn === 'question' && { source: turn }), ...(guidanceId && { guidanceId }), ...(attachmentId && { attachmentId }) });
    window.getSelection()?.removeAllRanges();
  };

  const toggle = (pending?: Passage) => {
    if (!active && available) mark(selectedPassage() ?? pending);
    setActiveScope(!active && available ? scopeKey : null);
  };

  const markSelection = (event: MouseEvent) => {
    if (!active || event.button !== 0 || !(event.target instanceof Element)
      || event.target.closest('button, input, textarea')) return;
    const selection = selectedPassage();
    const passage = event.target.closest(materialTurn ? '[data-reader-highlight-content]' : '[data-highlight-turn]');
    if (selection && passage?.contains(selection.range.commonAncestorContainer)) mark(selection);
  };

  return { active, toggle, buttonRef, markSelection };
}
