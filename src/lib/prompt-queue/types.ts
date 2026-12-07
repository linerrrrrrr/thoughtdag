/** Existing project resources only. No File, Blob, base64 or copied payload. */
export interface AttachmentRef {
  id: string;
  name: string;
  type: string;
  size: number;
  isExtracting?: boolean;
  resourceRevision?: string;
}
export type PromptMode = 'queue' | 'guide';
export interface PromptItem<A extends AttachmentRef = AttachmentRef> {
  id: string;
  text: string;
  mode: PromptMode;
  attachments: readonly A[];
  revision: number;
}
export interface Point { x: number; y: number }
export interface DetachedPlacement { nodeId: string; contextNodeId: string; position: Point }
export interface RunIdentity {
  projectId: string;
  nodeId: string;
  runId: string;
  /** Immutable answer/question version identity; never the current responseIndex. */
  versionKey: string;
}
export interface RunObservation extends RunIdentity {
  status: 'running' | 'completed' | 'stopped' | 'failed';
  canSteer: boolean;
  canSteerAttachments: boolean;
}
export interface GuidanceLookup {
  requestId: string;
  target: RunIdentity;
}
export interface GuidanceRequest extends GuidanceLookup {
  nativeRunId: string;
  prompt: string;
  files: { resourceRevision: string; name: string; revision: string }[];
}
export interface GuidanceReceipt extends GuidanceLookup {
  version: 1;
  outcome: 'accepted' | 'not-accepted' | 'unknown';
  receivedAt?: string;
  reason?: string;
}
export type AttemptPhase = 'prepared' | 'dispatching' | 'uncertain' | 'accepted' | 'not-accepted' | 'cancelled';
export interface AttemptRecord {
  attemptId: string;
  epoch: string;
  target: RunIdentity;
  payload: PromptItem<AttachmentRef>;
  /** Reserved atomically before queue node creation; absent for guide. */
  childNodeId?: string;
  phase: AttemptPhase;
  acceptedRun?: RunIdentity;
  receivedAt?: string;
}
export interface QueueDocument<A extends AttachmentRef = AttachmentRef> {
  schema: 1;
  id: string;
  projectId: string;
  /** Current canvas host; accepted queue children inherit the same queue id. */
  ownerNodeId: string;
  cursor: RunIdentity | null;
  order: readonly string[];
  items: Readonly<Record<string, PromptItem<A>>>;
  detached: Readonly<Record<string, DetachedPlacement>>;
  /** Durable admission journal, NOT a live lock or a promise to retry. */
  attempts: Readonly<Record<string, AttemptRecord>>;
}
export interface RuntimeClaim { attemptId: string; epoch: string; planIndex: number }
export interface QueueRuntime {
  epoch: string;
  enabled: boolean;
  run: RunObservation | null;
  /** Reserved children may complete before admission ACK; never persist this event cache. */
  earlyRuns: Readonly<Record<string, RunObservation>>;
  plan: readonly PromptItem<AttachmentRef>[];
  next: number;
  claim: RuntimeClaim | null;
  reason: string | null;
}
export interface QueueState<A extends AttachmentRef = AttachmentRef> {
  document: QueueDocument<A>;
  runtime: QueueRuntime;
}
export interface DispatchCommand extends AttemptRecord {
  projectId: string;
  queueId: string;
}
export interface Ack {
  projectId: string;
  queueId: string;
  attemptId: string;
  epoch: string;
  target: RunIdentity;
  outcome: 'accepted' | 'not-accepted' | 'unknown';
  receivedAt?: string;
  /** Queue acceptance must identify the reserved child and its actual generation. */
  acceptedRun?: RunObservation;
}
export interface PlacementSnapshot {
  order: readonly string[];
  detached: Readonly<Record<string, DetachedPlacement>>;
}
export type PlacementAction =
  | { type: 'reorder'; id: string; index: number }
  | { type: 'detach'; id: string; nodeId: string; position: Point }
  | { type: 'reattach'; id: string; index: number };
export type Decision =
  | { kind: 'paused' | 'wait' | 'blocked' | 'done'; reason: string }
  | { kind: 'ready'; payload: PromptItem<AttachmentRef>; target: RunIdentity };
