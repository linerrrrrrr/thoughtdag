/** A document address and the position of its line inside the local reading
 * viewport. Only the address survives independently of the layout. */
export interface ViewportAnchor<T> { target: T; x: number; y: number }
type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

export function viewportAnchor<T>(view: HTMLElement, target: T, rect: Box): ViewportAnchor<T> {
  const box = view.getBoundingClientRect();
  return { target, x: (rect.left - box.left) / box.width, y: (rect.top + rect.height / 2 - box.top) / box.height };
}

/** DOM/native rects are client coordinates; scroll offsets are layout units.
 * Derive the effective transform from the scroll owner exactly once. */
export function alignViewportAnchor(view: HTMLElement, rect: Box, anchor: { x?: number; y: number }) {
  const box = view.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const dy = (rect.top + rect.height / 2 - box.top - anchor.y * box.height) * view.offsetHeight / box.height;
  if (Math.abs(dy) > 0.5) view.scrollTop += dy;
  if (anchor.x !== undefined && view.scrollWidth > view.clientWidth) {
    const dx = (rect.left - box.left - anchor.x * box.width) * view.offsetWidth / box.width;
    if (Math.abs(dx) > 0.5) view.scrollLeft += dx;
  }
}

export function characterRect(node: Text, offset: number) {
  const range = node.ownerDocument.createRange();
  const start = Math.max(0, Math.min(offset, node.length - 1));
  range.setStart(node, start);
  range.setEnd(node, Math.min(start + 1, node.length));
  return range.getBoundingClientRect();
}

export function readingScrollport(element: HTMLElement) {
  let nearest: HTMLElement | undefined;
  for (let el: HTMLElement | null = element; el && el !== document.body; el = el.parentElement) {
    if (!/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) continue;
    nearest ??= el;
    if (el.scrollHeight > el.clientHeight + 1) return el;
  }
  return nearest ?? element;
}

/** Preserve a point through a replacement, including reverting a retained
 * draft. A point inside a changed region requires unique surviving context. */
export function mapTextOffset(before: string, after: string, offset: number): number | undefined {
  if (before === after) return offset;
  let prefix = 0, suffix = 0;
  const end = Math.min(before.length, after.length);
  while (prefix < end && before[prefix] === after[prefix]) prefix++;
  while (suffix < end - prefix && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
  if (offset >= before.length - suffix) return offset + after.length - before.length;
  if (offset < prefix) return offset;
  const from = Math.max(0, offset - 24);
  const quote = before.slice(from, offset + 24);
  const found = quote && after.indexOf(quote);
  if (typeof found === 'number' && found >= 0 && after.indexOf(quote, found + 1) < 0) return found + offset - from;
  return undefined;
}
