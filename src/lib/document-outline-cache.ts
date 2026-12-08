import type { Attachment } from '../types';
import { documentOutlineChapterRelocations, documentOutlineManagementRevision, documentOutlineSourceKey, isDocumentOutlineCurrent, reconcileDocumentChapters, validateDocumentChapters, type DocumentOutline } from './document-outline';

const pending = new Map<string, Promise<DocumentOutline>>();
// Local native parsing is serialized so loading a canvas does not decode every
// document concurrently. No model request is ever made by this migration.
let tail: Promise<unknown> = Promise.resolve();

export function savedDocumentOutline(attachment: Attachment): Promise<DocumentOutline> {
  if (isDocumentOutlineCurrent(attachment)) return Promise.resolve(attachment.documentOutline!);
  const key = `${attachment.id}:${documentOutlineSourceKey(attachment)}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const task = tail.catch(() => undefined).then(async () => {
    const { extractDocumentOutline } = await import('./document-outline-source');
    return extractDocumentOutline(attachment);
  });
  tail = task.catch(() => undefined);
  pending.set(key, task);
  void task.catch(() => { if (pending.get(key) === task) pending.delete(key); });
  // Keep a bounded result cache for cards which mount again after culling.
  if (pending.size > 24) pending.delete(pending.keys().next().value!);
  return task;
}

/** Rebase only verified anchors. If an edited boundary disappears, retain the
 * stale index for explicit review instead of silently moving an existing wire. */
export function refreshDocumentOutline(previous: DocumentOutline | undefined, next: DocumentOutline): DocumentOutline | undefined {
  if (!previous) return next;
  if (previous.managed && !previous.chapters.length) return { ...next, chapters: [], managed: true, model: previous.model,
    managementRevision: documentOutlineManagementRevision(previous) };
  const relocated = documentOutlineChapterRelocations(previous.chapters, previous.blocks, next.blocks);
  const preserved = [];
  for (const chapter of previous.chapters) {
    const nextChapter = relocated.get(chapter.id);
    if (!nextChapter) return;
    preserved.push(nextChapter);
  }
  if (previous.managed) {
    if (validateDocumentChapters(next.blocks, preserved).length) return;
    return { ...next, chapters: preserved, managed: true, model: previous.model,
      managementRevision: documentOutlineManagementRevision(previous) };
  }
  const saved = new Map(preserved.map(chapter => [chapter.id, chapter]));
  const chapters = reconcileDocumentChapters(previous.chapters, next.chapters, next.blocks, previous.blocks).map(chapter => {
    const old = saved.get(chapter.id);
    return old ? { ...chapter, id: old.id, enabled: old.enabled ?? chapter.enabled, hidden: old.hidden } : chapter;
  });
  if (validateDocumentChapters(next.blocks, chapters).length) return;
  return { ...next, chapters, model: previous.model, managed: previous.managed };
}
