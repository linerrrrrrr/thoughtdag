import { lazy, Suspense, useEffect, useMemo } from 'react';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { useUiStore } from '../lib/ui-store';

const DocumentChapterManager = lazy(() => import('./DocumentChapterManager'));

/** Keep the editing session outside the virtualized canvas-node lifecycle. */
export default function DocumentChapterManagerHost() {
  const target = useUiStore(state => state.documentChapterTarget);
  const projectId = useProjects(state => state.activeId);
  const switching = useProjects(state => state.switching);
  const attachment = useStore(state => target
    ? state.nodes.find(node => node.id === target.nodeId)?.data.attachments.find(item => item.id === target.attachmentId)
    : undefined);
  const valid = !!target && !switching && target.projectId === projectId && !!attachment;
  const triggerRef = useMemo(() => ({
    get current() {
      const original = target?.triggerRef.current;
      if (original?.isConnected && original.getClientRects().length) return original;
      if (!target || useProjects.getState().activeId !== target.projectId) return null;
      // The original node may have unmounted and returned, or the reader may
      // expose another live entry for the same attachment.
      return [...document.querySelectorAll<HTMLButtonElement>('[data-document-chapters]')].find(button =>
        button.dataset.documentChapterNode === target.nodeId && button.dataset.documentChapters === target.attachmentId
        && button.getClientRects().length > 0) ?? null;
    },
  }), [target]);

  useEffect(() => {
    if (target && !valid && useUiStore.getState().documentChapterTarget === target) {
      useUiStore.getState().setDocumentChapterTarget(null);
    }
  }, [target, valid]);

  if (!valid || !target || !attachment) return null;
  return <Suspense fallback={null}>
    <DocumentChapterManager key={JSON.stringify([target.projectId, target.nodeId, target.attachmentId])}
      id={target.dialogId} nodeId={target.nodeId} attachment={attachment} triggerRef={triggerRef}
      onClose={() => {
        if (useUiStore.getState().documentChapterTarget === target) useUiStore.getState().setDocumentChapterTarget(null);
      }} />
  </Suspense>;
}
