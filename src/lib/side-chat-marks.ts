import type { SideChatThread } from '../types';
import { highlightedTextRuns, revealHighlight } from './highlight-navigation';
import { findChatPage, findChatSources, type ChatSource } from './side-chat-anchors';
import type { ChatPassage } from './side-chat-selection';

type Source = ChatSource & { chat: SideChatThread };
type Stroke = { left: number; y: number; width: number };
export type PassageMark = {
  key: string; chat: SideChatThread; lines: Stroke[]; page: boolean; drawing: boolean;
  bounds: ChatPassage['bounds'];
};

/** Highlights are shared by the node and all reading views in the same document. */
function emphasize({ range }: Source) {
  const view = range.startContainer.ownerDocument?.defaultView;
  if (!view?.CSS?.highlights || !view.Highlight) return;
  const name = 'side-chat';
  const registry = view.CSS.highlights;
  const group = registry.get(name) ?? new view.Highlight();
  group.add(range);
  if (!registry.has(name)) registry.set(name, group);
  return () => {
    group.delete(range);
    if (!group.size && registry.get(name) === group) registry.delete(name);
  };
}

/** Use glyph runs, not block boxes included in a cross-paragraph Range. */
function lineBounds({ range, frame }: ChatSource) {
  const outer = frame?.getBoundingClientRect();
  const scale = outer && frame?.offsetWidth ? outer.width / frame.offsetWidth : 1;
  const lines: DOMRect[] = [];
  const fragment = range.cloneRange();
  for (const { text, from, to } of highlightedTextRuns(range)) {
    fragment.setStart(text, from);
    fragment.setEnd(text, to);
    for (const rect of fragment.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const line = outer ? new DOMRect(outer.left + rect.left * scale, outer.top + rect.top * scale,
        rect.width * scale, rect.height * scale) : rect;
      const last = lines.at(-1);
      if (last && Math.abs(last.bottom - line.bottom) < line.height * .32
        && last.right + line.height * .4 >= line.left && last.left <= line.right + line.height * .4) {
        const x = Math.min(last.left, line.left);
        const y = Math.min(last.top, line.top);
        lines[lines.length - 1] = new DOMRect(x, y, Math.max(last.right, line.right) - x, Math.max(last.bottom, line.bottom) - y);
      } else lines.push(line);
    }
  }
  return lines;
}

