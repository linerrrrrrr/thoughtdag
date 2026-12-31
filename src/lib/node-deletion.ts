import { fmt, t } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { branchDeletionScope } from './graph';
import { getNodeDisplayName } from './node-display-name';
import { runnableDeletionBlocked, runnableDeletionReady } from './runnable-deletion';
import { confirmDeletion, toast } from './ui-store';
import { isViewerMode } from './viewer';

type Target = { nodeIds: readonly string[]; edgeIds?: readonly string[] } | { branchRoot: string };

function deletionPlan(target: Target) {
  const { nodes, edges } = useStore.getState();
  const { ids, retained } = 'branchRoot' in target
    ? branchDeletionScope(target.branchRoot, nodes, edges)
    : { ids: new Set(target.nodeIds), retained: 0 };
  const selected = nodes.filter(node => ids.has(node.id));
  if (!ids.size || selected.length !== ids.size) return;
  const frames = selected.filter(node => node.data.stepKind === 'frame').length;
  const edgeIds = new Set('edgeIds' in target ? target.edgeIds : []);
  const connections = edges.filter(edge => edgeIds.has(edge.id) || ids.has(edge.source) || ids.has(edge.target));
  const root = 'branchRoot' in target ? selected.find(node => node.id === target.branchRoot) : selected[0];
  if (!root) return;
  return { ids, retained, frames, edgeIds, connections, root, branch: 'branchRoot' in target };
}

function deletionPrompt(plan: NonNullable<ReturnType<typeof deletionPlan>>) {
  const { ids, retained, frames, edgeIds, root, branch } = plan;
  const n = ids.size - frames;
  if (edgeIds.size) return {
    title: t('selection.deleteObjects'),
    message: fmt(t('selection.deleteObjectsConfirm'), { nodes: n, frames, edges: edgeIds.size }),
  };
  if (frames) return n === 0
    ? { title: t('frame.deleteOnly'), message: fmt(t('frame.deleteOnlyConfirm'), { n: frames }) }
    : { title: t('selection.deleteObjects'), message: fmt(t('frame.deleteMixedConfirm'), { frames, nodes: n }) };
  if (!branch && n > 1) return {
    title: t('confirm.deleteNodesTitle'), message: fmt(t('confirm.deleteNodes'), { n }),
  };
  const name = getNodeDisplayName(root.data, t('ctx.unnamedNode'));
  if (n === 1 && root.data.stepKind === 'folder') return { title: t('actions.deleteNode'), message: fmt(t('folder.remove'), { name }) };
  if (!branch) return { title: t('actions.deleteNode'), message: fmt(t('confirm.deleteNode'), { name }) };
  const message = fmt(t(n === 1 ? 'confirm.deleteBranchRoot' : 'confirm.deleteBranch'), { name, n });
  return {
    title: t('actions.deleteBranch'),
    message: retained ? message + '\n' + fmt(t(retained === 1 ? 'confirm.keepSharedOne' : 'confirm.keepShared'), { n: retained }) : message,
  };
}

/** All node actions commit the exact set reviewed in the dialog, in one undo step. */
export async function confirmNodeDeletion(target: Target): Promise<void> {
  const { activeId, switching } = useProjects.getState();
  if (isViewerMode || !activeId || switching) return;
  const plan = deletionPlan(target);
  if (!plan) return;
  const ids = [...plan.ids];
  const links = new Map(plan.connections.map(edge => [edge.id, edge]));
  const sameCanvas = () => useProjects.getState().activeId === activeId && !useProjects.getState().switching;
  const unchanged = () => {
    if (!sameCanvas()) return false;
    const current = deletionPlan(target);
    if (!current || current.ids.size !== ids.length || ids.some(id => !current.ids.has(id))
      || current.frames !== plan.frames || current.retained !== plan.retained
      || current.connections.length !== links.size || current.connections.some(edge => {
        const previous = links.get(edge.id);
        return !previous || previous.source !== edge.source || previous.target !== edge.target;
      })) {
      toast('info', t('confirm.deleteScopeChanged'));
      return false;
    }
    return true;
  };

  if (!await runnableDeletionReady(ids) || !unchanged()) return;
  if (!await confirmDeletion(deletionPrompt(plan)) || !sameCanvas()) return;
  if (!await runnableDeletionReady(ids) || !unchanged() || runnableDeletionBlocked(ids)) return;
  useStore.getState().batchDelete(ids, [...plan.edgeIds]);
}
