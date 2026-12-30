import { useState } from 'react';
import { Snowflake } from 'lucide-react';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { hasNativeOfficeSource } from '../lib/office-formats';
import { DocumentSourceError, documentWriteError } from '../lib/document-errors';
import { confirmDialog, toast } from '../lib/ui-store';

export default function DocumentFreezeButton({ nodeId, attachment, inMenu }: { nodeId: string; attachment: Attachment; inMenu?: boolean }) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const frozen = !!attachment.documentFrozen;
  const toggle = async () => {
    if (pending) return;
    const activeId = useProjects.getState().activeId;
    const projectId = activeId ?? 'default';
    const commit = () => {
      const projects = useProjects.getState();
      const store = useStore.getState();
      const current = store.nodes.find(n => n.id === nodeId)?.data.attachments?.find(a => a.id === attachment.id);
      if (projects.switching || projects.activeId !== activeId || !current) {
        throw new DocumentSourceError('document.editChanged');
      }
      if (!!current.documentFrozen === frozen) store.setAttachmentData(nodeId, attachment.id, { documentFrozen: !frozen });
    };
    setPending(true);
    try {
      if (!frozen && hasNativeOfficeSource(attachment)) {
        const { prepareOfficeFreeze } = await import('../lib/office-document-session');
        const result = await prepareOfficeFreeze(projectId, nodeId, attachment.id, false, commit);
        if (result === 'needs-save' && await confirmDialog({
          title: attachment.name, message: t('document.freezeUnsaved'), confirmLabel: t('document.saveAndFreeze'),
          cancelLabel: t('document.continueEditing'), initialFocus: 'cancel',
        })) await prepareOfficeFreeze(projectId, nodeId, attachment.id, true, commit);
      } else {
        if (!frozen && attachment.type === 'application/pdf') {
          const { isPdfDocumentSaving } = await import('../lib/pdf-document-cache');
          if (isPdfDocumentSaving(activeId, nodeId, attachment.id)) {
            toast('info', t('document.freezeWhileSaving'));
            return;
          }
        }
        commit();
      }
    } catch (error) {
      toast('error', t(documentWriteError(error)));
    } finally {
      setPending(false);
    }
  };
  return <button type="button" data-document-freeze={attachment.id} data-export-omit="edit"
    role={inMenu ? 'menuitem' : undefined} data-divider={inMenu || undefined}
    aria-label={inMenu ? undefined : t('document.freeze')} aria-pressed={inMenu ? undefined : frozen} data-tooltip={!inMenu && frozen ? t('document.thaw') : undefined}
    disabled={pending} onClick={event => { if (!inMenu) event.stopPropagation(); void toggle(); }}
    className={inMenu ? undefined : 'nodrag nopan w-8 h-8 shrink-0 flex items-center justify-center rounded-control text-ink-muted hover:bg-wash hover:text-ink aria-pressed:bg-wash aria-pressed:text-accent-strong disabled:opacity-40'}>
    <Snowflake size={15} strokeWidth={1.75} aria-hidden="true" />
    {inMenu && t(frozen ? 'document.thaw' : 'document.freeze')}
  </button>;
}
