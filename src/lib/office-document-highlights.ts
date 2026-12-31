import type { Attachment, DocumentHighlight } from '../types';
import { docxReadingMetadata } from './document-highlights';
import { setDraftDocxHighlights } from './docx-highlight-drafts';
import type { OfficeDocumentSnapshot } from './office-document-client';

const sameMarks = (left: readonly DocumentHighlight[], right: readonly DocumentHighlight[]) =>
  JSON.stringify(left) === JSON.stringify(right);

export async function readDocxStory(content: string, previous: readonly DocumentHighlight[] = []) {
  let body = '';
  let headings: readonly { start: number; end: number }[] = [];
  let blocks: readonly { blockId: string; start: number; end: number }[] = [];
  const { documentHighlights: marks } = await docxReadingMetadata(content, previous, null, (text, titles, paragraphs) => {
    body = text;
    headings = titles;
    blocks = paragraphs;
  });
  return { body, headings, blocks, marks };
}

/** A service snapshot is a recoverable draft, not authority to change the
 * attachment. Share the existing live ruler overlay with the built-in editor. */
export function createOfficeHighlightIndex(attachment: Attachment) {
  let current = attachment;
  let marks = attachment.documentHighlights ?? [];
  let draft: DocumentHighlight[] | undefined;
  let revision: string | undefined;
  let story: Awaited<ReturnType<typeof readDocxStory>> | undefined;
  let generation = 0;
  let disposed = false;
  // Undo can restore a removed passage. Keep its handle for this session.
  const known = new Map(marks.map(mark => [mark.id, mark]));

  const publish = (snapshot: OfficeDocumentSnapshot) => {
    const next = snapshot.draftRevision !== snapshot.baseRevision && !sameMarks(marks, current.documentHighlights ?? [])
      ? marks : undefined;
    if (draft !== next) {
      draft = next;
      setDraftDocxHighlights(current, draft);
    }
  };

  return {
    marks: () => marks,
    story: (snapshot: OfficeDocumentSnapshot) => revision === snapshot.draftRevision ? story : undefined,
    async read(snapshot: OfficeDocumentSnapshot, isCurrent: () => boolean) {
      if (disposed || !isCurrent()) return false;
      if (revision === snapshot.draftRevision) { publish(snapshot); return true; }
      const reading = ++generation;
      const ids = new Set(marks.map(mark => mark.id));
      const previous = [...marks, ...Array.from(known.values()).filter(mark => !ids.has(mark.id))]
        .sort((left, right) => left.fraction - right.fraction);
      const parsed = await readDocxStory(snapshot.content, previous);
      if (disposed || generation !== reading || !isCurrent()) return false;
      story = parsed;
      if (!sameMarks(marks, parsed.marks)) marks = parsed.marks;
      for (const mark of marks) known.set(mark.id, mark);
      revision = snapshot.draftRevision;
      publish(snapshot);
      return true;
    },
    setAttachment(next: Attachment) {
      if (current === next) return;
      setDraftDocxHighlights(current, undefined);
      current = next;
      if (draft) setDraftDocxHighlights(current, draft);
      else if (next.documentHighlights !== undefined) {
        marks = next.documentHighlights;
        for (const mark of marks) known.set(mark.id, mark);
      }
    },
    saved(next: Attachment, savedRevision: string) {
      generation++;
      setDraftDocxHighlights(current, undefined);
      current = next;
      marks = next.documentHighlights ?? [];
      for (const mark of marks) known.set(mark.id, mark);
      revision = savedRevision;
      story = undefined;
      draft = undefined;
    },
    dispose() {
      disposed = true;
      story = undefined;
      generation++;
      setDraftDocxHighlights(current, undefined);
    },
  };
}
