import { compact } from './model';

type Span = { node: Text; start: number; end: number };

function index(root: Element, collapse: boolean) {
  const entries: Span[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    if (node.parentElement?.closest('button,input,textarea,select,script,style,[hidden],.katex-mathml')) continue;
    const part = collapse ? compact(node.data) : node.data;
    if (!part) continue;
    entries.push({ node, start: text.length, end: text.length + part.length });
    text += part;
  }
  const offset = (entry: Span, i: number) => {
    if (!collapse) return i - entry.start;
    let j = entry.start;
    for (let k = 0; k < entry.node.length; k++) {
      if (!/\s/.test(entry.node.data[k]) && j++ === i) return k;
    }
    return entry.node.length;
  };
  const slice = (a: number, b: number) => {
    const first = entries.find(chunk => chunk.start <= a && chunk.end > a);
    const last = entries.find(chunk => chunk.start < b && chunk.end >= b);
    if (!first || !last || a >= b) return;
    const range = root.ownerDocument.createRange();
    range.setStart(first.node, offset(first, a));
    range.setEnd(last.node, offset(last, b - 1) + 1);
    return range;
  };
  return { text, entries, slice };
}

/** PDF text items can break at each glyph. Match across spans and retain the
 * exact occurrence, falling back only when the quotation is unique. */
export function readingRange(root: Element, passage: string, localOffset?: number) {
  const needle = compact(passage);
  if (!needle) return;
  const { text, slice } = index(root, true);
  let start = localOffset;
  if (start === undefined || start < 0 || !text.startsWith(needle, start)) {
    start = text.indexOf(needle);
    if (start < 0 || text.indexOf(needle, start + 1) >= 0) return;
  }
  return slice(start, start + needle.length);
}

const segmenters = new Map<'word' | 'sentence', Intl.Segmenter>();
export function pointRange(event: MouseEvent, root: Element, wholeSentence: boolean) {
  const doc = root.ownerDocument;
  const caret = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = caret?.startContainer;
  if (!caret || !(node instanceof Text) || !node.length || !root.contains(node)) return;
  const block = node.parentElement?.closest('p,li,pre,h1,h2,h3,h4,h5,h6,td,th');
  const { text, entries, slice } = index(block && root.contains(block) ? block : root, false);
  const entry = entries.find(chunk => chunk.node === node);
  if (!entry) return;
  const pos = entry.start + caret.startOffset;
  const granularity = wholeSentence ? 'sentence' : 'word';
  let segmenter = segmenters.get(granularity);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(undefined, { granularity });
    segmenters.set(granularity, segmenter);
  }
  const segments = segmenter.segment(text);
  for (const i of [pos, pos - 1]) {
    const segment = segments.containing(i);
    if (!segment || !segment.segment.trim()) continue;
    const range = slice(segment.index, segment.index + segment.segment.length);
    if (range && [...range.getClientRects()].some(box => event.clientX >= box.left - 1 && event.clientX <= box.right + 1
      && event.clientY >= box.top - 2 && event.clientY <= box.bottom + 2)) return range;
  }
}
