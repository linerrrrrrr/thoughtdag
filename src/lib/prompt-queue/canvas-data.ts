import type { Attachment, ThoughtData, ThoughtNode } from '../../types';
import { pixelDimension, recordedNodeWidth } from '../node-content-height';
import { restoreQueue, serializeQueue, pauseQueue, lockedPromptIds } from './model';
import { translateQueueWithOwner, type QueueDockDocument, type QueuePoint, type QueueRect } from './geometry';
import type { AttachmentRef, PromptItem, QueueDocument, QueueState, RunIdentity, RunObservation } from './types';

export interface PromptQueueEntry {
  state: QueueState;
  dock: QueueDockDocument;
}

export type PromptQueueEntries = Readonly<Record<string, PromptQueueEntry>>;
export type PromptQueueResources = Readonly<Record<string, Attachment>>;

export function queueOwnerBounds(node: Pick<ThoughtNode, 'position' | 'width' | 'height' | 'style' | 'measured'>, position = node.position): QueueRect {
  return { ...position, width: recordedNodeWidth(node) ?? 560,
    height: pixelDimension(node.measured?.height) ?? pixelDimension(node.height) ?? pixelDimension(node.style?.height) ?? 240 };
}

export interface PromptQueueSave {
  queues: { document: QueueDocument; dock: QueueDockDocument }[];
  resources: PromptQueueResources;
}

export interface PromptGuidance {
  id: string;
  target: RunIdentity;
  text: string;
  attachments: Attachment[];
  receivedAt: string;
}

export interface QueuedGeneration {
  requestId: string;
  run: RunObservation;
}

export function shownGuidance(data: ThoughtData): readonly PromptGuidance[] {
  if (!data.promptGuidance?.length) return [];
  const version = data.isLoading ? data.livePromptVersion : data.promptVersions?.[data.responseIndex];
  return version ? data.promptGuidance.filter(record => record.target.versionKey === version) : [];
}

export const sameQueueRun = (left: RunIdentity | null | undefined, right: RunIdentity) =>
  !!left && left.projectId === right.projectId && left.nodeId === right.nodeId
    && left.runId === right.runId && left.versionKey === right.versionKey;

export function queueAttachment(ref: AttachmentRef, resources: PromptQueueResources): Attachment {
  const file = ref.resourceRevision ? resources[ref.resourceRevision] : undefined;
  if (!file || file.id !== ref.id || file.name !== ref.name || file.type !== ref.type || file.size !== ref.size) {
    throw new Error('Prompt queue attachment is missing or does not match its revision.');
  }
  return file;
}

export function makeQueueAttachment(attachment: Attachment, resourceRevision: string): AttachmentRef {
  const { id, name, type, size, isExtracting } = attachment;
  return { id, name, type, size, resourceRevision, ...(isExtracting && { isExtracting }) };
}

export function savePromptQueues(entries: PromptQueueEntries, resources: PromptQueueResources): PromptQueueSave | undefined {
  const queues = Object.values(entries).map(({ state, dock }) => ({ document: state.document, dock }));
  if (!queues.length) return undefined;
  // The live store can retain prior revisions for undo. Only reachable data
  // belongs in the durable copy, including attempts whose rows were consumed.
  const used = new Set<string>();
  for (const { document } of queues) {
    const payloads = [...Object.values(document.items), ...Object.values(document.attempts).map(attempt => attempt.payload)];
    for (const payload of payloads) for (const ref of payload.attachments) {
      queueAttachment(ref, resources);
      used.add(ref.resourceRevision!);
    }
  }
  return { queues, resources: Object.fromEntries([...used].map(key => [key, resources[key]])) };
}

const finitePoint = (point: unknown): point is { x: number; y: number } =>
  !!point && typeof point === 'object' && 'x' in point && 'y' in point
    && Number.isFinite(point.x) && Number.isFinite(point.y);

export function loadPromptQueues(saved: PromptQueueSave | undefined): {
  queueEntries: PromptQueueEntries; queueResources: PromptQueueResources;
} {
  if (saved === undefined) return { queueEntries: {}, queueResources: {} };
  if (!saved || !Array.isArray(saved.queues) || !saved.resources || typeof saved.resources !== 'object' || Array.isArray(saved.resources)) {
    throw new Error('Invalid prompt queue storage.');
  }
  const pairs = new Map<string, PromptQueueEntry>();
  for (const { document, dock } of saved.queues) {
    const state = restoreQueue(document, ref => {
      queueAttachment(ref, saved.resources);
      return ref.isExtracting ? { ...ref, isExtracting: false } : ref;
    }, crypto.randomUUID());
    if (pairs.has(document.id) || dock?.schema !== 1 || dock.queueId !== document.id
      || dock.anchor?.nodeId !== document.ownerNodeId || !['right', 'left', 'bottom'].includes(dock.anchor.side)
      || !Number.isFinite(dock.anchor.offsetY) || dock.anchor.offsetY < 0 || !finitePoint(dock.rowOrigin)
      || typeof dock.collapsed !== 'boolean') {
      throw new Error('Invalid prompt queue position.');
    }
    for (const attempt of Object.values(document.attempts)) {
      for (const ref of attempt.payload.attachments) queueAttachment(ref, saved.resources);
    }
    pairs.set(document.id, { state, dock: { ...dock, anchor: { ...dock.anchor }, rowOrigin: { ...dock.rowOrigin } } });
  }
  const queueResources = Object.fromEntries(Object.entries(saved.resources).map(([id, file]) =>
    [id, file?.isExtracting ? { ...file, isExtracting: false } : file]));
  return { queueEntries: Object.fromEntries(pairs), queueResources };
}

