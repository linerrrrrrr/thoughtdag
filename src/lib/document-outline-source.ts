import type { Attachment } from '../types';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { toString } from 'mdast-util-to-string';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { unified } from 'unified';
import { documentCopyText, hasNativeDocxSource, isDocxDocument } from './document-copy';
import { isMarkdownAttachment, markdownChapterMarks } from './ruler-chapters';
import {
  buildDocumentOutline, documentOutlineSourceKey, outlineHash, reconcileDocumentChapters,
  type DocumentChapter, type DocumentOutline, type DocumentOutlineBlock,
} from './document-outline';

export interface ExtractDocumentOutlineOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

interface OutlineSource {
  blocks: DocumentOutlineBlock[];
  chapters: DocumentChapter[];
}

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const strictWordNamespace = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const paragraphNamespace = 'http://schemas.microsoft.com/office/word/2010/wordml';
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const isWordNamespace = (namespace: string | null) => namespace === wordNamespace || namespace === strictWordNamespace;

function contentIds(prefix: string) {
  const occurrences = new Map<string, number>();
  return (text: string, scope = prefix) => {
    const seed = `${scope}:${outlineHash(text)}`;
    const count = occurrences.get(seed) ?? 0;
    occurrences.set(seed, count + 1);
    return `${seed}:${count}`;
  };
}

function nativeChapter(block: DocumentOutlineBlock, depth: number, title = block.text, confidence = 1): DocumentChapter {
  return { id: `native:${block.id}`, title: title.replace(/\s+/g, ' ').trim(), depth,
    startBlockId: block.id, source: 'native', confidence };
}

function elements(node: Node): Element[] {
  return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function wordChild(parent: Element | undefined, name: string): Element | undefined {
  return parent && elements(parent).find(child => isWordNamespace(child.namespaceURI) && child.localName === name);
}

function wordValue(parent: Element | undefined, name: string): string | undefined {
  const child = wordChild(parent, name);
  return child?.getAttributeNS(child.namespaceURI, 'val') || undefined;
}

function parseXml(xml: string): Document {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagName('parsererror').length || !document.documentElement) {
    throw new Error('The document structure could not be read.');
  }
  return document;
}

function outlineLevel(value: string | undefined): number | null | undefined {
  if (value === undefined || !/^[0-9]$/.test(value)) return;
  const level = Number(value);
  return level === 9 ? null : level + 1;
}

function headingStyle(name: string | undefined): number | undefined {
  const level = name?.match(/^(?:heading|标题|標題)[\s_-]*([1-9])$/i)?.[1];
  return level ? Number(level) : undefined;
}

/** Read the saved main story. Style inheritance supplies outline levels even
 * when a custom paragraph style has no built-in heading name. */
