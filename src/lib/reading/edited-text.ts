import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { isViewerMode } from '../viewer-mode';
import { isRulesNode } from '../agents/canvas-rule-source';
import { compact, findPassage, markRead, rebaseTextReads, recordKey, type ReadingSource, type ReadMark } from './model';
import { readingSource } from './sources';
import { selectionCheckpoint, updateRecord } from './records';

export type TextSelection = {
  text: string;
  before?: string;
  after?: string;
  ms: number;
  surface: NonNullable<ReadMark['surface']>;
};
export type DraftReads = Set<TextSelection & { at: number }>;

export function materialSource(nodeId: string, fileId?: string) {
  const { activeId, switching, projects } = useProjects.getState();
  if (isViewerMode || switching) return;
  const node = useStore.getState().nodes.find(n => n.id === nodeId);
  if (!node || node.data.archived || node.data.mindMap || isRulesNode(projects.find(p => p.id === activeId), nodeId, node.data)) return;
  if (fileId) {
    const file = node.data.attachments?.find(f => f.id === fileId);
    if (node.data.stepKind !== 'file' || !file || file.documentFrozen || file.opaqueFile) return;
    return readingSource(nodeId, node.data, file);
  }
  if (node.data.stepKind === 'markdown') return readingSource(nodeId, node.data);
}

/** Most saves have no reading history. Avoid indexing an untouched document. */
export function sourceBeforeSave(nodeId: string, fileId: string | undefined, pending?: DraftReads) {
  if (!pending?.size) {
    const prefix = JSON.stringify([nodeId, fileId ?? '']).slice(0, -1) + ',';
    if (!Object.keys(useStore.getState().readingRecords).some(key => key.startsWith(prefix))) return;
  }
  return materialSource(nodeId, fileId);
}

function locate(source: ReadingSource, selection: TextSelection) {
  const { text, before, after, ms, surface } = selection;
  const start = findPassage(source, text, undefined, before, after);
  if (start === undefined && !source.text.includes(compact(text))) return;
  return { text, start, ms, surface, kind: 'drag' as const };
}

/** A draft-only passage stays with its editing session until an explicit save.
 * Never include draft context in reading records or in a project backup. */
export function readEditedText(source: ReadingSource, selection: TextSelection, pending: DraftReads) {
  if (!compact(selection.text) || useStore.getState().readingRecords[recordKey(source)]?.paused) return;
  const mark = locate(source, selection);
  const at = Date.now();
  if (!mark) {
    const candidate = { ...selection, at };
    pending.add(candidate);
    return () => { pending.delete(candidate); };
  }
  const checkpoint = selectionCheckpoint(source);
  updateRecord(source, r => markRead(r, [mark], at));
  return checkpoint();
}

export function publishTextReads(before: ReadingSource | undefined, pending: DraftReads) {
  if (!before) return;
  const after = materialSource(before.nodeId, before.fileId);
  if (!after) return;
  const records = useStore.getState().readingRecords;
  const previous = records[recordKey(before)];
  if (!previous && !pending.size) return;
  updateRecord(after, current => {
    let next = previous && !records[recordKey(after)] ? rebaseTextReads(previous, before, after) : current;
    for (const candidate of pending) {
      const mark = locate(after, candidate);
      if (mark) next = markRead(next, [mark], candidate.at);
    }
    return next;
  });
  pending.clear();
}
