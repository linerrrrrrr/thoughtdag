import { fmt, t } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { isRunnableKind } from '../types';
import { getDescendantIds } from './graph';
import { checkLocalRunner, getRecoveredRunnableRuns, isLocalRunnableApp, isRunnableObservationDismissed, recoverRunnableCanvas, runnableTaskKey, terminalRun, useRunnableTasks } from './runnable-node';
import { confirmDialog, toast } from './ui-store';
import { isViewerMode } from './viewer';

function deletionIds(nodeIds: readonly string[], includeDescendants: boolean, { nodes, edges } = useStore.getState()) {
  const existing = new Set(nodes.map(node => node.id));
  const ids = new Set(nodeIds.filter(id => existing.has(id)));
  if (includeDescendants) {
    for (const id of nodeIds) for (const descendant of getDescendantIds(id, edges)) {
      if (existing.has(descendant)) ids.add(descendant);
    }
  }
  return ids;
}

/** True means blocked. Batch deletion checks only its explicit selection;
 * deleteNode callers include structural descendants to match the store. */
export function runnableDeletionBlocked(nodeIds: readonly string[], includeDescendants = false,
  canvasId = useProjects.getState().activeId, graph = useStore.getState()): boolean {
  if (!canvasId) return false;
  const active = useRunnableTasks.getState().active;
  const ids = deletionIds(nodeIds, includeDescendants, graph);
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
export async function runnableDeletionReady(nodeIds: readonly string[], includeDescendants = false): Promise<boolean> {
  const project = useProjects.getState();
  if (isViewerMode || project.switching) return false;
  const ids = deletionIds(nodeIds, includeDescendants);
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
  return !runnableDeletionBlocked([...ids]);
}

/** Preserve direct deletion on existing conversation/material headers. Only
 * a scope containing executable nodes needs the runnable confirmation path. */
export function deleteNodeWithRunnableProtection(nodeId: string): void {
  const ids = deletionIds([nodeId], true);
  if (useStore.getState().nodes.some(node => ids.has(node.id) && isRunnableKind(node.data.stepKind))) {
    void confirmRunnableNodeDeletion(nodeId);
    return;
  }
  if (!runnableDeletionBlocked([...ids])) useStore.getState().deleteNode(nodeId);
}

/** Keep confirmation, descendant scope and execution checks identical for
 * node titles, their details and context menus. Never interrupt implicitly. */
export async function confirmRunnableNodeDeletion(nodeId: string): Promise<boolean> {
  const project = useProjects.getState();
  if (isViewerMode || !project.activeId || project.switching || !useStore.getState().nodes.some(node => node.id === nodeId)) return false;
  if (!await runnableDeletionReady([nodeId], true)) return false;
  const ids = deletionIds([nodeId], true);
  if (!ids.has(nodeId)) return false;
  const descendants = ids.size - 1;
  const confirmed = await confirmDialog({
    title: t('confirm.deleteNodesTitle'),
    message: descendants ? fmt(t('runnable.deleteDescendants'), { n: descendants }) : t('runnable.deleteConfirm'),
    confirmLabel: t('common.delete'),
    danger: true,
  });
  if (!confirmed || useProjects.getState().activeId !== project.activeId || useProjects.getState().switching) return false;
  if (!await runnableDeletionReady([nodeId], true)) return false;
  if (!useStore.getState().nodes.some(node => node.id === nodeId)) return false;
  const current = deletionIds([nodeId], true);
  // A newly attached descendant was not included in the reviewed scope.
  if (current.size !== ids.size || [...current].some(id => !ids.has(id))) {
    toast('info', t('runnable.deleteScopeChanged'));
    return false;
  }
  if (runnableDeletionBlocked([...current])) return false;
  useStore.getState().deleteNode(nodeId);
  return !useStore.getState().nodes.some(node => node.id === nodeId);
}
