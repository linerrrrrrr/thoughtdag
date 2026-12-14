import { useSyncExternalStore } from 'react';
import { holdCanvas, type CanvasStore } from './canvas-sessions';

export interface RunningTask {
  key: string;
  projectId: string;
  nodeId: string;
  question: string;
  model: string;
  startedAt: number;
  awaitingApproval: boolean;
}

type Get = CanvasStore['getState'];
type Run = { task: RunningTask; get: Get; controller: AbortController };
const runs = new Map<string, Run>();
const listeners = new Set<() => void>();
let snapshot: readonly RunningTask[] = [];

function publish() {
  snapshot = Array.from(runs.values(), run => run.task);
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useRunningTasks() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

// Node ids may be identical in an imported copy of a live canvas.
export function abortNodeRun(get: Get, nodeId: string, removed = false) {
  for (const [key, run] of runs) {
    if (run.get !== get || run.task.nodeId !== nodeId) continue;
    if (removed) runs.delete(key);
    run.controller.abort();
    if (removed) publish();
    return;
  }
}

export function abortCanvasRuns(projectId: string) {
  for (const run of runs.values()) {
    if (run.task.projectId === projectId) abortNodeRun(run.get, run.task.nodeId, true);
  }
}

/** Supersession invalidates every old callback, including deferred cleanup.
 * Explicit Stop keeps ownership until the partial answer has been recorded. */
export function beginTask(get: Get, projectId: string, nodeId: string, question: string) {
  const key = JSON.stringify([projectId, nodeId]);
  const release = holdCanvas(get);
  const previous = runs.get(key);
  const controller = new AbortController();
  const run: Run = { controller, get, task: {
    key, projectId, nodeId, question, model: '', startedAt: Date.now(), awaitingApproval: false,
  } };
  runs.set(key, run);
  previous?.controller.abort();
  publish();
  const isCurrent = () => runs.get(key) === run;
  return {
    controller, isCurrent,
    update(patch: Partial<Pick<RunningTask, 'model' | 'awaitingApproval'>>) {
      if (!isCurrent()) return;
      run.task = { ...run.task, ...patch };
      publish();
    },
    finish() {
      if (isCurrent()) {
        runs.delete(key);
        publish();
      }
      release();
    },
  };
}
