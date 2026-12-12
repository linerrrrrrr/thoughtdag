import type { Attachment, DocumentHighlight } from '../types';
import { docxChapterIndex, docxHeadingDepth, type DocxChapter } from './docx-chapters';
import { readDocxPaper } from './docx-paper';
import { generateId } from '../utils';
import { hasNativeDocxSource } from './document-copy';
import { findHighlightedPassage } from './highlight-navigation';

type Span = { start: number; text: string; color: string };

/** Merge adjacent runs split by inline formatting. Paragraph breaks delimit passages. */
function collectHighlights(previous: readonly DocumentHighlight[]) {
  let offset = 0;
  const spans: Span[] = [];
  return {
    get length() { return offset; },
    append(text: string, color?: string) {
      if (!text) return;
      if (color) {
        const last = spans.at(-1);
        if (last && last.color === color && last.start + last.text.length === offset) last.text += text;
        else spans.push({ start: offset, text, color });
      }
      offset += text.length;
    },
    finish(addressAt?: (offset: number, length: number) => DocumentHighlight['anchor']): DocumentHighlight[] {
      // Formatting and text before a passage can change on every save.
      // Reconcile by excerpt, using position to disambiguate repeated excerpts.
      const prior = new Map<string, DocumentHighlight[]>();
      for (const mark of previous) {
        const list = prior.get(mark.text) ?? [];
        list.push(mark);
        prior.set(mark.text, list);
      }
      const remaining = new Map<string, number>();
      for (const span of spans) remaining.set(span.text, (remaining.get(span.text) ?? 0) + 1);
      return spans.filter(span => span.text.trim()).map(span => {
        const fraction = (span.start + span.text.length / 2) / offset;
        const matches = prior.get(span.text) ?? [];
        const count = remaining.get(span.text)!;
        remaining.set(span.text, count - 1);
        // A long insertion can move all occurrences past their old positions.
        // Preserve reading order while the same excerpts are all still present.
        const nearest = matches.length === count ? 0 : matches.reduce((best, item, i) =>
          Math.abs(item.fraction - fraction) < Math.abs(matches[best].fraction - fraction) ? i : best, 0);
        const id = matches.splice(nearest, 1)[0]?.id ?? generateId();
        const anchor = addressAt?.(span.start, span.text.length);
        return { id, text: span.text, color: span.color, fraction, ...(anchor && { anchor }) };
      });
    },
  };
}

const WORD_COLORS: Record<string, string> = {
  black: '#000000', blue: '#0000ff', cyan: '#00ffff', green: '#00ff00',
  magenta: '#ff00ff', red: '#ff0000', yellow: '#ffff00', white: '#ffffff',
  darkyellow: '#808000', darkcyan: '#008080', darkmagenta: '#800080',
  darkred: '#800000', darkgreen: '#008000', darkblue: '#000080',
  lightgray: '#c0c0c0', darkgray: '#808080',
};

