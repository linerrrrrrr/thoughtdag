import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { FileDown } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { useStore } from '../../store';
import { hasNativeDocxSource } from '../../lib/document-copy';
import { switchProject, useProjects } from '../../store/projects';
import { activateDocx, docxSnapshot, exportDocxSession, pendingDocxSessions, subscribeDocx, type DocxSession } from '../../lib/docx-session';
import { exportOfficeSession, officeDocumentSnapshot, pendingOfficeSessions, subscribeOfficeDocuments } from '../../lib/office-document-session';
import { clearExitPdfFailures, getExitPdfFailures, getPendingPdfSaves, pdfDocumentKey, subscribePdfSaves } from '../../lib/pdf-document-cache';
import { flushLocalSaves, getLocalSaveStatus, getLocalSaveVersion, subscribeLocalSaveStatus } from '../../lib/persistence';
import { dismissModalsForNavigation, useDismissableLayer } from '../../lib/use-dismissable-layer';
import { toast, useUiStore } from '../../lib/ui-store';
import { closeReviewedWindow } from '../../lib/window-exit';

const button = 'min-h-control-size rounded-control border border-line px-3 py-1.5 text-control hover:bg-wash disabled:opacity-50';

// A discard decision covers only the versions the person reviewed. Native
// writes and editor changes can still arrive behind a modal.
function discardSnapshot() {
  const documents = pendingDocxSessions();
  const office = pendingOfficeSessions();
  if (getLocalSaveStatus() === 'saving' || getPendingPdfSaves().length || documents.some(doc => doc.saving) || office.some(doc => doc.saving)) return null;
  return JSON.stringify([getLocalSaveVersion(), documents.map(doc =>
    [doc.key, doc.generation, doc.instance?.ui.document.getVersion(), doc.conflict]),
  office.map(doc => [doc.key, doc.generation, doc.epoch, doc.pendingInput, doc.ackRevision, doc.conflict])]);
}

