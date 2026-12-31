import type { Attachment, ResponseMedia, ThoughtData } from '../types';
import { videoType } from './video';
import { generateId } from '../utils';

export interface TodoReference {
  fileId: string;
  label?: string;
  page?: number;
  seconds?: number;
}
export interface TodoItem {
  id: string;
  title: string;
  done: boolean;
  detail?: string;
  caption?: string;
  refs?: TodoReference[];
}
export interface TodoGroup {
  id: string;
  title: string;
  items: TodoItem[];
  folded?: boolean;
}
export type TodoPane = 'files' | 'talk' | 'list';
export type TodoOperation = 'generate' | 'modify';
export type TodoTarget = { kind: 'list'; operation?: TodoOperation } | { kind: 'group' | 'item'; id: string };

/** Older list commands inferred their action from the list. New commands are explicit. */
export function todoOperation(target?: TodoTarget) {
  return target?.kind === 'list' ? target.operation : target ? 'modify' : undefined;
}
export interface TodoDraft {
  id: string;
  files: string[];
  parents: string[];
  throughId?: string;
  target?: TodoTarget;
  hidden?: boolean;
  title?: string;
  groups: TodoGroup[];
  base: number;
}
export interface TodoAnswer extends ResponseMedia {
  id: string;
  question: string;
  answer: string;
  reasoning?: string;
  model?: string;
  edited?: boolean;
  files: string[];
  /** Only turns explicitly sent as context belong to this version. */
  parents: string[];
  scope?: string;
  command?: TodoTarget;
  commandLabel?: string;
}
export interface TodoTurn {
  id: string;
  versions: TodoAnswer[];
  index: number;
}
export interface TodoDocument {
  groups: TodoGroup[];
  turns: TodoTurn[];
  revision: number;
  model?: string;
  stacked?: boolean;
  draft?: TodoDraft;
  folded?: TodoPane[];
}

export function emptyTodo(): TodoDocument {
  return { groups: [], turns: [], revision: 0 };
}

export function todoFile(file: Pick<Attachment, 'name' | 'type'>) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name) || !!videoType(file);
}

/** Attach once on a whole-file connection. Edge removal never rewrites the list. */
export function addTodoFiles(data: ThoughtData, files: readonly Attachment[]): ThoughtData {
  if (data.stepKind !== 'todo') return data;
  const ids = new Set(data.attachments.map(file => file.id));
  const added = files.filter(file => {
    if (!todoFile(file) || ids.has(file.id) || file.isExtracting) return false;
    ids.add(file.id);
    return true;
  });
  return added.length ? { ...data, attachments: [...data.attachments, ...added] } : data;
}

export function todoText(groups: TodoGroup[]) {
  return groups.flatMap(group => [
    group.title && '## ' + group.title,
    ...group.items.map(item => (item.done ? '- [x] ' : '- [ ] ') + item.title),
  ]).filter(Boolean).join('\n');
}

export function sameSources(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every(id => b.includes(id));
}

export function earlierAnswers(doc: TodoDocument, files: string[], beforeId?: string) {
  const before = beforeId ? doc.turns.findIndex(turn => turn.id === beforeId) : doc.turns.length;
  const turns = doc.turns.slice(0, Math.max(0, before)).map(turn => turn.versions[turn.index]);
  // Adding another source keeps the preceding conversation. After removing a file
  // never silently forward messages that may contain its excerpts.
  const selected = new Set(files);
  return turns.filter(answer => answer && answer.files.every(id => selected.has(id)));
}

export function listAnswers(doc: TodoDocument, files: string[], throughId?: string) {
  if (!throughId) return earlierAnswers(doc, files);
  const end = doc.turns.findIndex(turn => turn.id === throughId);
  if (end === -1) return [];
  return earlierAnswers(doc, files, doc.turns[end + 1]?.id);
}

export function outdatedAnswer(doc: TodoDocument, turn: TodoTurn) {
  const answer = turn.versions[turn.index];
  const active = earlierAnswers(doc, answer.files, turn.id);
  return answer.parents.length !== active.length || answer.parents.some((id, i) => active[i]?.id !== id);
}

