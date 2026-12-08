import type { SuperDoc, TextAddress } from 'superdoc';
import type { Attachment } from '../types';
import type { OverviewRulerMark } from './overview-ruler';
import { draftDocxHighlights } from './docx-highlight-drafts';
import { isDocumentOutlineCurrent } from './document-outline';

type Reveal = (mark: OverviewRulerMark) => void;
const hosts = new WeakMap<HTMLElement, Reveal>();

export function registerDocxRulerHost(element: HTMLElement, reveal: Reveal) {
  hosts.set(element, reveal);
  return () => { hosts.delete(element); };
}

/** The live editor moves between its canvas and reader hosts. Only its
 * current owner can scroll it; an unmounted or loading card opens the reader. */
export function revealMountedDocxHighlight(card: HTMLElement, mark: OverviewRulerMark): boolean {
  if (!mark.documentMarkId && !mark.documentAnchor) return false;
  for (const host of card.querySelectorAll<HTMLElement>('[data-superdoc-scroll], [data-docx-preview-host]')) {
    const reveal = hosts.get(host);
    if ((host.dataset.superdocScroll ?? host.dataset.docxPreviewHost) !== mark.attachmentId || !reveal) continue;
    reveal(mark);
    return true;
  }
  return false;
}

/** Saved body anchors work without character highlight formatting. Validate
 * the native block's text because an editor can import different block IDs. */
export async function docxChapterAddress(instance: SuperDoc, attachment: Attachment, mark: OverviewRulerMark, signal: AbortSignal): Promise<TextAddress | undefined> {
  const anchor = mark.documentAnchor;
  const doc = instance.activeEditor?.doc;
  if (!anchor || !doc || !isDocumentOutlineCurrent(attachment)) return;
  const { blocks } = await doc.extract({});
  if (signal.aborted) return;
  const normalize = (text: string) => text.replace(/[\t\n\r\v]/g, ' ').trim();
  const needle = normalize(anchor.text);
  const matches = blocks.filter(block => normalize(block.text) === needle);
  const native = matches.find(block => block.nodeId === anchor.blockId);
  const target = native ?? (matches.length === 1 && (anchor.occurrences ?? 1) === 1 ? matches[0]
    : matches.length === anchor.occurrences ? matches[anchor.occurrence ?? 0] : undefined);
  if (!target) return;
  const start = target.text.search(/\S/);
  return { kind: 'text', blockId: target.nodeId, range: { start: Math.max(0, start), end: Math.max(0, start) + Math.min(needle.length, 160) } };
}

/** Resolve against model text, including virtualized pages. The native query
 * carries exact block ranges and run formatting without changing selection. */
export async function docxHighlightAddress(instance: SuperDoc, attachment: Attachment, id: string, signal: AbortSignal) {
  const saved = draftDocxHighlights(attachment) ?? attachment.documentHighlights ?? [];
  const mark = saved.find(item => item.id === id);
  const doc = instance.activeEditor?.doc;
  if (!mark?.text || !doc) return;
  const sameText = saved.filter(item => item.text === mark.text);
  const colored: TextAddress[] = [];
  const inBlock: TextAddress[] = [];
  let offset = 0;
  while (!signal.aborted) {
    const result = await doc.query.match({ select: { type: 'text', pattern: mark.text, caseSensitive: true },
      in: { kind: 'story', storyType: 'body' }, offset, limit: 100 });
    if (signal.aborted) return;
    for (const item of result.items) {
      if (item.matchKind !== 'text' || item.blocks.length !== 1) continue;
      const block = item.blocks[0];
      const anchor = mark.anchor;
      if (anchor && block.blockId === anchor.blockId && block.range.start === anchor.start && block.range.end === anchor.end) {
        return { kind: 'text' as const, blockId: block.blockId, range: block.range };
      }
      if (anchor?.blockId === block.blockId) inBlock.push({ kind: 'text', blockId: block.blockId, range: block.range });
      if (block.runs.length && block.runs.every(run => run.styles.highlight && run.styles.highlight !== 'none')) {
        colored.push({ kind: 'text', blockId: block.blockId, range: block.range });
      }
    }
    offset += result.items.length;
    if (!result.items.length || offset >= result.total) break;
  }
  if (signal.aborted) return;
  if (inBlock.length === 1) return inBlock[0];
  if (inBlock.length > 1) return;
  // Legacy indices have document order and formatting but may lack block IDs.
  if (!mark.anchor && colored.length === sameText.length) return colored[sameText.indexOf(mark)];
  const body = await doc.extract({});
  if (signal.aborted) return;
  const local = body.blocks.find(block => block.nodeId === mark.anchor?.blockId);
  const candidates: TextAddress[] = [];
  for (const block of local ? [local] : body.blocks) {
    const text = block.text.replace(/[\t\n\r\v]/g, ' ');
    const anchor = mark.anchor;
    if (anchor && local && text.slice(anchor.start, anchor.end) === mark.text) {
      return { kind: 'text' as const, blockId: block.nodeId, range: { start: anchor.start, end: anchor.end } };
    }
    for (let i = text.indexOf(mark.text); i >= 0; i = text.indexOf(mark.text, i + mark.text.length)) {
      candidates.push({ kind: 'text', blockId: block.nodeId, range: { start: i, end: i + mark.text.length } });
      if (candidates.length > 1) return;
    }
  }
  return candidates[0];
}