export function wordHighlightColor(highlight?: string | null, fill?: string | null) {
  if (highlight) {
    const value = highlight.trim().toLowerCase();
    if (value === 'none') return;
    if (WORD_COLORS[value]) return WORD_COLORS[value];
    if (/^#?[0-9a-f]{6}$/.test(value)) return '#' + value.replace(/^#/, '');
    if (/^#[0-9a-f]{3}$/.test(value)) return '#' + [...value.slice(1)].map(part => part + part).join('');
    // Non-Word CSS colors are also used by existing rich-text attachments.
    return highlight;
  }
  if (!fill) return;
  const hex = fill.replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(hex) ? '#' + hex.toLowerCase() : undefined;
}

// Character formatting in DOCX can merge two adjacent strokes. Node metadata retains
// their individual anchors when the saved bytes still contain both excerpts.
function preserveDocxAnchors(saved: DocumentHighlight[], previous: readonly DocumentHighlight[], length: number, blockIds: Set<string>) {
  if (!previous.some(mark => mark.anchor)) return saved;
  const used = new Set<string>();
  const previousById = new Map(previous.map(mark => [mark.id, mark]));
  return saved.flatMap(span => {
    let best: DocumentHighlight[] = [];
    let sameId: DocumentHighlight | undefined;
    let hasSplit = false;
    let distance = Infinity;
    for (let i = 0; i < previous.length; i++) {
      const first = previous[i];
      if (!first.anchor || used.has(first.id) || !span.text.startsWith(first.text)) continue;
      if (span.anchor && (first.anchor.blockId !== span.anchor.blockId || first.anchor.start !== span.anchor.start)) continue;
      let end = first.anchor.start, covered = 0;
      const group: DocumentHighlight[] = [];
      for (let j = i; j < previous.length && covered < span.text.length; j++) {
        const candidate = previous[j];
        if (candidate.anchor?.blockId !== first.anchor.blockId || candidate.anchor.start !== end
          || used.has(candidate.id) || !span.text.startsWith(candidate.text, covered)) break;
        group.push(candidate);
        covered += candidate.text.length;
        end = candidate.anchor.end;
      }
      if (covered !== span.text.length) continue;
      if (group.length > 1) hasSplit = true;
      else if (first.id === span.id) sameId = first;
      const center = (first.fraction + group[group.length - 1].fraction) / 2;
      const delta = Math.abs(center - span.fraction);
      if (delta < distance) { best = group; distance = delta; }
    }
    if (!hasSplit && sameId) best = [sameId];
    if (!best.length) {
      const old = previousById.get(span.id)?.anchor;
      const target = span.anchor;
      const ambiguous = target && old && (target.blockId !== old.blockId || target.start !== old.start) && (
        (target.blockId !== old.blockId && blockIds.has(old.blockId)) || saved.some(other => other !== span && other.text === span.text) ||
        previous.some(other => other.id !== span.id && other.text === span.text));
      const id = used.has(span.id) || ambiguous ? generateId() : span.id;
      used.add(id);
      return [{ ...span, id }];
    }
    let offset = span.fraction * length - span.text.length / 2;
    return best.map(mark => {
      used.add(mark.id);
      const fraction = (offset + mark.text.length / 2) / length;
      offset += mark.text.length;
      return { ...mark, color: span.color, fraction };
    });
  });
}

/** Read direct text highlighting from the saved main story. Table and paragraph
 * fills and point comments are separate Word features and have no ruler socket. */
export async function docxReadingMetadata(source: ArrayBuffer | string, previous: readonly DocumentHighlight[] = [],
  previousChapters: readonly DocxChapter[] | null = []) {
  const { default: JSZip } = await import('jszip');
  const archive = await JSZip.loadAsync(source, { base64: typeof source === 'string' });
  const xml = await archive.file('word/document.xml')?.async('string');
  if (!xml) return { documentHighlights: [] as DocumentHighlight[], docxChapters: [], docxPaper: undefined };
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const ns = doc.documentElement.namespaceURI;
  const depthOf = previousChapters && docxHeadingDepth(ns, await archive.file('word/styles.xml')?.async('string'));
  const headings: { start: number; end: number; depth: number }[] = [];
  const collected = collectHighlights(previous);
  const pieces: string[] = [];
  const paragraphs: { blockId: string; start: number; end: number }[] = [];
  const append = (text: string, color?: string) => { pieces.push(text); collected.append(text, color); };
  const visit = (el: Element, color?: string) => {
    const start = collected.length;
    if (el.namespaceURI === ns) {
      if (['del', 'moveFrom', 'rPr', 'pPr', 'drawing', 'pict'].includes(el.localName)) return;
      if (el.localName === 'r') {
        const props = Array.from(el.children).find(child => child.localName === 'rPr');
        const value = (name: string, attr: string) => Array.from(props?.children ?? [])
          .find(child => child.namespaceURI === ns && child.localName === name)?.getAttributeNS(ns, attr);
        const highlight = value('highlight', 'val');
        const fill = value('shd', 'fill');
        color = wordHighlightColor(highlight, fill);
      }
      if (el.localName === 't') { append(el.textContent ?? '', color); return; }
      if (el.localName === 'tab' || el.localName === 'br') { append(' ', color); return; }
    }
    for (const child of el.children) visit(child, color);
    if (el.namespaceURI === ns && el.localName === 'p') {
      const depth = depthOf?.(el);
      if (depth) headings.push({ start, end: collected.length, depth });
      const blockId = el.getAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'paraId');
      if (blockId) paragraphs.push({ blockId, start, end: collected.length });
      append('\n');
    }
  };
  visit(doc.documentElement);
  let p = 0;
  const spans = collected.finish((start, length) => {
    while (p < paragraphs.length && start >= paragraphs[p].end) p++;
    const para = paragraphs[p];
    if (para && start >= para.start && start + length <= para.end) {
      return { blockId: para.blockId, start: start - para.start, end: start - para.start + length };
    }
  });
  const documentHighlights = preserveDocxAnchors(spans, previous, collected.length, new Set(paragraphs.map(para => para.blockId)));
  const body = documentHighlights.length || headings.length ? pieces.join('') : '';
  if (documentHighlights.length) {
    for (const mark of documentHighlights) {
      const from = Math.round(mark.fraction * body.length - mark.text.length / 2), to = from + mark.text.length;
      mark.prefix = body.slice(Math.max(0, from - 40), from);
      mark.suffix = body.slice(to, to + 40);
    }
  }
  const docxChapters = headings.length ? docxChapterIndex(body, headings, previousChapters ?? []) : [];
  return { documentHighlights, docxChapters, docxPaper: readDocxPaper(doc) };
}

export async function docxHighlights(source: ArrayBuffer | string, previous: readonly DocumentHighlight[] = []) {
  // Live highlighter snapshots never create a second, uncommitted chapter index.
  return (await docxReadingMetadata(source, previous, null)).documentHighlights;
}

/** Use one reading order for indexing rich text and locating it again in the DOM. */
function visitRichText(root: Node, append: (text: string, color?: string, node?: Text) => void) {
  const visit = (node: Node, color?: string) => {
    if (node instanceof Text) { append(node.data, color, node); return; }
    if (node instanceof HTMLElement) {
      if (['SCRIPT', 'STYLE'].includes(node.tagName)) return;
      if (node.tagName === 'SPAN' || node.tagName === 'MARK') {
        color = node.style.backgroundColor || (node.tagName === 'MARK' ? 'yellow' : color);
        if (color === 'transparent') color = undefined;
      }
    }
    for (const child of node.childNodes) visit(child, color);
    if (node instanceof HTMLElement && /^(?:P|BR|LI|H[1-6]|TD|TH)$/.test(node.tagName)) append('\n');
  };
  visit(root);
}

/** Legacy rich copies keep their explicit character backgrounds in saved HTML. */
export function richTextHighlights(html: string, previous: readonly DocumentHighlight[] = []) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const collected = collectHighlights(previous);
  visitRichText(template.content, collected.append);
  return collected.finish();
}

