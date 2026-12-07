import type {
  Ack, AttachmentRef, AttemptRecord, Decision, DispatchCommand, PlacementAction,
  PlacementSnapshot, PromptItem, QueueDocument, QueueRuntime, QueueState, RunIdentity, RunObservation,
} from './types.ts';

const identity = (run: RunIdentity): RunIdentity => ({ projectId: run.projectId, nodeId: run.nodeId, runId: run.runId, versionKey: run.versionKey });
const sameRun = (a: RunIdentity | null, b: RunIdentity | null) => !!a && !!b
  && a.projectId === b.projectId && a.nodeId === b.nodeId && a.runId === b.runId && a.versionKey === b.versionKey;
const runKey = (run: RunIdentity) => JSON.stringify([run.projectId, run.nodeId, run.runId, run.versionKey]);
const keepTerminal = (previous: RunObservation | undefined | null, next: RunObservation) => previous
  && ((['stopped', 'failed'].includes(previous.status) && ['running', 'completed'].includes(next.status))
    || (previous.status === 'completed' && next.status === 'running')) ? previous : next;
function validObservation(value: unknown, projectId: string): value is RunObservation {
  return isRecord(value) && validIdentity(value, projectId)
    && typeof value.status === 'string' && ['running', 'completed', 'stopped', 'failed'].includes(value.status)
    && typeof value.canSteer === 'boolean' && typeof value.canSteerAttachments === 'boolean';
}
const pending = (attempt: AttemptRecord) => ['prepared', 'dispatching', 'uncertain'].includes(attempt.phase);
const nonempty = (item: PromptItem) => !!item.text.trim() || item.attachments.length > 0;
const copyRef = (ref: AttachmentRef): AttachmentRef => ({
  id: ref.id, name: ref.name, type: ref.type, size: ref.size,
  ...(ref.resourceRevision === undefined ? {} : { resourceRevision: ref.resourceRevision }),
  ...(ref.isExtracting === undefined ? {} : { isExtracting: ref.isExtracting }),
});
const snapshotItem = <A extends AttachmentRef>(item: PromptItem<A>, capture: (attachment: A) => AttachmentRef): PromptItem => ({
  id: item.id, revision: item.revision, mode: item.mode, text: item.text,
  attachments: item.attachments.map(attachment => {
    const ref = capture(attachment);
    if (ref.id !== attachment.id) throw new Error('Attachment capture must preserve resource identity.');
    return copyRef(ref);
  }),
});
const freshRuntime = (epoch: string, reason: string): QueueRuntime => ({
  epoch, enabled: false, run: null, earlyRuns: {}, plan: [], next: 0, claim: null, reason,
});

export function createQueue<A extends AttachmentRef>(input: {
  id: string; projectId: string; ownerNodeId: string; epoch: string; items?: readonly PromptItem<A>[];
}): QueueState<A> {
  const items = input.items ?? [];
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('Duplicate prompt id.');
  return {
    document: { schema: 1, id: input.id, projectId: input.projectId, ownerNodeId: input.ownerNodeId,
      cursor: null, order: items.map(item => item.id),
      items: Object.fromEntries(items.map(item => [item.id, { ...item, attachments: [...item.attachments] }])),
      detached: {}, attempts: {} },
    runtime: freshRuntime(input.epoch, 'new-queue-paused'),
  };
}

/** Pause only future work. A dispatched request needs a definitive ACK, not an assumed cancellation. */
export function pauseQueue<A extends AttachmentRef>(state: QueueState<A>, reason = 'user-paused'): QueueState<A> {
  const claim = state.runtime.claim, attempt = claim && state.document.attempts[claim.attemptId];
  const cancelled = attempt?.phase === 'prepared';
  return {
    document: cancelled ? { ...state.document, attempts: { ...state.document.attempts, [attempt.attemptId]: { ...attempt, phase: 'cancelled' } } } : state.document,
    runtime: { ...state.runtime, enabled: false, plan: [], next: 0, claim: cancelled ? null : claim, reason },
  };
}

