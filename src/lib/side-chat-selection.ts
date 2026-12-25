import type { SideChatAnchor } from '../types';
import { chatProse, describePassage } from './side-chat-anchors';

export type ChatPassage = {
  nodeId: string;
  /** A missing offset means the gesture originated in a reading panel. */
  offset?: number;
  projection?: number;
  text: string;
  bounds: { left: number; right: number; top: number; bottom: number };
  column?: { left: number; right: number };
};

const controls = 'button, input, textarea, select, [contenteditable="true"], [inert], [data-side-chat]';

function passageAt(target: Element) {
  if (target.closest(controls)) return null;
  if (target.ownerDocument !== document) return target.closest('body');
  if (target.closest('.tdag-textlayer')) return target.closest('[data-pdf-document]');
  return target.closest(chatProse);
}

export function isPassageTarget(target: EventTarget | null) {
  return target instanceof Element && !!(target.matches('iframe[data-html-material]') || passageAt(target));
}

/** Take over one native range gesture, leaving the browser responsible for
 * word boundaries and wrapping. The text never enters graph selection. */
export function pickChatPassage(onPick: (passage: ChatPassage, anchors: SideChatAnchor[]) => void) {
  const bindings = new AbortController();
  const options = { capture: true, signal: bindings.signal };
  const bind = (doc: Document, frame?: HTMLIFrameElement) => {
    let start: Element | null = null;
    const root = doc.documentElement;
    root.setAttribute('data-side-chat-picking', '');
    bindings.signal.addEventListener('abort', () => root.removeAttribute('data-side-chat-picking'));
    doc.addEventListener('pointerdown', event => {
      const target = event.target;
      start = event.button === 0 && doc.defaultView && target instanceof doc.defaultView.Element ? passageAt(target) : null;
      if (!start) return;
      // Do not let the first-click selection guard, a pen or a Markdown
      // editor consume the press. Keep the native selection default action.
      event.stopPropagation();
      doc.getSelection()?.removeAllRanges();
    }, options);
    doc.addEventListener('mousedown', event => {
      if (start && !event.button) event.stopPropagation();
    }, options);
    doc.addEventListener('mouseup', event => {
      const source = start;
      start = null;
      if (!source || event.button !== 0) return;
      event.stopPropagation();
      // Mouseup can immediately be followed by a click on the underlying
      // link or card, after the picker and its listeners have unmounted.
      const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
      doc.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => doc.removeEventListener('click', swallow, true), 0);

      const selection = doc.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
      const range = selection.getRangeAt(0);
      if (!source.contains(range.commonAncestorContainer)) return;
      const { text, anchors } = describePassage(source, range, selection.toString(), frame);
      if (!text) return;
      const rect = range.getBoundingClientRect();
      const outer = frame?.getBoundingClientRect();
      const scale = outer && frame?.offsetWidth ? outer.width / frame.offsetWidth : 1;
      const left = (outer?.left ?? 0) + rect.left * scale;
      const top = (outer?.top ?? 0) + rect.top * scale;
      const host = frame ?? source;
      const node = host.closest<HTMLElement>('.react-flow__node');
      const nodeId = node?.dataset.id ?? host.closest('[data-reader-turn]')?.getAttribute('data-reader-turn')
        ?? host.closest('[data-focus-node-id]')?.getAttribute('data-focus-node-id')
        ?? host.closest('[data-reader-source]')?.getAttribute('data-reader-source');
      if (!nodeId) return;
      const column = (node ?? host.closest('[data-focus-panel], [data-reader-body], [data-reader-rail]'))?.getBoundingClientRect();
      const projection = node?.offsetWidth && column ? column.width / node.offsetWidth : undefined;
      const offset = projection && column ? Math.max(0, Math.round((top - column.top) / projection)) : undefined;
      onPick({ nodeId, offset, projection, text, column, bounds: { left, top, right: left + rect.width * scale, bottom: top + rect.height * scale } }, anchors);
      selection.removeAllRanges();
    }, options);
  };
  bind(document);
  // Only app-owned, scriptless original HTML pages have a second event tree.
  const page = (target: EventTarget | null) => {
    if (!(target instanceof HTMLIFrameElement) || !target.matches('iframe[data-html-material]')) return;
    const doc = target.contentDocument;
    if (doc?.URL === 'about:srcdoc' && !doc.documentElement.hasAttribute('data-side-chat-picking')) bind(doc, target);
  };
  document.querySelectorAll('iframe[data-html-material]').forEach(page);
  document.addEventListener('load', event => page(event.target), options);
  return () => bindings.abort();
}
