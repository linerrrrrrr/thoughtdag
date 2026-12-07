import type { RunIdentity, RunObservation } from './types';

type RunListener = (run: RunObservation, bindsOwner: boolean) => void;
const listeners = new Set<RunListener>();
const latest = new Map<string, RunObservation>();
const runKey = (run: RunIdentity) => JSON.stringify([run.projectId, run.nodeId, run.runId, run.versionKey]);

export function publishQueueRun(run: RunObservation, bindsOwner = false) {
  const key = runKey(run);
  if (run.status === 'running' && latest.get(key)?.status && latest.get(key)?.status !== 'running') return;
  latest.set(key, run);
  if (latest.size > 1024) latest.delete(latest.keys().next().value!);
  for (const listener of listeners) listener(run, bindsOwner);
}

export const latestQueueRun = (target: RunIdentity) => latest.get(runKey(target)) ?? null;

export function subscribeQueueRuns(listener: RunListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