export function decide<A extends AttachmentRef>(state: QueueState<A>): Decision {
  const { document: doc, runtime } = state;
  if (!runtime.enabled) return { kind: 'paused', reason: runtime.reason ?? 'paused' };
  if (runtime.claim) return { kind: 'wait', reason: 'single-active-claim' };
  if (Object.values(doc.attempts).some(pending)) return { kind: 'blocked', reason: 'unresolved-admission' };
  const payload = runtime.plan[runtime.next];
  if (!payload) return { kind: 'done', reason: 'plan-complete' };
  return eligibility(state, payload);
}

function eligibility<A extends AttachmentRef>(state: QueueState<A>, payload: PromptItem): Decision {
  const { document: doc, runtime } = state, run = runtime.run;
  if (!run || !sameRun(doc.cursor, run)) return { kind: 'blocked', reason: 'run-unavailable' };
  if (doc.items[payload.id]?.revision !== payload.revision || !doc.order.includes(payload.id))
    return { kind: 'blocked', reason: 'draft-changed' };
  if (payload.attachments.some(attachment => attachment.isExtracting))
    return { kind: 'blocked', reason: 'attachments-not-ready' };
  if (payload.mode === 'guide') {
    if (run.status !== 'running') return { kind: 'blocked', reason: 'guide-requires-running-target' };
    if (!run.canSteer) return { kind: 'blocked', reason: 'steer-unsupported' };
    if (payload.attachments.length && !run.canSteerAttachments) return { kind: 'blocked', reason: 'steer-attachments-unsupported' };
  } else {
    if (run.status === 'running') return { kind: 'wait', reason: 'wait-for-normal-completion' };
    if (run.status !== 'completed') return { kind: 'blocked', reason: 'parent-did-not-complete' };
  }
  return { kind: 'ready', payload, target: identity(run) };
}

function settle<A extends AttachmentRef>(state: QueueState<A>): QueueState<A> {
  const decision = decide(state);
  return decision.kind === 'blocked' || decision.kind === 'done' ? pauseQueue(state, decision.reason) : state;
}

/** Explicit Run captures every nonempty queued revision in order; there is no per-item enable flag. */
export function startQueue<A extends AttachmentRef>(state: QueueState<A>, captureAttachment: (attachment: A) => AttachmentRef): QueueState<A> {
  if (Object.values(state.document.attempts).some(pending)) return pauseQueue(state, 'unresolved-admission');
  const items = state.document.order.map(id => state.document.items[id]).filter(item => item && nonempty(item));
  if (items.some(item => Object.values(state.document.attempts).some(attempt => attempt.phase === 'accepted'
    && attempt.payload.id === item.id && attempt.payload.revision === item.revision))) return pauseQueue(state, 'accepted-revision-still-present');
  return settle({ ...state, runtime: { ...state.runtime, enabled: true,
    plan: items.map(item => snapshotItem(item, captureAttachment)), next: 0, claim: null, reason: null } });
}

/** Call inside one atomic store update. Persist the returned journal before beginDispatch. */
export function claimNext<A extends AttachmentRef>(state: QueueState<A>, ids: { attemptId: string; childNodeId?: string }): QueueState<A> {
  const decision = decide(state);
  if (decision.kind !== 'ready') return settle(state);
  if (!ids.attemptId || state.document.attempts[ids.attemptId]) throw new Error('Attempt ids must be globally unique and never reused.');
  if (decision.payload.mode === 'queue' && (!ids.childNodeId || ids.childNodeId === decision.target.nodeId))
    throw new Error('Reserve a new child node id before queue admission.');
  if (ids.childNodeId && Object.values(state.document.attempts).some(attempt => attempt.childNodeId === ids.childNodeId))
    throw new Error('Reserved child node id already used.');
  const attempt: AttemptRecord = { attemptId: ids.attemptId, epoch: state.runtime.epoch,
    target: decision.target, payload: decision.payload, phase: 'prepared',
    ...(decision.payload.mode === 'queue' ? { childNodeId: ids.childNodeId } : {}) };
  return { document: { ...state.document, attempts: { ...state.document.attempts, [ids.attemptId]: attempt } },
    runtime: { ...state.runtime, claim: { attemptId: ids.attemptId, epoch: state.runtime.epoch, planIndex: state.runtime.next } } };
}

