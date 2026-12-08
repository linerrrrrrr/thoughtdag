import { fuzzyHighlightRegex } from './highlight-match';
import { markdownLabel } from './ruler-chapters';

/** Reject malformed addresses before they reach a DOM or native text API. */
export function validDocumentTextOffset(text: string, offset: number): boolean {
  return Number.isInteger(offset) && offset >= 0 && offset <= text.length
    && !(offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
}

function whitespaceProjection(source: string) {
  let text = '';
  const positions: number[] = [];
  for (let index = 0; index < source.length; index++) {
    if (/\s/.test(source[index])) {
      if (!text || text.endsWith(' ')) continue;
      text += ' '; positions.push(index);
    } else { text += source[index]; positions.push(index); }
  }
  if (text.endsWith(' ')) { text = text.slice(0, -1); positions.pop(); }
  positions.push(source.length);
  return { text, positions };
}

function markdownPoint(source: string, offset: number): { text: string; offset: number } | undefined {
  let marker = '\uE000TDAGANCHOR\uE001';
  while (source.includes(marker)) marker += '\uE001';
  const text = markdownLabel(source);
  const inserted = markdownLabel(source.slice(0, offset) + marker + source.slice(offset));
  const at = inserted.indexOf(marker);
  // Inserting into syntax, a destination, an entity or folded content must not
  // manufacture a text address. The visible passage must remain identical.
  if (at < 0 || inserted.indexOf(marker, at + marker.length) >= 0
    || inserted.slice(0, at) + inserted.slice(at + marker.length) !== text) return;
  return { text, offset: at };
}

function searchableMarkdown(source: string) {
  let text = '';
  const positions: number[] = [];
  for (let index = 0; index < source.length; index++) {
    const original = index;
    if (source[index] === '\\' && /[!-/:-@[-`{-~]/.test(source[index + 1] ?? '')) index++;
    text += source[index]; positions.push(original);
  }
  return { text, positions };
}

/** Map only a verified complete passage. Different content and ambiguous
 * Markdown syntax fail instead of guessing a proportional or paragraph start. */
export function mapDocumentTextOffset(source: string, target: string, offset: number): number | undefined {
  if (!validDocumentTextOffset(source, offset)) return;
  if (source === target) return offset;
  const from = whitespaceProjection(source), to = whitespaceProjection(target);
  const point = from.positions.indexOf(offset);
  if (from.text === to.text && point >= 0) return to.positions[point];
  const rendered = markdownPoint(source, offset);
  if (rendered?.text === to.text) return to.positions[rendered.offset];
  const plain = point >= 0 ? { text: from.text, offset: point } : undefined;
  for (const projected of [plain, rendered]) {
    if (!projected || markdownLabel(target) !== projected.text) continue;
    if (projected.offset === projected.text.length) return target.length;
    if (/\s/.test(projected.text[projected.offset])) continue;
    const suffix = projected.text.slice(projected.offset);
    const pattern = fuzzyHighlightRegex(suffix);
    if (!pattern) continue;
    // DOCX's Markdown preview escapes literal punctuation, including in-word
    // underscores. Search that projection, then verify each original address.
    const searchable = searchableMarkdown(target);
    const candidates = new Set<number>();
    for (const match of searchable.text.matchAll(pattern)) {
      // The fuzzy pattern can include leading Markdown delimiters. Only a
      // literal character, escape or character-reference start is an address.
      for (let at = match.index; at < match.index + match[0].length; at++) {
        const original = searchable.positions[at];
        if (searchable.text[at] !== suffix[0] && target[original] !== '&') continue;
        const mapped = markdownPoint(target, original);
        if (mapped?.text === projected.text && mapped.offset === projected.offset) candidates.add(original);
        if (candidates.size > 1) return;
        if (mapped && mapped.offset > projected.offset) break;
      }
    }
    if (candidates.size === 1) return candidates.values().next().value;
  }
}