function visibleBox(layer: DOMRect, root: HTMLElement, { frame, range, page, host }: Source) {
  let { left, right, top, bottom } = layer;
  if (page) {
    const pdf = page.closest('[data-pdf-document]');
    if (pdf?.querySelector('.pdf-document-mode-hint, [data-pdf-region-layer], [data-pdf-comment-editor]')) return;
    const controls = pdf?.querySelector('.pdf-document-controls');
    if (controls) top = Math.max(top, controls.getBoundingClientRect().bottom);
    const bounds = page.getBoundingClientRect();
    // Keep the original page's two pin lanes clear, including at high zoom.
    const pin = 10 * bounds.width / page.offsetWidth;
    left = Math.max(left, bounds.left + pin);
    right = Math.min(right, bounds.right - pin);
    bottom = Math.min(bottom, bounds.bottom);
  }
  const start = range.commonAncestorContainer;
  let parent: Element | null = frame ?? (start instanceof Element ? start : start.parentElement) ?? host;
  for (; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (overflowX !== 'visible' || overflowY !== 'visible' || parent === frame) {
      const rect = parent.getBoundingClientRect();
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    if (parent === root) break;
  }
  return { left, right, top, bottom };
}

/** A single button owns the underline across all visible lines of a quote.
 * The transparent space above the stroke remains selectable text. */
function layout(layer: HTMLElement, root: HTMLElement, sources: Source[]) {
  const result: PassageMark[] = [];
  const box = layer.getBoundingClientRect();
  const scale = box.width / layer.offsetWidth;
  if (!scale || !box.height) return result;
  const occupied: Stroke[] = [];
  for (const source of sources) {
    const clip = visibleBox(box, root, source);
    if (!clip) continue;
    const lines: Stroke[] = [];
    let bounds: DOMRect | undefined;
    for (const line of lineBounds(source)) {
      // PDF text layers include extra space below the printed baseline.
      const center = line.bottom + (source.page ? -Math.min(3 * scale, line.height * .08) : Math.min(1.5 * scale, line.height * .08));
      if (line.top + line.height / 4 < clip.top || center > clip.bottom - 3 * scale) continue;
      let left = (Math.max(clip.left, line.left) - box.left) / scale;
      let right = (Math.min(clip.right, line.right) - box.left) / scale;
      const y = (center - box.top) / scale;
      // An exact repeat stays accessible in the window switcher. Partial
      // overlaps retain their own exposed segment instead of stacked buttons.
      for (const prev of occupied) {
        if (Math.abs(prev.y - y) > 5 || prev.left >= right || prev.left + prev.width <= left) continue;
        if (prev.left - left > right - prev.left - prev.width) right = prev.left;
        else left = prev.left + prev.width;
      }
      if (right - left < 3) continue;
      const stroke = { left, width: right - left, y };
      occupied.push(stroke);
      if (!bounds || (lines[0].width < 22 && stroke.width >= 22)) {
        bounds = line;
        lines.unshift(stroke);
      } else lines.push(stroke);
    }
    if (!bounds) continue;
    const { chat, page, host, frame } = source;
    const drawing = !!host.closest('[data-highlighter-active]') || !!frame?.parentElement?.querySelector('[data-clip-overlay]');
    result.push({ key: JSON.stringify([chat.id, page?.dataset.page]), chat, lines, page: !!page, drawing, bounds });
  }
  return result.sort((a, b) => a.bounds.top - b.bounds.top || a.bounds.left - b.bounds.left);
}

export function chatReadingRoot(layer: HTMLElement) {
  const parent = layer.parentElement!;
  return parent.querySelector<HTMLElement>(':scope > [data-reader-body], :scope > [data-conversation-scroll-page]') ?? parent;
}

/** Reveal only within the owning reading viewport. Scrolling the entire
 * document or the React Flow pane would displace the attached conversation. */
export function locateChatSource(nodeId: string, chat: SideChatThread, reader: boolean) {
  for (const layer of document.querySelectorAll<HTMLElement>('[data-chat-marks]')) {
    if (layer.dataset.chatMarks !== nodeId || layer.hasAttribute('data-chat-reader') !== reader) continue;
    const root = chatReadingRoot(layer);
    const [source] = findChatSources(root, [chat]);
    const host = source?.host ?? findChatPage(root, chat);
    if (!host || !host.getClientRects().length) continue;
    for (let el: HTMLElement | null = host; el; el = el.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) {
        if (source?.frame) {
          const [line] = lineBounds(source);
          const view = el.getBoundingClientRect();
          if (line) el.scrollTop += (line.top + line.height / 2 - view.top - view.height / 2) * el.offsetHeight / view.height;
        } else revealHighlight(el, source?.range ?? host);
        break;
      }
      if (el === root) break;
    }
    return true;
  }
  return false;
}

/** Observe only mounted reading surfaces with chats. Ordinary camera motion
 * shares the node transform and never requests a text search or measurement. */
export function observeChatMarks(layer: HTMLElement, root: HTMLElement, chats: SideChatThread[],
  publish: (marks: PassageMark[]) => void) {
  let sources: Source[] = [];
  let clear: (() => void)[] = [];
  let active: string | undefined;
  const paint = (id: string | undefined, force = false) => {
    if (!force && active === id) return;
    active = id;
    for (const release of clear) release();
    clear = [];
    for (const source of sources) {
      if (source.chat.id !== active) continue;
      const release = emphasize(source);
      if (release) clear.push(release);
    }
  };
  let frame = 0;
  let dirty = true;
  const measure = () => {
    frame = 0;
    if (dirty) {
      dirty = false;
      resize.disconnect();
      resize.observe(layer);
      sources = findChatSources(root, chats);
      for (const source of sources) resize.observe(source.host);
      paint(active, true);
    }
    publish(layout(layer, root, sources));
  };
  const schedule = () => { frame ||= requestAnimationFrame(measure); };
  const refresh = () => { dirty = true; schedule(); };
  const resize = new ResizeObserver(schedule);
  const changes = new MutationObserver(records => {
    if (records.some(record => !layer.contains(record.target))) refresh();
  });
  changes.observe(root, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['inert', 'data-reader-kind', 'data-highlighter-active', 'data-office-preview-revision', 'data-html-loaded'] });
  root.addEventListener('scroll', schedule, true);
  root.addEventListener('load', refresh, true);
  measure();
  const dispose = () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    changes.disconnect();
    root.removeEventListener('scroll', schedule, true);
    root.removeEventListener('load', refresh, true);
    for (const release of clear) release();
  };
  return { paint, dispose };
}