export function parseDocxOutlineXml(documentXml: string, stylesXml?: string): OutlineSource {
  const document = parseXml(documentXml);
  const styles = new Map<string, { name?: string; basedOn?: string; level?: number | null }>();
  if (stylesXml) {
    const styleDocument = parseXml(stylesXml);
    for (const style of Array.from(styleDocument.getElementsByTagNameNS(styleDocument.documentElement.namespaceURI, 'style'))) {
      if (style.getAttributeNS(style.namespaceURI, 'type') !== 'paragraph') continue;
      const id = style.getAttributeNS(style.namespaceURI, 'styleId');
      if (!id) continue;
      styles.set(id, { name: wordValue(style, 'name'), basedOn: wordValue(style, 'basedOn'),
        level: outlineLevel(wordValue(wordChild(style, 'pPr'), 'outlineLvl')) });
    }
  }
  const styleLevel = (id: string | undefined, seen = new Set<string>()): number | null | undefined => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const style = styles.get(id);
    if (style?.level !== undefined) return style.level;
    const inherited = styleLevel(style?.basedOn, seen);
    return inherited !== undefined ? inherited : headingStyle(style?.name) ?? headingStyle(id);
  };
  const isToc = (id: string | undefined, seen = new Set<string>()): boolean => {
    if (!id || seen.has(id)) return false;
    seen.add(id);
    const style = styles.get(id);
    return /^(?:toc|目录|目錄)[\s_-]*[1-9]$/i.test(id)
      || /^(?:toc|目录|目錄)[\s_-]*[1-9]$/i.test(style?.name ?? '') || isToc(style?.basedOn, seen);
  };
  const paragraphs: Array<{ text: string; nativeBlockId?: string; headingLevel?: number }> = [];
  const ignored = new Set(['del', 'moveFrom', 'drawing', 'pict', 'rPr', 'pPr', 'sdtPr', 'instrText']);
  const textOf = (element: Element): string => {
    if (isWordNamespace(element.namespaceURI)) {
      if (ignored.has(element.localName)) return '';
      if (element.localName === 't') return element.textContent ?? '';
      if (element.localName === 'tab') return '\t';
      if (element.localName === 'br' || element.localName === 'cr') return '\n';
      if (element.localName === 'noBreakHyphen') return '\u2011';
    }
    if (element.localName === 't' && element.namespaceURI === 'http://schemas.openxmlformats.org/officeDocument/2006/math') {
      return element.textContent ?? '';
    }
    // An alternate drawing has both a modern and a fallback representation.
    if (element.localName === 'AlternateContent') {
      const choice = elements(element).find(child => child.localName === 'Choice')
        ?? elements(element).find(child => child.localName === 'Fallback');
      return choice ? textOf(choice) : '';
    }
    return elements(element).map(textOf).join('');
  };
  const visit = (element: Element) => {
    if (isWordNamespace(element.namespaceURI) && ignored.has(element.localName)) return;
    if (isWordNamespace(element.namespaceURI) && element.localName === 'p') {
      const text = textOf(element);
      if (!text.trim()) return;
      const properties = wordChild(element, 'pPr');
      const style = wordValue(properties, 'pStyle');
      const explicit = outlineLevel(wordValue(properties, 'outlineLvl'));
      const level = explicit !== undefined ? explicit : styleLevel(style);
      const nativeBlockId = element.getAttributeNS(paragraphNamespace, 'paraId') || undefined;
      paragraphs.push({ text, ...(nativeBlockId && { nativeBlockId }),
        ...(level && !isToc(style) && { headingLevel: level }) });
      return;
    }
    for (const child of elements(element)) visit(child);
  };
  const body = isWordNamespace(document.documentElement.namespaceURI)
    ? Array.from(document.getElementsByTagNameNS(document.documentElement.namespaceURI, 'body'))[0] : undefined;
  if (!body) throw new Error('The document body could not be read.');
  visit(body);
  const counts = new Map<string, number>();
  for (const paragraph of paragraphs) if (paragraph.nativeBlockId) {
    counts.set(paragraph.nativeBlockId, (counts.get(paragraph.nativeBlockId) ?? 0) + 1);
  }
  const id = contentIds('docx');
  const blocks = paragraphs.map(paragraph => {
    const { nativeBlockId, ...content } = paragraph;
    // Duplicate imported paragraph IDs cannot safely address a native editor.
    const native = nativeBlockId && counts.get(nativeBlockId) === 1 ? nativeBlockId : undefined;
    return { ...content, id: native ? `docx:${native}` : id(paragraph.text), ...(native && { nativeBlockId: native }) };
  });
  return { blocks, chapters: blocks.flatMap(block => block.headingLevel ? [nativeChapter(block, block.headingLevel)] : []) };
}

/** Stable body blocks for Markdown, OCR copies and plain text. Headings inside
 * code, blockquotes and lists are content, not the document's outline. */
export function parseTextOutline(source: string, options: { markdown?: boolean; page?: number; prefix?: string } = {}): OutlineSource {
  const id = contentIds(options.prefix ?? 'text');
  const blocks: DocumentOutlineBlock[] = [];
  const chapters: DocumentChapter[] = [];
  const add = (text: string, headingLevel?: number, title?: string) => {
    if (!text.trim()) return;
    if (headingLevel && !(title ?? text).trim()) headingLevel = undefined;
    const block: DocumentOutlineBlock = { id: id(text), text,
      ...(options.page !== undefined && { page: options.page }), ...(headingLevel && { headingLevel }) };
    blocks.push(block);
    if (headingLevel) chapters.push(nativeChapter(block, headingLevel, title));
  };
  if (options.markdown) {
    const text = source.replace(/^\uFEFF/, '');
    for (const node of markdown.parse(text).children) {
      const start = node.position?.start.offset, end = node.position?.end.offset;
      if (start === undefined || end === undefined) continue;
      if (node.type === 'html' && /^<!--\s*tdag-page:\d+\s*-->$/.test(text.slice(start, end).trim())) continue;
      add(text.slice(start, end), node.type === 'heading' ? node.depth : undefined,
        node.type === 'heading' ? toString(node, { includeHtml: false }) : undefined);
    }
  } else {
    for (const line of source.replace(/\r\n?/g, '\n').split('\n')) add(line);
  }
  return { blocks, chapters };
}

