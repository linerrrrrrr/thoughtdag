import type { DocumentHighlight } from '../../types';
import { wordHighlightColor } from '../document-highlights';
import type { readDocxStory } from '../office-document-highlights';
import { paragraphs } from '../structure/model';

type Story = Awaited<ReturnType<typeof readDocxStory>>;
type Position = Pick<DocumentHighlight, 'text' | 'color' | 'anchor' | 'prefix' | 'suffix'>;
type Options = Record<string, unknown>;

// Positions belong to this open canvas only. Nothing is written into the graph or the DOCX.
const positions = new WeakMap<object, Map<string, Position>>();
const startOf = (story: Story, mark: DocumentHighlight) => Math.round(mark.fraction * story.body.length - mark.text.length / 2);

// Size the serialized value, including quotes, escaped control characters and surrogate pairs.
function clip(text: string, budget: number, tail = false) {
  if (budget <= 0) return '';
  const part = tail ? text.slice(-budget) : text.slice(0, budget);
  let size = 0, result = '';
  const chars = [...part];
  for (const c of tail ? chars.reverse() : chars) {
    size += JSON.stringify(c).length - 2;
    if (size > budget || /^[\uD800-\uDFFF]$/.test(c)) break;
    result = tail ? c + result : result + c;
  }
  return result;
}

function locate(story: Story, prior: Position): { start: number; text: string; current?: DocumentHighlight } | undefined {
  const { body, blocks, marks } = story;
  const { text, anchor, prefix, suffix } = prior;
  const same = marks.find(mark => mark === prior);
  if (same) return { start: startOf(story, same), text };
  if (anchor) {
    const matching = blocks.filter(p => p.blockId === anchor.blockId);
    if (matching.length === 1) {
      const start = matching[0].start + anchor.start;
      // Check the current highlight first. Its old text may still be a prefix after typing.
      const changed = marks.find(m => m.anchor?.blockId === anchor.blockId && m.anchor.start === anchor.start);
      if (changed && ((prefix && changed.prefix === prefix) || (suffix && changed.suffix === suffix))) {
        return { start, text: changed.text, current: changed };
      }
      if (start + text.length <= matching[0].end && body.startsWith(text, start)) return { start, text };
    }
  }
  const first = body.indexOf(text);
  if (first < 0) return;
  if (body.indexOf(text, first + 1) < 0) return { start: first, text };
  let found;
  for (let i = first; i >= 0; i = body.indexOf(text, i + 1)) {
    if ((prefix && !body.endsWith(prefix, i)) || (suffix && !body.startsWith(suffix, i + text.length))) continue;
    if (found) return;
    found = { start: i, text };
  }
  return found;
}

function earlier(body: string, start: number, search: string, offset: number) {
  const term = search.toLowerCase();
  const rows = paragraphs(body.slice(0, start)).filter(row => row.text.toLowerCase().includes(term));
  const matches = rows.reverse().slice(offset, offset + 3).map(({ text }) => {
    const at = text.toLowerCase().indexOf(term);
    const left = term ? Math.max(0, at - 50) : 0;
    const part = clip(text.slice(left), 210);
    return (left ? '…' : '') + part + (left + part.length < text.length ? '…' : '');
  });
  const next = offset + matches.length;
  return { matches, ...(next < rows.length && { nextOffset: next }) };
}

