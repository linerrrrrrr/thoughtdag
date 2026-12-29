import { literalRuns } from '../markdown-viewport';
import { lineAt, paragraphs } from './model';
import { clamp, ReadingSurface, type SourceLine } from './surface';

export interface MarkdownSource {
  body: string;
  questionEnd: number;
  answerStart: number;
  width: number;
  scale: number;
  nodeId: string;
}

// A rendered line can include multiple inline runs, and a single run can wrap.
// Use DOM line breaks without measuring the individual glyphs of a long reply.
function fragments(run: ReturnType<typeof literalRuns>[number], range: Range) {
  const { node, positions } = run;
  const source = (offset: number) => positions?.[offset] ?? run.start + offset;
  range.selectNodeContents(node);
  const boxes = Array.from(range.getClientRects()).filter(box => box.width && box.height);
  const result = [];
  let start = 0;
  for (const [i, box] of boxes.entries()) {
    let end = node.length;
    if (i + 1 < boxes.length) {
      let lo = start;
      while (lo < end) {
        const mid = (lo + end) >>> 1;
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        if (range.getBoundingClientRect().top < box.bottom - 1) lo = mid + 1;
        else end = mid;
      }
    }
    if (end > start) result.push({ start: source(start), end: source(end), box });
    start = end;
  }
  return result;
}

/** Measure the same sanitized Markdown as the card. The source offsets are
 * unchanged, including hidden syntax and normalized LaTeX delimiters. */
export function markdownSurface(root: HTMLElement, source: MarkdownSource) {
  const { body, width, scale } = source;
  const origin = root.getBoundingClientRect();
  if (!origin.width || !origin.height) return;
  const ratio = width / origin.width;
  const rows = paragraphs(body);
  const lines: SourceLine[] = [];
  const range = document.createRange();
  for (const turn of root.querySelectorAll<HTMLElement>('[data-md-base]')) {
    const base = Number(turn.dataset.mdBase);
    const limit = Number(turn.dataset.mdLimit);
    const blocks = Array.from(turn.children).filter((el): el is HTMLElement => el instanceof HTMLElement);
    let cursor = base;
    for (const block of blocks) {
      const mapped = block.dataset.mdSource ? block : block.querySelector<HTMLElement>('[data-md-source]');
      const bounds = mapped?.dataset.mdSource?.split(' ').map(Number);
      let start = base + (bounds?.[0] ?? 0), end = Math.min(limit, base + (bounds?.[1] ?? 0));
      if (!bounds) {
        // KaTeX replaces the source <pre> with its own display node.
        if (!block.matches('.katex-display, .katex-error')) continue;
        const math = /\\\[[\s\S]+?\\\]|\$\$[\s\S]+?\$\$/.exec(body.slice(cursor, limit));
        if (!math) continue;
        start = cursor + math.index;
        end = start + math[0].length;
      }
      if (end <= start || start < cursor) continue;
      cursor = end;
      const rect = block.getBoundingClientRect();
      if (!rect.height) continue;
      const heading = /^H[1-6]$/.test(block.tagName);
      const font = getComputedStyle(block).font;
      const first = lines.length;
      const add = (a: number, b: number, box: DOMRect) => {
        const top = (box.top - origin.top) * ratio, bottom = (box.bottom - origin.top) * ratio;
        const left = clamp((box.left - origin.left) * ratio, 0, width);
        const right = clamp((box.right - origin.left) * ratio, left, width);
        const previous = lines.at(-1);
        if (previous && lines.length > first && top < previous.bottom - 1) {
          previous.bottom = Math.max(previous.bottom, bottom);
          if (a > previous.end) previous.stops!.push(a - previous.start, left / width);
          previous.end = b;
          previous.right = Math.max(previous.right, right);
          previous.stops!.push(b - previous.start, previous.right / width);
          return;
        }
        const from = lines.length === first ? start : a;
        const stops = from < a ? [a - from, left / width] : [];
        stops.push(b - from, right / width);
        lines.push({ start: from, end: b, top, bottom, left, right, stops, heading, page: 0, font,
          text: '', paragraph: Math.max(0, lineAt(rows, from)) });
      };
      if (mapped && !block.matches('hr, .katex-display') && !block.querySelector('table')) {
        for (const run of literalRuns(mapped, body)) {
          if (run.node.parentElement?.closest('.katex')) continue;
          for (const piece of fragments(run, range)) {
            if (piece.start >= start && piece.end <= end && piece.start < piece.end) add(piece.start, piece.end, piece.box);
          }
        }
      }
      if (lines.length === first) add(start, end, rect);
      lines.at(-1)!.end = end;
      for (let i = first; i < lines.length; i++) {
        const line = lines[i];
        line.text = body.slice(line.start, line.end);
        // A display equation can represent several source paragraphs.
        line.paragraphEnd = Math.max(line.paragraph, lineAt(rows, line.end - 1));
      }
    }
  }
  return new ReadingSurface(lines, [], width, Math.ceil(origin.height * ratio), getComputedStyle(root).font, 0, scale);
}
