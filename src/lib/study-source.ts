import type { Attachment } from '../types';
import { documentCopyText, isEditableDocument } from './document-copy';
import { isHtmlFile } from './html-file';
import { isNotebook } from './notebook';
import { docxChapterMarks, type OverviewRulerMark } from './overview-ruler';
import { markdownChapterMarks } from './ruler-chapters';

export interface StudySection {
  id: string;
  title: string;
  text: string;
  page?: number;
  endPage?: number;
  mark?: OverviewRulerMark;
  contextBefore?: string;
  contextAfter?: string;
}

export interface StudySource {
  sections: StudySection[];
  revision: string;
  missingPages: number[];
}

/** Use the reader's saved text channel. Never fall back to binary bytes, raw
 * HTML or an earlier extraction after a user has cleared the working copy. */
export function studyAttachmentText(att: Attachment): string {
  if (att.isExtracting) return '';
  if (isEditableDocument(att)) return documentCopyText(att);
  if (att.editedText !== undefined) return att.editedText;
  if (att.opaqueFile || att.contentInVault || att.type.startsWith('image/') || isHtmlFile(att) || isNotebook(att)) {
    return att.extractedText ?? '';
  }
  return att.content ?? '';
}

// Identity tracks the complete text, including changes near the end of a
// chapter. A different file name or a new preceding chapter keeps progress.
function fingerprint(text: string): string {
  let a = 2166136261, b = 2246822519;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 3266489917);
  }
  return text.length + '-' + (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

type Passage = { text: string; page?: number };

function pagePassages(source: string, att?: Attachment): Passage[] {
  const passages: Passage[] = [];
  let start = 0, page: number | undefined;
  for (const match of source.matchAll(/<!--\s*tdag-page:(\d+)\s*-->/g)) {
    if (start || match.index) passages.push({ text: source.slice(start, match.index), page });
    start = match.index + match[0].length;
    const n = Number(match[1]);
    page = Number.isSafeInteger(n) && n > 0 && (!att?.numPages || n <= att.numPages) ? n : undefined;
  }
  if (start) return [...passages, { text: source.slice(start), page }];

  // The server and worker join PDF text layers with two newlines. Older
  // imports may have lost empty pages. Do not guess page numbers in that case.
  if (att?.type === 'application/pdf' && att.editedText === undefined && att.numPages) {
    const pages = source.split(/\r?\n\r?\n/);
    if (pages.length === att.numPages) return pages.map((text, index) => ({ text, page: index + 1 }));
  }
  return [{ text: source }];
}

const LIMIT = 6000;
const CONTEXT = 320;

function clip(text: string, limit: number) {
  const end = /[\uD800-\uDBFF]/.test(text.charAt(limit - 1)) ? limit - 1 : limit;
  return text.slice(0, end);
}

// A header/footer is still part of the source. Omit isolated page numbers
// only from the title and the short previews shared across page breaks.
function withoutPageNumbers(text: string) {
  const number = /^(?:[-–—·]\s*)?(?:第\s*\d+\s*页|(?:page\s+)?\d+(?:\s*(?:\/|of)\s*\d+)?)(?:\s*[-–—·])?$/i;
  let body = text.trim();
  const first = body.indexOf('\n');
  if (first < 0) return number.test(body) ? '' : body;
  if (number.test(body.slice(0, first).trim())) body = body.slice(first + 1).trimStart();
  const last = body.lastIndexOf('\n');
  if (last >= 0 && number.test(body.slice(last + 1).trim())) body = body.slice(0, last).trimEnd();
  return body;
}

function connectFragments(previous: StudySection, current: StudySection) {
  const before = withoutPageNumbers(previous.text);
  let start = Math.max(0, before.length - CONTEXT);
  if (/[\uDC00-\uDFFF]/.test(before.charAt(start))) start++;
  previous.contextAfter = clip(withoutPageNumbers(current.text), CONTEXT);
  current.contextBefore = before.slice(start);
}

function* chunks(text: string) {
  let offset = 0;
  while (text.length - offset > LIMIT) {
    const sample = clip(text.slice(offset, offset + LIMIT), LIMIT);
    let cut = sample.lastIndexOf('\n\n') + 2;
    if (cut < LIMIT / 2) cut = sample.lastIndexOf('\n') + 1;
    if (cut < LIMIT / 2) {
      cut = 0;
      for (const boundary of sample.matchAll(/[。！？.!?]\s*/g)) cut = boundary.index + boundary[0].length;
    }
    if (cut < LIMIT / 2) cut = sample.length;
    yield sample.slice(0, cut);
    offset += cut;
  }
  yield text.slice(offset);
}

function boundaries(source: string, att?: Attachment) {
  // Use the same positions as the reader. Slicing to the next heading (not
  // its parent's end) prevents a subsection being taught twice.
  const native = att?.docxChapters?.length ? docxChapterMarks(att, source).filter(m => m.chapter!.start >= 0) : [];
  const marks = native.length ? native : markdownChapterMarks(source, att ? 'attachment' : 'question', att?.id);
  const result: { start: number; title: string; mark?: OverviewRulerMark }[] = [];
  for (const mark of marks) result.push({ start: mark.chapter!.start, title: mark.text, mark });
  if (!marks.length) {
    for (const line of source.matchAll(/^[ \t]*(?:第[一二三四五六七八九十百千零〇两\d]+[章节篇部]|(?:Chapter|Section)\s+\d+\b)[^\r\n]{0,72}$/gim)) {
      result.push({ start: line.index, title: line[0].trim() });
    }
  }
  result.sort((a, b) => a.start - b.start);
  if (result[0]?.start !== 0) result.unshift({ start: 0, title: '' });
  return result;
}

export function buildStudySource(text: string, attachment?: Attachment): StudySource {
  const sections: StudySection[] = [];
  const occurrences = new Map<string, number>();
  const missing = new Set<number>();
  const pages = pagePassages(text, attachment);
  const count = attachment?.numPages;
  if (count && Number.isSafeInteger(count) && count <= 100000 && pages.some(item => item.page)) {
    for (let page = 1; page <= count; page++) missing.add(page);
  }
  for (const { text: body, page } of pages) {
    const source = body.replace(/data:image\/[\w.+-]+;base64,[\w+/=]+/gi, '');
    const preview = page ? withoutPageNumbers(source) : source.trim();
    if (!preview || (page && /^\*(?:第 \d+ 页识别失败|page \d+ could not be recognized)\*$/i.test(preview))) {
      if (page) missing.add(page);
      continue;
    }
    if (page) missing.delete(page);
    const starts = boundaries(source, attachment);
    let pending = 0;
    for (let i = 0; i < starts.length; i++) {
      const { start, title, mark } = starts[i];
      const end = starts[i + 1]?.start ?? source.length;
      // Keep a chapter title immediately followed by a subtitle with the
      // first actual lesson, rather than quizzing on the chapter name.
      if (title && i + 1 < starts.length && !source.slice(start, end).trim().includes('\n')) continue;
      const content = source.slice(pending, end);
      pending = end;
      const label = title || (withoutPageNumbers(content) || content.trim()).split('\n', 1)[0];
      let part = 0;
      for (const piece of chunks(content)) {
        const value = piece.trim();
        if (!value) continue;
        const name = clip(label, 72) + (part ? ' · ' + (part + 1) : '');
        const key = fingerprint(name + '\n' + value);
        const occurrence = occurrences.get(key) ?? 0;
        occurrences.set(key, occurrence + 1);
        const section: StudySection = { id: key + '-' + occurrence, title: name, text: value, page, mark };
        const previous = sections.at(-1);
        // Keep navigation, credit and revision identity tied to the actual
        // passage. The adjacent fragments only help interpret split sentences.
        if (previous && (part || (previous.page && page === previous.page + 1))) connectFragments(previous, section);
        sections.push(section);
        part++;
      }
    }
  }
  const missingPages = [...missing].sort((a, b) => a - b);
  const revision = fingerprint(JSON.stringify([sections.map(s => [s.id, s.page]), missingPages]));
  return { sections, revision, missingPages };
}
