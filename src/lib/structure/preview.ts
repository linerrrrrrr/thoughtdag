import { chapterTree, makeCut, type ChapterCut, type ChapterTree } from './allocation';
import { structureProblem } from './model';

// A drag is a transient partition. It never touches the saved document or the undo stack.
export function previewCut(tree: ChapterTree, cut?: ChapterCut) {
  if (!cut || cut.start === cut.end || !tree.index.body.slice(cut.start, cut.end).trim()) return tree;
  const next = makeCut(tree, { ...cut, title: cut.title.trim() || '…' });
  return structureProblem(next) ? tree : chapterTree(next);
}
