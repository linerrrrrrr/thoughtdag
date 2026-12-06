import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { DocxPreviewTable } from './docx-preview-tables';

interface PreviewBlock { start: number; end: number; table?: DocxPreviewTable }
const markdownParser = unified().use(remarkParse).use(remarkGfm);

// Leave Markdown paragraphs, lists and tables intact. Native table row groups
// can be windowed independently once every vertical merge in the group ends.
function previewBlocks(text: string, tables: DocxPreviewTable[] | undefined, markdown: boolean) {
  const blocks: PreviewBlock[] = [];
  if (markdown) {
    // For rich Markdown, use real top-level boundaries so a blank line inside
    // a list or fenced block never changes its meaning at a viewport edge.
    if (/^(?:[ \t]|[#>|~`*+_-]|\d+[.)]\s)/m.test(text)) {
      for (const node of markdownParser.parse(text).children) {
        const start = node.position?.start.offset, end = node.position?.end.offset;
        if (start !== undefined && end !== undefined) blocks.push({ start, end });
      }
    } else {
      let start = 0;
      for (const separator of text.matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)) {
        if (separator.index > start) blocks.push({ start, end: separator.index });
        start = separator.index + separator[0].length;
      }
      if (start < text.length) blocks.push({ start, end: text.length });
    }
    return blocks;
  }
  function plain(from: number, end: number) {
    while (from < end) {
      const newline = text.indexOf('\n', from);
      const lineEnd = newline >= 0 && newline < end ? newline + 1 : end;
      while (from < lineEnd) {
        let to = Math.min(from + 1000, lineEnd);
        if (to < lineEnd) {
          const space = text.slice(from, to).lastIndexOf(' ');
          if (space >= 0) to = from + space + 1;
        }
        blocks.push({ start: from, end: to });
        from = to;
      }
    }
  }
  let start = 0;
  for (const table of tables ?? []) {
    plain(start, table.start);
    let firstRow = 0, mergeEnd = 0;
    for (let i = 0; i < table.rows.length; i++) {
      const row = table.rows[i];
      for (const cell of row) mergeEnd = Math.max(mergeEnd, i + (cell.rowSpan ?? 1));
      if (i + 1 !== table.rows.length && (i + 1 < mergeEnd || i - firstRow < 7)) continue;
      const rows = table.rows.slice(firstRow, i + 1);
      const from = rows[0][0]?.start ?? table.start;
      const to = row.at(-1)?.end ?? table.end;
      blocks.push({ start: from, end: to, table: { start: from, end: to, rows } });
      firstRow = i + 1;
    }
    start = table.end;
  }
  plain(start, text.length);
  return blocks;
}

function lowerBound(count: number, before: (index: number) => boolean) {
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Two spacers represent offscreen content. Measurements are in local CSS
 * pixels so canvas transforms never change the stored height of a block. */
export function useDocxPreviewBlocks(text: string, tables: DocxPreviewTable[] | undefined, markdown: boolean,
  viewport: RefObject<HTMLDivElement | null>, list: RefObject<HTMLDivElement | null>, requestedOffset?: number, requestedLength = 1) {
  const blocks = useMemo(() => previewBlocks(text, tables, markdown), [text, tables, markdown]);
  const [window, setWindow] = useState({ first: 0, end: 1, before: 0, after: 0 });
  const measure = useRef<() => void>(undefined);
  const request = useRef({ offset: requestedOffset, length: requestedLength });
  useLayoutEffect(() => {
    request.current = { offset: requestedOffset, length: requestedLength };
    measure.current?.();
  }, [requestedOffset, requestedLength]);
  useLayoutEffect(() => {
    const view = viewport.current, body = list.current;
    if (!view || !body || !blocks.length) return;
    const heights = new Map<number, number>();
    let offsets: number[] = [];
    let width = 0, line = 0, frame = 0, clipTop = 0, clipBottom = 1;
    const refresh = () => {
      const css = getComputedStyle(body);
      const lineHeight = parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.4;
      if (!body.clientWidth || !Number.isFinite(lineHeight) || lineHeight <= 0) return;
      const resized = body.clientWidth !== width || line !== lineHeight;
      if (resized) { heights.clear(); width = body.clientWidth; line = lineHeight; }
      let changed = resized || !offsets.length;
      for (const el of body.querySelectorAll<HTMLElement>(':scope > [data-docx-block]')) {
        const index = Number(el.dataset.docxBlock);
        if (heights.get(index) !== el.offsetHeight) { heights.set(index, el.offsetHeight); changed = true; }
      }
      if (changed) {
        const columns = Math.max(1, width / (parseFloat(css.fontSize) * .65));
        offsets = [0];
        for (const [i, block] of blocks.entries()) {
          const estimate = line * Math.max(1, Math.ceil((block.end - block.start) / columns), block.table?.rows.length ?? 0);
          offsets.push(offsets[i] + (heights.get(i) ?? estimate));
        }
      }
      const rect = view.getBoundingClientRect();
      if (!rect.height) return;
      const scale = view.offsetHeight / rect.height;
      const origin = (rect.top - body.getBoundingClientRect().top) * scale;
      let first = lowerBound(blocks.length, i => offsets[i + 1] <= origin + view.clientHeight * clipTop);
      let end = clipBottom > clipTop ? lowerBound(blocks.length, i => offsets[i] < origin + view.clientHeight * clipBottom) : first;
      const { offset, length } = request.current;
      if (offset !== undefined && clipBottom > clipTop) {
        const target = Math.min(blocks.length - 1, lowerBound(blocks.length, i => blocks[i].end <= offset));
        const targetEnd = lowerBound(blocks.length, i => blocks[i].start < offset + Math.max(1, length));
        if (target < first || target >= end) { first = target; end = targetEnd; }
        else end = Math.max(end, targetEnd);
      }
      const before = offsets[first], after = offsets[blocks.length] - offsets[end];
      setWindow(old => old.first === first && old.end === end && old.before === before && old.after === after
        ? old : { first, end, before, after });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; refresh(); }); };
    measure.current = schedule;
    const observer = new ResizeObserver(schedule);
    observer.observe(view); observer.observe(body);
    const visibility = new IntersectionObserver(([entry]) => {
      const rect = entry.boundingClientRect;
      if (!rect.height) return;
      clipTop = entry.isIntersecting ? (entry.intersectionRect.top - rect.top) / rect.height : 0;
      clipBottom = entry.isIntersecting ? (entry.intersectionRect.bottom - rect.top) / rect.height : 0;
      schedule();
    }, { threshold: Array.from({ length: 51 }, (_, index) => index / 50) });
    visibility.observe(view);
    view.addEventListener('scroll', schedule, { passive: true });
    refresh();
    return () => {
      measure.current = undefined;
      cancelAnimationFrame(frame); observer.disconnect(); visibility.disconnect(); view.removeEventListener('scroll', schedule);
    };
  }, [blocks, viewport, list]);
  useLayoutEffect(() => { measure.current?.(); }, [window.first, window.end, blocks]);
  return blocks.length ? { blocks, ...window } : { blocks, first: 0, end: 0, before: 0, after: 0 };
}
