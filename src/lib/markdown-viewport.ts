import { alignViewportAnchor, characterRect, mapTextOffset, readingScrollport, viewportAnchor, type ViewportAnchor } from './viewport-anchor';

type SourcePoint = { source: string; offset: number };
export type MarkdownBookmark = ViewportAnchor<SourcePoint>;

interface SavedLine { offset: number; text: string; before: number; x: number; y: number }
const readingMemory = new Map<string, SavedLine>();

export function rememberMarkdownLine(key: string, bookmark: MarkdownBookmark) {
  const { source, offset } = bookmark.target;
  const start = Math.max(0, offset - 32);
  readingMemory.delete(key);
  readingMemory.set(key, { offset, before: offset - start, text: source.slice(start, offset + 48), x: bookmark.x, y: bookmark.y });
  if (readingMemory.size > 64) readingMemory.delete(readingMemory.keys().next().value!);
}

export function rememberedMarkdownLine(key: string, source: string): MarkdownBookmark | undefined {
  const saved = readingMemory.get(key);
  if (!saved?.text) return;
  let offset = saved.offset;
  if (!source.startsWith(saved.text, offset - saved.before)) {
    const start = source.indexOf(saved.text);
    if (start < 0 || source.indexOf(saved.text, start + 1) >= 0) return;
    offset = start + saved.before;
  }
  return { x: saved.x, y: saved.y, target: { source, offset } };
}

export type ReadingPoint = { x: number; y: number; afterText?: boolean };

function bounds(element: HTMLElement) {
  const [start, end] = element.dataset.mdSource!.split(' ').map(Number);
  const base = Number(element.closest<HTMLElement>('[data-md-base]')?.dataset.mdBase ?? 0);
  return { start: start + base, end: end + base };
}

/** Resolve literal text only within its AST element. Generated labels, math
 * and folded content fall back to the enclosing syntax's original bounds. */
function literalRuns(block: HTMLElement, source: string) {
  const { start, end } = bounds(block);
  const runs: { node: Text; start: number; end: number; positions?: number[] }[] = [];
  if (block.classList.contains('docx-preview-plain') && block.childNodes.length === 1 &&
    block.firstChild instanceof Text && block.firstChild.length === end - start) {
    runs.push({ node: block.firstChild, start, end });
    return runs;
  }
  const sourceBlock = source.slice(start, end);
  let cursor = start;
  for (const child of block.childNodes) visit(child, end);
  return runs;
  function visit(child: Node, limit: number) {
    if (child instanceof Text) {
      if (!child.length) return;
      const local = sourceBlock.indexOf(child.data, cursor - start);
      const offset = start + local;
      if (local >= 0 && offset + child.length <= limit) {
        runs.push({ node: child, start: offset, end: offset + child.length });
        cursor = offset + child.length;
      } else {
        // CommonMark escapes, character references and CRLF reduce the raw
        // length inside an otherwise literal text node.
        const raw = source.slice(cursor, limit);
        if (!/[\\&\r]/.test(raw)) return;
        let decoded = '';
        const positions: number[] = [];
        for (let i = 0; i < raw.length;) {
          const from = i;
          let value = raw[i++];
          if (value === '\\' && /[!-/:-@[-\x60{-~]/.test(raw[i] ?? '')) value = raw[i++];
          else if (value === '\r' && raw[i] === '\n') { value = '\n'; i++; }
          else if (value === '&') {
            const entity = /^&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z]\w*);/.exec(raw.slice(from, from + 48))?.[0];
            if (entity) {
              value = new DOMParser().parseFromString(entity, 'text/html').body.textContent ?? entity;
              i = from + entity.length;
            }
          }
          for (let j = 0; j < value.length; j++) positions.push(cursor + from);
          decoded += value;
        }
        const from = decoded.indexOf(child.data);
        if (from < 0) return;
        positions.push(limit);
        const mapping = positions.slice(from, from + child.length + 1);
        runs.push({ node: child, start: mapping[0], end: mapping[child.length], positions: mapping });
        cursor = mapping[child.length];
      }
    } else if (child instanceof HTMLElement && !child.matches('button, [hidden], .katex-mathml')) {
      const nested = child.dataset.mdSource && bounds(child);
      if (nested) cursor = nested.start;
      for (const part of child.childNodes) visit(part, nested ? nested.end : limit);
      if (nested) cursor = nested.end;
    }
  }
}

function caretAt(x: number, y: number) {
  const hit = document.caretPositionFromPoint?.(x, y);
  if (hit) return hit;
  const range = document.caretRangeFromPoint?.(x, y);
  return range && { offsetNode: range.startContainer, offset: range.startOffset };
}

