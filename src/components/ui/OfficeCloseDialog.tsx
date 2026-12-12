import { useId, useRef, useSyncExternalStore } from 'react';
import { useT } from '../../i18n';
import { useProjects } from '../../store/projects';
import { officeCloseReview, subscribeOfficeDocuments } from '../../lib/office-document-session';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';

export default function OfficeCloseDialog() {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const title = useId(), message = useId();
  const review = useSyncExternalStore(subscribeOfficeDocuments, officeCloseReview);
  const project = useProjects(state => state.activeId) ?? 'default';
  useDismissableLayer({ open: !!review, refs: [ref], modal: true, priority: 120, dismissOnOutside: false,
    onDismiss: () => review?.decide('cancel') });
  if (!review) return null;
  const { session, decide } = review;
  const available = session.status === 'ready' && !session.conflict && project === session.projectId;
  return <div data-office-close-dialog className="fixed inset-0 z-[180] grid place-items-center bg-ink/30 p-4" data-cursor="neutral">
    <div ref={ref} role="alertdialog" aria-modal="true" aria-labelledby={title} aria-describedby={message} tabIndex={-1}
      className="w-full max-w-md max-h-full overflow-y-auto rounded-panel border border-line bg-card p-5 shadow-lg text-control text-ink">
      <h2 id={title} className="text-title font-semibold [overflow-wrap:anywhere]">{session.attachment.name}</h2>
      <p id={message} className="mt-2 text-body text-ink-muted">{t(available ? 'officeDocument.closePrompt' : 'officeDocument.reviewFirst')}</p>
      <div className="flex flex-wrap justify-end gap-2 mt-5">
        <button type="button" data-office-cancel autoFocus className="min-h-control-size rounded-control px-3 hover:bg-wash"
          onClick={() => decide('cancel')}>{t('common.cancel')}</button>
        <button type="button" data-office-discard className="object-action-danger min-h-control-size rounded-control px-3 hover:bg-wash"
          onClick={() => decide('discard')}>{t('officeDocument.discard')}</button>
        <button type="button" data-office-confirm-save className="min-h-control-size rounded-control bg-action px-3 text-white hover:bg-action-strong disabled:opacity-40"
          disabled={!available} onClick={() => decide('save')}>{t('officeDocument.save')}</button>
      </div>
    </div>
  </div>;
}