export function queryDocx(story: Story, args: Options, source: 'draft' | 'saved',
  canvas: object, key: string, branchMark?: string, selection?: string) {
  const { body, headings } = story;
  const { move, scope } = args;
  const offset = Number(args.offset ?? 0);
  const context = Number(args.context ?? 1);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(context) || context < 0 || context > 3
    || (scope !== undefined && !['focus', 'selection', 'before'].includes(String(scope)))
    || (move !== undefined && move !== 'next' && move !== 'previous')) throw new Error('Invalid DOCX reading options.');
  const memory = positions.get(canvas) ?? new Map<string, Position>();
  const prior = memory.get(key) ?? story.marks.find(mark => branchMark && encodeURIComponent(mark.strokeId ?? mark.id) === branchMark);
  const here = prior && locate(story, prior);
  // Keep the verified passage when a later draft removes its highlighting.
  if (here?.current && here.current.color === prior?.color) memory.set(key, here.current);
  const color = typeof args.color === 'string' ? wordHighlightColor(args.color) : prior?.color;
  const marks = story.marks.filter(mark => !color || mark.color === color);
  const choose = () => ({
    source, status: 'choose by offset', total: marks.length,
    candidates: marks.slice(0, 3).map((mark, offset) => ({ offset, text: clip(mark.text, 43) })),
  });
  if (scope === 'before') {
    if (!here) return { source, status: 'no reliable focus' };
    return { source, ...earlier(body, here.start, String(args.search ?? '').trim(), offset) };
  }
  if ((prior || branchMark) && !here && scope !== 'selection' && args.color === undefined) {
    return { source, status: 'focus lost, specify a color' };
  }

  let focus = here;
  let mark: DocumentHighlight | undefined;
  let remember: Position | undefined;
  if (scope === 'selection') {
    if (!selection) return { source, status: 'empty selection' };
    // ONLYOFFICE includes CRLF in paragraph selections. The DOCX story uses LF.
    const selected = { text: selection.replace(/\r\n/g, '\n'), color: '' };
    const unique = locate(story, selected);
    focus = unique ?? { start: -1, text: selection };
    if (unique) remember = selected;
    else memory.delete(key);
  } else if (move) {
    if (!here) return marks.length ? choose() : { source, status: 'no matching highlight' };
    mark = move === 'next' ? marks.find(m => startOf(story, m) >= here.start + here.text.length)
      : [...marks].reverse().find(m => startOf(story, m) + m.text.length <= here.start);
    if (!mark) return { source, status: move === 'next' ? 'end' : 'start' };
  } else if (args.color !== undefined || !focus) {
    if (!marks.length) return { source, status: 'no matching highlight' };
    mark = args.offset !== undefined ? marks[offset]
      : marks.find(m => startOf(story, m) === here?.start) ?? (marks.length === 1 ? marks[0] : undefined);
    if (!mark) return choose();
  }
  if (mark) {
    focus = { start: startOf(story, mark), text: mark.text };
    remember = mark;
  }
  if (!focus) return { source, status: 'no reliable focus' };
  const { start, text } = focus;
  if (start >= 0 && !body.startsWith(text, start)) return { source, status: 'passage changed' };
  const from = mark ? 0 : offset;
  // Preserve the editor's exact text and UTF-16 offsets when paging the selection.
  const output = scope === 'selection' && selection ? selection : text;
  if (from >= output.length || /[\uDC00-\uDFFF]/.test(output[from])) throw new Error('Invalid text offset.');
  const part = clip(output.slice(from), 680);
  const next = from + part.length;
  const index = mark ? marks.indexOf(mark) : -1;
  const result = {
    source, ...(index >= 0 && { position: (index + 1) + '/' + marks.length }), text: part,
    ...(next < output.length && { scope: scope === 'selection' ? 'selection' : 'focus', nextOffset: next }),
  };
  if (remember && !from) {
    memory.set(key, mark ?? { ...remember, prefix: body.slice(Math.max(0, start - 40), start),
      suffix: body.slice(start + text.length, start + text.length + 40) });
    positions.set(canvas, memory);
  }
  if (!context || from || start < 0 || scope === 'selection' || next < text.length) return result;
  const rows = paragraphs(body);
  const end = start + text.length;
  const title = [...headings].reverse().find(h => h.end <= start);
  const heading = title && clip(body.slice(title.start, title.end), 72);
  const before = rows.filter(row => row.start < start && row.start >= (title?.end ?? 0)).slice(-context)
    .map(row => body.slice(row.start, Math.min(start, row.start + row.text.length)).trim()).join('\n');
  const after = rows.filter(row => row.start + row.text.length > end).slice(0, context)
    .map(row => body.slice(Math.max(end, row.start), row.start + row.text.length).trim()).join('\n');
  const spare = Math.floor((800 - JSON.stringify({ ...result, heading, before: '', after: '' }).length) / 2);
  if (spare < 1) return result;
  return { ...result, heading, before: clip(before, spare, true) || undefined, after: clip(after, spare) || undefined };
}
