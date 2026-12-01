import { useRef, useState } from 'react';
import { fmt, t } from '../i18n';
import { deleteProject, setProjectArchived, useProjects, type ProjectMeta } from '../store/projects';
import { confirmDialog, toast } from './ui-store';

export type ProjectAction = 'archive' | 'delete';

export function useProjectActions(onSwitched: () => void) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const switching = useProjects(state => state.switching);

  async function run(project: ProjectMeta, action: ProjectAction) {
    if (pending.current || useProjects.getState().switching) return;
    pending.current = true;
    try {
      if (action === 'delete' && !await confirmDialog({
        title: t('confirm.deleteCanvasTitle'),
        message: `${fmt(t('confirm.deleteNative'), { name: project.name })}\n\nUUID ${project.id}`,
        confirmLabel: t('common.delete'),
        danger: true,
      })) return;

      setBusy(true);
      const activeId = useProjects.getState().activeId;
      try {
        if (action === 'archive') await setProjectArchived(project.id, true);
        else await deleteProject(project.id);
      } finally {
        if (activeId !== useProjects.getState().activeId) onSwitched();
      }
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('library.actionFailed'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { run, busy: busy || switching };
}
