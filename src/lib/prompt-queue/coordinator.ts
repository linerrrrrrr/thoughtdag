import { acknowledge, beginDispatch, claimNext, decide, observeRun, pauseQueue, startQueue, suspendQueue } from './model.ts';
import type { Ack, AttachmentRef, AttemptRecord, DispatchCommand, QueueState, RunIdentity, RunObservation } from './types.ts';

export interface QueueScope { projectId: string; queueId: string }
export interface QueueTransaction<A extends AttachmentRef, R> {
  state: QueueState<A>;
  result: R;
  /** Apply presentation to this ORIGINAL run/version in the same graph update.
   * Guide: append one ordinary user bubble. Queue: adopt the reserved child.
   * Absent on duplicate receipts. Never append to the currently selected node. */
  admitted?: AttemptRecord;
}
export interface QueueCoordinatorPorts<A extends AttachmentRef> {
  read(scope: QueueScope): QueueState<A> | null;
  /** A synchronous atomic Zustand update, also addressable for an inactive project. */
  transact<R>(scope: QueueScope, update: (state: QueueState<A>) => QueueTransaction<A, R>): R | undefined;
  /** Must resolve only when all preceding queue/graph/resource writes are durable. */
  flush(scope: QueueScope): Promise<void>;
  isActive(scope: QueueScope): boolean;
  newAttemptId(): string;
  newNodeId(): string;
  captureAttachment(attachment: A): AttachmentRef;
  /** Return promptly on admission. This is NOT the existing addQuestion Promise.
   * The adapter enforces target run/version + idempotency at its admission boundary. */
  dispatch(command: DispatchCommand): Promise<Ack>;
  /** Read-only lookup; a receipt query must never issue the request again. */
  queryReceipt(command: DispatchCommand): Promise<Ack>;
  /** Authoritative events indexed by immutable identity, including events before ACK. */
  latestRun(identity: RunIdentity): RunObservation | null;
  reportError(error: unknown): void;
}

const sameRun = (a: RunIdentity | null, b: RunIdentity) => !!a && a.projectId === b.projectId
  && a.nodeId === b.nodeId && a.runId === b.runId && a.versionKey === b.versionKey;
const ackFor = (command: DispatchCommand, outcome: Ack['outcome']): Ack => ({
  projectId: command.projectId, queueId: command.queueId, attemptId: command.attemptId,
  epoch: command.epoch, target: command.target, outcome,
});

/** One coordinator per (project, queue). Mount outside component render/effects
 * that may remount under StrictMode. This module never calls a provider directly. */
