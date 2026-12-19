import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Eye, FileDown, FilePenLine, FileX2, Loader2, MessageCircleQuestion, Save } from 'lucide-react';
import type { Attachment } from '../types';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { useProjects } from '../store/projects';
import { useT } from '../i18n';
import { confirmDialog, toast, useUiStore } from '../lib/ui-store';
import { attachmentOfficeFormat } from '../lib/office-formats';
import { documentModeVersion, subscribeDocumentMode } from '../lib/document-engine';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import {
  attachOfficeHost, claimOfficeHost, exportOfficeSession, exportRetainedOfficeDraft, getOfficeSession, hideOfficeSession,
  officeDocumentSnapshot, refreshOfficeDocumentSnapshot, reopenOfficeSession, requestOfficeClose, saveOfficeSession, startOfficeSession, subscribeOfficeDocuments, updateOfficeAttachment,
} from '../lib/office-document-session';
import DocumentEditPreview from './DocumentEditPreview';
import { useFileEditPreview } from '../lib/document-edit-preview';
import OfficeDocumentPreview, { type OfficeReading } from './OfficeDocumentPreview';
import './OfficeDocumentEditor.css';

export interface OfficeDocumentEditorProps {
  nodeId: string;
  attachment: Attachment;
  compact?: boolean;
  readOnly?: boolean;
  onEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null;
  statusHost?: HTMLElement | null;
  rulerMark?: OverviewRulerMark;
  reading?: OfficeReading;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
}

export default function OfficeDocumentEditor(props: OfficeDocumentEditorProps) {
  const switching = useProjects(state => state.switching);
  const projectId = useProjects(state => state.activeId) ?? 'default';
  const generation = useSyncExternalStore(subscribeDocumentMode, documentModeVersion);
  const readOnly = !!props.readOnly || !!props.attachment.documentFrozen;
  if (switching) return null;
  return <OfficeDocumentView key={JSON.stringify([projectId, props.nodeId, props.attachment.id, readOnly, generation])}
    {...props} readOnly={readOnly} projectId={projectId} />;
}

