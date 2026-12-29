import { create } from 'zustand';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { RunnableEnvironment, RunnableKind, RunOutput, RunResult, ThoughtData } from '../types';
import { t } from '../i18n';
import { countTokens } from '../utils';
import { saveContentNodeSource } from './content';
import { diskStorageNamespace } from './disk-storage';
import { browserNamespace } from './managed-document-file';
import { condenseGuard } from './condense-guard';
import { toast } from './ui-store';
import { isLocalViewerOrigin, isViewerMode } from './viewer';

export type RunnableStatus = RunResult['status'] | 'queued' | 'running' | 'interrupting';
export interface RunnableSnapshot {
  runId: string;
  nodeId?: string;
  source: string;
  sourceHash?: string;
  status: RunnableStatus;
  output: string;
  outputs?: RunOutput[];
  outputTruncated?: boolean;
  outputIncomplete?: boolean;
  exitCode: number | null;
  createdAt?: string;
  startedAt?: string;
  finishedAt?: string;
  revision?: number;
  environment?: RunnableEnvironment;
  kernelGeneration?: number;
  notebookPhase?: 'starting-server' | 'starting-kernel' | 'connecting-kernel';
  notebookError?: RunResult['notebookError'];
  reason?: RunResult['reason'];
  cwd?: string;
  error?: string;
  clientRequestId?: string;
}
export interface RunnableTask extends RunnableSnapshot {
  canvasId: string;
  namespace: string;
  kind: RunnableKind;
  nodeId: string;
}

// Execution belongs to the host. These subscriptions only observe it; card
// unmounts, edits and canvas switches do not interrupt a running process.
export const useRunnableTasks = create<{
  active: ReadonlyMap<string, RunnableTask>;
  available?: boolean;
  disconnected: ReadonlySet<string>;
}>(() => ({ active: new Map(), disconnected: new Set() }));

// A server connection may be in use by several cards. Keep its live state
// out of the document and undo history. Reconnecting returns a fresh id.
export function markRunnableDisconnected(id: string) {
  useRunnableTasks.setState(state => ({ disconnected: new Set(state.disconnected).add(id) }));
}
export const runnableTaskKey = (canvasId: string | null, nodeId: string) => JSON.stringify([canvasId, nodeId]);
export const terminalRun = (status: RunnableStatus) => ['success', 'error', 'cancelled', 'timeout', 'truncated'].includes(status);
const polls = new Map<string, ReturnType<typeof setTimeout>>();
const recoveries = new Map<string, Promise<boolean>>();
const recentRecovery = new Map<string, number>();
const recoveredRuns = new Map<string, readonly RunnableSnapshot[]>();
const inFlightPolls = new Set<string>();
const settledRuns = new Set<string>();
const dismissedObservations = new Set<string>();

export class RunnableRequestError extends Error {
  readonly status: number;
  readonly definitiveRejection: boolean;
  readonly reason?: RunResult['reason'];
  constructor(message: string, status: number, reason?: RunResult['reason']) {
    super(message);
    this.reason = reason;
    this.name = 'RunnableRequestError';
    this.status = status;
    // A request timeout can occur after submission. It cannot prove that
    // the host rejected the code, even when delivered as an HTTP response.
    this.definitiveRejection = status >= 400 && status < 500 && status !== 408;
  }
}

function timestamp(value?: string): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The host uses epoch milliseconds; storage and older imports use ISO.
 * Normalize once at the boundary rather than compare mixed representations. */
export function normalizeRunnableSnapshot(value: unknown): RunnableSnapshot {
  if (!value || typeof value !== 'object') throw new Error(t('runnable.failedRequest'));
  const item = value as Record<string, unknown>;
  if (typeof item.runId !== 'string' || !item.runId || typeof item.source !== 'string' || typeof item.output !== 'string'
    || !['queued', 'running', 'interrupting', 'unknown', 'success', 'error', 'cancelled', 'timeout', 'truncated'].includes(String(item.status))
    || !(item.exitCode === null || Number.isInteger(item.exitCode))) throw new Error(t('runnable.failedRequest'));
  const date = (value: unknown): string | undefined => {
    const number = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(number) && Math.abs(number) <= 8.64e15 ? new Date(number).toISOString() : undefined;
  };
  return {
    ...item,
    createdAt: date(item.createdAt), startedAt: date(item.startedAt), finishedAt: date(item.finishedAt),
    revision: typeof item.revision === 'number' && Number.isSafeInteger(item.revision) && item.revision >= 0 ? item.revision : undefined,
  } as RunnableSnapshot;
}

