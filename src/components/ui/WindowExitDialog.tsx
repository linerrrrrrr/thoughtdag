import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { FileDown, Loader2 } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { useStore } from '../../store';
import { useTopicBodyEdit } from '../../lib/mind-map-editing';
import { hasNativeOfficeSource } from '../../lib/office-formats';
import { resolveCard, type CardKey } from '../../lib/side-cards/drafts';
import { switchProject, useProjects } from '../../store/projects';
import { canRequestOfficeClose, exportOfficeSession, officeCloseReview, officeDocumentSnapshot, pendingOfficeSessions, requestOfficeClose, subscribeOfficeDocuments } from '../../lib/office-document-session';
import { clearExitPdfFailures, getExitPdfFailures, getPendingPdfSaves, pdfDocumentKey, subscribePdfSaves } from '../../lib/pdf-document-cache';
import { flushLocalSaves, flushQueuedCanvasWrites, getLocalSaveStatus, getLocalSaveVersion, subscribeLocalSaveStatus } from '../../lib/persistence';
import { dismissModalsForNavigation, useDismissableLayer } from '../../lib/use-dismissable-layer';
import { toast, useUiStore } from '../../lib/ui-store';
import { closeReviewedWindow, dismissExitReview, resumeWindowExit, type ExitRequest } from '../../lib/window-exit';

// A discard decision covers only the versions the person reviewed. Native
// writes and editor changes can still arrive behind a modal.
function discardSnapshot() {
  if (useTopicBodyEdit.getState().session) return null;
  if (getLocalSaveStatus() === 'saving' || getPendingPdfSaves().length || pendingOfficeSessions().length) return null;
  return getLocalSaveVersion();
}

