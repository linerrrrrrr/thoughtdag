import { fmt, type MessageKey } from '../../i18n';
import { ink, lineage, type ChapterCut, type ChapterTree, type Run } from '../../lib/structure/allocation';
import type { Passage } from '../../lib/structure/model';
import { boundary, rowAt, sourceLine, type ReadingSurface } from '../../lib/structure/surface';
import { visibleOwner } from '../../lib/structure/tree-layout';

export function rangeLabel(view: ReadingSurface, range: Passage, t: (key: MessageKey) => string) {
  const first = sourceLine(view, range.start), last = sourceLine(view, range.end - 1);
  if (!first || !last) return '';
  if (first.page) {
    const a = rowAt(view.pages, boundary(view, range.start).y) + 1;
    const b = rowAt(view.pages, boundary(view, range.end).y - .01) + 1;
    return a === b ? fmt(t('structure.page'), { n: a }) : fmt(t('structure.pages'), { a, b });
  }
  const end = last.paragraphEnd ?? last.paragraph;
  return first.paragraph === end ? fmt(t('structure.paragraph'), { n: first.paragraph + 1 })
    : fmt(t('structure.paragraphs'), { a: first.paragraph + 1, b: end + 1 });
}

export function expandPath(tree: ChapterTree, open: Set<string>, id: string, includeSelf = false) {
  const path = lineage(tree, id);
  if (!includeSelf) path.pop();
  if (path.every(key => open.has(key))) return open;
  return new Set([...open, ...path]);
}

export function initialBranches(tree: ChapterTree, selection?: string) {
  const open = new Set<string>();
  if (selection) return expandPath(tree, open, selection);
  // Start with a representative path through the document, keeping all siblings reachable.
  let level = tree.roots;
  for (let depth = 0; depth < 8; depth++) {
    const groups = level.filter(id => tree.nodes.get(id)!.children.length);
    if (!groups.length) break;
    if (level.length <= 4 && level.every(id => !tree.nodes.get(id)!.children.some(child => tree.nodes.get(child)!.children.length))
      && level.reduce((n, id) => n + tree.nodes.get(id)!.children.length, 0) < 10) {
      for (const id of groups) open.add(id);
      break;
    }
    open.add(groups[0]);
    level = tree.nodes.get(groups[0])!.children;
  }
  return open;
}

export function sceneFor(tree: ChapterTree, open: Set<string>, cut?: ChapterCut) {
  const expanded = cut ? expandPath(tree, open, cut.id) : open;
  const colors = new Map<string, string>();
  for (const row of tree.nodes.values()) colors.set(row.id, row.id === cut?.id ? '#da661e' : ink(row.swatch));
  const bands: Run[] = [];
  for (const r of tree.runs) {
    const id = visibleOwner(tree, expanded, r.id);
    const last = bands.at(-1);
    if (last?.id === id && last.end === r.start) last.end = r.end;
    else bands.push({ ...r, id });
  }
  return { tree, open: expanded, colors, bands, cut };
}

export type Scene = ReturnType<typeof sceneFor>;