const submissionTime = (task: Pick<RunnableSnapshot, 'createdAt' | 'startedAt' | 'finishedAt'>) =>
  timestamp(task.createdAt) || timestamp(task.startedAt) || timestamp(task.finishedAt);
const sameSubmission = (a: RunnableTask, b: RunnableTask) => a.runId === b.runId
  || Boolean(a.clientRequestId && b.clientRequestId && a.clientRequestId === b.clientRequestId);
const observationKeys = (canvasId: string, namespace: string, run: RunnableSnapshot) => {
  const clientId = run.clientRequestId || (run.runId.startsWith('pending:') ? run.runId.slice('pending:'.length) : undefined);
  return [JSON.stringify([namespace, canvasId, run.runId]),
    ...(clientId ? [JSON.stringify([namespace, canvasId, 'client', clientId])] : [])];
};
const submissionKeys = (task: RunnableTask) => observationKeys(task.canvasId, task.namespace, task);
function rememberSettled(task: RunnableTask) {
  for (const key of submissionKeys(task)) settledRuns.add(key);
  while (settledRuns.size > 512) settledRuns.delete(settledRuns.values().next().value!);
}

function stillObserving(task: RunnableTask) {
  const current = useRunnableTasks.getState().active.get(runnableTaskKey(task.canvasId, task.nodeId));
  return current && sameSubmission(current, task) ? current : undefined;
}

/** Execution eligibility is separate from whether the host answers now. */
export function isLocalRunnableApp() {
  return typeof window !== 'undefined' && !isViewerMode && !window.location.hash.startsWith('#view=')
    && /^https?:$/.test(window.location.protocol) && isLocalViewerOrigin(window.location);
}
export function runnableNamespace() {
  const namespace = diskStorageNamespace();
  return namespace === 'browser' ? browserNamespace() : namespace;
}

/** Full host listing for actions such as deletion. The card itself displays
 * only the latest run, which is insufficient to guard other clients' runs. */
export function getRecoveredRunnableRuns(canvasId: string): readonly RunnableSnapshot[] | undefined {
  return recoveredRuns.get(JSON.stringify([runnableNamespace(), canvasId]));
}

/** A confirmed decision to stop observing is distinct from process exit.
 * Keep it outside the bounded result history so old host records cannot
 * silently become tracked again after newer results rotate the history. */
export function isRunnableObservationDismissed(canvasId: string, run: RunnableSnapshot): boolean {
  const keys = observationKeys(canvasId, runnableNamespace(), run);
  if (keys.some(key => dismissedObservations.has(key))) return true;
  if (!run.nodeId || useProjects.getState().activeId !== canvasId) return false;
  const node = useStore.getState().nodes.find(item => item.id === run.nodeId);
  return !!node?.data.runnableDismissedObservations?.some(key => keys.includes(key));
}

let probe: Promise<void> | undefined;
/** Probing does not create a workspace, a process or a connection. */
export function checkLocalRunner(): Promise<void> {
  if (!isLocalRunnableApp()) {
    useRunnableTasks.setState({ available: false });
    return Promise.resolve();
  }
  if (useRunnableTasks.getState().available) return Promise.resolve();
  if (probe) return probe;
  probe = fetch('/__thoughtdag_run', {
    headers: { 'x-thoughtdag-run': '1' }, credentials: 'same-origin', cache: 'no-store',
  }).then(async response => {
    const info = response.ok && response.headers.get('content-type')?.includes('application/json') && await response.json();
    useRunnableTasks.setState({ available: info?.service === 'thoughtdag-local-runner' && info.version === 1 });
  }).catch(() => useRunnableTasks.setState({ available: false })).finally(() => { probe = undefined; });
  return probe;
}

export async function runnableRequest<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/__thoughtdag_run', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json', 'x-thoughtdag-run': '1' },
    body: JSON.stringify(body),
  });
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const result = isJson ? await response.json().catch(() => undefined) : undefined;
  if (!response.ok) throw new RunnableRequestError(typeof result?.error === 'string' ? result.error : t('runnable.failedRequest'), response.status, result?.reason);
  if (!isJson) throw new Error(t('runnable.localOnly'));
  if (result === undefined) throw new Error(t('runnable.failedRequest'));
  return result as T;
}

export async function validateLocalPython(pythonPath: string, signal?: AbortSignal) {
  const { local } = await runnableRequest<{ local: { available: boolean; error?: string } }>(
    { op: 'environments', pythonPath: pythonPath || undefined }, signal);
  if (!local.available) throw new Error(local.error || t('runnable.environmentUnavailable'));
}