export function OfficeDocumentView({ projectId, nodeId, attachment, compact = false, readOnly = false,
  onEditingChange, actionsHost, statusHost, rulerMark, reading, onRulerMarkHandled }: OfficeDocumentEditorProps & { projectId: string }) {
  const t = useT();
  const session = useMemo(() => getOfficeSession(projectId, nodeId, attachment, readOnly), [projectId, nodeId, attachment, readOnly]);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const preview = useFileEditPreview(projectId, nodeId, attachment.id);
  const [exporting, setExporting] = useState(false);
  const [exportingPrevious, setExportingPrevious] = useState(false);
  const [startReading] = useState(!!reading?.page || !!rulerMark);
  const [landing, setLanding] = useState<OverviewRulerMark>();
  useEffect(() => updateOfficeAttachment(session, attachment), [session, attachment]);
  useLayoutEffect(() => {
    if (!host) return;
    const activate = !compact && !readOnly && !startReading;
    const detach = attachOfficeHost(session, host, activate);
    if (activate) void startOfficeSession(session);
    return detach;
  }, [session, host, compact, readOnly, startReading]);
  const ownsView = !!host && session.owner === host;
  const active = ownsView && session.status === 'ready';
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
    if (!host) return;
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
  const askSelection = async () => {
    if (!session.instance?.getSelection || session.saving || session.closing) return;
    const epoch = session.epoch, instance = session.instance;
    try {
      const { text, page, sheet, range, formula } = await session.instance.getSelection();
      if (!text.trim() && !formula) { toast('info', t('officeDocument.selectFirst')); return; }
      const revision = session.dirty ? (await refreshOfficeDocumentSnapshot(session))?.draftRevision : session.remote?.baseRevision;
      if (!revision || epoch !== session.epoch || instance !== session.instance || session.owner !== host
        || (session.dirty && session.readingEpoch !== epoch)) throw new Error('Selection changed');
      const officeQuote = [sheet && [sheet, range].filter(Boolean).join('!'), formula && formula !== text && formula, text].filter(Boolean).join('\n');
      useUiStore.getState().setReaderNodeId(nodeId, { attachmentId: attachment.id, officeQuote,
        officeTarget: { fileId: attachment.officeFileId ?? attachment.id, revision, page, sheet, range } });
    } catch { toast('info', t('officeDocument.stale')); }
  };
  const save = async () => {
    try { await saveOfficeSession(session, true); }
    catch { toast('error', t('officeDocument.saveFailed')); }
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
  const hasPrevious = attachmentOfficeFormat(attachment) === 'docx' && (previousHtml !== undefined || previousText !== undefined);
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
  const statusText = t(
    session.reopening ? 'officeDocument.loading' : session.saving ? 'officeDocument.saving' : ownsView && session.status === 'loading' ? 'officeDocument.loading'
      : session.pendingInput ? 'officeDocument.sending'
      : session.dirty || session.ackRevision ? (compact ? 'docx.unsaved' : 'officeDocument.draft')
      : compact ? 'nativeDocument.saved' : 'officeDocument.saved',
  );
  const status = <span data-office-status data-type-surface="portal" role="status" className="text-meta text-ink-muted"
    data-tooltip={statusText} data-tooltip-overflow>{statusText}</span>;
  const openLabel = t(session.owner ? 'officeDocument.claim' : readOnly ? 'officeDocument.openReadonly' : 'officeDocument.open');
  const openInHeader = !compact && !!actionsHost && !!statusHost;
  const openButton = !ownsView && <button type="button" data-office-open data-office-claim={session.owner ? '' : undefined}
    className={openInHeader ? 'text-control' : 'office-document-open text-control'} aria-label={openLabel}
    onClick={open}>
    {openInHeader && (readOnly ? <BookOpen size={15} /> : <FilePenLine size={15} />)}
    <span>{openLabel}</span>
  </button>;
  const actions = <div className="office-document-actions" data-type-surface="portal" data-export-omit="files">
    {openInHeader && openButton}
    {ownsView && <button type="button" data-office-read data-office-hide={compact ? '' : undefined} className="text-control"
      aria-label={t('officeDocument.read')} data-tooltip={t('officeDocument.read')} data-tooltip-icon-only disabled={session.saving || session.closing}
      onClick={() => hideOfficeSession(session, host)}>
      {compact ? <Eye size={15} /> : <><BookOpen size={15} /><span>{t('officeDocument.read')}</span></>}
    </button>}
    {active && !readOnly && session.instance?.getSelection && <button type="button" data-office-ask onPointerDown={event => event.preventDefault()}
      aria-label={t('officeDocument.ask')} data-tooltip={t('officeDocument.ask')} data-tooltip-icon-only
      disabled={session.saving || session.closing} onClick={() => void askSelection()}><MessageCircleQuestion size={15} /></button>}
    {!compact && active && session.instance?.navigate && !!attachment.officeIndex?.entries.length &&
      <select aria-label={t('officeDocument.overview')} data-office-overview className="min-h-control-size max-w-48 rounded-control bg-wash px-2 text-control"
        value="" disabled={session.dirty} onChange={event => {
          const index = Number(event.target.value);
          const entry = attachment.officeIndex?.entries[index];
          if (entry) void session.instance?.navigate?.(attachment.officeIndex?.format === 'xlsx' ? { sheet: entry.title } : { page: index + 1 })
            .catch(() => toast('info', t('officeDocument.stale')));
        }}>
        <option disabled value="">{t('officeDocument.overview')}</option>
        {attachment.officeIndex.entries.map((entry, i) => <option key={entry.part} value={i}>{entry.title || String(i + 1)}</option>)}
      </select>}
    {!readOnly && <button type="button" data-office-save className="text-control" onPointerDown={event => event.preventDefault()} onClick={() => void save()}
      disabled={session.status !== 'ready' || session.saving || session.conflict || (!session.dirty && !session.ackRevision)}
      aria-label={t('officeDocument.save')} data-tooltip={compact ? t('officeDocument.save')
        : `${t('officeDocument.save')} · ${t('officeDocument.nativeSaveHint')}`}>
      <Save size={15} />{!compact && <span>{t('officeDocument.save')}</span>}
    </button>}
    <button type="button" data-office-export className="text-control" onClick={() => void exportFile()}
      disabled={session.saving || exporting || (session.dirty && session.status !== 'ready' && !session.recovery)}
      aria-label={t('officeDocument.export')} data-tooltip={t('officeDocument.export')} data-tooltip-icon-only><FileDown size={15} /></button>
    {(ownsView || (!session.owner && session.status !== 'idle')) &&
      <button type="button" data-office-close disabled={session.saving || session.closing || session.status === 'loading'}
        aria-label={t('officeDocument.close')} data-tooltip={t('officeDocument.close')} data-tooltip-icon-only
        onClick={() => void requestOfficeClose(session)}><FileX2 size={15} /></button>}
  </div>;
  return <div className={`office-document-workspace nodrag nopan nowheel${compact ? ' office-document-workspace--compact' : ''}`}
    data-office-document={attachment.id} data-office-ready={active} data-office-dirty={session.dirty}
    data-office-saving={session.saving} data-office-readonly={readOnly}
    data-cursor={ownsView ? 'neutral' : 'action'}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => { event.stopPropagation(); if (!ownsView) open(); }}>
    {actionsHost && statusHost ? <>{createPortal(actions, actionsHost)}{createPortal(status, statusHost)}</>
      : <div className="office-document-chrome">{status}{actions}</div>}
    {hasPrevious && <p className="office-document-notice text-control" data-export-omit="files">{t('docx.previousCopy')}{' '}
      <button type="button" data-office-export-previous disabled={exportingPrevious}
        onClick={() => void exportPrevious()}>{t('docx.exportPreviousCopy')}</button></p>}
    {session.recoveredDraft && <p className="office-document-notice text-control">{t('officeDocument.recovered')}</p>}
    {session.conflict && <p className="office-document-notice text-control" role="alert">{t('officeDocument.conflict')}{' '}
      {(session.remote || session.recovery) && !readOnly && <button type="button" data-office-reopen disabled={session.saving}
        onClick={() => void reopen()}>{t('officeDocument.reload')}</button>}
    </p>}
    {session.retainedDrafts.length > 0 && <div className="office-document-notice office-document-drafts text-control">
      {session.retainedDrafts.map((draft, index) => <button type="button" key={`${draft.access.id}:${draft.revision}`} data-office-export-retained={index}
        onClick={() => { void exportRetainedOfficeDraft(session, index).catch(() => toast('error', t('richDocument.exportFailed'))); }}>
        {t('officeDocument.retainedDraft')} {index + 1}
      </button>)}
    </div>}
    {!!session.error && session.status === 'ready' && <p className="office-document-notice text-control" role="alert">{t('officeDocument.saveFailed')}</p>}
    <div className="office-document-body">
      <div ref={setHost} className="office-document-host" data-office-host data-office-ruler-host={attachment.id} data-type-surface="native-document" tabIndex={-1}
        aria-label={attachment.name}>
        {/* Session-owned DOM stays separate from React's preview children. */}
        <div className="office-document-slot" data-office-slot />
        {!ownsView && <>
          {(!session.dirty || session.readingSnapshot || session.conflict) && <OfficeDocumentPreview projectId={projectId} nodeId={nodeId}
            attachment={session.conflict ? attachment : session.attachment} reading={reading}
            source={!session.conflict && session.remote && session.readingSnapshot
              ? { access: session.remote, revision: session.readingSnapshot.draftRevision } : undefined}
            rulerMark={landing} onRulerMarkHandled={mark => {
              setLanding(current => current === mark ? undefined : current);
              onRulerMarkHandled?.(mark);
            }} onOpen={open} />}
          {preview && !session.dirty && !session.saving && !session.conflict && attachmentOfficeFormat(attachment) === 'docx' &&
            <DocumentEditPreview attachment={attachment} preview={preview} />}
          {session.dirty && !session.conflict && session.readingEpoch !== session.epoch &&
            <div className="office-document-reading-status text-control" role="status">
              {t(session.readingError ? 'officeDocument.previewSyncFailed' : 'officeDocument.previewUpdating')}
              {!!session.readingError && <button type="button" data-office-reading-retry
                onClick={() => { void refreshOfficeDocumentSnapshot(session).catch(() => {}); }}>{t('officeDocument.retry')}</button>}
            </div>}
        </>}
      </div>
      {!openInHeader && openButton}
      {ownsView && session.status === 'loading' && <div className="office-document-state text-control" role="status">
        <Loader2 size={18} className="animate-spin" />{t('officeDocument.loading')}
      </div>}
      {ownsView && session.status === 'error' && <div className="office-document-state text-control" role="alert">
        <p>{t(session.conflict ? 'officeDocument.conflict' : 'officeDocument.unavailable')}</p>
        {!session.conflict && <button type="button" data-office-retry disabled={session.pendingInput} onClick={() => void startOfficeSession(session)}>{t('officeDocument.retry')}</button>}
      </div>}
    </div>
  </div>;
}
