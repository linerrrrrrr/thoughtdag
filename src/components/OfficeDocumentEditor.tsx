import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, CircleAlert, Eye, FileDown, FilePenLine, FileX2, Loader2, Save, Settings } from 'lucide-react';
import type { Attachment } from '../types';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { useProjects } from '../store/projects';
import { useT } from '../i18n';
import { confirmDialog, toast, useUiStore } from '../lib/ui-store';
import { attachmentOfficeFormat } from '../lib/office-formats';
import { OfficeDocumentError } from '../lib/office-document-client';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import {
  attachOfficeHost, claimOfficeHost, exportOfficeSession, exportRetainedOfficeDraft, getOfficeSession, hideOfficeSession,
  canRequestOfficeClose, officeDocumentSnapshot, officeStatusLabel, refreshOfficeDocumentSnapshot, reopenOfficeSession, requestOfficeClose, saveOfficeSession, startOfficeSession, subscribeOfficeDocuments, updateOfficeAttachment,
} from '../lib/office-document-session';
import DocumentActionsMenu from './DocumentActionsMenu';
import DocumentEditPreview from './DocumentEditPreview';
import DocumentOriginalButton from './DocumentOriginalButton';
import { useFileEditPreview } from '../lib/document-edit-preview';
import OfficeDocumentPreview, { type OfficeReading } from './OfficeDocumentPreview';
import './OfficeDocumentEditor.css';

export interface OfficeDocumentEditorProps {
  nodeId: string;
  attachment: Attachment;
  compact?: boolean;
  editDocument?: boolean;
  readOnly?: boolean;
  onEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null;
  renderNodeTools?: (fileActions: ReactNode) => ReactNode;
  statusHost?: HTMLElement | null;
  rulerMark?: OverviewRulerMark;
  reading?: OfficeReading;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
}

export default function OfficeDocumentEditor(props: OfficeDocumentEditorProps) {
  const switching = useProjects(state => state.switching);
  const projectId = useProjects(state => state.activeId) ?? 'default';
  const readOnly = !!props.readOnly || !!props.attachment.documentFrozen;
  if (switching) return null;
  return <OfficeDocumentView key={JSON.stringify([projectId, props.nodeId, props.attachment.id, readOnly])}
    {...props} readOnly={readOnly} projectId={projectId} />;
}

