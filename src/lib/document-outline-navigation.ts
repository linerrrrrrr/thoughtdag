import type { OverviewRulerMark } from './overview-ruler';
import { fuzzyHighlightRegex } from './highlight-match';
import { markdownLabel } from './ruler-chapters';
import { highlightedTextRuns, indexHighlightedPassages } from './highlight-navigation';
import { mapDocumentTextOffset, validDocumentTextOffset } from './document-anchor-offset';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { unified } from 'unified';

const parser = unified().use(remarkParse).use(remarkGfm);
const normalized = (text: string) => markdownLabel(text).replace(/\s+/g, ' ').trim();

/** Locate a saved paragraph in a different text projection. Ordinal fallback is
 * allowed only when the count of whole-paragraph matches still agrees. */
export function projectedDocumentChapterOffset(source: string, mark: OverviewRulerMark, sourceKey?: string): number | undefined {
  const anchor = mark.documentAnchor;
  if (!anchor?.text.trim()) return;
  if (sourceKey && anchor.sourceKey && sourceKey !== anchor.sourceKey) return;
  const offset = anchor.offset ?? 0;
  if (!validDocumentTextOffset(anchor.text, offset)) return;
  const pattern = fuzzyHighlightRegex(anchor.text);
  if (!pattern) return;
  const matches: { start: number; end: number }[] = [];
  // Import previews use Markdown, while saved native previews use plain text.
  // AST boundaries account for heading prefixes and inline emphasis without
  // treating an occurrence in a paragraph as the heading itself.
  const needle = normalized(anchor.text);
  const bom = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (const block of parser.parse(source.slice(bom)).children) {
    const start = block.position?.start.offset, end = block.position?.end.offset;
    if (start === undefined || end === undefined || normalized(source.slice(start + bom, end + bom)) !== needle) continue;
    matches.push({ start: start + bom, end: end + bom });
  }
  if (!matches.length) for (const match of source.matchAll(pattern)) {
    const start = match.index, end = start + match[0].length;
    const before = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
    const newline = source.indexOf('\n', end);
    const after = source.slice(end, newline < 0 ? source.length : newline);
    if (before.trim() || after.trim()) continue;
    matches.push({ start, end });
  }
  const address = (match: typeof matches[number] | undefined) => {
    if (!match) return;
    if (!offset) return match.start;
    const mapped = mapDocumentTextOffset(anchor.text, source.slice(match.start, match.end), offset);
    return mapped === undefined ? undefined : match.start + mapped;
  };
  if (matches.length === 1 && (anchor.occurrences ?? 1) === 1) return address(matches[0]);
  const prefix = normalized(anchor.prefix ?? ''), suffix = normalized(anchor.suffix ?? '');
  const contextual = matches.filter(match => (!prefix || normalized(source.slice(Math.max(0, match.start - 500), match.start)).endsWith(prefix))
    && (!suffix || normalized(source.slice(match.end, match.end + 500)).startsWith(suffix)));
  if ((prefix || suffix) && contextual.length === 1) return address(contextual[0]);
  if (offset) return;
  if (matches.length === anchor.occurrences) return address(matches[anchor.occurrence ?? 0]);
}

/** Whole blocks provide disambiguation; the rendered reader may remove inline
 * Markdown syntax. Never use a user-renamed title as the original destination. */
export function findDocumentChapterPassage(scopes: Iterable<HTMLElement>, mark: OverviewRulerMark, sourceKey?: string): Range | null {
  const anchor = mark.documentAnchor;
  if (!anchor) return null;
  if (sourceKey && anchor.sourceKey && sourceKey !== anchor.sourceKey) return null;
  const offset = anchor.offset ?? 0;
  if (!validDocumentTextOffset(anchor.text, offset)) return null;
  const supplied = [...new Set(scopes)];
  const hosts = supplied.filter(host => !supplied.some(other => other !== host && other.contains(host)));
  const rendered = markdownLabel(anchor.text);
  const sourceHeading = parser.parse(anchor.text).children[0];
  const sourceDepth = sourceHeading?.type === 'heading' ? sourceHeading.depth : undefined;
  // Plain-text attachments use PRE for their entire readable body. The
  // highlighter excludes code by default, but document anchors can address it.
  const all = (needle: string) => [...indexHighlightedPassages(hosts, { includePre: true })(needle)].filter(range => {
    const parent = range.startContainer.parentElement;
    const block = parent?.closest('p, h1, h2, h3, h4, h5, h6, li, td, th, pre')
      ?? hosts.find(host => host.contains(range.startContainer));
    if (!block) return false;
    if (sourceDepth && /^H[1-6]$/.test(block.tagName) && block.tagName !== `H${sourceDepth}`) return false;
    const before = range.cloneRange(), after = range.cloneRange();
    before.selectNodeContents(block); before.setEnd(range.startContainer, range.startOffset);
    after.selectNodeContents(block); after.setStart(range.endContainer, range.endOffset);
    return !before.toString().split('\n').at(-1)?.trim() && !after.toString().split('\n')[0].trim();
  });
  let matches = all(anchor.text);
  if (!matches.length && rendered !== anchor.text) matches = all(rendered);
  const address = (range: Range | undefined): Range | null => {
    if (!range || !offset) return range ?? null;
    const runs = highlightedTextRuns(range, true);
    const text = runs.map(run => run.text.data.slice(run.from, run.to)).join('');
    let at = mapDocumentTextOffset(anchor.text, text, offset);
    if (at === undefined) return null;
    for (const run of runs) {
      const length = run.to - run.from;
      if (at < length) {
        const start = run.from + at;
        const target = run.text.ownerDocument.createRange();
        target.setStart(run.text, start);
        target.setEnd(run.text, Math.min(run.to, start + (run.text.data.codePointAt(start)! > 0xffff ? 2 : 1)));
        return target;
      }
      at -= length;
    }
    return null;
  };
  const prefix = (anchor.prefix ?? '').replace(/\s+/g, ' ').trim();
  const suffix = (anchor.suffix ?? '').replace(/\s+/g, ' ').trim();
  if (prefix || suffix) {
    const contextual = matches.filter(range => {
      const host = hosts.find(scope => scope.contains(range.startContainer) && scope.contains(range.endContainer));
      if (!host) return false;
      const before = range.cloneRange(), after = range.cloneRange();
      before.selectNodeContents(host); before.setEnd(range.startContainer, range.startOffset);
      after.selectNodeContents(host); after.setStart(range.endContainer, range.endOffset);
      return (!prefix || normalized(before.toString().slice(-500)).endsWith(normalized(prefix)))
        && (!suffix || normalized(after.toString().slice(0, 500)).startsWith(normalized(suffix)));
    });
    if (contextual.length === 1) return address(contextual[0]);
  }
  if (offset && matches.length > 1) return null;
  if (matches.length === (anchor.occurrences ?? 1)) return address(matches[anchor.occurrence ?? 0]);
  return null;
}
