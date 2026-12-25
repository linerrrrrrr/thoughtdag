import type { SideChatAnchor, SideChatThread } from '../types';
import { htmlPassageText, indexHighlightedPassages } from './highlight-navigation';
import { readPdfTextSelection } from './pdf-text-selection';

export const chatProse = [
  '[data-highlight-turn]', '[data-reader-highlight-content]', '[data-document-rich-body]', '[data-pdf-fallback-text]',
  '.material-preview .markdown-body', '[data-link-text]', '[data-reader-body] > .text-body', '.runnable-stdout', '.runnable-code',
].join(',');

export type ChatSource = {
  host: HTMLElement;
  range: Range;
  frame?: HTMLIFrameElement;
  page?: HTMLElement;
};

function section(host: HTMLElement) {
  const frame = host instanceof HTMLIFrameElement ? host : undefined;
  const page = host.closest<HTMLElement>('[data-pdf-page]') ?? undefined;
  const office = host.closest<HTMLElement>('[data-office-preview]')?.dataset;
  const guidance = host.closest<HTMLElement>('[data-prompt-guidance-turn]')?.dataset.promptGuidanceTurn;
  const attachment = office?.officePreview ?? host.closest<HTMLElement>('[data-pdf-document]')?.dataset.pdfDocument
    ?? host.closest<HTMLElement>('[data-reading-attachment]')?.dataset.readingAttachment;
  const kind = frame ? 'html' : page ? 'page' : host.matches('.runnable-code') ? 'code'
    : host.matches('.runnable-stdout') ? 'output' : host.dataset.highlightTurn
      ?? host.closest<HTMLElement>('[data-reader-kind]')?.dataset.readerKind
      ?? (host.matches('[data-link-text]') ? 'link' : attachment ? 'file' : 'markdown');
  const scope = JSON.stringify([kind, guidance, attachment, page?.dataset.page ?? frame?.dataset.htmlPage
    ?? host.closest<HTMLElement>('[data-page]')?.dataset.page, office?.officePreviewRevision]);
  const body = frame ? frame.contentDocument?.body : host;
  let index: ReturnType<typeof indexHighlightedPassages> | undefined;
  const matches = (text: string) => {
    if (!body) return [];
    index ??= indexHighlightedPassages([body], !!frame);
    return Array.from(index(text, guidance));
  };
  return { host, page, frame, scope, matches };
}

/** Store text occurrences, never screen positions, DOM paths or document mutations. */
export function describePassage(source: Element, range: Range, selected: string, frame?: HTMLIFrameElement) {
  const pdf = source instanceof HTMLElement && source.hasAttribute('data-pdf-document');
  const parts = pdf ? readPdfTextSelection(source, range).map(({ page, text }) => ({
    host: source.querySelector<HTMLElement>(`[data-pdf-page][data-page="${page}"] .tdag-textlayer`), text,
  })) : [{ host: frame ?? source as HTMLElement, text: (frame ? htmlPassageText(range, source) : selected).trim() }];
  const text = parts.map(part => part.text).join('\n');
  const anchors: SideChatAnchor[] = [];
  let start = 0;
  for (const part of parts) {
    const end = start + part.text.length;
    if (part.host && part.text) {
      const { scope, matches } = section(part.host);
      const ranges = matches(part.text);
      const occurrence = ranges.findIndex(item => range.compareBoundaryPoints(Range.END_TO_START, item) < 0
        && range.compareBoundaryPoints(Range.START_TO_END, item) > 0);
      if (occurrence >= 0) anchors.push({ scope, start, end, occurrence, count: ranges.length });
    }
    start = end + 1;
  }
  return { text, anchors };
}

/** Match page identity including its document revision, even while a distant
 * page's text layer is unmounted. Never interpret a stored scope as a selector. */
export function findChatPage(root: HTMLElement, chat: SideChatThread) {
  const scope = chat.anchors?.[0]?.scope;
  return scope && Array.from(root.querySelectorAll<HTMLElement>('[data-pdf-page]'))
    .find(page => section(page).scope === scope);
}

export function findChatSources(root: HTMLElement, chats: SideChatThread[]) {
  const hosts = root.querySelectorAll<HTMLElement>(chatProse + ', .tdag-textlayer, iframe[data-html-material]');
  const sections = Array.from(hosts).filter(el => !el.closest('[inert]')).map(section);
  const found: (ChatSource & { chat: SideChatThread })[] = [];
  for (const chat of chats) {
    // Old canvases did not record which repeated phrase had been selected.
    // Leave ambiguous or changed passages accessible through the header.
    const anchors = Array.isArray(chat.anchors) ? chat.anchors : [undefined];
    for (const anchor of anchors) {
      if (chat.anchors && !anchor) continue;
      const text = anchor ? chat.passage.slice(anchor.start, anchor.end) : chat.passage;
      const candidates = sections.flatMap(({ host, page, frame, scope, matches }) => {
        if (anchor && scope !== anchor.scope) return [];
        const ranges = matches(text);
        const range = ranges[anchor?.occurrence ?? 0];
        return range && ranges.length === (anchor?.count ?? 1) ? [{ host, page, frame, range, chat }] : [];
      });
      if (candidates.length === 1) found.push(candidates[0]);
    }
  }
  return found;
}
