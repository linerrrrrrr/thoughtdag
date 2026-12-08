import type { Heading } from 'mdast';
import { toString } from 'mdast-util-to-string';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { unified } from 'unified';
import type { OverviewRulerMark } from './overview-ruler';
import type { Attachment } from '../types';

export function isMarkdownAttachment(att: Pick<Attachment, 'name' | 'type'>): boolean {
  return /^text\/(?:x-)?markdown(?:;|$)/i.test(att.type) || /\.(?:md|markdown)$/i.test(att.name);
}

export interface RulerChapter {
  kind: 'chapter' | 'section';
  depth: number;
  /** Index among named top-level headings of this depth in the same Markdown source. */
  ordinal: number;
  /** Half-open UTF-16 range including the heading and all its subsections. */
  start: number;
  end: number;
  /** Address into an attachment's confirmed block index, not Markdown offsets. */
  documentChapterId?: string;
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const possibleHeading = /^ {0,3}(?:#{1,6}(?:[\t ]|$)|(?:=+|-+)[\t ]*$)/m;

export function markdownLabel(source: string): string {
  return source && toString(parser.parse(source), { includeHtml: false }).replace(/\s+/g, ' ').trim();
}

export function rulerHeadingTitle(heading: Heading): string {
  return toString(heading, { includeHtml: false }).replace(/\s+/g, ' ').trim();
}

export function markdownChapterMarks(source: string, part: 'question' | 'response' | 'attachment', attachmentId?: string): OverviewRulerMark[] {
  // Remark's positions omit a leading byte order mark. Persist offsets into the original text.
  const offset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const markdown = source.slice(offset);
  if (!possibleHeading.test(markdown)) return [];
  const headings = parser.parse(markdown).children.filter(node => node.type === 'heading');
  const named = headings.map(heading => ({ heading, title: rulerHeadingTitle(heading) }));
  const topDepth = named.reduce((depth, { heading, title }) => title ? Math.min(depth, heading.depth) : depth, 7);
  const marks: OverviewRulerMark[] = [];
  const parents: { chapter: RulerChapter; path: string; children: Map<string, number> }[] = [];
  const rootChildren = new Map<string, number>();
  const occurrences = new Map<string, number>();
  const ordinals = Array<number>(7).fill(0);
  for (const { heading, title } of named) {
    const depth = heading.depth;
    const start = heading.position!.start.offset! + offset;
    while (parents.length && parents[parents.length - 1].chapter.depth >= depth) {
      parents.pop()!.chapter.end = start;
    }
    if (!title) continue;
    const parent = parents.at(-1);
    const siblings = parent?.children ?? rootChildren;
    const name = JSON.stringify([depth, title]);
    const index = siblings.get(name) ?? 0;
    siblings.set(name, index + 1);
    // A sibling insertion with another title, or a change to a paragraph, keeps
    // the same link. Equally named sections under different parents stay distinct.
    const path = (parent?.path ?? '') + '/' + JSON.stringify([depth, title, index]);
    const chapter: RulerChapter = { kind: depth === topDepth ? 'chapter' : 'section', depth,
      ordinal: ordinals[depth]++, start, end: source.length };
    parents.push({ chapter, path, children: new Map() });
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    marks.push({ id: `ruler/chapter/${encodeURIComponent(attachmentId ?? '')}/${part}/${encodeURIComponent(path)}`,
      text: title, chapter, occurrence, fraction: start / source.length, attachmentId,
      source: part === 'question' ? 'question' : undefined });
  }
  return marks;
}