/** Persist the returned dispatching state DURABLY before issuing command. A second call produces no command. */
export function beginDispatch<A extends AttachmentRef>(state: QueueState<A>, attemptId: string): { state: QueueState<A>; command: DispatchCommand | null } {
  const claim = state.runtime.claim, attempt = state.document.attempts[attemptId];
  if (!claim || claim.attemptId !== attemptId || claim.epoch !== state.runtime.epoch || !attempt || attempt.phase !== 'prepared')
    return { state, command: null };
  const decision = eligibility(state, attempt.payload);
  if (!state.runtime.enabled || decision.kind !== 'ready' || !sameRun(decision.target, attempt.target))
    return { state: pauseQueue(state, 'target-changed-before-admission'), command: null };
  const dispatched: AttemptRecord = { ...attempt, phase: 'dispatching' };
  return { state: { ...state, document: { ...state.document, attempts: { ...state.document.attempts, [attemptId]: dispatched } } },
    command: { ...dispatched, projectId: state.document.projectId, queueId: state.document.id } };
}

/** Only authoritative run events enter here; isLoading=false is not proof of successful completion. */
export function observeRun<A extends AttachmentRef>(state: QueueState<A>, run: RunObservation): QueueState<A> {
  const doc = state.document, cursor = doc.cursor;
  if (!validObservation(run, doc.projectId)) return state;
  if (run.nodeId !== (cursor?.nodeId ?? doc.ownerNodeId)) {
    const expectedChild = Object.values(doc.attempts).some(attempt => ['dispatching', 'uncertain'].includes(attempt.phase)
      && attempt.payload.mode === 'queue' && attempt.childNodeId === run.nodeId);
    if (!expectedChild) return state;
    const key = runKey(run), latest = keepTerminal(state.runtime.earlyRuns[key], run);
    return { ...state, runtime: { ...state.runtime, earlyRuns: { ...state.runtime.earlyRuns, [key]: { ...latest } } } };
  }
  if (cursor && !sameRun(cursor, run)) return state;
  const previous = state.runtime.run;
  if (keepTerminal(previous, run) !== run) return state;
  const next = { ...state, document: { ...doc, cursor: identity(run) }, runtime: { ...state.runtime, run: { ...run } } };
  if (run.status === 'stopped' || run.status === 'failed') return pauseQueue(next, 'parent-' + run.status);
  return settle(next);
}

/** Only an authoritative host activation may replace run identity; old event callbacks may not. */
export function bindRun<A extends AttachmentRef>(state: QueueState<A>, run: RunObservation, nextEpoch: string): QueueState<A> {
  if (!validObservation(run, state.document.projectId) || run.nodeId !== state.document.ownerNodeId) throw new Error('Run belongs to another queue host or has invalid status.');
  const paused = suspendQueue(state, nextEpoch);
  return observeRun({ ...paused, document: { ...paused.document, cursor: identity(run) } }, run);
}

