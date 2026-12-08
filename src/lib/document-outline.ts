import type { Attachment } from '../types';

/** One addressable piece of the saved body. All chapter ranges use this text,
 * never offsets into a separately generated Markdown or HTML projection. */
export interface DocumentOutlineBlock {
  id: string;
  text: string;
  page?: number;
  /** Vertical position on the original page, normalized to [0, 1]. */
  y?: number;
  nativeBlockId?: string;
  headingLevel?: number;
}

export interface DocumentChapter {
  id: string;
  title: string;
  depth: number;
  startBlockId: string;
  /** Exclusive boundary; omitted means the next heading at this depth or above. */
  endBlockId?: string;
  source: 'native' | 'ai' | 'manual';
  confidence?: number;
  enabled?: boolean;
  /** Hide this tick without changing its confirmed range or existing references. */
  hidden?: boolean;
}

export interface DocumentOutline {
  version: 1;
  sourceKey: string;
  blocks: DocumentOutlineBlock[];
  chapters: DocumentChapter[];
  updatedAt: string;
  model?: string;
  /** The user explicitly applied this list, including an intentionally empty list. */
  managed?: boolean;
  /** Changes only when the person applies a chapter list, never on native refresh. */
  managementRevision?: string;
}

export interface DocumentChapterRange {
  chapter: DocumentChapter;
  start: number;
  end: number;
  startBlock: number;
  endBlock: number;
  text: string;
}