/** A copied canvas owns fresh identities for future runs. Keep old admissions
 * as historical receipts, but a copy never queries or sends against the source. */
export function importPromptQueues(saved: PromptQueueSave | undefined, projectId: string): PromptQueueSave | undefined {
  if (saved === undefined) return undefined;
  const { queueEntries } = loadPromptQueues(saved);
  return {
    resources: saved.resources,
    queues: Object.values(queueEntries).map(({ state, dock }) => {
      const remap = (run: RunIdentity): RunIdentity => ({ ...run, projectId });
      const document = serializeQueue(state, ref => ref);
      return { dock, document: { ...document, projectId, cursor: null,
        attempts: Object.fromEntries(Object.entries(document.attempts).map(([id, attempt]) =>
          [id, { ...attempt, target: remap(attempt.target),
            ...(attempt.acceptedRun && { acceptedRun: remap(attempt.acceptedRun) }) }])) } };
    }),
  };
}

export async function mapPromptResources(saved: PromptQueueSave | undefined, map: (file: Attachment) => Promise<Attachment>) {
  if (!saved) return undefined;
  const resources: [string, Attachment][] = [];
  for (const [id, file] of Object.entries(saved.resources)) resources.push([id, await map(file)]);
  return { ...saved, resources: Object.fromEntries(resources) };
}

function sameDrafts(left: PromptQueueEntry, right: PromptQueueEntry) {
  if (left === right) return true;
  const a = left.state.document, b = right.state.document;
  if (a.order === b.order && a.detached === b.detached && a.items === b.items && left.dock === right.dock) return true;
  const comparable = ({ state: { document }, dock }: PromptQueueEntry) => [
    document.order, document.detached, Object.values(document.items).map(item => [item.id, item.text, item.mode, item.attachments]), dock,
  ];
  return JSON.stringify(comparable(left)) === JSON.stringify(comparable(right));
}

export function sameQueueDrafts(left?: PromptQueueEntries, right?: PromptQueueEntries): boolean {
  if (left === right) return true;
  const a = Object.keys(left ?? {}), b = Object.keys(right ?? {});
  return a.length === b.length && a.every(id => right?.[id] && sameDrafts(left![id], right[id]));
}

export function restoreQueueDrafts(target: PromptQueueEntries = {}, live: PromptQueueEntries = {}, ownerMovement?: (id: string) => {
  before: QueuePoint; after: QueuePoint;
} | undefined): PromptQueueEntries {
  if (target === live) return live;
  const result = { ...target };
  for (const [id, current] of Object.entries(live)) {
    const saved = target[id];
    if (saved && sameDrafts(saved, current)) {
      result[id] = current;
      continue;
    }
    const paused = pauseQueue(current.state, 'placement-restored');
    const document = paused.document;
    if (!saved && !Object.keys(document.attempts).length) continue;
    if (lockedPromptIds(paused).size) {
      const movement = current.dock.anchor.side !== 'bottom' ? ownerMovement?.(document.ownerNodeId) : undefined;
      const dock = movement ? { ...current.dock,
        rowOrigin: translateQueueWithOwner(current.dock.rowOrigin, movement.before, movement.after) } : current.dock;
      result[id] = { dock, state: paused };
      continue;
    }
    const previous = saved?.state.document;
    const attempts = Object.values(document.attempts);
    const items: Record<string, PromptItem> = {};
    for (const [itemId, item] of Object.entries(previous?.items ?? {})) {
      const history = attempts.filter(attempt => attempt.payload.id === itemId);
      if (history.some(attempt => attempt.phase === 'accepted' && attempt.payload.revision >= item.revision)) continue;
      const open = document.items[itemId];
      items[itemId] = open === item ? item : { ...item, revision: Math.max(item.revision, open?.revision ?? 0,
        ...history.map(attempt => attempt.payload.revision)) + 1 };
    }
    const order = (previous?.order ?? []).filter(itemId => items[itemId]);
    const detached = Object.fromEntries(Object.entries(previous?.detached ?? {}).filter(([itemId]) => items[itemId]));
    const dock = saved?.dock.anchor.nodeId === document.ownerNodeId ? saved.dock
      : saved ? current.dock : { ...current.dock, collapsed: true };
    result[id] = { dock, state: { ...paused, document: { ...document, items, order, detached } } };
  }
  return result;
}
