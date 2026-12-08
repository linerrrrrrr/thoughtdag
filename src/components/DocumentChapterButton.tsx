import { lazy, Suspense, useId, useRef, useState } from 'react';
import { ListTree } from 'lucide-react';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { useProjects } from '../store/projects';

const DocumentChapterManager = lazy(() => import('./DocumentChapterManager'));

export default function DocumentChapterButton({ nodeId, attachment }: { nodeId: string; attachment: Attachment }) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogId = useId();
  return <>
    <button ref={trigger} type="button" data-document-chapters={attachment.id} data-export-omit="edit"
      aria-label={t('documentChapters.manage')} aria-expanded={open} aria-haspopup="dialog"
      aria-controls={open ? dialogId : undefined}
      onClick={event => { event.stopPropagation(); setOpen(value => !value); }}
      className="nodrag nopan w-8 h-8 shrink-0 flex items-center justify-center rounded-control text-ink-muted hover:bg-wash hover:text-ink aria-expanded:bg-wash aria-expanded:text-accent-strong">
      <ListTree size={15} strokeWidth={1.75} aria-hidden="true" />
    </button>
    {open && <Suspense fallback={null}>
      <DocumentChapterManager key={JSON.stringify([projectId, nodeId, attachment.id])}
        id={dialogId} nodeId={nodeId} attachment={attachment} triggerRef={trigger} onClose={() => setOpen(false)} />
    </Suspense>}
  </>;
}