/** Page markers are preserved by the existing explicit PDF recognition flow. */
export function parsePdfTextOutline(source: string, numPages?: number): OutlineSource {
  const pattern = /<!--\s*tdag-page:(\d+)\s*-->/g;
  const markers = [...source.matchAll(pattern)];
  if (!markers.length) return parseTextOutline(source, { markdown: true, prefix: 'pdf-copy' });
  const result: OutlineSource = { blocks: [], chapters: [] };
  const append = (text: string, page?: number) => {
    const section = parseTextOutline(text, { markdown: true, page, prefix: `pdf-copy:${page ?? 'preface'}` });
    result.blocks.push(...section.blocks);
    result.chapters.push(...section.chapters);
  };
  append(source.slice(0, markers[0].index));
  for (let index = 0; index < markers.length; index++) {
    const marker = markers[index];
    const number = Number(marker[1]);
    const page = Number.isSafeInteger(number) && number > 0 && (!numPages || number <= numPages) ? number : undefined;
    append(source.slice(marker.index! + marker[0].length, markers[index + 1]?.index), page);
  }
  // A pasted OCR result may repeat a page marker. Keep every block address unique.
  const ids = new Map<string, number>();
  for (const block of result.blocks) {
    const count = ids.get(block.id) ?? 0;
    ids.set(block.id, count + 1);
    if (!count) continue;
    block.id = `${block.id}:part${count}`;
  }
  result.chapters = result.blocks.flatMap(block => block.headingLevel
    ? [nativeChapter(block, block.headingLevel, toString(markdown.parse(block.text), { includeHtml: false }))] : []);
  return result;
}

export function parseHtmlOutline(source: string): OutlineSource {
  const document = new DOMParser().parseFromString(source, 'text/html');
  document.querySelectorAll('script, style, noscript, template').forEach(element => element.remove());
  const blocks: DocumentOutlineBlock[] = [];
  const chapters: DocumentChapter[] = [];
  const id = contentIds('html');
  const visibleText = (node: Node): string => {
    if (node.nodeType === 3) return node.textContent ?? '';
    if (node.nodeType !== 1) return '';
    const element = node as Element;
    if (element.tagName === 'BR') return '\n';
    const text = Array.from(element.childNodes).map(visibleText).join('');
    return /^(P|DIV|LI|TR)$/.test(element.tagName) ? text + '\n' : text;
  };
  const add = (text: string, headingLevel?: number) => {
    if (!text.trim()) return;
    const block = { id: id(text), text, ...(headingLevel && { headingLevel }) };
    blocks.push(block);
    if (headingLevel) chapters.push(nativeChapter(block, headingLevel));
  };
  const visit = (element: Element) => {
    const heading = /^H([1-6])$/.exec(element.tagName)?.[1];
    if (heading || /^(P|PRE|TD|TH)$/.test(element.tagName)) {
      add(visibleText(element).replace(/\n$/, ''), heading ? Number(heading) : undefined);
      return;
    }
    let text = '';
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) text += child.textContent ?? '';
      else if (child.nodeType === 1) {
        const nested = child as Element;
        if (/^(SPAN|A|STRONG|EM|B|I|CODE|SMALL|SUB|SUP|BR)$/.test(nested.tagName)) {
          text += visibleText(nested);
        } else { add(text); text = ''; visit(nested); }
      }
    }
    add(text);
  };
  visit(document.body);
  return { blocks, chapters };
}

type PdfViewport = ReturnType<PDFPageProxy['getViewport']>;
const normalizedTitle = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase();

/** A line is an addressable unit. Geometry comes from the page's own viewport,
 * so rotated pages use the same top-down coordinates as the original reader. */