/** A rich document's saved fraction belongs to that document alone. It identifies
 * the right repeated excerpt even when only one occurrence carries formatting. */
export function projectedHighlightOffset(body: string, mark: DocumentHighlight) {
  const normalize = (value: string) => value.replace(/\s+/g, ' ');
  const prefix = normalize(mark.prefix ?? ''), suffix = normalize(mark.suffix ?? '');
  let candidate = -1, count = 0, only = -1, occurrences = 0;
  if (!mark.text) return;
  for (let at = body.indexOf(mark.text); at >= 0; at = body.indexOf(mark.text, at + mark.text.length)) {
    only = at; occurrences++;
    const end = at + mark.text.length;
    if (normalize(body.slice(Math.max(0, at - 120), at)).endsWith(prefix) && normalize(body.slice(end, end + 120)).startsWith(suffix)) {
      candidate = at; count++;
    }
  }
  if (occurrences === 1) return only;
  if (count === 1) return candidate;
}

export function findRichHighlightRange(root: HTMLElement, mark: DocumentHighlight, projection = false): Range | null {
  if (!mark.text) return null;
  let length = 0;
  const chunks: { node: Text; start: number; end: number }[] = [];
  const pieces: string[] = [];
  visitRichText(root, (value, _color, node) => {
    if (node && value.length) chunks.push({ node, start: length, end: length + value.length });
    pieces.push(value);
    length += value.length;
  });
  const body = pieces.join('');
  const expected = mark.fraction * length - mark.text.length / 2;
  let closest = -1;
  if (projection) {
    const offset = projectedHighlightOffset(body, mark);
    if (offset === undefined) return null;
    closest = offset;
  } else for (let at = body.indexOf(mark.text); at !== -1; at = body.indexOf(mark.text, at + mark.text.length)) {
    if (closest < 0 || Math.abs(at - expected) < Math.abs(closest - expected)) closest = at;
  }
  if (closest < 0) return findHighlightedPassage([root], mark.text);
  const end = closest + mark.text.length;
  const first = chunks.find(chunk => chunk.end > closest);
  const last = chunks.find(chunk => chunk.end >= end);
  if (!first || !last) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(first.node, Math.max(0, closest - first.start));
  range.setEnd(last.node, Math.max(0, end - last.start));
  return range;
}

/** Backfill only missing metadata. Existing wire endpoints must keep their
 * saved identities when an older canvas first acquires a chapter index. */
export async function missingDocumentIndices(att: Attachment) {
  if (!hasNativeDocxSource(att)) return { documentHighlights: richTextHighlights(att.editedHtml ?? att.documentHtml ?? '') };
  const { loadDocumentContent } = await import('./attachment-vault');
  const content = await loadDocumentContent(att);
  if (!content) return;
  const { documentHighlights, docxChapters } = await docxReadingMetadata(content, att.documentHighlights, att.docxChapters);
  return {
    ...(att.documentHighlights === undefined && { documentHighlights }),
    ...(att.docxChapters === undefined && { docxChapters }),
  };
}
