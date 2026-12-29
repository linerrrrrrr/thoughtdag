import { useLayoutEffect, type RefObject, type SyntheticEvent } from 'react';
import type { ThoughtData } from '../../types';
import { sideSelection, type SideSelection, type SideThread } from '../../lib/side-chat';
import { findHighlightedPassage, revealHighlight, revealMountedPdfHighlight } from '../../lib/highlight-navigation';
import { findHtmlHighlight, htmlAnchor, revealHtmlHighlight } from '../../lib/html-highlights';
import { readPdfTextSelection } from '../../lib/pdf-text-selection';
import { structureRevision } from '../../lib/structure/model';
import { showSide } from './side-chat-view';

export const passageControls = 'button, input, textarea, select, [contenteditable="true"], [data-branch-prompt-editor]';
const answer = '[data-conversation-answer][data-highlight-turn="response"]';
const material = '.material-preview [data-reading-text], [data-link-text]';
const files = '[data-file-text-preview], [data-document-rich-body], [data-office-text-preview], [data-pdf-fallback-text]';
const code = '[data-runnable-workspace="node"] .runnable-code-preview-source';
export const passageAreas = [answer, '[data-side-placement="left"] [data-side-answer]', material, files, code,
  '.material-content iframe[data-html-material]', '.material-content [data-pdf-reading] .pdf-document-pages'].join(', ');

function stop(e: SyntheticEvent) { e.stopPropagation(); }
export const protect = { onClick: stop, onMouseDown: stop, onPointerDown: stop, onDoubleClick: stop, onContextMenu: stop };

function fileId(area: HTMLElement) {
  return area.dataset.fileTextPreview ?? area.dataset.readingAttachment
    ?? area.closest<HTMLElement>('[data-document-card]')?.dataset.documentCard;
}

// The file ID always comes from the canvas, never from imported HTML or a generated Office PDF.
export function readSideSelection(area: HTMLElement, range: Range, data: ThoughtData): SideSelection | undefined {
  const attachmentId = fileId(area);
  const file = attachmentId && data.attachments?.find(item => item.id === attachmentId);
  if (attachmentId && !file) return;
  if (area instanceof HTMLIFrameElement) {
    const body = area.contentDocument?.body;
    const chosen = body && sideSelection(body, range, true);
    if (chosen) return { ...chosen, attachmentId, htmlAnchor: { ...htmlAnchor(area, range), occurrence: chosen.occurrence } };
    return;
  }
  if (file && area.matches('.pdf-document-pages')) {
    const parts = readPdfTextSelection(area, range);
    const first = parts[0];
    if (!first) return;
    const sheet = area.querySelector<HTMLElement>(`[data-pdf-page][data-page="${first.page}"]`);
    const layer = sheet?.querySelector<HTMLElement>('.tdag-textlayer');
    if (!layer) return;
    const start = range.cloneRange();
    if (!layer.contains(start.startContainer)) start.setStart(layer, 0);
    if (!layer.contains(start.endContainer)) start.setEnd(layer, layer.childNodes.length);
    const chosen = sideSelection(layer, start);
    if (!chosen) return;
    const fraction = (first.page - 1 + first.rects[0][1]) / area.childElementCount;
    return { ...chosen, attachmentId, text: [chosen.text, ...parts.slice(1).map(part => part.text)].join(' '),
      previewAnchor: { revision: structureRevision(file), page: first.page, fraction, occurrence: chosen.occurrence,
        firstPageLength: parts.length > 1 ? chosen.text.length : undefined } };
  }
  const chosen = sideSelection(area, range);
  if (!chosen) return;
  if (area.matches(code)) return { ...chosen, source: 'question', codeBlock: false };
  if (!file) return chosen;
  const bounds = area.getBoundingClientRect();
  const fraction = (range.getBoundingClientRect().top - bounds.top) / Math.max(1, bounds.height);
  return { ...chosen, attachmentId, codeBlock: false,
    previewAnchor: { revision: structureRevision(file), fraction, occurrence: chosen.occurrence } };
}