/** Stale ACKs settle only their original journal entry/version. They never pick the current node. */
export function acknowledge<A extends AttachmentRef>(state: QueueState<A>, ack: Ack): QueueState<A> {
  if (!ack || typeof ack !== 'object') return state;
  const doc = state.document, attempt = doc.attempts[ack.attemptId];
  if (ack.projectId !== doc.projectId || ack.queueId !== doc.id || !attempt || ack.epoch !== attempt.epoch || !sameRun(ack.target, attempt.target)) return state;
  if (['accepted', 'not-accepted', 'cancelled', 'prepared'].includes(attempt.phase)) return state;
  const currentClaim = state.runtime.claim?.attemptId === attempt.attemptId;
  if (ack.outcome !== 'accepted') {
    // JSON/older hosts are not protected by the TypeScript union. Only explicit rejection permits retry.
    const phase = ack.outcome === 'not-accepted' ? 'not-accepted' : 'uncertain';
    const next = { document: { ...doc, attempts: { ...doc.attempts, [attempt.attemptId]: { ...attempt, phase } as AttemptRecord } },
      runtime: { ...state.runtime, claim: currentClaim ? null : state.runtime.claim } };
    return pauseQueue(next, phase === 'uncertain' ? 'admission-unknown-no-retry' : 'not-accepted-draft-kept');
  }
  const child = ack.acceptedRun;
  if (attempt.payload.mode === 'queue' && (!validObservation(child, doc.projectId) || child.nodeId !== attempt.childNodeId))
    return acknowledge(state, { ...ack, outcome: 'unknown' });
  if (attempt.payload.mode === 'guide' && child && !sameRun(child, attempt.target)) return acknowledge(state, { ...ack, outcome: 'unknown' });
  const acceptedRun = attempt.payload.mode === 'queue' ? identity(child!) : attempt.target;
  const latestChild = child && keepTerminal(state.runtime.earlyRuns[runKey(child)], child);
  const accepted: AttemptRecord = { ...attempt, phase: 'accepted', acceptedRun,
    ...(typeof ack.receivedAt === 'string' && Number.isFinite(Date.parse(ack.receivedAt)) && { receivedAt: ack.receivedAt }) };
  const item = doc.items[attempt.payload.id], unchanged = item?.revision === attempt.payload.revision;
  const items = { ...doc.items };
  if (unchanged) delete items[attempt.payload.id];
  const advancesCursor = attempt.payload.mode === 'queue' && sameRun(doc.cursor, attempt.target);
  const canContinue = currentClaim && state.runtime.epoch === attempt.epoch && state.runtime.enabled
    && state.runtime.claim?.planIndex === state.runtime.next && sameRun(doc.cursor, attempt.target);
  const next: QueueState<A> = {
    document: { ...doc, items, order: unchanged ? doc.order.filter(id => id !== attempt.payload.id) : doc.order,
      cursor: advancesCursor ? acceptedRun : doc.cursor, ownerNodeId: advancesCursor ? acceptedRun.nodeId : doc.ownerNodeId,
      attempts: { ...doc.attempts, [attempt.attemptId]: accepted } },
    runtime: { ...state.runtime, claim: currentClaim ? null : state.runtime.claim,
      next: canContinue ? state.runtime.next + 1 : state.runtime.next,
      earlyRuns: Object.fromEntries(Object.entries(state.runtime.earlyRuns).filter(([, observation]) => observation.nodeId !== attempt.childNodeId)),
      run: advancesCursor && state.runtime.epoch === attempt.epoch ? { ...latestChild! } : state.runtime.run },
  };
  return settle(next);
}

/** Project change/shutdown invalidates callbacks' authority to advance; unresolved admission remains durable. */
export function suspendQueue<A extends AttachmentRef>(state: QueueState<A>, nextEpoch: string): QueueState<A> {
  if (!nextEpoch || nextEpoch === state.runtime.epoch) throw new Error('A project activation needs a fresh epoch nonce.');
  const attempts = Object.fromEntries(Object.entries(state.document.attempts).map(([id, attempt]) => [id,
    attempt.phase === 'prepared' ? { ...attempt, phase: 'cancelled' as const }
      : attempt.phase === 'dispatching' ? { ...attempt, phase: 'uncertain' as const } : attempt]));
  return { document: { ...state.document, attempts }, runtime: freshRuntime(nextEpoch, 'project-inactive') };
}

/** Preserve even an explicitly empty draft. Editing never submits or changes an in-flight snapshot. */
export function editItem<A extends AttachmentRef>(state: QueueState<A>, id: string, patch: Partial<Pick<PromptItem<A>, 'text' | 'mode' | 'attachments'>>): QueueState<A> {
  const item = state.document.items[id];
  if (!item) throw new Error('Unknown prompt.');
  const paused = pauseQueue(state, 'draft-edited');
  const updated: PromptItem<A> = { ...item, ...patch, id, revision: item.revision + 1,
    attachments: patch.attachments ? [...patch.attachments] : item.attachments };
  return { ...paused, document: { ...paused.document, items: { ...paused.document.items, [id]: updated } } };
}