function renderedPoint(scope: HTMLElement, source: string, x: number, y: number) {
  const hit = caretAt(x, y);
  const text = hit?.offsetNode;
  const block = text?.parentElement?.closest<HTMLElement>('[data-md-source]')
    ?? document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-md-source]');
  if (!block || !scope.contains(block)) return;
  const run = text instanceof Text && literalRuns(block, source).find(run => run.node === text);
  if (run && hit) return { offset: run.positions?.[hit.offset] ?? run.start + hit.offset, rect: characterRect(run.node, hit.offset) };
  return { offset: bounds(block).start, rect: block.getBoundingClientRect() };
}

export function renderedRect(scope: HTMLElement, source: string, offset: number, exact = false) {
  let block: HTMLElement | undefined;
  for (const el of scope.querySelectorAll<HTMLElement>('[data-md-source]')) {
    const { start, end } = bounds(el);
    if (start > offset) { block ??= el; break; }
    if (offset < end || (offset === source.length && offset === end)) block = el;
  }
  if (!block) return;
  const runs = literalRuns(block, source);
  const run = exact ? runs.find(r => r.start <= offset && offset < r.end)
    : runs.find(r => offset < r.end) ?? runs.at(-1);
  if (exact && !run) return;
  if (!run) return block.getBoundingClientRect();
  const index = run.positions?.findIndex(pos => pos >= offset);
  return characterRect(run.node, index === undefined ? offset - run.start : index < 0 ? run.node.length : index);
}

/** Textarea contents have no public DOM Range. A short-lived mirror uses its
 * actual wrap width and typography, in the same transformed ancestor. */
function textareaRect(input: HTMLTextAreaElement, offset: number) {
  const css = getComputedStyle(input);
  const mirror = document.createElement('div');
  mirror.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;box-sizing:border-box;margin:0;border:0;height:auto;max-height:none;min-height:0';
  for (const prop of ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'word-spacing', 'white-space', 'overflow-wrap', 'word-break', 'tab-size', 'padding', 'direction', 'text-indent', 'text-align']) {
    mirror.style.setProperty(prop, css.getPropertyValue(prop));
  }
  mirror.style.width = input.clientWidth + 'px';
  const text = document.createTextNode(input.value + '\u200b');
  mirror.append(text);
  input.after(mirror);
  try {
    const line = characterRect(text, offset), origin = mirror.getBoundingClientRect(), box = input.getBoundingClientRect();
    const scale = box.width / input.offsetWidth || 1;
    return { left: box.left + line.left - origin.left, width: line.width, height: line.height,
      top: box.top + line.top - origin.top + (input.clientTop - input.scrollTop) * scale };
  } finally { mirror.remove(); }
}

export function captureMarkdown(scope: HTMLElement, source: string, point?: ReadingPoint, preferredY?: number): MarkdownBookmark | undefined {
  const view = readingScrollport(scope);
  const box = view.getBoundingClientRect(), content = scope.getBoundingClientRect();
  if (!box.height || !box.width) return;
  if (point?.afterText) return { target: { source, offset: source.length }, x: 0, y: 1 };
  const left = Math.max(0, box.left, content.left), right = Math.min(innerWidth, box.right, content.right);
  const top = Math.max(0, box.top, content.top), bottom = Math.min(innerHeight, box.bottom, content.bottom);
  if (right <= left || bottom <= top) return;
  const fallback = { x: Math.min(right - 1, left + 12), y: Math.min(bottom - 1, Math.max(top + 1,
    preferredY === undefined ? top + 12 : box.top + preferredY * box.height)) };
  for (const probe of [point, fallback, { ...fallback, y: Math.min(bottom - 1, fallback.y + 12) }]) {
    if (!probe) continue;
    if (scope instanceof HTMLTextAreaElement) {
      const hit = caretAt(probe.x, probe.y);
      if (hit?.offsetNode === scope) return viewportAnchor(view, { source, offset: hit.offset }, textareaRect(scope, hit.offset));
    } else {
      const hit = renderedPoint(scope, source, probe.x, probe.y);
      if (hit && hit.rect.bottom > top && hit.rect.top < bottom) return viewportAnchor(view, { source, offset: hit.offset }, hit.rect);
    }
  }
}

export function restoreMarkdown(scope: HTMLElement, source: string, anchor: MarkdownBookmark, select: boolean) {
  const offset = mapTextOffset(anchor.target.source, source, anchor.target.offset);
  if (offset === undefined) return false;
  const view = readingScrollport(scope);
  const input = scope instanceof HTMLTextAreaElement ? scope : undefined;
  if (input && select) input.setSelectionRange(offset, offset);
  const rect = input ? textareaRect(input, offset) : renderedRect(scope, source, offset);
  if (rect) alignViewportAnchor(view, rect, { y: Math.max(0, Math.min(1, anchor.y)) });
  return !!rect;
}