export function createQueueCoordinator<A extends AttachmentRef>(scope: QueueScope, ports: QueueCoordinatorPorts<A>) {
  let work: Promise<void> | null = null;
  let requested = 0, processed = 0;

  const update = (reducer: (state: QueueState<A>) => QueueState<A>) => ports.transact(scope, state => {
    const next = reducer(state); return { state: next, result: next };
  });

  /** ACK and the newest child terminal event become visible atomically. Otherwise
   * a stale `running` receipt could briefly dispatch a guide to a completed child. */
  function commitAck(ack: Ack) {
    return ports.transact(scope, state => {
      const before = state.document.attempts[ack.attemptId];
      let next = acknowledge(state, ack);
      const after = next.document.attempts[ack.attemptId];
      const newlyAccepted = before?.phase !== 'accepted' && after?.phase === 'accepted';
      if (newlyAccepted && after.acceptedRun) {
        const latest = ports.latestRun(after.acceptedRun);
        if (latest) next = observeRun(next, latest);
      }
      return { state: next, result: next, ...(newlyAccepted ? { admitted: after } : {}) };
    });
  }

  function stillAdmissible(command: DispatchCommand): boolean {
    const state = ports.read(scope), run = state?.runtime.run;
    if (!ports.isActive(scope) || !state?.runtime.enabled || state.runtime.epoch !== command.epoch
      || state.runtime.claim?.attemptId !== command.attemptId
      || state.document.attempts[command.attemptId]?.phase !== 'dispatching'
      || !run || !sameRun(run, command.target)) return false;
    return command.payload.mode === 'guide'
      ? run.status === 'running' && run.canSteer && (!command.payload.attachments.length || run.canSteerAttachments)
      : run.status === 'completed';
  }

  async function step() {
    if (!ports.isActive(scope)) return;
    const snapshot = ports.read(scope);
    if (!snapshot || decide(snapshot).kind !== 'ready') return;
    const attemptId = ports.newAttemptId();
    const decision = decide(snapshot);
    if (decision.kind !== 'ready') return;
    const childNodeId = decision.payload.mode === 'queue' ? ports.newNodeId() : undefined;
    const claimed = update(state => claimNext(state, { attemptId, childNodeId }));
    if (claimed?.runtime.claim?.attemptId !== attemptId) return;
    let command: DispatchCommand | null = null;
    try {
      // Barrier 1: an attempt id and any reserved child id survive interruption.
      await ports.flush(scope);
      if (!ports.isActive(scope)) { update(state => pauseQueue(state, 'project-inactive')); await ports.flush(scope); return; }
      command = ports.transact(scope, state => {
        const prepared = beginDispatch(state, attemptId);
        return { state: prepared.state, result: prepared.command };
      }) ?? null;
      if (!command) { await ports.flush(scope); return; }
      // Barrier 2: crash recovery must know that an external admission might occur.
      await ports.flush(scope);
    } catch (error) {
      // No transport call occurred. It is safe to mark this local attempt not accepted.
      if (command) commitAck(ackFor(command, 'not-accepted'));
      else update(state => pauseQueue(state, 'persistence-failed-before-send'));
      ports.reportError(error); return;
    }

    if (!stillAdmissible(command)) {
      commitAck(ackFor(command, 'not-accepted'));
      try { await ports.flush(scope); } catch (error) { ports.reportError(error); }
      return;
    }
    let receipt: Ack;
    try { receipt = await ports.dispatch(command); }
    catch (error) {
      // Timeout/connection loss/abort after dispatch is NOT proof of rejection.
      receipt = ackFor(command, 'unknown'); ports.reportError(error);
    }
    commitAck(receipt);
    try { await ports.flush(scope); }
    catch (error) { update(state => pauseQueue(state, 'receipt-persistence-failed')); ports.reportError(error); return; }
    if (ports.isActive(scope) && ports.read(scope)?.runtime.enabled) requested++;
  }

  function pump(): Promise<void> {
    requested++;
    if (!work) {
      // Publish the single-flight promise before a synchronous store subscriber can wake us.
      work = Promise.resolve().then(async () => {
        while (processed < requested) { processed = requested; await step(); }
      }).catch(error => {
        update(state => pauseQueue(state, 'coordinator-failed')); ports.reportError(error);
      }).finally(() => {
        work = null;
        if (processed < requested) void pump();
      });
    }
    return work;
  }

  return {
    pump,
    async start() {
      if (!ports.isActive(scope)) return;
      update(state => startQueue(state, ports.captureAttachment));
      await pump();
    },
    async pause() {
      update(state => pauseQueue(state));
      await ports.flush(scope);
    },
    async observe(run: RunObservation) {
      update(state => observeRun(state, run));
      await pump();
    },
    async suspend(freshEpoch: string) {
      update(state => suspendQueue(state, freshEpoch));
      await ports.flush(scope);
    },
    /** May be called by the original project's background receipt listener. */
    async receive(receipt: Ack) {
      commitAck(receipt); await ports.flush(scope); await pump();
    },
    async reconcile(attemptId: string) {
      const state = ports.read(scope), attempt = state?.document.attempts[attemptId];
      if (!state || !attempt || !['dispatching', 'uncertain'].includes(attempt.phase)) return;
      const command: DispatchCommand = { ...attempt, projectId: state.document.projectId, queueId: state.document.id };
      const receipt = await ports.queryReceipt(command);
      commitAck(receipt); await ports.flush(scope);
      // Reconciliation does not turn an explicitly paused/restored queue back on.
      await pump();
    },
  };
}
