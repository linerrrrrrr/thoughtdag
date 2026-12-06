import type { SuperDoc, TextAddress } from 'superdoc';
import { viewportAnchor, type ViewportAnchor } from './viewport-anchor';

export interface DocxPassage {
  head: string;
  excerpt: string;
  offset: number;
  before: number;
}
export interface DocxReadingPoint { address?: TextAddress; passage?: DocxPassage }
export type DocxReadingAnchor = ViewportAnchor<DocxReadingPoint>;

/** Keep bounded paragraph context for transitions to a projection without IDs. */
export function docxPassage(paragraph: string, offset: number): DocxPassage {
  const start = Math.max(0, offset - 32);
  return { head: paragraph.slice(0, 64), excerpt: paragraph.slice(start, offset + 48),
    before: offset - start, offset };
}

export function locateDocxPassage(text: string, passage: DocxPassage): number | undefined {
  if (!passage.head || !passage.excerpt) return;
  let match: number | undefined;
  for (let start = text.indexOf(passage.head); start >= 0; start = text.indexOf(passage.head, start + 1)) {
    if (start && text[start - 1] !== '\n') continue;
    const point = start + passage.offset;
    if (!text.startsWith(passage.excerpt, point - passage.before)) continue;
    if (match !== undefined) return;
    match = point;
  }
  if (match !== undefined) return match;
  const pos = text.indexOf(passage.excerpt);
  if (pos >= 0 && text.indexOf(passage.excerpt, pos + 1) < 0) return pos + passage.before;
}

export async function captureDocxReading(instance: SuperDoc, view: HTMLElement, signal: AbortSignal): Promise<DocxReadingAnchor | undefined> {
  const rect = view.getBoundingClientRect();
  if (!rect.height || !rect.width) return;
  const viewport = instance.ui.viewport;
  for (const y of [.5, .36, .65]) {
    const hit = await viewport.positionAt({ x: rect.left + rect.width * .32, y: rect.top + rect.height * y, signal });
    if (signal.aborted) return;
    if (hit.status !== 'resolved' || hit.target.start.kind !== 'text') continue;
    const { blockId, offset } = hit.target.start;
    const address: TextAddress = { kind: 'text', blockId, range: { start: offset, end: offset }, story: hit.target.story };
    const line = viewport.getRect({ target: address }).rect;
    if (line && line.bottom > rect.top && line.top < rect.bottom) return viewportAnchor(view, { address }, line);
  }
}

/** Cross-representation reads happen once at freeze/thaw. Ordinary scroll
 * and zoom need only the public point lookup and geometry of one address. */
async function paragraphAt(instance: SuperDoc, address: TextAddress) {
  const doc = instance.activeEditor?.doc;
  if (!doc) return;
  const result = await doc.query.match({ within: { kind: 'block', nodeType: 'paragraph', nodeId: address.blockId },
    select: { type: 'text', pattern: '[\\s\\S]+', mode: 'regex' }, limit: 1, in: address.story });
  const match = result.items[0];
  if (match?.matchKind !== 'text') return;
  return match.blocks.find(block => block.blockId === address.blockId)?.runs.map(run => run.text).join('');
}

export async function withDocxPassage(instance: SuperDoc, anchor: DocxReadingAnchor) {
  const address = anchor.target.address;
  if (!address) return anchor;
  const paragraph = await paragraphAt(instance, address);
  if (!paragraph) return anchor;
  return { ...anchor, target: { address, passage: docxPassage(paragraph, address.range.start) } };
}

export async function resolveDocxReading(instance: SuperDoc, anchor: DocxReadingAnchor) {
  const { address, passage } = anchor.target;
  if (!passage) return address;
  const doc = instance.activeEditor?.doc;
  if (!doc) return;
  // A thaw can instantiate a different engine and import new block IDs.
  // Verify its text even when an old ID still exists in this revision.
  if (address) {
    const paragraph = await paragraphAt(instance, address).catch(() => undefined);
    const offset = paragraph && locateDocxPassage(paragraph, passage);
    if (typeof offset === 'number') return { ...address, range: { start: offset, end: offset } };
    if (address.story && address.story.storyType !== 'body') return;
  }
  const { blocks } = await doc.extract({});
  const matches = blocks.flatMap(block => {
    const offset = locateDocxPassage(block.text, passage);
    return offset === undefined ? [] : [{ kind: 'text' as const, blockId: block.nodeId, range: { start: offset, end: offset } }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