export async function readPdfOutlineDocument(document: PDFDocumentProxy, options: ExtractDocumentOutlineOptions = {}): Promise<OutlineSource> {
  const blocks: DocumentOutlineBlock[] = [];
  const byPage = new Map<number, DocumentOutlineBlock[]>();
  const viewports = new Map<number, PdfViewport>();
  const id = contentIds('pdf');
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    options.signal?.throwIfAborted();
    const page = await document.getPage(pageNumber);
    try {
      const viewport = page.getViewport({ scale: 1 });
      viewports.set(pageNumber, viewport);
      const content = await page.getTextContent();
      options.signal?.throwIfAborted();
      const pageBlocks: DocumentOutlineBlock[] = [];
      let text = '', baseline: number | undefined, y = 0, right: number | undefined, lineHeight = 0;
      const flush = () => {
        if (text.trim()) pageBlocks.push({ id: id(text, `pdf:${pageNumber}`), text, page: pageNumber, y: clamp(y) });
        text = ''; baseline = undefined; right = undefined; lineHeight = 0;
      };
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const point = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const height = Math.abs(item.height) || Math.hypot(item.transform[2], item.transform[3]) || 10;
        if (baseline !== undefined && Math.abs(point[1] - baseline) > Math.max(2, Math.min(lineHeight, height) * .6)) flush();
        if (baseline === undefined) { baseline = point[1]; y = (point[1] - height) / viewport.height; }
        const gap = right === undefined ? 0 : point[0] - right;
        if (text && item.str && !/\s$/.test(text) && !/^\s/.test(item.str) && gap > Math.max(1, height * .12)) text += ' ';
        text += item.str;
        right = point[0] + Math.abs(item.width);
        lineHeight = height;
        if (item.hasEOL) flush();
      }
      flush();
      blocks.push(...pageBlocks);
      byPage.set(pageNumber, pageBlocks);
    } finally { page.cleanup(); }
    options.onProgress?.(pageNumber, document.numPages);
  }
  options.signal?.throwIfAborted();
  const outline = await document.getOutline().catch(() => null);
  const chapters: DocumentChapter[] = [];
  const occupied = new Map<string, number>();
  const visit = async (items: NonNullable<typeof outline>, depth: number): Promise<void> => {
    for (const item of items) {
      options.signal?.throwIfAborted();
      let destination = item.dest;
      if (typeof destination === 'string') destination = await document.getDestination(destination).catch(() => null);
      if (Array.isArray(destination) && destination.length && item.title.trim()) {
        const first = destination[0];
        const pageIndex = typeof first === 'number' ? first
          : await document.getPageIndex(first).catch(() => -1);
        const pageNumber = pageIndex + 1;
        const pageBlocks = byPage.get(pageNumber);
        const viewport = viewports.get(pageNumber);
        // A bookmark on a scanned or empty page does not name text on the next page.
        if (pageBlocks?.length && viewport) {
          const mode = destination[1]?.name;
          const top = mode === 'XYZ' ? destination[3] : /^(FitH|FitBH)$/.test(mode) ? destination[2]
            : mode === 'FitR' ? destination[5] : undefined;
          const targetY = typeof top === 'number' && Number.isFinite(top)
            ? clamp(viewport.convertToViewportPoint(0, top)[1] / viewport.height) : undefined;
          const title = normalizedTitle(item.title);
          const exact = pageBlocks.filter(block => normalizedTitle(block.text) === title);
          const candidates = exact.length ? exact : pageBlocks.filter(block => {
            const text = normalizedTitle(block.text);
            return title.length >= 4 && text.includes(title) && text.length <= title.length * 1.5 + 8;
          });
          const matched = candidates.length === 1 ? candidates[0] : targetY !== undefined && candidates.length
            ? candidates.reduce((best, block) => Math.abs((block.y ?? 0) - targetY) < Math.abs((best.y ?? 0) - targetY) ? block : best)
            : undefined;
          const start = matched ?? (targetY !== undefined
            ? pageBlocks.find(block => (block.y ?? 0) >= targetY - .025) ?? pageBlocks.at(-1)!
            : pageBlocks[0]);
          const chapter = nativeChapter(start, Math.min(depth, 9), item.title, matched ? 1 : .6);
          if (!matched) chapter.enabled = false;
          const previous = occupied.get(start.id);
          // Several bookmarks may share a page destination. A verified body
          // heading wins over a page-only estimate; never duplicate a boundary.
          if (previous === undefined) { occupied.set(start.id, chapters.length); chapters.push(chapter); }
          else if (matched && chapters[previous].confidence !== 1) chapters[previous] = chapter;
          if (matched) start.headingLevel = chapter.depth;
        }
      }
      if (item.items?.length) await visit(item.items, depth + 1);
    }
  };
  if (outline) await visit(outline, 1);
  options.signal?.throwIfAborted();
  return { blocks, chapters };
}

