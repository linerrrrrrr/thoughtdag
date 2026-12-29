import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { DocumentHighlight } from '../types';
import type { DocxChapter } from './docx-chapters';

interface TextPage { page: number; start: number; end: number; text: string }
interface TextIndex { text: string; pages: TextPage[] }
export interface OfficePreviewLocation { page: number; text: string; occurrence: number }
const indices = new WeakMap<PDFDocumentProxy, Promise<TextIndex>>();

/** PDF text items split at glyph/line boundaries. Whitespace and soft hyphens
 * are layout, while compatibility ligatures still represent the same word. */
export const normalizeOfficePreviewText = (text: string) => text.normalize('NFKC').replace(/[\s\u00ad]+/g, '');

function textIndex(document: PDFDocumentProxy) {
  let index = indices.get(document);
  if (!index) {
    index = (async () => {
      const pages: TextPage[] = [];
      let text = '';
      for (let page = 1; page <= document.numPages; page++) {
        const content = await (await document.getPage(page)).getTextContent();
        const body = normalizeOfficePreviewText(content.items.map(item => 'str' in item ? item.str : '').join(''));
        pages.push({ page, start: text.length, end: text.length + body.length, text: body });
        text += body;
      }
      return { text, pages };
    })().catch(error => { indices.delete(document); throw error; });
    indices.set(document, index);
  }
  return index;
}

export async function locateOfficePreviewHighlight(document: PDFDocumentProxy,
  mark: Pick<DocumentHighlight, 'text' | 'fraction' | 'prefix' | 'suffix'> | DocxChapter,
  signal?: AbortSignal, within = 0): Promise<OfficePreviewLocation | undefined> {
  signal?.throwIfAborted();
  const target = normalizeOfficePreviewText(mark.text);
  if (!target) return;
  const { text, pages } = await textIndex(document);
  signal?.throwIfAborted();
  const prefix = normalizeOfficePreviewText(mark.prefix ?? ''), suffix = normalizeOfficePreviewText(mark.suffix ?? '');
  const all: number[] = [], contextual: number[] = [], adjacent: number[] = [];
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + target.length)) {
    all.push(at);
    const before = prefix && text.endsWith(prefix, at);
    const after = suffix && text.startsWith(suffix, at + target.length);
    if ((!prefix || before) && (!suffix || after)) contextual.push(at);
    // A running header can interrupt one side of a heading after pagination.
    // Conflicting matches on opposite sides leave multiple candidates.
    else if ('depth' in mark && (before || after)) adjacent.push(at);
  }
  const candidates = contextual.length ? contextual : adjacent.length ? adjacent : all;
  // A saved fraction is only an approximate reading position, not an address.
  // Repeated paragraphs can share their surrounding text too. Neither case
  // authorizes choosing a different occurrence from a position estimate.
  if (candidates.length !== 1) return;
  const skip = normalizeOfficePreviewText(mark.text.slice(0, within)).length;
  if (skip >= target.length) return;
  const offset = candidates[0] + skip;
  const page = pages.find(item => item.end > offset);
  if (!page) return;
  // A paragraph crossing a page break lands on its first painted fragment.
  const fragment = target.slice(skip, skip + page.end - offset);
  let occurrence = 0;
  for (let at = page.text.indexOf(fragment); at >= 0 && at < offset - page.start; at = page.text.indexOf(fragment, at + fragment.length)) occurrence++;
  return { page: page.page, text: fragment, occurrence };
}

/** Locate the exact PDF text-layer occurrence without assuming one DOM span
 * per word. Compatibility expansions retain offsets into their original node. */
export function officePreviewTextRange(root: HTMLElement, location: Pick<OfficePreviewLocation, 'text' | 'occurrence'>): Range | null {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const positions: { node: Text; start: number; end: number }[] = [];
  let text = '';
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    let offset = 0;
    for (const point of node.data) {
      const normalized = normalizeOfficePreviewText(point);
      text += normalized;
      for (let i = 0; i < normalized.length; i++) positions.push({ node, start: offset, end: offset + point.length });
      offset += point.length;
    }
  }
  const target = normalizeOfficePreviewText(location.text);
  if (!target) return null;
  let occurrence = location.occurrence;
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + target.length)) {
    if (occurrence-- > 0) continue;
    const first = positions[at], last = positions[at + target.length - 1];
    if (!first || !last) return null;
    const range = root.ownerDocument.createRange();
    range.setStart(first.node, first.start);
    range.setEnd(last.node, last.end);
    return range;
  }
  return null;
}
