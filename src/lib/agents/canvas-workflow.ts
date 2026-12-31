import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import type { StoreState } from '../../store/types';
import type { ThoughtData, ThoughtNode } from '../../types';
import { useProjects } from '../../store/projects';
import { isInterruptedResponse } from '../node-execution';
import { dialogueStatus, executionDetails } from './canvas-draft';
import { fail, requireValue, ui, type Context } from './canvas-operations';

type Phase = 'pending' | 'running' | 'completed' | 'interrupted' | 'failed' | 'skipped';
type Invocation = (state: StoreState) => void | Promise<void>;
export type DialogueStep = {
  node: ThoughtNode;
  dependencies: string[];
  submit: Invocation;
  valid: (live: StoreState) => boolean;
  sibling?: boolean;
};
type Step = DialogueStep & {
  phase: Phase;
  reason?: string;
  versionKey?: string;
  output?: ThoughtData;
};
type Row = ReturnType<typeof statusRow>;

function matches(step: Step, node?: ThoughtNode) {
  const d = node?.data;
  if (!d || d.nodeNumber !== step.node.data.nodeNumber) return false;
  // The stream can clear its loading flag and live version before the store
  // records promptLatestRun. Only the submission's completion callback can
  // settle that interval. A different active run still invalidates this one.
  if (step.phase === 'running') return !!step.versionKey && (!d.isLoading || d.livePromptVersion === step.versionKey);
  if (!step.output) return true;
  const snapshot = step.output;
  return !d.isLoading && d.promptLatestRun?.versionKey === step.versionKey && d.responses === snapshot.responses
    && d.responseIndex === snapshot.responseIndex && d.question === snapshot.question && d.response === snapshot.response;
}

function statusRow(node?: ThoughtNode, step?: Step) {
  const number = step?.node.data.nodeNumber ?? node?.data.nodeNumber;
  if (!node || step && !matches(step, node)) return { nodeNumber: number, status: 'changed', completed: false };
  const d = node.data, index = d.responseIndex;
  const status = step ? step.phase === 'running' && d.isLoading ? dialogueStatus(d) : step.phase : dialogueStatus(d);
  const completed = status === 'completed';
  return { nodeNumber: number, status, completed, reason: step?.reason, version: index + 1,
    execution: executionDetails(d), live: d.liveGeneration,
    ...(completed && { answeredBy: d.generatedBy?.[index], effort: d.generatedEfforts?.[index], answerLength: d.responses[index]?.length }) };
}

function progress(rows: Row[]) {
  const awaitingApproval = rows.some(row => row.status === 'awaiting_approval');
  return { rows, awaitingApproval, completed: rows.every(row => row.completed),
    settled: !awaitingApproval && !rows.some(row => row.status === 'running' || row.status === 'pending') };
}

/** Scoped to one owner turn. A dispatch can proceed only while that turn and
 * canvas are live. Stopping the owner never schedules more paid requests. */
export class CanvasRun {
  readonly id = crypto.randomUUID();
  private readonly steps: Step[];
  private readonly listeners = new Set<() => void>();
  private closed = false;

  private readonly concurrency: number;
  constructor(steps: DialogueStep[], concurrency: number) {
    this.concurrency = concurrency;
    this.steps = steps.map(step => ({ ...step, phase: 'pending' }));
  }