export function OfficeDocumentView({ projectId, nodeId, attachment, compact = false, readOnly = false, editDocument = false,
  onEditingChange, actionsHost, statusHost, renderNodeTools, rulerMark, reading, onRulerMarkHandled }: OfficeDocumentEditorProps & { projectId: string }) {
  const t = useT();
  const session = useMemo(() => getOfficeSession(projectId, nodeId, attachment, readOnly), [projectId, nodeId, attachment, readOnly]);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const preview = useFileEditPreview(projectId, nodeId, attachment.id);
  const [missing, setMissing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportingPrevious, setExportingPrevious] = useState(false);
  // Take over a visible editor, but never launch one for a normal reading visit.
  const [activate] = useState(() => !compact && !readOnly && !reading?.page && !rulerMark
    && (editDocument || !!reading?.officeTarget || (!!session.returnToEditor && session.status === 'ready')));
  const [landing, setLanding] = useState<OverviewRulerMark>();
  useEffect(() => updateOfficeAttachment(session, attachment), [session, attachment]);
  useLayoutEffect(() => {
    if (!host) return;
    const detach = attachOfficeHost(session, host, activate);
    if (activate) void startOfficeSession(session);
    return detach;
  }, [session, host, activate]);
  const ownsView = !!host && session.owner === host;
  const active = ownsView && session.status === 'ready';
  const needsService = missing && !readOnly && session.status === 'idle';
  const failed = ownsView && session.status === 'error' && !session.conflict;
  const showReading = !ownsView || session.status === 'error' || session.status === 'loading';
  const settings = () => useUiStore.getState().openOfficeSettings({ projectId, nodeId, attachment, reader: !!reading, host });
  const read = () => hideOfficeSession(session, host);
  useEffect(() => { if (rulerMark) setLanding(rulerMark); }, [rulerMark]);
  useEffect(() => {
    if (reading?.page && host && !session.saving) hideOfficeSession(session, host);
  }, [reading?.page, session, host, session.saving]);
  useEffect(() => {
    if (host) return registerDocxRulerHost(host, mark => setLanding({ ...mark }));
  }, [host]);
  useEffect(() => {
    // The public editor API cannot address a native paragraph. The same
    // immutable revision's selectable reading pages own ruler navigation.
    if (landing && ownsView && !session.saving) hideOfficeSession(session, host);
  }, [landing, ownsView, session, host, session.saving]);
  // Switching to reading hides the frame. Keep a pending save reachable even
  // if the canvas preference changes to a reduced detail level in the meantime.
  const keepExpanded = !readOnly && ((ownsView && session.status !== 'idle')
    || session.dirty || session.pendingInput || session.saving || !!session.ackRevision);
  useEffect(() => {
    onEditingChange?.(attachment.id, keepExpanded);
    return () => onEditingChange?.(attachment.id, false);
  }, [attachment.id, onEditingChange, keepExpanded]);
  const open = () => {
    if (!host || session.closing || (session.status === 'error' && (session.pendingInput || session.conflict))) return;
    setLanding(undefined);
    claimOfficeHost(session, host);
    host.focus({ preventScroll: true });
    void startOfficeSession(session);
  };
  const [destination] = useState(reading?.officeTarget);
  useEffect(() => {
    if (!active || !destination) return;
    const revision = session.dirty ? session.readingEpoch === session.epoch && session.readingSnapshot?.draftRevision
      : session.remote?.baseRevision;
    if (!session.instance?.navigate || destination.fileId !== (attachment.officeFileId ?? attachment.id)
      || destination.revision !== revision) {
      toast('info', t('officeDocument.stale'));
      return;
    }
    void session.instance.navigate(destination).catch(() => toast('info', t('officeDocument.stale')));
  }, [destination, active, session, attachment.id, attachment.officeFileId, t]);
  const save = async () => {
    try { await saveOfficeSession(session, true); }
    catch { if (!session.saveFailed && !session.conflict) toast('error', t('officeDocument.saveFailed')); }
  };
  const exportFile = async () => {
    if (exporting) return;
    setExporting(true);
    try { await exportOfficeSession(session); }
    catch { toast('error', t('richDocument.exportFailed')); }
    finally { setExporting(false); }
  };
  // Earlier canvases could save a body-only copy alongside the original
  // package. Reading or exporting it must never replace the native document.
  const hasRevision = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt) || attachment.editedDocxContent !== undefined;
  const previousHtml = attachment.legacyDocumentHtml ?? (!hasRevision ? attachment.editedHtml : undefined);
  const previousText = attachment.legacyDocumentText ?? (!hasRevision ? attachment.editedText : undefined);
  const isDocx = attachmentOfficeFormat(attachment) === 'docx';
  const hasPrevious = isDocx && (previousHtml !== undefined || previousText !== undefined);
  const exportPrevious = async () => {
    if (!hasPrevious || exportingPrevious) return;
    setExportingPrevious(true);
    try {
      const [{ documentRichHtml }, { exportDocumentDocx }] = await Promise.all([import('../lib/document-copy'), import('../lib/docx-export')]);
      const html = await documentRichHtml({ ...attachment, editedHtml: previousHtml, editedText: previousText ?? '', documentHtml: undefined });
      await exportDocumentDocx(html, `${attachment.name.replace(/\.docx$/i, '')}-previous-copy.docx`);
    } catch { toast('error', t('richDocument.exportFailed')); }
    finally { setExportingPrevious(false); }
  };
  const reopen = async () => {
    if (session.saving || !(await confirmDialog({ title: attachment.name, message: t('officeDocument.reopenConfirm'),
      confirmLabel: t('officeDocument.reload'), cancelLabel: t('common.cancel'), initialFocus: 'cancel' }))) return;
    try { await reopenOfficeSession(session); }
    catch { toast('error', t('officeDocument.unavailable')); }
  };
  const statusKey = attachment.documentFrozen ? 'officeDocument.frozen'
    : readOnly || needsService || (failed && !session.dirty) ? 'officeDocument.readOnly' : officeStatusLabel(session, !ownsView);
  const statusText = t(statusKey);
  const status = <span data-office-status data-type-surface="portal" role="status" className="text-control text-ink-muted"
    data-idle={statusKey === 'officeDocument.reading' || statusKey === 'officeDocument.saved' || undefined}
    data-warning={(!readOnly && (session.conflict || session.dirty || session.saveFailed)) || undefined}
    data-tooltip={statusText} data-tooltip-overflow>{statusText}</span>;
  const openLabel = t(needsService ? 'officeDocument.checkSettings' : readOnly ? 'officeDocument.openReadonly' : session.status === 'error' ? 'officeDocument.retry'
    : session.owner ? 'officeDocument.claim' : session.status === 'ready' ? 'document.continueEditing' : 'officeDocument.open');
  const openInHeader = !compact && !!actionsHost && !!statusHost;
  const exportingDraft = session.dirty || (!!session.recovery && !session.remote);
  const canDownloadDraft = !session.saving && !exporting && (!!session.recovery && !session.remote
    || session.status === 'ready' && !!session.remote);
  const saveLabel = t(session.saveFailed ? 'officeDocument.retrySave' : 'officeDocument.save');
  const openButton = !ownsView && !session.conflict && <button type="button" data-office-open={needsService ? undefined : ''}
    data-office-settings-entry={needsService || undefined} data-type-surface="material-control"
    data-node-control={!openInHeader || undefined} data-office-claim={session.owner ? '' : undefined}
    className={openInHeader ? 'text-control' : 'office-document-open text-control'} aria-label={openLabel}
    data-tooltip={openInHeader ? openLabel : undefined} data-tooltip-icon-only={openInHeader || undefined}
    data-button={needsService ? 'secondary' : !readOnly && !session.dirty ? 'primary' : undefined}
    disabled={session.closing || session.status === 'error' && session.pendingInput} onClick={needsService ? settings : open}>
    {openInHeader && (needsService ? <Settings size={15} /> : readOnly ? <BookOpen size={15} /> : <FilePenLine size={15} />)}
    <span>{openLabel}</span>
  </button>;
  const primaryActions = <>
    {openInHeader && openButton}
    {ownsView && !failed && <button type="button" data-office-read data-office-hide={compact ? '' : undefined} className="text-control"
      aria-label={t('officeDocument.read')} data-tooltip={t('officeDocument.read')} data-tooltip-icon-only disabled={session.saving || session.closing}
      onClick={read}>
      {compact ? <Eye size={15} /> : <><BookOpen size={15} /><span>{t('officeDocument.read')}</span></>}
    </button>}
    {!compact && active && session.instance?.navigate && !!attachment.officeIndex?.entries.length &&
      <select aria-label={t('officeDocument.overview')} data-office-overview data-editor="field" className="max-w-48"
        value="" disabled={session.dirty} onChange={event => {
          const index = Number(event.target.value);
          const entry = attachment.officeIndex?.entries[index];
          if (entry) void session.instance?.navigate?.(attachment.officeIndex?.format === 'xlsx' ? { sheet: entry.title } : { page: index + 1 })
            .catch(() => toast('info', t('officeDocument.stale')));
        }}>
        <option disabled value="">{t('officeDocument.overview')}</option>
        {attachment.officeIndex.entries.map((entry, i) => <option key={entry.part} value={i}>{entry.title || String(i + 1)}</option>)}
      </select>}
    {!readOnly && (active || session.dirty || !!session.ackRevision) && session.status === 'ready' &&
      <button type="button" data-office-save className="text-control" onPointerDown={event => event.preventDefault()} onClick={() => void save()}
        data-button={!compact && (session.dirty || session.ackRevision) && !session.conflict ? 'primary' : undefined}
        disabled={session.saving || session.closing || session.conflict || (!session.dirty && !session.ackRevision)}
        aria-label={saveLabel} data-tooltip={saveLabel} data-tooltip-icon-only>
        {session.saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}{!compact && <span>{saveLabel}</span>}
      </button>}
  </>;
  const copies = exportingDraft || hasPrevious || session.retainedDrafts.length > 0 ? <>
      {exportingDraft && <button type="button" role="menuitem" data-office-export-draft disabled={!canDownloadDraft} onClick={() => void exportFile()}>
        <FileDown size={15} />{t('document.downloadDraft')}
      </button>}
      <DocumentOriginalButton attachment={attachment} inMenu />
      {session.retainedDrafts.map((draft, index) => <button type="button" role="menuitem" key={`${draft.access.id}:${draft.revision}`}
        data-office-export-retained={index} onClick={() => { void exportRetainedOfficeDraft(session, index)
          .catch(() => toast('error', t('richDocument.exportFailed'))); }}>
        <FileDown size={15} />{t('officeDocument.retainedDraft')} {index + 1}
      </button>)}
      {hasPrevious && <button type="button" role="menuitem" data-office-export-previous disabled={exportingPrevious}
        onClick={() => void exportPrevious()}><FileDown size={15} />{t('docx.exportPreviousCopy')}</button>}
  </> : null;
  const inMenu = !!renderNodeTools;
  const fileActions = <>
    {copies ? inMenu ? copies : <DocumentActionsMenu compact={compact} download>{copies}</DocumentActionsMenu>
      : <button type="button" data-office-export className="text-control" onClick={() => void exportFile()}
        role={inMenu ? 'menuitem' : undefined} disabled={session.saving || exporting} aria-label={t('officeDocument.export')}
        data-tooltip={inMenu ? undefined : t('officeDocument.export')} data-tooltip-icon-only={!inMenu || undefined}>
        <FileDown size={15} />{inMenu && t('officeDocument.export')}
      </button>}
    {!readOnly && !needsService && !failed && !session.conflict && <button type="button" data-office-settings-entry
      role={inMenu ? 'menuitem' : undefined} aria-label={t('officeDocument.settings')}
      data-tooltip={inMenu ? undefined : t('officeDocument.settings')} data-tooltip-icon-only={!inMenu || undefined} onClick={settings}>
      <Settings size={15} />{inMenu && t('officeDocument.settings')}
    </button>}
    {(ownsView || (!session.owner && session.status !== 'idle')) &&
      <button type="button" data-office-close disabled={!canRequestOfficeClose(session)}
        role={inMenu ? 'menuitem' : undefined} aria-label={t('officeDocument.close')}
        data-tooltip={inMenu ? undefined : t('officeDocument.close')} data-tooltip-icon-only={!inMenu || undefined}
        onClick={() => void requestOfficeClose(session)}><FileX2 size={15} />{inMenu && t('officeDocument.close')}</button>}
  </>;
  const actions = <div className="office-document-actions" data-type-surface="portal" data-export-omit={inMenu ? undefined : 'files'}>
    {primaryActions}
    {renderNodeTools ? renderNodeTools(fileActions) : fileActions}
  </div>;
  return <div className={`office-document-workspace nodrag nopan nowheel${compact ? ' office-document-workspace--compact' : ''}`}
    data-office-document={attachment.id} data-office-ready={active} data-office-dirty={session.dirty}
    data-office-saving={session.saving} data-office-readonly={readOnly}
    data-cursor={ownsView || needsService ? 'neutral' : 'action'}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => { event.stopPropagation(); if (!ownsView && !needsService && !(event.target instanceof Element && event.target.closest('button, a, select'))) open(); }}>
    {actionsHost && statusHost ? <>{createPortal(actions, actionsHost)}{createPortal(status, statusHost)}</>
      : <div data-type-surface="material-control" data-node-control className="office-document-chrome">{status}{actions}</div>}
    {hasPrevious && <p data-type-surface="material-control" data-node-control className="office-document-notice text-control"
      data-export-omit="files">{t('docx.previousCopy')}</p>}
    {session.recoveredDraft && <p data-type-surface="material-control" data-node-control className="office-document-notice text-control">{t('officeDocument.recovered')}</p>}
    {session.conflict && <p data-type-surface="material-control" data-node-control className="office-document-notice text-control" role="alert">{t('officeDocument.conflict')}{' '}
      {(session.remote || session.recovery) && !readOnly && <button type="button" data-office-reopen disabled={session.saving}
        onClick={() => void reopen()}>{t('officeDocument.reload')}</button>}
    </p>}
    {session.retainedDrafts.length > 0 && <p data-type-surface="material-control" data-node-control className="office-document-notice text-control">
      {t('officeDocument.retainedHint')}
    </p>}
    {!!session.error && session.status === 'ready' && !session.conflict &&
      <p data-type-surface="material-control" data-node-control className="office-document-notice text-control" role="alert">
        {t(session.saveFailed ? 'officeDocument.saveFailed' : 'officeDocument.editorError')}
      </p>}
    {failed && <div data-type-surface="material-control" data-node-control className="office-document-failure text-control" role="alert">
      <CircleAlert size={16} aria-hidden />
      <div>
        <strong>{t(readOnly ? 'officeDocument.viewFailed' : session.pendingInput ? 'officeDocument.inputPending'
          : session.error instanceof OfficeDocumentError && session.error.code === 'document_service_not_configured'
            ? 'officeDocument.notConfigured' : session.dirty ? 'officeDocument.disconnected' : 'officeDocument.openFailed')}</strong>
        {!session.dirty && <p>{t('officeDocument.canRead')}</p>}
      </div>
      <div data-action-group="tool">
        <button type="button" data-button="primary" data-office-retry disabled={session.pendingInput || session.closing}
          onClick={open}>{t('officeDocument.retry')}</button>
        {!readOnly && <button type="button" data-button="quiet" data-office-settings-entry onClick={settings}>{t('officeDocument.checkSettings')}</button>}
        <button type="button" data-button="quiet" data-office-read onClick={read}>{t('officeDocument.keepReading')}</button>
      </div>
    </div>}
    <div className="office-document-body">
      <div ref={setHost} className="office-document-host" data-office-host data-office-ruler-host={attachment.id} data-type-surface="native-document" tabIndex={-1}
        aria-label={attachment.name}>
        {/* Session-owned DOM stays separate from React's preview children. */}
        <div className="office-document-slot" data-office-slot />
        {showReading && <>
          {(!session.dirty || session.readingSnapshot || session.conflict || session.status === 'error') && <OfficeDocumentPreview projectId={projectId} nodeId={nodeId}
            attachment={session.conflict ? attachment : session.attachment} reading={reading}
            source={!session.conflict && session.remote && session.readingSnapshot
              ? { access: session.remote, revision: session.readingSnapshot.draftRevision } : undefined}
            rulerMark={landing} onRulerMarkHandled={mark => {
              setLanding(current => current === mark ? undefined : current);
              onRulerMarkHandled?.(mark);
            }} onServiceMissing={setMissing} onOpen={ownsView || needsService ? undefined : open} />}
          {preview && !session.dirty && !session.saving && !session.conflict && isDocx &&
            <DocumentEditPreview attachment={attachment} preview={preview} />}
        </>}
      </div>
      {showReading && session.status !== 'loading' && session.dirty && !session.conflict && session.readingEpoch !== session.epoch &&
        <div data-type-surface="material-control" data-node-control className="office-document-reading-status text-control" role="status">
          {t(session.status === 'error' ? session.readingSnapshot ? 'officeDocument.previewSyncFailed' : 'officeDocument.savedOnly'
            : session.readingError ? 'officeDocument.previewSyncFailed' : 'officeDocument.previewUpdating')}
          {!!session.readingError && session.status === 'ready' && <button type="button" data-office-reading-retry
            onClick={() => { void refreshOfficeDocumentSnapshot(session).catch(() => {}); }}>{t('officeDocument.retryPreview')}</button>}
        </div>}
      {!openInHeader && openButton}
      {ownsView && session.status === 'loading' && <div data-type-surface="material-control" data-node-control className="office-document-state text-control" role="status">
        <Loader2 size={18} className="animate-spin" />{t('officeDocument.loading')}
      </div>}
    </div>
  </div>;
}
