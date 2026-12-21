import { t } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { isRunnableKind } from '../types';
import { checkLocalRunner, getRecoveredRunnableRuns, isLocalRunnableApp, isRunnableObservationDismissed, recoverRunnableCanvas, runnableTaskKey, terminalRun, useRunnableTasks } from './runnable-node';
import { toast } from './ui-store';
import { isViewerMode } from './viewer';

/** Check exactly the nodes the caller intends to remove, including on a background canvas. */
export function runnableDeletionBlocked(nodeIds: readonly string[],
  canvasId = useProjects.getState().activeId, graph = useStore.getState()): boolean {
  if (!canvasId) return false;
  const active = useRunnableTasks.getState().active;
  const ids = new Set(nodeIds);
  for (const id of ids) {
    if (active.has(runnableTaskKey(canvasId, id))) {
      toast('info', t('runnable.stopBeforeDelete'));
      return true;
    }
  }
  // Another tab can have an earlier run of this same node still active even
  // when the card's latest run is complete. Inspect the full host listing.
  for (const run of getRecoveredRunnableRuns(canvasId) ?? []) {
    if (!run.nodeId || !ids.has(run.nodeId) || terminalRun(run.status) || isRunnableObservationDismissed(canvasId, run)) continue;
    const data = graph.nodes.find(node => node.id === run.nodeId)?.data;
    const recorded = [data?.runResult, ...(data?.runHistory ?? [])].find(item => item?.runId === run.runId);
    if (recorded && terminalRun(recorded.status)) continue;
    toast('info', t('runnable.stopBeforeDelete'));
    return true;
  }
  return false;
}

/** Refresh before reviewing or applying a deletion. After a reload an empty
 * browser task map is not evidence that the host has no active executions. */
export async function runnableDeletionReady(nodeIds: readonly string[]): Promise<boolean> {
  const project = useProjects.getState();
  if (isViewerMode || project.switching) return false;
  const ids = new Set(nodeIds);
  if (project.activeId && isLocalRunnableApp() && useStore.getState().nodes.some(node => ids.has(node.id) && isRunnableKind(node.data.stepKind))) {
    await checkLocalRunner();
    if (useProjects.getState().activeId !== project.activeId || useProjects.getState().switching) return false;
    // An unreachable local host can still own runs that this reloaded tab has
    // not recovered. Only origins without execution capability skip recovery.
    if (!useRunnableTasks.getState().available || !await recoverRunnableCanvas(project.activeId, true)) {
      toast('info', t('runnable.deleteStateUnavailable'));
      return false;
    }
  }
  if (useProjects.getState().activeId !== project.activeId || useProjects.getState().switching) return false;
  return !runnableDeletionBlocked(nodeIds);
}
