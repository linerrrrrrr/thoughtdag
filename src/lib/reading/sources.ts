import type { ThoughtData, ThoughtNode } from '../../types';
import { readingCopy } from '../structure/model';
import { bodyRevision, indexText, recordKey, type SourceRef, type ReadingSource } from './model';
import { videoType } from '../video';

export function canTrackReading(data: ThoughtData) {
  if (data.mindMap) return false;
  if (data.stepKind === 'markdown') return !!data.question.trim();
  const file = data.stepKind === 'file' && data.attachments?.[0];
  return !!file && !file.type.startsWith('image/') && (!!file.transcript?.length ||
    file.type === 'application/pdf' || !file.opaqueFile && !!readingCopy(file).trim());
}

const cache = new WeakMap<object, ReadingSource>();
export function readingSource(nodeId: string, data: ThoughtData, file = data.stepKind === 'file' ? data.attachments?.[0] : undefined): ReadingSource {
  const owner = file ?? data;
  const existing = cache.get(owner);
  if (existing?.nodeId === nodeId) return existing;
  const text = file ? readingCopy(file) : data.question;
  const video = !!file && !!videoType(file);
  const index = indexText(text, file?.type === 'application/pdf' ? file.numPages ?? 1 : undefined, video ? file?.transcript : undefined);
  const revision = video ? 'video-' + file!.size + '-' + (file!.mediaRevision ?? file!.id)
    + '-' + bodyRevision(JSON.stringify(file?.transcript ?? []))
    : bodyRevision(index.text);
  const source: ReadingSource = {
    nodeId, fileId: file?.id, revision, video, ...index,
    name: file?.name ?? (data.displayName || data.question.trim().split('\n')[0].slice(0, 80)),
  };
  cache.set(owner, source);
  return source;
}

export function findSource(nodes: ThoughtNode[], ref: SourceRef) {
  const node = nodes.find(n => n.id === ref.nodeId);
  if (!node) return;
  const file = ref.fileId ? node.data.attachments?.find(f => f.id === ref.fileId) : undefined;
  if (ref.fileId && !file) return;
  const source = readingSource(node.id, node.data, file);
  return recordKey(source) === recordKey(ref) ? source : undefined;
}