export default function WindowExitDialog({ request }: { request: ExitRequest }) {
  const t = useT();
  const title = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState<ReturnType<typeof discardSnapshot>>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { projects, activeId, switching } = useProjects();
  const nodes = useStore(state => state.nodes);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const storage = useSyncExternalStore(subscribeLocalSaveStatus, getLocalSaveStatus);
  const pdfs = useSyncExternalStore(subscribePdfSaves, getPendingPdfSaves);
  const officeDocs = pendingOfficeSessions();
  const saving = storage === 'saving' || officeDocs.some(doc => doc.saving || doc.closing) || pdfs.length > 0;
  const pdfFailures = useSyncExternalStore(subscribePdfSaves, getExitPdfFailures);
  const editingTopic = useTopicBodyEdit(s => !!s.session);
  const ready = !editingTopic && storage === 'saved' && !officeDocs.length && !pdfs.length && !pdfFailures.length;
  const needsReview = storage === 'failed' || storage === 'conflict' || pdfFailures.length > 0
    || officeDocs.some(doc => !doc.saving && !doc.closing);
  const visible = confirming !== null || needsReview || (!ready && !!error);
  const needsAttention = visible || !!officeCloseReview();
  const waitingForLocal = !needsAttention && storage === 'saving' && !officeDocs.length && !pdfs.length;
  useEffect(() => {
    if (needsAttention) window.desktop?.showWindow?.();
    // Finishing an Office or PDF save may itself queue a new canvas write.
    else if (waitingForLocal) flushQueuedCanvasWrites();
  }, [needsAttention, waitingForLocal, request]);
  useEffect(() => {
    if (!ready || busy || needsAttention) return;
    void resumeWindowExit(request).catch(() => {
      window.desktop?.showWindow?.();
      toast('error', t('exit.closeFailed'));
    });
  }, [request, ready, busy, needsAttention, t]);
  const finish = () => { dismissExitReview(); clearExitPdfFailures(); };
  const dismiss = () => {
    if (busy) return;
    if (confirming !== null) setConfirming(null);
    else finish();
  };
  useDismissableLayer({ open: visible, refs: [dialog], modal: true, priority: 100,
    dismissOnOutside: false, onDismiss: dismiss });

  if (!visible) return null;

  const run = async (action: () => Promise<void>, failure: string) => {
    setError('');
    setBusy(true);
    try { await action(); }
    catch { setError(failure); }
    finally { setBusy(false); }
  };
  const review = async (projectId: string, nodeId: string, attachmentId: string, office = false, card?: CardKey) => {
    if (!dismissModalsForNavigation(dialog.current)) { setError(t('exit.finishOperation')); return; }
    if ((activeId ?? 'default') !== projectId) await switchProject(projectId);
    const current = useProjects.getState();
    if (current.switching || (current.activeId ?? 'default') !== projectId) { setError(t('exit.openFailed')); return; }
    if (card) {
      const { resumeCardEditor } = await import('../side-chat/card-actions');
      if (!resumeCardEditor(card)) { setError(t('exit.documentUnavailable')); return; }
      finish();
      return;
    }
    const att = useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(att => att.id === attachmentId);
    if (!att || att.documentFrozen || (office && !hasNativeOfficeSource(att))) {
      setError(t(office ? 'exit.documentUnavailable' : 'document.originalUnavailable')); return;
    }
    useUiStore.getState().setReaderNodeId(nodeId, { attachmentId: att.id, editDocument: true });
    finish();
  };
  const discard = () => {
    const current = discardSnapshot();
    if (current === null || current !== confirming) {
      setConfirming(null);
      setError(t('exit.changed'));
      return;
    }
    setConfirming(null);
    void run(() => closeReviewedWindow(() => discardSnapshot() === current), t('exit.closeFailed'));
  };
  const exportCanvas = () => {
    // The export can open its own sensitive-content confirmation.
    finish();
    void import('../../lib/export').then(module => module.exportActiveProjectJson())
      .catch(() => toast('error', t('library.actionFailed')));
  };
  return <div data-window-exit data-cursor="neutral" data-scrim="viewport" className="fixed inset-0 z-[150] grid place-items-center p-4"
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div ref={dialog} role="alertdialog" aria-modal="true" data-dialog-layout="flow" aria-labelledby={title} tabIndex={-1}
      className="w-full max-w-md rounded-panel border border-line bg-card p-5 text-control text-ink shadow-lg">
      <h2 id={title} className="text-heading font-semibold">{t(confirming !== null ? 'exit.discardTitle' : 'exit.title')}</h2>
      {confirming !== null ? <>
        <p className="mt-2 text-body text-ink-muted">{t('exit.discardWarning')}</p>
        <div data-action-group="form" className="mt-5">
          <button key="cancel-discard" type="button" autoFocus data-button="secondary" onClick={dismiss}>{t('common.cancel')}</button>
          <button type="button" disabled={saving || busy} data-button="secondary" className="object-action-danger"
            onClick={discard}>{t('exit.discardClose')}</button>
        </div>
      </> : <>
        {!!officeDocs.length && <ul className="mt-3 divide-y divide-line" aria-label={t('exit.documents')}>
          {officeDocs.map((doc, index) => {
            const name = doc.attachment.name;
            const description = title + '-office-' + index;
            const project = projects.find(item => item.id === doc.projectId);
            const current = (activeId ?? 'default') === doc.projectId;
            const node = current ? nodes.find(item => item.id === doc.nodeId) : undefined;
            const available = !current ? !!project : doc.card ? !!resolveCard(nodes, doc.card)
              : node?.data.attachments?.some(att => att.id === doc.attachment.id && !att.documentFrozen && hasNativeOfficeSource(att));
            return <li key={doc.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div id={description} className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">
                <p className="font-medium text-body">{name}</p>
                <p className="text-ink-muted">{[project?.name, t(doc.saving ? 'officeDocument.saving' : doc.pendingInput ? 'officeDocument.sending' : 'officeDocument.draft')].filter(Boolean).join(' · ')}</p>
              </div>
              <div data-action-group="tool">
                <button type="button" data-button="quiet" data-icon-only disabled={busy || doc.saving || (doc.status !== 'ready' && !doc.recovery)}
                  aria-label={fmt(t('exit.exportDocument'), { name })} data-tooltip={t('officeDocument.export')} data-tooltip-icon-only
                  onClick={() => void run(() => exportOfficeSession(doc), t('richDocument.exportFailed'))}><FileDown size={16} /></button>
                <button type="button" data-button="secondary" disabled={busy || switching || !canRequestOfficeClose(doc)} aria-describedby={description}
                  onClick={() => void requestOfficeClose(doc)}>{t('officeDocument.close')}</button>
                {available && <button type="button" data-button="secondary" disabled={busy || switching} aria-describedby={description}
                  onClick={() => void run(() => review(doc.projectId, doc.nodeId, doc.attachment.id, true, doc.card), t('exit.openFailed'))}>{t('exit.review')}</button>}
              </div>
              {!available && <p className="w-full text-ink-muted">{t('exit.documentUnavailable')}</p>}
            </li>;
          })}
        </ul>}
        {pdfs.map(pdf => <p key={pdfDocumentKey(pdf.projectId, pdf.nodeId, pdf.attachmentId)} className="mt-3 [overflow-wrap:anywhere]" role="status">{fmt(t('exit.savingFile'), { name: pdf.name })}</p>)}
        {pdfFailures.map(pdf => <div key={pdfDocumentKey(pdf.projectId, pdf.nodeId, pdf.attachmentId)} className="mt-3">
          <p role="alert" className="[overflow-wrap:anywhere]">{pdf.name} · {t(pdf.error)}</p>
          <button type="button" data-button="secondary" disabled={busy || switching}
            onClick={() => void run(() => review(pdf.projectId ?? 'default', pdf.nodeId, pdf.attachmentId), t('exit.openFailed'))}>{t('exit.review')}</button>
        </div>)}
        {(storage === 'conflict' || storage === 'failed') && <div className="mt-3">
          <p role="status" className="text-body text-ink-muted">{t(storage === 'conflict' ? 'storage.canvasConflict' : 'storage.writeFailed')}</p>
          <div data-action-group="form" className="mt-2 justify-start">
            {storage === 'failed' && <button type="button" disabled={busy} data-button="secondary"
              onClick={() => void run(flushLocalSaves, t('storage.writeFailed'))}>{t('common.retry')}</button>}
            <button type="button" disabled={busy} data-button="secondary" onClick={exportCanvas}>{t('share.exportCanvas')}</button>
          </div>
        </div>}
        {error && <p role="alert" className="mt-3 text-body">{error}</p>}
        <div data-action-group="form" className="mt-5">
          <div role="status" data-action-status>
            {storage === 'saving' && <span data-tooltip={t('exit.savingLocal')} className="flex w-fit max-w-full items-center gap-control-gap text-ink-muted">
              <Loader2 size={16} aria-hidden className="shrink-0 animate-spin motion-reduce:animate-none" />
              <span className="truncate @max-[10rem]:sr-only">{t('exit.savingLocal')}</span>
            </span>}
          </div>
          {window.desktop?.closeWindow && !ready && !saving && !officeDocs.length && <button type="button" data-button="quiet" className="object-action-danger" disabled={busy}
            onClick={() => setConfirming(discardSnapshot())}>{t('exit.discardClose')}</button>}
          <button key="stay" type="button" autoFocus disabled={busy} data-button="secondary" onClick={dismiss}>{t('exit.stay')}</button>
        </div>
      </>}
    </div>
  </div>;
}