export function updateRunnableNode(id: string, patch: Partial<ThoughtData>) {
  const store = useStore.getState();
  if (isViewerMode || useProjects.getState().switching || !store.nodes.some(node => node.id === id) || condenseGuard()) return false;
  store.pushHistory();
  store.setNodes(store.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...patch } } : node));
  store.pushHistory();
  return true;
}
export function saveRunnableSource(id: string, kind: RunnableKind, source: string) {
  return saveContentNodeSource(id, kind, source);
}
export function setRunnableEnvironment(id: string, environment: RunnableEnvironment) {
  return updateRunnableNode(id, { runnableEnvironment: environment });
}
export const runnableSourceRatio = (ratio?: number) => Number.isFinite(ratio) ? Math.min(.85, Math.max(.15, ratio!)) : .62;
export function setRunnableSourceRatio(id: string, ratio: number) {
  const previous = useStore.getState().nodes.find(node => node.id === id)?.data.runnableSourceRatio;
  if (runnableSourceRatio(previous) !== runnableSourceRatio(ratio)) updateRunnableNode(id, { runnableSourceRatio: runnableSourceRatio(ratio) });
}

function recordResult(task: RunnableTask) {
  if (!terminalRun(task.status) || useProjects.getState().activeId !== task.canvasId || useProjects.getState().switching) return;
  const node = useStore.getState().nodes.find(item => item.id === task.nodeId);
  if (!node || node.data.stepKind !== task.kind || node.data.runResult?.runId === task.runId
    || node.data.runHistory?.some(run => run.runId === task.runId)) return;
  // Older host records must never replace a more recent recorded execution.
  if (node.data.runResult && (submissionTime(node.data.runResult) || timestamp(node.data.runResult.ranAt)) > submissionTime(task)) return;
  const old = node.data.runResult;
  const output = task.output || task.error || '';
  const runResult: RunResult = {
    runId: task.runId, source: task.source, sourceHash: task.sourceHash,
    exitCode: task.exitCode, status: task.status as RunResult['status'],
    ranAt: task.finishedAt || task.startedAt || new Date().toISOString(),
    createdAt: task.createdAt, startedAt: task.startedAt, finishedAt: task.finishedAt,
    output, outputs: task.outputs, outputTruncated: task.outputTruncated, outputIncomplete: task.outputIncomplete,
    environment: task.environment, kernelGeneration: task.kernelGeneration, cwd: task.cwd,
    notebookError: task.notebookError, reason: task.reason,
  };
  updateRunnableNode(task.nodeId, {
    response: output, responses: [output], responseIndex: 0,
    tokenCount: countTokens(node.data.question + '\n' + output), runResult,
    runHistory: [...(node.data.runHistory || []), ...(old ? [{ ...old, output: old.output ?? node.data.response }] : [])].slice(-8),
  });
}

function observe(task: RunnableTask): boolean {
  const key = runnableTaskKey(task.canvasId, task.nodeId);
  const terminal = terminalRun(task.status);
  if (isRunnableObservationDismissed(task.canvasId, task)) return false;
  // Recovery or the delayed start response must not revive an already
  // completed run, including while another canvas is being displayed.
  if (!terminal && submissionKeys(task).some(item => settledRuns.has(item))) return false;
  const node = useProjects.getState().activeId === task.canvasId && useStore.getState().nodes.find(item => item.id === task.nodeId);
  if (!terminal && node && (node.data.runResult?.runId === task.runId || node.data.runHistory?.some(run => run.runId === task.runId))) return false;
  let accepted = false;
  useRunnableTasks.setState(state => {
    const current = state.active.get(key);
    if (current) {
      if (!sameSubmission(current, task)) {
        if (current.runId.startsWith('pending:') || submissionTime(task) <= submissionTime(current)) return state;
      } else {
        if (!current.runId.startsWith('pending:') && task.runId.startsWith('pending:')) return state;
        if (current.revision !== undefined && task.revision !== undefined && task.revision < current.revision) return state;
      }
    }
    const active = new Map(state.active);
    if (terminal) { active.delete(key); rememberSettled(task); }
    else active.set(key, task);
    accepted = true;
    return { active };
  });
  if (accepted && terminal) {
    const timer = polls.get(key);
    if (timer) clearTimeout(timer);
    polls.delete(key);
    recordResult(task);
  }
  return accepted;
}