export function addItem<A extends AttachmentRef>(state: QueueState<A>, item: PromptItem<A>): QueueState<A> {
  if (state.document.items[item.id]) throw new Error('Duplicate prompt id.');
  const paused = pauseQueue(state, 'draft-added');
  return { ...paused, document: { ...paused.document, order: [...paused.document.order, item.id],
    items: { ...paused.document.items, [item.id]: { ...item, attachments: [...item.attachments] } } } };
}

export function selectQueueItems<A extends AttachmentRef>(state: QueueState<A>): readonly PromptItem<A>[] {
  return state.document.order.map(id => {
    const item = state.document.items[id];
    if (!item) throw new Error('Queue order references a missing prompt.');
    return item;
  });
}

/** Prepared claims can still be cancelled locally; admitted/unknown requests must be resolved first. */
export function lockedPromptIds<A extends AttachmentRef>(state: QueueState<A>): ReadonlySet<string> {
  return new Set(Object.values(state.document.attempts)
    .filter(attempt => attempt.phase === 'dispatching' || attempt.phase === 'uncertain')
    .map(attempt => attempt.payload.id));
}

/** One atomic drop commit; the proposed ids must be an exact permutation of this queue. */
export function reorderItems<A extends AttachmentRef>(state: QueueState<A>, ids: readonly string[]): QueueState<A> {
  const previous = state.document.order;
  if (ids.length !== previous.length || new Set(ids).size !== ids.length || ids.some(id => !previous.includes(id)))
    throw new Error('Reorder requires an exact permutation of queued prompt ids.');
  const paused = pauseQueue(state, 'placement-edited');
  for (const id of lockedPromptIds(paused)) if (previous.indexOf(id) !== ids.indexOf(id))
    throw new Error('Cannot change the position of an unresolved admission.');
  return { ...paused, document: { ...paused.document, order: [...ids] } };
}

export function snapshotPlacement<A extends AttachmentRef>(state: QueueState<A>): PlacementSnapshot {
  return { order: [...state.document.order], detached: Object.fromEntries(Object.entries(state.document.detached)
    .map(([id, placement]) => [id, { ...placement, position: { ...placement.position } }])) };
}
const locked = <A extends AttachmentRef>(state: QueueState<A>, id: string) => Object.values(state.document.attempts)
  .some(attempt => pending(attempt) && attempt.payload.id === id);

/** Commit this placement AND graph-node/edge changes in the same host transaction. No copy of the prompt. */
export function placeItem<A extends AttachmentRef>(state: QueueState<A>, action: PlacementAction): QueueState<A> {
  const doc = state.document;
  if (!doc.items[action.id]) throw new Error('Unknown prompt.');
  const paused = pauseQueue(state, 'placement-edited');
  if (locked(paused, action.id)) throw new Error('Resolve admission before moving this prompt.');
  if (action.type === 'reorder' && !doc.order.includes(action.id)) throw new Error('Only queued prompts can be reordered.');
  const order = doc.order.filter(id => id !== action.id), detached = { ...doc.detached };
  delete detached[action.id];
  if (action.type === 'detach') {
    if (!action.nodeId || action.nodeId === doc.ownerNodeId || Object.values(detached).some(placement => placement.nodeId === action.nodeId)) throw new Error('Reserve a unique prompt node id.');
    if (!Number.isFinite(action.position.x) || !Number.isFinite(action.position.y)) throw new Error('Invalid canvas position.');
    detached[action.id] = { nodeId: action.nodeId, contextNodeId: doc.cursor?.nodeId ?? doc.ownerNodeId, position: { ...action.position } };
  } else {
    if (!Number.isFinite(action.index)) throw new Error('Invalid queue index.');
    order.splice(Math.max(0, Math.min(Math.trunc(action.index), order.length)), 0, action.id);
  }
  return { ...paused, document: { ...paused.document, order, detached } };
}

