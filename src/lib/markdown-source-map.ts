import type { Element, Root } from 'hast';

export interface SourceChange { from: number; to: number; length: number }
export type RecordChanges = (changes: SourceChange[]) => void;

/** Replacements in one pass use that pass's input coordinates. Unchanged
 * text needs no entries, including documents without preprocessing. */
export function replaceOutsideCode(source: string, code: RegExp, pattern: RegExp,
  replace: (match: RegExpMatchArray) => string, record?: RecordChanges) {
  const changes: SourceChange[] = [];
  let result = '', offset = 0;
  for (const [i, part] of source.split(code).entries()) {
    let end = 0;
    if (i % 2 === 0) for (const match of part.matchAll(pattern)) {
      const value = replace(match);
      result += part.slice(end, match.index) + value;
      end = match.index! + match[0].length;
      if (record) changes.push({ from: offset + match.index!, to: offset + end, length: value.length });
    }
    result += part.slice(end);
    offset += part.length;
  }
  if (changes.length) record?.(changes);
  return result;
}

function indexPass(changes: SourceChange[]) {
  let shift = 0;
  return changes.map(({ from, to, length }) => {
    const start = from + shift;
    shift += length - (to - from);
    return { start, end: start + length, from, to, shift };
  });
}

function originalOffset(offset: number, passes: ReturnType<typeof indexPass>[], end: boolean) {
  for (let i = passes.length - 1; i >= 0; i--) {
    const changes = passes[i];
    let lo = 0, hi = changes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (changes[mid].start < offset) lo = mid + 1;
      else hi = mid;
    }
    const change = changes[lo - 1];
    if (change) offset = offset < change.end ? (end ? change.to : change.from) : offset - change.shift;
  }
  return offset;
}

/** Raw HTML is already sanitized. Math, highlighting and other presentation
 * plugins can add descendants without changing the enclosing source range. */
export function rehypeSourcePositions(passes: SourceChange[][]) {
  const index = passes.map(indexPass);
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      for (const node of parent.children) {
        if (node.type !== 'element') continue;
        const pos = node.position;
        if (pos?.start.offset !== undefined && pos.end.offset !== undefined) {
          node.properties.dataMdSource = originalOffset(pos.start.offset, index, false)
            + ' ' + originalOffset(pos.end.offset, index, true);
        }
        visit(node);
      }
    }
    visit(tree);
  };
}
