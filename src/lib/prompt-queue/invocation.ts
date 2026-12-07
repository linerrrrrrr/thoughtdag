import type { QueueAnchor, QueuePoint } from './geometry';

/** Capture these facts when a gesture begins, before a run can complete. */
export interface QueueInvocationOrigin {
  projectId: string;
  nodeId: string;
  runningAtStart: boolean;
  eligibleConversation: boolean;
  sourceHandle: string | null;
  sourceKind: 'graph-handle' | 'queue-entry';
  anchor: QueueAnchor;
}

export type QueueReleaseTarget =
  | { kind: 'valid-connection' | 'node' | 'ruler' }
  | { kind: 'blank'; position: QueuePoint }
  | { kind: 'source' | 'outside' | 'cancelled' | 'blocked-ui' };

export type QueueInvocationDecision =
  | { kind: 'ordinary-connection' }
  | { kind: 'ordinary-draft'; nodeId: string; position: QueuePoint; sourceHandle: string | null }
  | { kind: 'cancel' }
  | { kind: 'queue'; nodeId: string; existingQueueId?: string; position: QueuePoint; anchor: QueueAnchor };

/** Insert after App.onConnectEnd's ordinary handle/node branches, before
 * createQuestionDraft. The function makes no store, network, focus or camera writes. */
export function decideQueueInvocation(input: {
  origin: QueueInvocationOrigin;
  target: QueueReleaseTarget;
  activeProjectId: string;
  sourceExists: boolean;
  writable: boolean;
  existingQueueId?: string;
}): QueueInvocationDecision {
  const { origin, target } = input;
  if (!input.writable || !input.sourceExists || input.activeProjectId !== origin.projectId) return { kind: 'cancel' };
  if (target.kind === 'valid-connection' || target.kind === 'node' || target.kind === 'ruler') return { kind: 'ordinary-connection' };
  if (target.kind !== 'blank') return { kind: 'cancel' };
  if (!origin.eligibleConversation || !origin.runningAtStart && origin.sourceKind !== 'queue-entry') {
    return { kind: 'ordinary-draft', nodeId: origin.nodeId, position: target.position, sourceHandle: origin.sourceHandle };
  }
  return {
    kind: 'queue', nodeId: origin.nodeId, existingQueueId: input.existingQueueId,
    position: target.position, anchor: { ...origin.anchor },
  };
}

/** The map itself belongs to the project's single store transaction. Never
 * reconstruct items from a reconnect snapshot or create a second queue per owner. */
export function lookupOwnerQueue<T extends { id: string; ownerNodeId: string }>(
  queues: readonly T[], ownerNodeId: string,
): T | undefined {
  return queues.find(queue => queue.ownerNodeId === ownerNodeId);
}