/** Structural undo preserves newer text/files, additions, and consumed/deleted items. */
export function restorePlacement<A extends AttachmentRef>(state: QueueState<A>, saved: PlacementSnapshot): QueueState<A> {
  const doc = state.document, known = new Set([...saved.order, ...Object.keys(saved.detached)]);
  const order = [...saved.order.filter(id => doc.items[id]), ...doc.order.filter(id => !known.has(id))];
  const detached = Object.fromEntries([...Object.entries(saved.detached).filter(([id]) => doc.items[id]),
    ...Object.entries(doc.detached).filter(([id]) => !known.has(id))].map(([id, placement]) => [id, { ...placement, position: { ...placement.position } }]));
  const paused = pauseQueue(state, 'placement-restored');
  for (const id of Object.keys(doc.items)) if (locked(paused, id) && (doc.order.indexOf(id) !== order.indexOf(id)
    || JSON.stringify(doc.detached[id]) !== JSON.stringify(detached[id]))) throw new Error('Cannot undo an unresolved admission.');
  return { ...paused, document: { ...paused.document, order, detached } };
}

/** Explicit codec strips runtime, blobs and full project Attachment payloads from persistence. */
export function serializeQueue<A extends AttachmentRef>(state: QueueState<A>, encodeAttachment: (attachment: A) => AttachmentRef): QueueDocument {
  const doc = state.document;
  return { ...doc, cursor: doc.cursor && identity(doc.cursor), order: [...doc.order],
    items: Object.fromEntries(Object.entries(doc.items).map(([id, item]) => [id, snapshotItem(item, encodeAttachment)])),
    detached: snapshotPlacement(state).detached,
    attempts: Object.fromEntries(Object.entries(doc.attempts).map(([id, attempt]) => [id, {
      ...attempt, target: identity(attempt.target), payload: snapshotItem(attempt.payload, copyRef),
      ...(attempt.acceptedRun ? { acceptedRun: identity(attempt.acceptedRun) } : {}),
    }])) };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Invalid queue document: ' + message);
}
function validIdentity(value: unknown, projectId: string): value is RunIdentity {
  return isRecord(value) && value.projectId === projectId && isId(value.nodeId) && isId(value.runId) && isId(value.versionKey);
}
function validatePrompt(value: unknown, expectedId?: string): asserts value is PromptItem {
  check(isRecord(value), 'prompt must be an object');
  check(isId(value.id) && (expectedId === undefined || value.id === expectedId), 'prompt key/id mismatch');
  check(typeof value.text === 'string' && typeof value.mode === 'string' && ['queue', 'guide'].includes(value.mode), 'invalid prompt text/mode');
  check(typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 0, 'invalid revision');
  check(Array.isArray(value.attachments), 'attachments must be resource references');
  for (const ref of value.attachments) {
    check(isRecord(ref) && isId(ref.id) && typeof ref.name === 'string' && typeof ref.type === 'string'
      && typeof ref.size === 'number' && Number.isFinite(ref.size) && ref.size >= 0, 'invalid attachment reference');
    check((ref.resourceRevision === undefined || isId(ref.resourceRevision))
      && (ref.isExtracting === undefined || typeof ref.isExtracting === 'boolean'), 'invalid attachment metadata');
    check(Object.keys(ref).every(key => ['id', 'name', 'type', 'size', 'resourceRevision', 'isExtracting'].includes(key)), 'attachment payloads must stay in project resources');
  }
}
/** Fail closed: never discard a malformed journal and then permit the original payload to resend. */
function validateDocument(value: unknown): asserts value is QueueDocument {
  check(isRecord(value) && value.schema === 1, 'unsupported schema');
  check(isId(value.id) && isId(value.projectId) && isId(value.ownerNodeId), 'missing queue identity');
  const projectId = value.projectId;
  check(value.cursor === null || (validIdentity(value.cursor, projectId) && value.cursor.nodeId === value.ownerNodeId), 'cursor/owner mismatch');
  check(Array.isArray(value.order) && value.order.every(isId) && isRecord(value.items)
    && isRecord(value.detached) && isRecord(value.attempts), 'invalid queue collections');
  const items = value.items, detached = value.detached, attempts = value.attempts;
  for (const [id, item] of Object.entries(items)) validatePrompt(item, id);
  const placed = [...value.order, ...Object.keys(detached)];
  check(new Set(placed).size === placed.length && placed.length === Object.keys(items).length
    && placed.every(id => Object.hasOwn(items, id)), 'every prompt needs exactly one placement');
  const detachedNodes = new Set<string>();
  for (const placement of Object.values(detached)) {
    check(isRecord(placement) && isId(placement.nodeId) && isId(placement.contextNodeId)
      && isRecord(placement.position) && typeof placement.position.x === 'number' && Number.isFinite(placement.position.x)
      && typeof placement.position.y === 'number' && Number.isFinite(placement.position.y), 'invalid detached placement');
    check(placement.nodeId !== value.ownerNodeId && !detachedNodes.has(placement.nodeId), 'duplicate detached node');
    detachedNodes.add(placement.nodeId);
  }
  const childNodes = new Set<string>();
  for (const [id, raw] of Object.entries(attempts)) {
    check(isRecord(raw) && raw.attemptId === id && isId(id) && isId(raw.epoch), 'attempt key/id mismatch');
    check(validIdentity(raw.target, projectId), 'invalid attempt target');
    check(typeof raw.phase === 'string' && ['prepared', 'dispatching', 'uncertain', 'accepted', 'not-accepted', 'cancelled'].includes(raw.phase), 'unknown admission phase');
    validatePrompt(raw.payload);
    if (raw.payload.mode === 'queue') {
      check(isId(raw.childNodeId) && raw.childNodeId !== raw.target.nodeId && !childNodes.has(raw.childNodeId), 'invalid reserved child');
      childNodes.add(raw.childNodeId);
    } else check(raw.childNodeId === undefined, 'guide must not create a child');
    if (raw.phase === 'accepted') {
      check(validIdentity(raw.acceptedRun, projectId), 'accepted attempt needs its original run identity');
      check(raw.payload.mode === 'queue' ? raw.acceptedRun.nodeId === raw.childNodeId : sameRun(raw.acceptedRun, raw.target), 'accepted target mismatch');
    } else check(raw.acceptedRun === undefined, 'unaccepted attempt cannot claim a receipt');
  }
}