export function recordAnswer(doc: TodoDocument, answer: TodoAnswer, turnId?: string): TodoDocument {
  if (!turnId) return { ...doc, turns: [...doc.turns, { id: generateId(), versions: [answer], index: 0 }] };
  return { ...doc, turns: doc.turns.map(turn => turn.id !== turnId ? turn
    : { ...turn, versions: [...turn.versions, answer], index: turn.versions.length }) };
}

export function editGroups(doc: TodoDocument, groups: TodoGroup[]): TodoDocument {
  return { ...doc, groups, revision: doc.revision + 1 };
}

/** The draft is a working copy. It never changes progress or outgoing node text. */
export function draftState(doc: TodoDocument, files: string[]) {
  const draft = doc.draft;
  if (!draft) return 'none';
  if (draft.base !== doc.revision || !sameSources(draft.files, files)) return 'stale';
  const active = listAnswers(doc, files, draft.throughId);
  if (draft.parents.some((id, index) => id !== active[index]?.id)) return 'stale';
  return draft.parents.length === active.length ? 'ready' : 'continued';
}

export function saveTodoDraft(doc: TodoDocument, draft: TodoDraft): TodoDocument {
  return { ...doc, draft, folded: doc.folded?.filter(pane => pane !== 'list') };
}

/** A follow-up edits the visible working copy. Hidden and outdated drafts never become inputs. */
export function workingTodoGroups(doc: TodoDocument, files: string[]) {
  return doc.draft && !doc.draft.hidden && draftState(doc, files) !== 'stale' ? doc.draft.groups : doc.groups;
}

export function todoTargetRow(groups: TodoGroup[], target?: TodoTarget) {
  if (!target || target.kind === 'list') return;
  if (target.kind === 'group') return groups.find(group => group.id === target.id);
  return groups.flatMap(group => group.items).find(item => item.id === target.id);
}

export function canReviseTodo(groups: TodoGroup[], target: TodoTarget) {
  if (target.kind === 'list') return target.operation !== 'modify' || groups.length > 0;
  const row = todoTargetRow(groups, target);
  return !!row && (!('done' in row) || !row.done);
}

/** Use identity for edits and relative order for moves. New inserts do not move existing tasks. */
export function todoRevisions(before: TodoGroup[], after: TodoGroup[]) {
  const changes: { id: string; from: string; to: string; detail?: boolean; moved?: boolean;
    positions?: { from: number; to: number } }[] = [];
  const existing = new Map(before.flatMap(group => group.items.map(item => [item.id, { item, group }] as const)));
  const current = new Set(after.flatMap(group => group.items.map(item => item.id)));
  const previousGroups = new Map(before.map(group => [group.id, group]));
  const retainedGroups = new Set(after.map(group => group.id));
  const shared = before.filter(group => retainedGroups.has(group.id));
  let rank = 0;
  for (const [newIndex, group] of after.entries()) {
    const previous = previousGroups.get(group.id);
    if (previous) {
      const oldIndex = before.indexOf(previous);
      const moved = shared[rank++] !== previous && oldIndex !== newIndex;
      if (moved || previous.title !== group.title) changes.push({ id: group.id, from: previous.title, to: group.title,
        moved, positions: moved ? { from: oldIndex + 1, to: newIndex + 1 } : undefined });
    }
    const order = previous?.items.filter(item => current.has(item.id)).map(item => item.id) ?? [];
    let last = -1;
    for (const item of group.items) {
      const old = existing.get(item.id);
      if (!old) continue;
      const index = order.indexOf(item.id);
      const moved = old.group.id !== group.id || index < last;
      last = Math.max(last, index);
      const detail = old.item.detail !== item.detail || JSON.stringify(old.item.refs ?? []) !== JSON.stringify(item.refs ?? []);
      if (old.item.title !== item.title || moved || detail) {
        changes.push({ id: item.id, from: old.item.title, to: item.title, moved, detail });
      }
    }
  }
  return changes;
}

export function applyTodoDraft(doc: TodoDocument, draftId: string, files: string[]): TodoDocument {
  if (!doc.draft || doc.draft.id !== draftId || draftState(doc, files) === 'stale'
    || !doc.draft.groups.some(group => group.items.length)) return doc;
  return editGroups({ ...doc, draft: undefined }, doc.draft.groups);
}