function schedule(task: RunnableTask, delay = 500) {
  const key = runnableTaskKey(task.canvasId, task.nodeId);
  if (!stillObserving(task)) return;
  const prior = polls.get(key);
  if (prior) clearTimeout(prior);
  polls.set(key, setTimeout(async () => {
    polls.delete(key);
    const current = useRunnableTasks.getState().active.get(key);
    if (!current || current.runId !== task.runId) return;
    if (inFlightPolls.has(key)) { schedule(current, delay); return; }
    inFlightPolls.add(key);
    try {
      if (current.runId.startsWith('pending:')) {
        await recoverRunnableCanvas(task.canvasId, true);
        const pending = stillObserving(current);
        if (pending) schedule(pending, 2500);
        return;
      }
      const snapshot = normalizeRunnableSnapshot(await runnableRequest({ op: 'status', runId: task.runId }, AbortSignal.timeout(10000)));
      if (!stillObserving(current) || snapshot.runId !== current.runId) return;
      const next = { ...current, ...snapshot };
      const accepted = observe(next);
      const newest = stillObserving(next);
      if (accepted && newest) schedule(newest, newest.status === 'unknown' ? 2500 : 500);
    } catch {
      // A lost observer says nothing about the process. Never resubmit source.
      const newest = stillObserving(current);
      if (!newest) return;
      const unknown = { ...newest, status: 'unknown' as const };
      if (observe(unknown)) schedule(unknown, 2500);
    } finally { inFlightPolls.delete(key); }
  }, delay));
}

/** Recover runs after refresh or returning to a canvas. Requests are coalesced
 * because multiple cards can mount together. Only the latest run owns a card. */
export function recoverRunnableCanvas(canvasId: string, force = false): Promise<boolean> {
  if (!isLocalRunnableApp() || !useRunnableTasks.getState().available) return Promise.resolve(false);
  const namespace = runnableNamespace();
  const recoveryKey = JSON.stringify([namespace, canvasId]);
  const existing = recoveries.get(recoveryKey);
  if (existing) return existing;
  if (!force && Date.now() - (recentRecovery.get(recoveryKey) || 0) < 1000) return Promise.resolve(true);
  const request = runnableRequest<{ runs: unknown[] }>({ op: 'runs', namespace, canvasId }, AbortSignal.timeout(10000)).then(({ runs }) => {
    if (!Array.isArray(runs)) return false;
    const snapshots: RunnableSnapshot[] = [];
    let complete = true;
    for (const run of runs) {
      try { snapshots.push(normalizeRunnableSnapshot(run)); } catch { complete = false; }
    }
    const latest = new Map<string, RunnableSnapshot>();
    for (const run of snapshots.sort((a, b) => submissionTime(a) - submissionTime(b))) {
      if (run.nodeId) latest.set(run.nodeId, run);
    }
    for (const [nodeId, run] of latest) {
      const node = useProjects.getState().activeId === canvasId && useStore.getState().nodes.find(item => item.id === nodeId);
      const active = useRunnableTasks.getState().active.get(runnableTaskKey(canvasId, nodeId));
      const kind = active?.kind ?? (node && node.data.stepKind);
      if (kind !== 'python' && kind !== 'notebook-cell' && kind !== 'cli') continue;
      if (active && active.clientRequestId && run.clientRequestId !== active.clientRequestId
        && active.runId.startsWith('pending:')) continue;
      const task: RunnableTask = { ...run, canvasId, namespace, nodeId, kind };
      if (observe(task) && !terminalRun(task.status)) schedule(task);
    }
    if (complete) {
      recentRecovery.set(recoveryKey, Date.now());
      recoveredRuns.delete(recoveryKey);
      recoveredRuns.set(recoveryKey, snapshots);
      while (recoveredRuns.size > 16) {
        const oldest = recoveredRuns.keys().next().value!;
        recoveredRuns.delete(oldest);
        recentRecovery.delete(oldest);
      }
    }
    return complete;
  }).catch(() => false) // Failed observation retains every known active task.
    .finally(() => recoveries.delete(recoveryKey));
  recoveries.set(recoveryKey, request);
  return request;
}