/** Restoration never recreates a live CLAIM or an enabled plan. Unknown admission blocks explicit retry too. */
export function restoreQueue<A extends AttachmentRef>(doc: unknown, hydrateAttachment: (attachment: AttachmentRef) => A, epoch: string): QueueState<A> {
  validateDocument(doc);
  check(isId(epoch), 'activation epoch is required');
  const items = Object.fromEntries(Object.entries(doc.items).map(([id, item]) => [id, { ...item,
    attachments: item.attachments.map(ref => {
      const attachment = hydrateAttachment(copyRef(ref));
      if (attachment.id !== ref.id) throw new Error('Attachment hydration must preserve resource identity.');
      return attachment;
    }) }]));
  const attempts = Object.fromEntries(Object.entries(doc.attempts).map(([id, attempt]) => [id, {
    ...attempt, target: identity(attempt.target), payload: snapshotItem(attempt.payload, copyRef),
    ...(attempt.acceptedRun ? { acceptedRun: identity(attempt.acceptedRun) } : {}),
    phase: attempt.phase === 'prepared' ? 'cancelled' as const : attempt.phase === 'dispatching' ? 'uncertain' as const : attempt.phase,
  }]));
  return { document: { ...doc, cursor: doc.cursor && identity(doc.cursor), order: [...doc.order], items, attempts, detached: Object.fromEntries(Object.entries(doc.detached)
    .map(([id, placement]) => [id, { ...placement, position: { ...placement.position } }])) },
    runtime: freshRuntime(epoch, 'restored-paused') };
}
