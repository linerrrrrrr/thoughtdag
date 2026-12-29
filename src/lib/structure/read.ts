import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Attachment } from '../../types';
import { t } from '../../i18n';
import { documentRows, inferHeadings, markContinuations, type PdfRow } from './pdf-layout';
import { generateId } from '../../utils';
import { hasNativeDocxSource } from '../document-copy';
import { isHtmlFile } from '../html-file';
import { isMarkdownAttachment, markdownChapterMarks } from '../ruler-chapters';
import { decodeBytes, loadDocumentContent } from '../attachment-vault';
import { acquirePdfDocument, pdfDocumentKey, releasePdfDocument } from '../pdf-document-cache';
import { ordered, paragraphs, readingCopy, structureRevision, type PaperLine, type Section, type Structure } from './model';

function heading(start: number, title: string, depth = 1, id = generateId()): Section {
  return { id, start, title: title.trim(), depth: Math.min(9, depth), source: 'file' };
}

function fromText(file: Attachment, body: string): Section[] {
  const markdown = markdownChapterMarks(body, 'attachment', file.id);
  if (isMarkdownAttachment(file) || markdown.length) {
    return markdown.map(mark => heading(mark.chapter!.start, mark.text, mark.chapter!.depth, decodeURIComponent(mark.id.split('/').at(-1)!)));
  }
  const sections: Section[] = [];
  for (const row of paragraphs(body)) {
    if (row.text.length > 120) continue;
    const title = /^(?:第[一二三四五六七八九十百千万零两〇\d]+\s*([章节篇部卷])|(?:chapter|part|section)\s+[\divxlcdm]+(?:\b|$))/iu.exec(row.text);
    if (title) sections.push(heading(row.start, row.text, title[1] === '节' || /^section/i.test(row.text) ? 2 : 1));
  }
  return sections;
}

/** Use the existing Word main-story parser, including its title identities and saved revision rules. */
async function word(file: Attachment) {
  const [{ docxReadingMetadata }, bytes] = await Promise.all([import('../document-highlights'), loadDocumentContent(file)]);
  if (!bytes) throw new Error('Saved document unavailable');
  let body = '';
  const sections: Section[] = [];
  // Decode the saved package once with the platform decoder. The archive
  // reader's string path loops over every byte of embedded media in JS.
  const result = await docxReadingMetadata(decodeBytes(bytes).buffer, [], file.docxChapters, (text, positions) => {
    body = text;
    for (const pos of positions) {
      const title = text.slice(pos.start, pos.end).trim();
      if (title) sections.push(heading(pos.start, title, pos.depth));
    }
  });
  for (const [i, part] of sections.entries()) {
    const original = result.docxChapters[i];
    if (original && original.depth === part.depth && original.text === part.title.replace(/\s+/g, ' ')) part.id = original.id;
  }
  return { body, sections };
}

async function pdf(doc: PDFDocumentProxy, signal: AbortSignal, report: (done: number, total: number) => void) {
  const lines: PaperLine[] = [];
  const chunks: string[] = [];
  const pages = new Map<number, number[]>();
  const pageRatios: number[] = [];
  const outline = await doc.getOutline().catch(() => null);
  let length = 0;
  const rows: PdfRow[] = [];
  for await (const { number, batch } of documentRows(doc, signal)) {
    batch.forEach((entry, k) => {
      pageRatios.push(entry.ratio);
      const indices: number[] = [];
      pages.set(number + k, indices);
      for (const row of entry.lines) {
        indices.push(rows.length);
        rows.push(row);
        lines.push({ start: length, ...row.line });
        chunks.push(row.text + '\n');
        length += row.text.length + 1;
      }
    });
    report(number + batch.length - 1, doc.numPages);
  }
  const sections: Section[] = [];
  const seen = new Set<number>();
  const plain = (s: string) => s.replace(/\s/g, '').toLowerCase();
  const visit = async (bookmarks: NonNullable<typeof outline>, depth: number) => {
    for (const entry of bookmarks) {
      signal.throwIfAborted();
      try {
        const dest = typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : entry.dest;
        if (dest && entry.title.trim()) {
          const num = (typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0])) + 1;
          const page = await doc.getPage(num);
          const view = page.getViewport({ scale: 1 });
          const y = dest[1]?.name === 'XYZ' ? dest[3] : dest[1]?.name === 'FitH' ? dest[2] : undefined;
          const top = typeof y === 'number' ? view.convertToViewportPoint(0, y)[1] / view.height : 0;
          const candidates = pages.get(num) ?? [];
          const name = plain(entry.title);
          const exact = candidates.filter(i => plain(chunks[i]) === name);
          const index = (exact.length ? exact : candidates).reduce((best, i) =>
            best < 0 || Math.abs(lines[i].y - top) < Math.abs(lines[best].y - top) ? i : best, -1);
          if (index >= 0 && !seen.has(index)) {
            sections.push(heading(lines[index].start, entry.title, depth));
            seen.add(index);
          }
        }
      } catch { /* Skip broken external destinations, but keep their local children. */ }
      if (entry.items?.length) await visit(entry.items, depth + 1);
    }
  };
  if (outline) await visit(outline, 1);
  if (!sections.length) {
    const inferred = inferHeadings(rows, { cover: t('structure.cover'), contents: t('structure.contents') });
    for (const { row, title, depth } of inferred) {
      sections.push(heading(lines[row].start, title, depth));
      seen.add(row);
    }
  }
  markContinuations(rows, seen);
  rows.forEach((r, i) => { if (r.line.continues) lines[i].continues = true; });
  return { body: chunks.join(''), sections: ordered(sections), lines, pageRatios };
}

export async function readStructure(file: Attachment, projectId: string | null, nodeId: string,
  signal: AbortSignal, report: (done: number, total: number) => void): Promise<Structure> {
  signal.throwIfAborted();
  const base = { version: 1 as const, revision: structureRevision(file) };
  let body = readingCopy(file);
  if (hasNativeDocxSource(file)) {
    const story = await word(file);
    if (story.body.trim()) return { ...base, ...story };
  }
  if (file.type === 'application/pdf' && (file.content || file.contentInVault || file.pdfFileRevision || file.pdfFileContent)) {
    const acquired = acquirePdfDocument(pdfDocumentKey(projectId, nodeId, file.id), file);
    try {
      const { doc } = await acquired.promise;
      const result = await pdf(doc, signal, report);
      if (result.body.trim()) {
        return { ...base, ...result };
      }
    } catch (error) {
      if (signal.aborted || !body.trim()) throw error;
    } finally { releasePdfDocument(acquired); }
  }
  if (!body && isHtmlFile(file)) {
    const { documentHtmlToMarkdown } = await import('../html-material');
    body = await documentHtmlToMarkdown(file.content);
  }
  signal.throwIfAborted();
  const lines: PaperLine[] = [];
  if (file.type === 'application/pdf') {
    body = body.replace(/<!--\s*tdag-page:(\d+)\s*-->/g, (comment, number: string, start: number) => {
      lines.push({ start, page: Number(number), y: 0 });
      return ' '.repeat(comment.length);
    });
  }
  const sections = fromText(file, body);
  for (const entry of file.officeIndex?.entries ?? []) {
    const start = body.indexOf(entry.title);
    if (start >= 0 && !sections.some(row => row.start === start)) sections.push(heading(start, entry.title));
  }
  if (lines.length) return { ...base, body, sections, lines };
  return { ...base, body, sections: ordered(sections) };
}