const sourceKeys = new WeakMap<Attachment, string>();
// Attachment metadata changes frequently while highlighting. Reuse digests of
// the same immutable payload instead of walking large binary strings each time.
const digests = new Map<string, string>();
let digestCharacters = 0;
export function outlineHash(value: string): string {
  const cached = digests.get(value);
  if (cached) return cached;
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    a = Math.imul(a ^ unit, 0x01000193);
    b = Math.imul(b ^ unit, 0x85ebca6b);
  }
  const result = `${value.length.toString(36)}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
  if (value.length <= 4_000_000) {
    while (digests.size >= 12 || digestCharacters + value.length > 8_000_000) {
      const oldest = digests.keys().next().value!;
      digestCharacters -= oldest.length;
      digests.delete(oldest);
    }
    digests.set(value, result);
    digestCharacters += value.length;
  }
  return result;
}

/** History tracks the person's applied list independently of derived source
 * blocks and anchors. Older managed lists use their chapter content until a
 * refresh preserves that identity or the person applies a new revision. */
export function documentOutlineManagementRevision(outline: DocumentOutline | undefined): string | undefined {
  if (!outline?.managed) return;
  return outline.managementRevision ?? `legacy:${outlineHash(JSON.stringify(outline.chapters))}`;
}

/** Freeze, marks, names, and the outline itself do not change the saved body. */
export function documentOutlineSourceKey(attachment: Attachment): string {
  const cached = sourceKeys.get(attachment);
  if (cached) return cached;
  const payload = attachment.editedDocxRevision ?? attachment.editedDocxContent
    ?? attachment.pdfFileRevision ?? attachment.pdfFileContent
    ?? attachment.nodeFileRevision ?? attachment.contentVaultId ?? attachment.content;
  const text = attachment.editedText ?? attachment.extractedText ?? '';
  const key = `outline-v1:${outlineHash(JSON.stringify([
    attachment.type, /\.(?:md|markdown)$/i.test(attachment.name ?? ''), /\.docx$/i.test(attachment.name ?? ''),
    /\.x?html?$/i.test(attachment.name ?? ''), attachment.editedText !== undefined, attachment.extractedBy,
    outlineHash(payload ?? ''), outlineHash(text),
    outlineHash(attachment.editedHtml ?? attachment.documentHtml ?? ''),
  ]))}`;
  sourceKeys.set(attachment, key);
  return key;
}

export function isDocumentOutlineCurrent(attachment: Attachment): boolean {
  const outline = attachment.documentOutline;
  return !!outline && outline.version === 1 && outline.sourceKey === documentOutlineSourceKey(attachment)
    && Array.isArray(outline.blocks) && Array.isArray(outline.chapters);
}

export function outlineText(outline: Pick<DocumentOutline, 'blocks'>): string {
  return outline.blocks.map(block => block.text).join('\n\n');
}

function orderedChapters(blocks: readonly DocumentOutlineBlock[], chapters: readonly DocumentChapter[]) {
  const positions = new Map(blocks.map((block, index) => [block.id, index]));
  return chapters.map(chapter => ({ chapter, at: positions.get(chapter.startBlockId) ?? -1 }))
    .sort((a, b) => a.at - b.at || a.chapter.depth - b.chapter.depth);
}

/** Derive half-open ranges, including descendants, from the confirmed hierarchy. */
export function documentChapterRanges(outline: Pick<DocumentOutline, 'blocks' | 'chapters'>, options: { includeDisabled?: boolean } = {}): DocumentChapterRange[] {
  const { blocks } = outline;
  const positions = new Map(blocks.map((block, index) => [block.id, index]));
  const offsets: number[] = [];
  let length = 0;
  for (const [i, block] of blocks.entries()) {
    offsets.push(length);
    length += block.text.length + (i + 1 < blocks.length ? 2 : 0);
  }
  offsets.push(length);
  const text = outlineText(outline);
  const ordered = orderedChapters(blocks, options.includeDisabled ? outline.chapters : outline.chapters.filter(chapter => chapter.enabled !== false));
  return ordered.flatMap(({ chapter, at }, index) => {
    if (at < 0) return [];
    let next: typeof ordered[number] | undefined;
    for (let i = index + 1; i < ordered.length; i++) {
      if (ordered[i].chapter.depth <= chapter.depth) { next = ordered[i]; break; }
    }
    const endBlock = chapter.endBlockId !== undefined
      ? positions.get(chapter.endBlockId) ?? -1 : next?.at ?? blocks.length;
    if (endBlock <= at || endBlock > blocks.length) return [];
    const start = offsets[at], end = offsets[endBlock];
    return [{ chapter, start, end, startBlock: at, endBlock, text: text.slice(start, end).trimEnd() }];
  });
}

/** Validation is shared by the editor, AI parser, and reference reader. */
export function validateDocumentChapters(blocks: readonly DocumentOutlineBlock[], chapters: readonly DocumentChapter[]): string[] {
  const errors = new Set<string>();
  const ids = new Set<string>(), starts = new Set<string>();
  const positions = new Map<string, number>();
  blocks.forEach((block, index) => {
    if (!block.id || typeof block.text !== 'string' || positions.has(block.id)) errors.add('invalid-block');
    positions.set(block.id, index);
  });
  for (const chapter of chapters) {
    if (!chapter.id || ids.has(chapter.id)) errors.add('duplicate-id');
    ids.add(chapter.id);
    if (!chapter.title?.trim()) errors.add('empty-title');
    if (!Number.isInteger(chapter.depth) || chapter.depth < 1 || chapter.depth > 9) errors.add('invalid-depth');
    if (!['native', 'ai', 'manual'].includes(chapter.source)) errors.add('invalid-source');
    const start = positions.get(chapter.startBlockId);
    if (start === undefined) errors.add('unknown-start');
    if (starts.has(chapter.startBlockId)) errors.add('duplicate-start');
    starts.add(chapter.startBlockId);
    if (chapter.endBlockId !== undefined) {
      const end = positions.get(chapter.endBlockId);
      if (end === undefined || start === undefined || end <= start) errors.add('invalid-range');
    }
    if (chapter.confidence !== undefined && (!Number.isFinite(chapter.confidence) || chapter.confidence < 0 || chapter.confidence > 1)) {
      errors.add('invalid-confidence');
    }
  }
  if (errors.size) return [...errors];
  const ranges = documentChapterRanges({ blocks: [...blocks], chapters: [...chapters] });
  for (let i = 0; i < ranges.length; i++) {
    const current = ranges[i];
    for (let j = i + 1; j < ranges.length; j++) {
      const later = ranges[j];
      if (later.startBlock >= current.endBlock) break;
      if (later.chapter.depth <= current.chapter.depth || later.endBlock > current.endBlock) errors.add('overlap');
    }
  }
  return [...errors];
}

/** Verify addresses across saved revisions. A content hash plus occurrence is
 * not an identity: deleting one repeated paragraph can reassign its old ID to
 * another. Native paragraph IDs are authoritative when unique. Otherwise use
 * an unchanged body, unique text, or neighboring text which identifies the
 * paragraph uniquely in both versions. Ambiguous matches stay unresolved. */
export function documentOutlineBlockRelocations(
  previous: readonly DocumentOutlineBlock[], next: readonly DocumentOutlineBlock[],
): Map<string, string> {
  const vocabulary = new Map<string, number>();
  const token = (text: string) => {
    const known = vocabulary.get(text);
    if (known !== undefined) return known;
    const value = vocabulary.size;
    vocabulary.set(text, value);
    return value;
  };
  const oldTokens = previous.map(block => token(block.text)), nextTokens = next.map(block => token(block.text));
  const unique = <T>(values: readonly T[]): Map<T, number> => {
    const result = new Map<T, number>();
    values.forEach((value, index) => result.set(value, result.has(value) ? -1 : index));
    return result;
  };
  const oldText = unique(oldTokens), nextText = unique(nextTokens);
  const oldNative = unique(previous.map(block => block.nativeBlockId)), nextNative = unique(next.map(block => block.nativeBlockId));
  const patterns = (values: readonly number[], index: number): string[] => {
    const before = index > 0 ? values[index - 1] : undefined, after = values[index + 1];
    return [
      ...(before !== undefined ? [`${values[index]}:before:${before}`] : []),
      ...(after !== undefined ? [`${values[index]}:after:${after}`] : []),
      ...(before !== undefined && after !== undefined ? [`${values[index]}:both:${before}:${after}`] : []),
    ];
  };
  const contexts = (values: readonly number[]) => {
    const result = new Map<string, number>();
    values.forEach((_, index) => patterns(values, index).forEach(key => result.set(key, result.has(key) ? -1 : index)));
    return result;
  };
  const oldContexts = contexts(oldTokens), nextContexts = contexts(nextTokens);
  const sameBody = previous.length === next.length && oldTokens.every((value, index) => value === nextTokens[index]);
  const resolved = new Map<string, string>(), nativeTargets = new Set<string>();
  previous.forEach((block, index) => {
    if (!block.nativeBlockId || oldNative.get(block.nativeBlockId) !== index) return;
    const target = nextNative.get(block.nativeBlockId);
    if (target === undefined || target < 0) return;
    resolved.set(block.id, next[target].id);
    nativeTargets.add(next[target].id);
  });
  previous.forEach((block, index) => {
    if (resolved.has(block.id)) return;
    let target: number | undefined;
    if (sameBody) target = index;
    else if (oldText.get(oldTokens[index]) === index && (nextText.get(oldTokens[index]) ?? -1) >= 0) {
      target = nextText.get(oldTokens[index]);
    } else {
      const matches = new Set<number>();
      for (const key of patterns(oldTokens, index)) {
        if (oldContexts.get(key) !== index) continue;
        const candidate = nextContexts.get(key);
        if (candidate !== undefined && candidate >= 0) matches.add(candidate);
      }
      if (matches.size === 1) target = matches.values().next().value;
    }
    if (target !== undefined && !nativeTargets.has(next[target].id)) resolved.set(block.id, next[target].id);
  });
  // Two different old paragraphs may each retain one neighbor around a merged
  // paragraph. Neither may claim that new address merely by resolution order.
  const owners = new Map<string, string>(), collisions = new Set<string>();
  for (const [id, target] of resolved) {
    if (owners.has(target)) collisions.add(target);
    else owners.set(target, id);
  }
  for (const [id, target] of resolved) if (collisions.has(target)) resolved.delete(id);
  return resolved;
}

/** Re-identification of one saved body can retain its existing addresses. When
 * previous blocks are supplied, only verified relocation may reuse a wire ID;
 * a title or a reused occurrence ID alone cannot establish cross-revision identity. */
export function reconcileDocumentChapters(
  previous: readonly DocumentChapter[], candidates: readonly DocumentChapter[], blocks: readonly DocumentOutlineBlock[],
  previousBlocks?: readonly DocumentOutlineBlock[],
): DocumentChapter[] {
  const remaining = new Set(previous);
  const previousIds = new Set(previous.map(chapter => chapter.id));
  const relocated = previousBlocks && documentOutlineBlockRelocations(previousBlocks, blocks);
  const valid = new Set(blocks.map(block => block.id));
  const used = new Set<string>();
  let revision: string | undefined;
  return orderedChapters(blocks, candidates).filter(item => valid.has(item.chapter.startBlockId)).map(({ chapter }) => {
    let match = [...remaining].find(old => (relocated ? relocated.get(old.startBlockId) : old.startBlockId) === chapter.startBlockId);
    if (!match && !relocated) {
      const same = [...remaining].filter(old => old.title === chapter.title && old.depth === chapter.depth);
      if (same.length === 1 && candidates.filter(item => item.title === chapter.title && item.depth === chapter.depth).length === 1) match = same[0];
    }
    if (match) remaining.delete(match);
    let seed = match?.id ?? chapter.id ?? `chapter-${outlineHash(`${chapter.startBlockId}:${chapter.depth}:${chapter.title}`)}`;
    if (!match && previousBlocks) {
      // A still-older dangling wire may not appear in the current chapter list.
      // Namespace new identities by this body so a default content ID cannot
      // revive such a wire after two or more edits. Verified IDs remain stable.
      revision ??= outlineHash(JSON.stringify(blocks.map(block => [block.id, block.text])));
      const suffix = `:revision:${revision}`;
      if (!seed.endsWith(suffix)) seed += suffix;
    }
    let id = seed;
    for (let suffix = 2; used.has(id) || (!match && previousIds.has(id)); suffix++) id = `${seed}-${suffix}`;
    used.add(id);
    return { ...chapter, id, ...(chapter.hidden === undefined && match?.hidden !== undefined ? { hidden: match.hidden } : {}) };
  });
}

export function buildDocumentOutline(blocks: DocumentOutlineBlock[], chapters: DocumentChapter[], sourceKey: string): DocumentOutline {
  const normalized = reconcileDocumentChapters([], chapters, blocks);
  const errors = validateDocumentChapters(blocks, normalized);
  if (errors.length) throw new Error(`Invalid document outline: ${errors.join(', ')}`);
  return { version: 1, sourceKey, blocks, chapters: normalized, updatedAt: new Date().toISOString() };
}

/** Only formats with a readable body expose chapter management. */
export function supportsDocumentOutline(attachment: Attachment): boolean {
  return !attachment.opaqueFile && (attachment.type === 'application/pdf' || /\.docx$/i.test(attachment.name)
    || attachment.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    || attachment.type.startsWith('text/') || !!attachment.extractedText || attachment.editedText !== undefined);
}
