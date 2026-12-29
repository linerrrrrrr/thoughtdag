import { useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { useStore } from '../store';
import type { ThoughtData } from '../types';
import { awaitingInput, generateId } from '../utils';
import { attachmentHighlights, conversationHighlights, visibleHighlights } from './highlight-match';
import { questionPassages } from './question-passages';
import { htmlPassageText, insideCodeBlock } from './highlight-navigation';
import { focusedHtmlPage, htmlAnchor } from './html-highlights';
import { useDismissableLayer } from './use-dismissable-layer';
import { isViewerMode } from './viewer';
import { recordPen } from './reading/records';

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

function selectedPassage(doc = document): Passage | undefined {
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  return { range: selection.getRangeAt(0), text: selection.toString() };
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
      focusedHtmlPage(surfaceRef.current)?.getSelection()?.removeAllRanges();
      window.getSelection()?.removeAllRanges();
    },
  });

  const mark = (selection?: Passage) => {
    if (!available || !selection || selection.range.collapsed) return;
    const common = selection.range.commonAncestorContainer;
    const element = common.nodeType === Node.ELEMENT_NODE ? common as Element : common.parentElement;
    if (!element || element.closest('button, input, textarea, select')) return;
    // Only an app-owned original page can cross the document boundary. Read
    // ownership from the outer frame, never attributes in the imported HTML.
    const doc = element.ownerDocument;
    const frame = doc !== document && doc.defaultView?.frameElement;
    const passage = doc === document
      ? element.closest<HTMLElement>(materialTurn ? '[data-reader-highlight-content]' : '[data-highlight-turn]')
      : materialTurn && frame instanceof HTMLIFrameElement && frame.hasAttribute('data-html-material')
        && frame.contentDocument === doc && doc.body.contains(element) ? frame : null;
    if (!passage || !surfaceRef.current?.contains(passage)) return;
    const id = nodeId ?? passage.closest<HTMLElement>('[data-reader-turn]')?.dataset.readerTurn;
    const text = doc === document ? selection.text.replace(/\s+/g, ' ').trim() : htmlPassageText(selection.range, element);
    if (!id || !text) return;
    const state = useStore.getState();
    const node = state.nodes.find(candidate => candidate.id === id);
    if (!node || !canHighlightText(node.data)) return;
    const turn = (materialTurn ?? passage.dataset.highlightTurn) === 'question' ? 'question' : 'response';
    const attachmentId = passage.dataset.readingAttachment;
    const guidanceId = passage.closest<HTMLElement>('[data-prompt-guidance-turn]')?.dataset.promptGuidanceTurn;
    if (guidanceId && !questionPassages(node.data).some(part => part.guidanceId === guidanceId)) return;
    const attachment = attachmentId && node.data.attachments?.find(item => item.id === attachmentId);
    if (attachmentId && !attachment) return;
    if (doc !== document && (attachment ? attachment.content : node.data.linkSnapshotHtml) !== scopeKey) return;
    const codeBlock = insideCodeBlock(selection.range, element);
    const candidates = attachmentId ? attachmentHighlights(node.data, attachmentId)
      : conversationHighlights(visibleHighlights(node.data), turn, guidanceId);
    const matching = candidates.filter(item => !!item.codeBlock === codeBlock && item.text.replace(/\s+/g, ' ').trim() === text);
    const existing = matching.find(item => item.attachmentId === attachmentId) ?? matching[0];
    if (materialTurn) recordPen(id, attachmentId, text, selection.range);
    if (existing) state.removeHighlight(id, existing.id);
    else state.addHighlight(id, { id: generateId(), text, ...(codeBlock && { codeBlock }),
      ...(passage instanceof HTMLIFrameElement && { htmlAnchor: htmlAnchor(passage, selection.range) }),
      ...(turn === 'question' && { source: turn }), ...(guidanceId && { guidanceId }), ...(attachmentId && { attachmentId }) });
    doc.getSelection()?.removeAllRanges();
  };

  const toggle = (pending?: Passage) => {
    if (!active && available) {
      // An active frame owns the selection even when a different surface's
      // pen was pressed. The ownership check in mark rejects that mismatch.
      const page = focusedHtmlPage();
      if (page) mark(selectedPassage(page));
      else if (pending && pending.range.startContainer.ownerDocument !== document) mark(pending);
      else mark(selectedPassage() ?? pending);
    }
    setActiveScope(!active && available ? scopeKey : null);
  };

  const markPageSelection = (doc: Document) => {
    if (active) mark(selectedPassage(doc));
  };

  const markSelection = (event: MouseEvent) => {
    if (!active || event.button !== 0 || !(event.target instanceof Element)
      || event.target.closest('button, input, textarea')) return;
    const selection = selectedPassage();
    const passage = event.target.closest(materialTurn ? '[data-reader-highlight-content]' : '[data-highlight-turn]');
    if (selection && passage?.contains(selection.range.commonAncestorContainer)) mark(selection);
  };

  return { active, toggle, buttonRef, markSelection, markPageSelection };
}
