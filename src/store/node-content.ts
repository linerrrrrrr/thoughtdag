import type { Attachment, ThoughtData } from '../types';

/** Set while the app works, never by the person: a snapshot never brings them back. */
export const TRANSIENT: (keyof ThoughtData)[] = ['isLoading', 'isEditing', 'isEditingResponse', 'questionEditor', 'responseEditor', 'restreaming', 'pendingApprovals', 'agentTrace', 'agentActivity', 'liveCodexThreadId', 'liveResponseMedia', 'reasoning', 'recallProgress', 'livePromptVersion', 'liveHighlightPrompt', 'promptGuidance', 'promptLatestRun', 'queuedGeneration'];
/** Question display and next-ask settings stay as the person last set them. */
export const SETTINGS: (keyof ThoughtData)[] = ['model', 'webSearch', 'scholarSearch', 'recall', 'recallReach', 'recallScale', 'questionBubbleVersion'];
/** Written from a node's content (plaques, ladders, counts): they follow that content. */
export const DERIVED: (keyof ThoughtData)[] = ['summary', 'summaries', 'summaryTypes', 'summaryTypeConfidences', 'summaryConclusiveness', 'summaryTopics', 'summaryLadders', 'tokenCount'];

/** Keep every summary projection on the answer that produced it. An empty
 * slot is a new or manually edited answer without a valid summary yet. */
export function summariesForVersions(data: ThoughtData, slots: (number | undefined)[]) {
  const remap = <T>(values?: T[]) => values && slots.map(index => index === undefined ? undefined : values[index]);
  const summaries = data.summary ? data.responses.map((_, i) => data.summaries?.[i] ?? data.summary) : data.summaries;
  return {
    summary: undefined,
    summaries: remap(summaries),
    summaryTypes: remap(data.summaryTypes),
    summaryTypeConfidences: remap(data.summaryTypeConfidences),
    summaryConclusiveness: remap(data.summaryConclusiveness),
    summaryTopics: remap(data.summaryTopics),
    summaryLadders: remap(data.summaryLadders),
  };
}

/** Attachment fields the app fills in (extraction, digests, the vault); extracted text is the person's once edited by hand. */
const ATT_MACHINE = new Set<string>(['isExtracting', 'extractedText', 'extractedBy', 'digest', 'digestBy', 'pageImages', 'figures', 'numPages', 'thumbnailUrl', 'content', 'contentInVault']);
const SKIP_DATA = new Set<string>([...TRANSIENT, ...SETTINGS, ...DERIVED, 'attachments', 'codexVisuals'] as string[]);

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => same(v, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) if (!same(ao[k], bo[k])) return false;
  return true;
}

export function sameById<T extends { id: string }>(a: T[], b: T[], eq: (x: T, y: T) => boolean): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  if (a.every((x, i) => x === b[i])) return true;
  const byId = new Map(b.map((y) => [y.id, y]));
  return a.every((x) => {
    const y = byId.get(x.id);
    return !!y && (x === y || eq(x, y));
  });
}

export function sameAttachment(a: Attachment, b: Attachment): boolean {
  if ((a.nodeFileRevision || b.nodeFileRevision) && !a.contentInVault && !b.contentInVault && a.content !== b.content) return false;
  const manual = a.extractedBy === 'manual' || b.extractedBy === 'manual';
  if (manual && (a.extractedText !== b.extractedText || a.extractedBy !== b.extractedBy || a.content !== b.content)) return false;
  const ao = a as unknown as Record<string, unknown>;
  const bo = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (k !== 'nodeFileRevision' && !ATT_MACHINE.has(k) && !same(ao[k], bo[k])) return false;
  }
  return true;
}

/** The person's content of a node, ignoring what the app writes around it. */
export function sameContent(a: ThoughtData, b: ThoughtData): boolean {
  if (a === b) return true;
  const ao = a as unknown as Record<string, unknown>;
  const bo = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (!SKIP_DATA.has(k) && !same(ao[k], bo[k])) return false;
  }
  return sameById(a.attachments ?? [], b.attachments ?? [], sameAttachment);
}
