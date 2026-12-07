import type { SuperDoc } from 'superdoc';
import type { DocumentVersion, SelectionInfo } from 'superdoc/ui';
import type { Attachment, DocumentHighlight } from '../types';
import { generateId } from '../utils';
import { setDraftDocxHighlights } from './docx-highlight-drafts';
import { nativeDocxHighlights, type Stroke } from './native-docx-highlight-index';
import { createNativeDocxParagraphReader, nativeDocxHighlightSegments } from './docx-highlight-reader';

function sameMarks(left: DocumentHighlight[], right: DocumentHighlight[]) {
  return left.length === right.length && left.every((mark, i) => {
    const other = right[i];
    return mark.id === other.id && mark.strokeId === other.strokeId && mark.text === other.text && mark.color === other.color
      && mark.fraction === other.fraction && mark.anchor?.blockId === other.anchor?.blockId
      && mark.anchor?.start === other.anchor?.start && mark.anchor?.end === other.anchor?.end;
  });
}

export function createDocxHighlightIndex(instance: SuperDoc, attachment: Attachment) {
  const readParagraphs = createNativeDocxParagraphReader(instance);
  let current = attachment;
  let marks = attachment.documentHighlights ?? [];
  // Keep identities of removed marks for native undo/redo while the session exists.
  const known = new Map(marks.map(mark => [mark.id, mark]));
  let strokes: Stroke[] = [];
  let revision = 0;
  let settled = marks.length ? -1 : 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;
  let inFlight: Promise<void> | undefined;
  let draft: DocumentHighlight[] | undefined;
  let observedVersion = instance.ui.document.getVersion();
  let unattributedChanges = 0;
  let unattributedFrom: DocumentVersion | null | undefined;
  let changedBlocks: Set<string> | undefined = new Set();

  const clearScheduled = () => {
    clearTimeout(timer);
    timer = undefined;
    if (idle !== undefined) cancelIdleCallback(idle);
    idle = undefined;
  };

  const read = async () => {
    while (!disposed && settled !== revision) {
      const reading = revision;
      const version = instance.ui.document.getVersion();
      let paragraphs;
      try {
        paragraphs = await readParagraphs(unattributedChanges === 0 ? changedBlocks : undefined);
        if (!paragraphs) return;
      } catch {
        // An editor may disappear during replacement; the committed index remains valid.
        return;
      }
      if (disposed || settled === revision) return;
      if (reading !== revision || version !== instance.ui.document.getVersion()) {
        if (timer !== undefined || idle !== undefined) return;
        continue;
      }
      const ids = new Set(marks.map(mark => mark.id));
      const previous = [...marks, ...Array.from(known.values()).filter(mark => !ids.has(mark.id))];
      // A keystroke/undo can move ranges captured by a pending stroke. Only
      // published anchors have text available for safe relocation afterward.
      const next = nativeDocxHighlights(paragraphs, previous, unattributedChanges === 0 ? strokes : []);
      if (!sameMarks(marks, next)) marks = next;
      strokes = [];
      settled = reading;
      unattributedChanges = 0;
      unattributedFrom = undefined;
      changedBlocks = new Set();
      for (const mark of marks) known.set(mark.id, mark);
      draft = instance.ui.document.getSnapshot().dirty && !sameMarks(marks, current.documentHighlights ?? [])
        ? marks : undefined;
      setDraftDocxHighlights(current, draft);
    }
  };
  const flush = async () => {
    clearScheduled();
    if (!inFlight) inFlight = read().finally(() => { inFlight = undefined; });
    await inFlight;
    return settled === revision ? marks : undefined;
  };
  const changed = (delay: number) => {
    revision++;
    clearScheduled();
    timer = setTimeout(() => {
      timer = undefined;
      // Painting the user's stroke has priority over the secondary ruler
      // index. Explicit save/flush still reads the exact current revision.
      if (typeof requestIdleCallback === 'function') {
        idle = requestIdleCallback(() => { idle = undefined; void flush(); }, { timeout: 500 });
      } else void flush();
    }, delay);
  };
  const unsubscribe = instance.ui.document.onChange(() => {
    const version = instance.ui.document.getVersion();
    // The legacy compatibility handle also publishes mode/clean changes.
    // They cannot change the document's highlight index.
    if (version !== null && version === observedVersion) return;
    if (unattributedChanges === 0) unattributedFrom = observedVersion;
    observedVersion = version;
    unattributedChanges++;
    changed(220);
  });
  // Clean files already expose their saved index. Existing marks can carry
  // addresses from before an externally saved revision, so revalidate them.
  if (marks.length) changed(0);

  return {
    stroke(info: SelectionInfo, recordIdentity = true, beforeVersion?: DocumentVersion | null) {
      const segments = nativeDocxHighlightSegments(instance, info);
      // A successful format command accounts for one content change. If a
      // keystroke/undo also arrived since the last read, do not pretend its
      // effects were confined to this stroke's selected paragraphs.
      const attributed = unattributedChanges === 1 && beforeVersion != null && beforeVersion === unattributedFrom;
      if (attributed && segments.length && changedBlocks) {
        for (const { blockId } of segments) changedBlocks.add(blockId);
      } else changedBlocks = undefined;
      if (!attributed) strokes = [];
      unattributedChanges = 0;
      unattributedFrom = undefined;
      if (recordIdentity) {
        const exact = segments.map(({ blockId, range }) => marks.find(mark => mark.anchor?.blockId === blockId
          && mark.anchor.start === range.start && mark.anchor.end === range.end));
        const previousGroup = exact[0]?.strokeId;
        const strokeId = segments.length > 1 && !(previousGroup && exact.every(mark => mark?.strokeId === previousGroup))
          ? generateId() : previousGroup;
        segments.forEach(({ blockId, range }, i) => {
          strokes.push({ id: exact[i]?.id ?? generateId(), strokeId, anchor: { blockId, ...range } });
        });
      }
      changed(0);
    },
    clean() {
      draft = undefined;
      setDraftDocxHighlights(current, undefined);
    },
    flush,
    setAttachment(next: Attachment) {
      if (current === next) return;
      setDraftDocxHighlights(current, undefined);
      current = next;
      if (draft) setDraftDocxHighlights(next, draft);
      else if (next.documentHighlights !== undefined) {
        marks = next.documentHighlights;
        for (const mark of marks) known.set(mark.id, mark);
      }
    },
    saved(next: Attachment) {
      settled = ++revision;
      marks = next.documentHighlights ?? [];
      strokes = [];
      unattributedChanges = 0;
      unattributedFrom = undefined;
      changedBlocks = new Set();
      observedVersion = instance.ui.document.getVersion();
      draft = undefined;
      setDraftDocxHighlights(current, undefined);
      current = next;
    },
    dispose() {
      disposed = true;
      clearScheduled();
      unsubscribe();
      setDraftDocxHighlights(current, undefined);
    },
  };
}