/** Begin only after explicit submission. The submitted source is immutable. */
export function runRunnableNode(id: string, kind: RunnableKind, source: string): boolean {
  const canvasId = useProjects.getState().activeId;
  if (!canvasId || !source.trim() || !isLocalRunnableApp() || !useRunnableTasks.getState().available) return false;
  const key = runnableTaskKey(canvasId, id);
  if (useRunnableTasks.getState().active.has(key) || !saveRunnableSource(id, kind, source)) return false;
  const environment = useStore.getState().nodes.find(node => node.id === id)?.data.runnableEnvironment ?? { type: 'local' as const };
  const clientRequestId = crypto.randomUUID();
  const task: RunnableTask = { runId: 'pending:' + clientRequestId, clientRequestId, canvasId, namespace: runnableNamespace(),
    nodeId: id, kind, source, environment, status: 'queued', output: '', exitCode: null, createdAt: new Date().toISOString() };
  observe(task);
  void runnableRequest({ op: 'start', clientRequestId, kind, source, canvasId,
    nodeId: id, namespace: task.namespace, environment }, AbortSignal.timeout(15000)).then(result => {
    const snapshot = normalizeRunnableSnapshot(result);
    const current = stillObserving(task);
    if (!current || (snapshot.clientRequestId && snapshot.clientRequestId !== clientRequestId)) return;
    const next = { ...task, ...snapshot };
    if (observe(next) && !terminalRun(next.status)) schedule(next);
  }).catch(error => {
    const current = stillObserving(task);
    if (!current) return;
    if (error instanceof RunnableRequestError && error.definitiveRejection && current.runId.startsWith('pending:')) {
      // A verified rejection is a completed submission attempt, not a lost
      // connection to a possibly running process. It must not lock the node.
      if (environment.type === 'jupyter' && error.reason === 'expired') markRunnableDisconnected(environment.connectionId);
      observe({ ...current, status: 'error', reason: error.reason, output: error.message, error: error.message, finishedAt: new Date().toISOString() });
    } else {
      const unknown = { ...current, status: 'unknown' as const };
      if (observe(unknown)) schedule(unknown, 1000);
    }
    toast('error', error instanceof RunnableRequestError && error.reason ? t(`runnable.serverError.${error.reason}`)
      : error instanceof Error ? error.message : t('runnable.failedRequest'));
  });
  return true;
}

export async function interruptRunnableNode(canvasId: string, nodeId: string): Promise<void> {
  let task = useRunnableTasks.getState().active.get(runnableTaskKey(canvasId, nodeId));
  if (!task) return;
  if (task.runId.startsWith('pending:')) {
    await recoverRunnableCanvas(canvasId, true);
    task = stillObserving(task);
    if (!task || task.runId.startsWith('pending:')) return;
  }
  const original = task;
  try {
    const snapshot = normalizeRunnableSnapshot(await runnableRequest({ op: 'interrupt', runId: original.runId }, AbortSignal.timeout(15000)));
    if (!stillObserving(original) || snapshot.runId !== original.runId) return;
    const next = { ...original, ...snapshot };
    if (observe(next) && !terminalRun(next.status)) schedule(next, 100);
  } catch (error) {
    const current = stillObserving(original);
    if (current) {
      const unknown = { ...current, status: 'unknown' as const };
      if (observe(unknown)) schedule(unknown, 1000);
    }
    throw error;
  }
}

/** Call only after an explicit confirmation explaining that the process
 * may continue. This never interrupts, cancels or repeats submitted code. */
export function dismissRunnableObservation(canvasId: string, nodeId: string): boolean {
  if (useProjects.getState().activeId !== canvasId) return false;
  const key = runnableTaskKey(canvasId, nodeId);
  const task = useRunnableTasks.getState().active.get(key);
  const node = useStore.getState().nodes.find(item => item.id === nodeId);
  if (!task || task.status !== 'unknown' || !node || node.data.stepKind !== task.kind) return false;
  const output = task.output || task.error || '';
  const keys = submissionKeys(task);
  const old = node.data.runResult;
  const result: RunResult = {
    runId: task.runId, source: task.source, sourceHash: task.sourceHash,
    status: 'unknown', exitCode: null, observationDismissed: true,
    ranAt: new Date().toISOString(), createdAt: task.createdAt, startedAt: task.startedAt,
    output, outputs: task.outputs, outputTruncated: task.outputTruncated, outputIncomplete: task.outputIncomplete,
    environment: task.environment,
    kernelGeneration: task.kernelGeneration, cwd: task.cwd,
  };
  if (!updateRunnableNode(nodeId, {
    response: output, responses: [output], responseIndex: 0, runResult: result,
    tokenCount: countTokens(node.data.question + '\n' + output),
    runHistory: [...(node.data.runHistory || []), ...(old && old.runId !== task.runId ? [{ ...old, output: old.output ?? node.data.response }] : [])].slice(-8),
    runnableDismissedObservations: [...new Set([...(node.data.runnableDismissedObservations || []), ...keys])],
  })) return false;
  for (const id of keys) dismissedObservations.add(id);
  rememberSettled(task);
  const timer = polls.get(key);
  if (timer) clearTimeout(timer);
  polls.delete(key);
  useRunnableTasks.setState(state => {
    const current = state.active.get(key);
    if (!current || !sameSubmission(current, task)) return state;
    const active = new Map(state.active);
    active.delete(key);
    return { active };
  });
  return true;
}