  private notify() { for (const listener of this.listeners) listener(); }
  listen(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  close() {
    this.closed = true;
    for (const step of this.steps) if (step.phase === 'pending') {
      step.phase = 'skipped';
      step.reason = 'cancelled';
    }
    this.notify();
  }

  private node(state: StoreState, step: Step) {
    return state.nodes.find(n => n.id === step.node.id);
  }

  snapshot(state: StoreState) {
    return { runId: this.id, ...progress(this.steps.map(step => statusRow(this.node(state, step), step))) };
  }

  output(state: StoreState, number: number) {
    const step = this.steps.find(s => s.node.data.nodeNumber === number);
    if (!step?.output || step.phase !== 'completed' || !matches(step, this.node(state, step))) {
      fail('No unchanged completed answer in this run for that node. Check canvas_status.');
    }
    return step.output;
  }

  stopTargets(state: StoreState) {
    return this.steps.filter(step => step.phase === 'running').flatMap(step => {
      const node = this.node(state, step);
      return node?.data.isLoading && matches(step, node) ? [node] : [];
    });
  }

  private begin(c: Context, step: Step, live: StoreState) {
    const task = step.submit(live);
    const now = c.currentCanvas().state;
    if (step.sibling) {
      const sibling = now.nodes.find(n => !live.nodes.some(old => old.id === n.id) && n.data.isLoading && n.data.livePromptVersion);
      if (sibling) {
        c.grant(sibling);
        step.node = sibling;
      }
    }
    const target = this.node(now, step);
    step.versionKey = target?.data.livePromptVersion;
    if (!target?.data.isLoading || !step.versionKey || step.versionKey === step.node.data.promptLatestRun?.versionKey) {
      void Promise.resolve(task).catch(() => {});
      step.phase = 'failed';
      step.reason = 'not_started';
      return;
    }
    step.phase = 'running';
    const finish = (rejected: boolean) => {
      if (this.closed && !c.runs.has(this.id)) return;
      try {
        const node = this.node(c.checkCurrent(), step);
        const d = node?.data;
        if (!d || d.isLoading || d.promptLatestRun?.versionKey !== step.versionKey) {
          step.phase = 'failed';
          step.reason = 'changed';
        } else {
          step.output = d;
          step.phase = d.promptLatestRun?.status === 'stopped' || isInterruptedResponse(d) ? 'interrupted'
            : !rejected && d.promptLatestRun?.status === 'completed' && dialogueStatus(d) === 'completed' ? 'completed' : 'failed';
          if (step.phase === 'failed') step.reason = d.generationFailed ? 'generation_failed' : 'completion_not_verified';
        }
        this.pump(c);
      } catch { this.close(); }
    };
    void Promise.resolve(task).then(() => finish(false), () => finish(true));
  }

  pump(c: Context) {
    if (this.closed) { this.notify(); return; }
    let capacity = this.concurrency - this.steps.filter(s => s.phase === 'running').length;
    const pending = new Set(this.steps.filter(s => s.phase === 'pending'));
    // Revisit reverse-ordered descendants if an input was skipped synchronously.
    while (capacity && pending.size) {
      const before = pending.size;
      for (const step of pending) {
        const inputs = this.steps.filter(s => step.dependencies.includes(s.node.id));
        if (inputs.some(s => s.phase === 'pending' || s.phase === 'running')) continue;
        pending.delete(step);
        const live = c.checkCurrent();
        if (inputs.some(s => s.phase !== 'completed' || !matches(s, this.node(live, s)))) {
          step.phase = 'skipped';
          step.reason = 'input_failed_or_changed';
        } else {
          try {
            if (!step.valid(live)) {
              step.phase = 'skipped';
              step.reason = 'draft_or_context_changed';
            } else this.begin(c, step, live);
          } catch {
            step.phase = 'failed';
            step.reason = 'dispatch_failed';
          }
        }
        if (step.phase === 'running' && !--capacity) break;
      }
      if (pending.size === before) break;
    }
    this.notify();
  }
}

export function submitRun(c: Context, steps: DialogueStep[], concurrency = 1) {
  const run = new CanvasRun(steps, concurrency);
  c.runs.set(run.id, run);
  run.pump(c);
  const snapshot = run.snapshot(c.checkCurrent());
  return { ...snapshot, requested: snapshot.rows.some(r => r.status === 'running' || r.status === 'awaiting_approval'),
    created: steps[0]?.sibling ? snapshot.rows.map(r => r.nodeNumber).filter(n => n !== steps[0].node.data.nodeNumber) : [] };
}

export async function inspectRun(c: Context, name: 'canvas_status' | 'canvas_wait', input: unknown) {
  const args = actions[name].schema.parse(input);
  if (!!args.runId === !!args.nodeNumber) fail('Specify exactly one runId or nodeNumber.');
  const run = args.runId ? requireValue(c.runs.get(args.runId), 'run') : undefined;
  const target = args.nodeNumber ? c.resolve(args.nodeNumber) : undefined;
  if (target?.data.stepKind) fail('Expected a Chat or Agent.');
  if (name === 'canvas_wait' && target?.id === c.nodeId) fail('A turn cannot wait for itself.');
  const snapshot = () => {
    const live = c.checkCurrent();
    if (run) return run.snapshot(live);
    return progress([statusRow(live.nodes.find(n => n.id === target?.id))]);
  };
  const start = snapshot();
  if (name === 'canvas_status' || start.settled || start.awaitingApproval) return start;
  const timeout = 'timeoutMs' in args && typeof args.timeoutMs === 'number' ? args.timeoutMs : 20000;
  const timedOut = await new Promise<boolean>(resolve => {
    const finish = (expired: boolean) => {
      window.clearTimeout(timer);
      off(); offRun?.(); offProject();
      c.signal?.removeEventListener('abort', abort);
      resolve(expired);
    };
    const abort = () => finish(false);
    const changed = () => {
      try {
        const current = snapshot();
        if (current.settled || current.awaitingApproval) finish(false);
      } catch { abort(); }
    };
    const timer = window.setTimeout(() => finish(true), timeout);
    const off = c.currentCanvas().store.subscribe(changed);
    const offRun = run?.listen(changed);
    const offProject = useProjects.subscribe(p => { if (p.switching || p.activeId !== c.canvasId) abort(); });
    c.signal?.addEventListener('abort', abort, { once: true });
    if (c.signal?.aborted) abort(); else changed();
  });
  return { ...snapshot(), timedOut };
}

export function readResult(c: Context, input: unknown) {
  const { runId, nodeNumber, offset = 0, limit = 3000 } = actions.canvas_result.schema.parse(input);
  const d = requireValue(c.runs.get(runId), 'run').output(c.checkCurrent(), nodeNumber);
  const answer = d.responses[d.responseIndex];
  return { nodeNumber, version: d.responseIndex + 1, model: d.generatedBy?.[d.responseIndex], effort: d.generatedEfforts?.[d.responseIndex],
    text: answer.slice(offset, offset + limit), length: answer.length, nextOffset: offset + limit < answer.length ? offset + limit : undefined };
}

export function cancelRun(c: Context, input: unknown) {
  const { runId } = actions.canvas_cancel.schema.parse(input);
  const run = requireValue(c.runs.get(runId), 'run');
  const snapshot = run.snapshot(c.checkCurrent());
  if (snapshot.settled) return { changed: false, ...snapshot };
  return c.plan([], { runId, ...progress(snapshot.rows) }, live => {
    run.close();
    for (const node of run.stopTargets(live)) live.stopGeneration(node.id);
    return { requested: 'cancel', ...run.snapshot(c.checkCurrent()) };
  }, { review: ui('停止这批节点的生成，取消尚未开始的请求。', 'Stop this group and cancel pending requests.') +
    '\n' + snapshot.rows.map(r => '#' + r.nodeNumber).join(', ') });
}
