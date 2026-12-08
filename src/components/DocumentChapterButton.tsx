import { useId, useRef } from 'react';
import { ListTree } from 'lucide-react';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { useProjects } from '../store/projects';
import { useUiStore } from '../lib/ui-store';

export default function DocumentChapterButton({ nodeId, attachment }: { nodeId: string; attachment: Attachment }) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const target = useUiStore(state => state.documentChapterTarget);
  const open = target?.projectId === projectId && target.nodeId === nodeId && target.attachmentId === attachment.id;
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogId = useId();
  return <button ref={trigger} type="button" data-document-chapters={attachment.id} data-document-chapter-node={nodeId} data-export-omit="edit"
      aria-label={t('documentChapters.manage')} aria-expanded={open} aria-haspopup="dialog"
      aria-controls={open ? target.dialogId : undefined}
      onClick={event => {
        event.stopPropagation();
        const projects = useProjects.getState();
        if (projects.switching || projects.activeId !== projectId) return;
        const ui = useUiStore.getState();
        const current = ui.documentChapterTarget;
        const same = current?.projectId === projectId && current.nodeId === nodeId && current.attachmentId === attachment.id;
        ui.setDocumentChapterTarget(same ? null : { projectId, nodeId, attachmentId: attachment.id, dialogId, triggerRef: trigger });
      }}
      className="nodrag nopan w-8 h-8 shrink-0 flex items-center justify-center rounded-control text-ink-muted hover:bg-wash hover:text-ink aria-expanded:bg-wash aria-expanded:text-accent-strong">
      <ListTree size={15} strokeWidth={1.75} aria-hidden="true" />
    </button>;
}