export default function WindowExitDialog({ onDismiss }: { onDismiss: () => void }) {
  const t = useT();
  const title = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { projects, activeId, switching } = useProjects();
  const nodes = useStore(state => state.nodes);
  useSyncExternalStore(subscribeDocx, docxSnapshot);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const storage = useSyncExternalStore(subscribeLocalSaveStatus, getLocalSaveStatus);
  const pdfs = useSyncExternalStore(subscribePdfSaves, getPendingPdfSaves);
  const docs = pendingDocxSessions();
  const officeDocs = pendingOfficeSessions();
  const saving = storage === 'saving' || docs.some(doc => doc.saving) || officeDocs.some(doc => doc.saving) || pdfs.length > 0;
  const pdfFailures = useSyncExternalStore(subscribePdfSaves, getExitPdfFailures);
  const ready = storage === 'saved' && !docs.length && !officeDocs.length && !pdfs.length && !pdfFailures.length;
  const desktopClose = window.desktop?.closeWindow;
  const finish = () => { clearExitPdfFailures(); onDismiss(); };
  const dismiss = () => {
    if (busy) return;
    if (confirming !== null) setConfirming(null);
    else finish();
  };
  useDismissableLayer({ open: true, refs: [dialog], modal: true, priority: 100,
    dismissOnOutside: false, onDismiss: dismiss });

  const run = async (action: () => Promise<void>, failure: string) => {
    setError('');
    setBusy(true);
    try { await action(); }
    catch { setError(failure); }
    finally { setBusy(false); }
  };
  const review = async (projectId: string, nodeId: string, attachmentId: string, doc?: DocxSession) => {
    if (!dismissModalsForNavigation(dialog.current)) { setError(t('exit.finishOperation')); return; }
    if ((activeId ?? 'default') !== projectId) await switchProject(projectId);
    const current = useProjects.getState();
    if (current.switching || (current.activeId ?? 'default') !== projectId) { setError(t('exit.openFailed')); return; }
    const att = useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(att => att.id === attachmentId);
    if (!att || att.documentFrozen || (doc && !hasNativeDocxSource(att))) {
      setError(t(doc ? 'exit.documentUnavailable' : 'document.originalUnavailable')); return;
    }
    if (doc) activateDocx(doc);
    useUiStore.getState().setReaderNodeId(nodeId, { attachmentId: att.id, editDocument: true });
    finish();
  };
  const discard = () => {
    const current = discardSnapshot();
    if (!current || current !== confirming) {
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
  return <div data-window-exit data-cursor="neutral" className="fixed inset-0 z-[150] grid place-items-center bg-ink/30 p-4"
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div ref={dialog} role="alertdialog" aria-modal="true" aria-labelledby={title} tabIndex={-1}
      className="max-h-full w-full max-w-md overflow-y-auto rounded-panel border border-line bg-card p-5 text-control text-ink shadow-lg">
      <h2 id={title} className="text-heading font-semibold">{t(confirming !== null ? officeDocs.length ? 'officeDocument.closeTitle' : 'exit.discardTitle' : ready ? 'exit.ready' : 'exit.title')}</h2>
      {confirming !== null ? <>
        <p className="mt-2 text-body text-ink-muted">{t(officeDocs.length ? 'officeDocument.closeWarning' : 'exit.discardWarning')}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button key="cancel-discard" type="button" autoFocus className={button} onClick={dismiss}>{t('common.cancel')}</button>
          <button type="button" disabled={saving || busy} className="object-action-danger rounded-control border border-line px-3 py-1.5 disabled:opacity-50"
            onClick={discard}>{t(officeDocs.length ? 'officeDocument.closeWithoutSaving' : 'exit.discardClose')}</button>
        </div>
      </> : <>
        {!!docs.length && <ul className="mt-3 divide-y divide-line" aria-label={t('exit.documents')}>
          {docs.map((doc, index) => {
            const name = doc.attachment.name;
            const description = title + '-doc-' + index;
            const project = projects.find(item => item.id === doc.projectId);
            const current = (activeId ?? 'default') === doc.projectId;
            const node = current ? nodes.find(item => item.id === doc.nodeId) : undefined;
            const available = current ? node?.data.attachments?.some(att => att.id === doc.attachment.id && !att.documentFrozen && hasNativeDocxSource(att)) : !!project;
            return <li key={doc.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div id={description} className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">
                <p className="font-medium text-body">{name}</p>
                <p className="text-ink-muted">{[project?.name, doc.draftLocation, t(doc.saving ? 'richDocument.saving' : 'docx.unsaved')].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" className="canvas-toolbar-button" disabled={busy || doc.saving || doc.status !== 'ready'}
                  aria-label={fmt(t('exit.exportDocument'), { name })} data-tooltip={t('richDocument.exportDocx')} data-tooltip-icon-only
                  onClick={() => void run(() => exportDocxSession(doc), t('richDocument.exportFailed'))}><FileDown size={16} /></button>
                {available && <button type="button" className={button} disabled={busy || switching} aria-describedby={description}
                  onClick={() => void run(() => review(doc.projectId, doc.nodeId, doc.attachment.id, doc), t('exit.openFailed'))}>{t('exit.review')}</button>}
              </div>
              {!available && <p className="w-full text-ink-muted">{t('exit.documentUnavailable')}</p>}
            </li>;
          })}
        </ul>}
        {!!officeDocs.length && <ul className="mt-3 divide-y divide-line" aria-label={t('exit.documents')}>
          {officeDocs.map((doc, index) => {
            const name = doc.attachment.name;
            const description = title + '-office-' + index;
            const project = projects.find(item => item.id === doc.projectId);
            const current = (activeId ?? 'default') === doc.projectId;
            const node = current ? nodes.find(item => item.id === doc.nodeId) : undefined;
            const available = current ? node?.data.attachments?.some(att => att.id === doc.attachment.id && !att.documentFrozen && hasNativeDocxSource(att)) : !!project;
            return <li key={doc.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div id={description} className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">
                <p className="font-medium text-body">{name}</p>
                <p className="text-ink-muted">{[project?.name, t(doc.saving ? 'officeDocument.saving' : doc.pendingInput ? 'officeDocument.sending' : 'officeDocument.draft')].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" className="canvas-toolbar-button" disabled={busy || doc.saving || (doc.status !== 'ready' && !doc.recovery)}
                  aria-label={fmt(t('exit.exportDocument'), { name })} data-tooltip={t('officeDocument.export')} data-tooltip-icon-only
                  onClick={() => void run(() => exportOfficeSession(doc), t('richDocument.exportFailed'))}><FileDown size={16} /></button>
                {available && <button type="button" className={button} disabled={busy || switching} aria-describedby={description}
                  onClick={() => void run(() => review(doc.projectId, doc.nodeId, doc.attachment.id), t('exit.openFailed'))}>{t('exit.review')}</button>}
              </div>
              {!available && <p className="w-full text-ink-muted">{t('exit.documentUnavailable')}</p>}
            </li>;
          })}
        </ul>}
        {pdfs.map(pdf => <p key={pdfDocumentKey(pdf.projectId, pdf.nodeId, pdf.attachmentId)} className="mt-3 [overflow-wrap:anywhere]" role="status">{fmt(t('exit.savingFile'), { name: pdf.name })}</p>)}
        {pdfFailures.map(pdf => <div key={pdfDocumentKey(pdf.projectId, pdf.nodeId, pdf.attachmentId)} className="mt-3">
          <p role="alert" className="[overflow-wrap:anywhere]">{pdf.name} · {t(pdf.error)}</p>
          <button type="button" className={button} disabled={busy || switching}
            onClick={() => void run(() => review(pdf.projectId ?? 'default', pdf.nodeId, pdf.attachmentId), t('exit.openFailed'))}>{t('exit.review')}</button>
        </div>)}
        {storage !== 'saved' && <div className="mt-3">
          <p role="status" className="text-body text-ink-muted">{t(storage === 'saving' ? 'exit.savingLocal' : storage === 'conflict' ? 'storage.canvasConflict' : 'storage.writeFailed')}</p>
          {(storage === 'conflict' || storage === 'failed') && <div className="mt-2 flex flex-wrap gap-2">
            {storage === 'failed' && <button type="button" disabled={busy} className={button}
              onClick={() => void run(flushLocalSaves, t('storage.writeFailed'))}>{t('common.retry')}</button>}
            <button type="button" disabled={busy} className={button} onClick={exportCanvas}>{t('share.exportCanvas')}</button>
          </div>}
        </div>}
        {error && <p role="alert" className="mt-3 text-body">{error}</p>}
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {desktopClose && !ready && !saving && <button type="button" className="object-action-danger rounded-control px-3 py-1.5" disabled={busy}
            onClick={() => setConfirming(discardSnapshot())}>{t(officeDocs.length ? 'officeDocument.closeWithoutSaving' : 'exit.discardClose')}</button>}
          <button key="stay" type="button" autoFocus disabled={busy} className={button} onClick={dismiss}>{t('exit.stay')}</button>
          {desktopClose && ready && <button type="button" className={button} disabled={busy}
            onClick={() => void run(desktopClose, t('exit.closeFailed'))}>{t('exit.closeWindow')}</button>}
        </div>
      </>}
    </div>
  </div>;
}