/** Build one saved-text index on demand. Extraction is local; AI identification
 * is a separate explicit action, and a scanned PDF is never silently OCRed. */
export async function extractDocumentOutline(attachment: Attachment, options: ExtractDocumentOutlineOptions = {}): Promise<DocumentOutline> {
  options.signal?.throwIfAborted();
  let source: OutlineSource;
  if (hasNativeDocxSource(attachment)) {
    const [{ default: JSZip }, { loadDocumentContent }] = await Promise.all([import('jszip'), import('./attachment-vault')]);
    const content = await loadDocumentContent(attachment);
    options.signal?.throwIfAborted();
    if (!content) throw new Error('The saved document is unavailable.');
    const archive = await JSZip.loadAsync(content, { base64: true });
    const [xml, styles] = await Promise.all([
      archive.file('word/document.xml')?.async('string'), archive.file('word/styles.xml')?.async('string'),
    ]);
    options.signal?.throwIfAborted();
    if (!xml) throw new Error('The document body could not be read.');
    source = parseDocxOutlineXml(xml, styles);
    options.onProgress?.(1, 1);
  } else if (attachment.type === 'application/pdf') {
    const copy = documentCopyText(attachment);
    if (attachment.editedText !== undefined || /<!--\s*tdag-page:\d+\s*-->/.test(copy) || attachment.extractedBy) {
      source = parsePdfTextOutline(copy, attachment.numPages);
      options.onProgress?.(1, 1);
    } else {
      const [{ loadNodePdfFile }, { openPdf }] = await Promise.all([import('./attachment-vault'), import('./attachments')]);
      const content = await loadNodePdfFile(attachment);
      options.signal?.throwIfAborted();
      if (!content) {
        // Legacy canvases may retain only their readable copy. It has no known
        // page mapping; do not estimate physical pages from character fractions.
        if (!copy.trim()) throw new Error('The saved document is unavailable.');
        source = parseTextOutline(copy, { markdown: true, prefix: 'pdf-copy' });
        options.onProgress?.(1, 1);
      } else {
        const document = await openPdf(content);
        try { source = await readPdfOutlineDocument(document, options); }
        finally { await document.destroy(); }
      }
    }
  } else if (/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(attachment.type) || /\.x?html?$/i.test(attachment.name)) {
    source = attachment.editedText !== undefined ? parseTextOutline(attachment.editedText, { markdown: true })
      : parseHtmlOutline(attachment.editedHtml ?? attachment.documentHtml ?? attachment.content);
    options.onProgress?.(1, 1);
  } else {
    const text = isDocxDocument(attachment) ? documentCopyText(attachment)
      : attachment.editedText ?? attachment.extractedText ?? attachment.content;
    source = parseTextOutline(text, { markdown: isMarkdownAttachment(attachment) || isDocxDocument(attachment)
      || attachment.extractedText !== undefined || attachment.editedText !== undefined });
    if (isMarkdownAttachment(attachment) && !attachment.documentOutline) {
      // The first managed index must keep the ports already used by legacy
      // Markdown chapter wires. Their hierarchy paths are valid chapter IDs.
      const legacy = markdownChapterMarks(attachment.content ?? '', 'attachment', attachment.id);
      if (legacy.length === source.chapters.length && source.chapters.every((chapter, index) =>
        chapter.title === legacy[index].text && chapter.depth === legacy[index].chapter?.depth)) {
        source.chapters = source.chapters.map((chapter, index) => ({ ...chapter,
          id: decodeURIComponent(legacy[index].id.split('/').at(-1)!) }));
      }
    }
    options.onProgress?.(1, 1);
  }
  options.signal?.throwIfAborted();
  const chapters = reconcileDocumentChapters(attachment.documentOutline?.chapters ?? [], source.chapters, source.blocks,
    attachment.documentOutline?.blocks);
  return buildDocumentOutline(source.blocks, chapters, documentOutlineSourceKey(attachment));
}