export function sideSource(host: HTMLElement, { parent, owner, mark }: SideThread) {
  if (parent) return host.querySelector<HTMLElement>('[data-side-placement="left"] [data-side-answer="' + CSS.escape(owner) + '"]');
  if (!mark) return null;
  if (mark.htmlAnchor) {
    return [...host.querySelectorAll<HTMLIFrameElement>('iframe[data-html-material]')].find(frame =>
      fileId(frame) === mark.attachmentId && (Number(frame.dataset.htmlPage) || undefined) === mark.page) ?? null;
  }
  if (mark.attachmentId) {
    const selector = mark.page ? `[data-pdf-page][data-page="${mark.page}"] .tdag-textlayer` : files;
    return [...host.querySelectorAll<HTMLElement>(selector)].find(area => fileId(area) === mark.attachmentId) ?? null;
  }
  return host.querySelector<HTMLElement>(mark.source ? code : answer + ', ' + material);
}

export function passageRange(scope: HTMLElement | null, { mark }: SideThread) {
  if (!scope || !mark) return null;
  if (scope instanceof HTMLIFrameElement) {
    const body = scope.contentDocument?.body;
    return body ? findHtmlHighlight(body, mark) ?? null : null;
  }
  const text = mark.text.slice(0, mark.previewAnchor?.firstPageLength);
  return findHighlightedPassage([scope], text, mark.occurrence, mark.guidanceId);
}

export function canvasRect(scope: HTMLElement | null, rect: DOMRect) {
  if (!(scope instanceof HTMLIFrameElement)) return rect;
  const frame = scope.getBoundingClientRect();
  const scale = frame.width / scope.offsetWidth || 1;
  return new DOMRect(frame.left + rect.left * scale, frame.top + rect.top * scale, rect.width * scale, rect.height * scale);
}

export function showPassage(host: HTMLElement, thread: SideThread) {
  const scope = sideSource(host, thread);
  const range = passageRange(scope, thread);
  if (!range && thread.mark?.previewAnchor?.page) return void revealMountedPdfHighlight(host, thread.mark);
  if (!scope || !range) return;
  for (let el: HTMLElement | null = scope; el && el !== host; el = el.parentElement) {
    if ((el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)
      || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    const bounds = el.getBoundingClientRect(), ink = canvasRect(scope, range.getBoundingClientRect());
    if (ink.top < bounds.top || ink.bottom > bounds.bottom || ink.left < bounds.left || ink.right > bounds.right) {
      if (thread.mark?.htmlAnchor) revealHtmlHighlight(host, thread.mark);
      else revealHighlight(el, range);
    }
    if (!thread.mark?.attachmentId) break;
  }
}

// Existing nested quotes remain navigable even when the selection action is off.
export function useSidePassages(panel: RefObject<HTMLElement | null>, thread: SideThread, threads: SideThread[], docked: boolean) {
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root || !docked) return;
    const ranges = threads.filter(item => item.parent === thread.id).flatMap(item => {
      const scope = root.querySelector<HTMLElement>('[data-side-answer="' + CSS.escape(item.owner) + '"]');
      const range = passageRange(scope, item);
      return range ? [{ range, item }] : [];
    });
    if (!ranges.length) return;
    CSS.highlights?.set('side-passages', new Highlight(...ranges.map(r => r.range)));
    const visit = (e: MouseEvent) => {
      if (e.button !== 0 || !window.getSelection()?.isCollapsed || !(e.target instanceof Element)
        || e.target.closest(passageControls + ', a')) return;
      const source = e.target.closest<HTMLElement>('[data-side-answer]')?.dataset.sideAnswer;
      const hit = ranges.find(r => r.item.owner === source && [...r.range.getClientRects()].some(b =>
        e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom));
      if (hit) showSide(thread.surface, thread.id, 'dock', false, hit.item.id);
    };
    root.addEventListener('mouseup', visit);
    return () => {
      CSS.highlights?.delete('side-passages');
      root.removeEventListener('mouseup', visit);
    };
  }, [panel, threads, thread, docked]);
}
