import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronDown, CircleAlert, Download, Eye, FilePenLine, FileX2, Highlighter, ListTree, Loader2, RefreshCw, Save, Settings } from 'lucide-react';
import type { Attachment } from '../types';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { useProjects } from '../store/projects';
import { fmt, useT } from '../i18n';
import { confirmDialog, toast, useUiStore } from '../lib/ui-store';
import { attachmentOfficeFormat } from '../lib/office-formats';
import { OfficeDocumentError } from '../lib/office-document-client';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import {
  attachOfficeHost, claimOfficeHost, exportOfficeSession, exportRetainedOfficeDraft, getOfficeSession, hideOfficeSession, selectOfficeSheet,
  canRequestOfficeClose, officeDocumentSnapshot, officeStatusLabel, refreshOfficeDocumentSnapshot, reopenOfficeSession, requestOfficeClose, saveOfficeSession, startOfficeSession, subscribeOfficeDocuments, updateOfficeAttachment,
} from '../lib/office-document-session';
import DocumentActionsMenu from './DocumentActionsMenu';
import DocumentEditPreview from './DocumentEditPreview';
import DocumentOriginalButton from './DocumentOriginalButton';
import { useFileEditPreview } from '../lib/document-edit-preview';
import OfficeDocumentPreview, { type OfficeReading } from './OfficeDocumentPreview';
import './OfficeDocumentEditor.css';

export function OfficeNavigationMenu({ overview, disabled, onSelect }: {
  overview: NonNullable<Attachment['officeIndex']>; disabled: boolean; onSelect: (index: number) => void;
}) {
  const t = useT();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const label = t(overview.format === 'xlsx' ? 'officeDocument.goToSheet' : 'officeDocument.goToSlide');
  const open = expanded && !disabled;
  return <>
    <button type="button" role="menuitem" data-office-navigate disabled={disabled} className="when-unavailable"
      aria-expanded={open} aria-controls={open ? id : undefined}
      data-tooltip={disabled ? t('officeDocument.saveBeforeJump') : undefined}
      onClick={event => { event.stopPropagation(); setExpanded(!open); }}>
      <ListTree size={15} />{label}<ChevronDown size={14} className={open ? 'rotate-180' : undefined} />
    </button>
    {open && <div id={id} role="group" aria-label={label} className="max-h-48 overflow-y-auto overscroll-contain">
      {overview.entries.map((entry, index) =>
        <button key={entry.part} type="button" role="menuitem" data-office-jump={index} onClick={() => onSelect(index)}>
          {entry.title && <span className="tabular-nums text-ink-faint">{index + 1}</span>}
          <span className="truncate" data-tooltip={entry.title || undefined} data-tooltip-overflow>
            {entry.title || fmt(t('pdfDocument.page'), { page: index + 1 })}
          </span>
        </button>)}
    </div>}
  </>;
}

export interface OfficeDocumentEditorProps {
  nodeId: string;
  attachment: Attachment;
  sideCard?: boolean;
  compact?: boolean;
  editDocument?: boolean;
  readOnly?: boolean;
  onEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null;
  renderNodeTools?: (fileActions: ReactNode, navigation?: ReactNode) => ReactNode;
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

export function OfficeDocumentView({ projectId, nodeId, attachment, compact = false, readOnly = false, editDocument = false, sideCard = false,
  onEditingChange, actionsHost, statusHost, renderNodeTools, rulerMark, reading, onRulerMarkHandled }: OfficeDocumentEditorProps & { projectId: string }) {
  const t = useT();
  const session = useMemo(() => getOfficeSession(projectId, nodeId, attachment, readOnly, sideCard), [projectId, nodeId, attachment, readOnly, sideCard]);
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
  const [showHighlights, setShowHighlights] = useState(false);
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
  const read = () => {
    // The native editor identifies a sheet by name. Never delay hiding the
    // frame, or overwrite a tab the user chose while the bridge was replying.
    const { instance, readingSheet } = session;
    if (active && (session.slides || attachmentOfficeFormat(attachment) === 'xlsx')) {
      const slide = session.slides?.current;
      void instance?.getSelection?.().then(({ sheet, page }) => {
        if (session.owner || session.instance !== instance) return;
        if (sheet && session.readingSheet === readingSheet) selectOfficeSheet(session, { title: sheet });
        if (page && session.slides?.current === slide) session.slides?.select(page);
      }).catch(() => {});
    }
    hideOfficeSession(session, host);
  };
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
  const openPosition = useRef<{ sheet?: string; page?: number } | undefined>(undefined);
  const open = () => {
    if (!host || session.closing || (session.status === 'error' && (session.pendingInput || session.conflict))) return;
    setLanding(undefined);
    setShowHighlights(false);
    // Transferring a live editor must preserve its native selection. Only
    // a transition from reading should apply a sheet or slide destination.
    openPosition.current = session.owner ? undefined
      : session.slides && (session.status === 'ready' || session.slides.current !== 1) ? { page: session.slides.current }
      : session.readingSheet ? { sheet: session.readingSheet.title } : undefined;
    claimOfficeHost(session, host);
    host.focus({ preventScroll: true });
    void startOfficeSession(session);
  };
  const initialTarget = useRef(reading?.officeTarget);
  useEffect(() => {
    if (!active) return;
    const destination = initialTarget.current;
    initialTarget.current = undefined;
    const position = openPosition.current;
    openPosition.current = undefined;
    if (!destination) {
      if (position) void session.instance?.navigate?.(position).catch(() => toast('info', t('officeDocument.stale')));
      return;
    }
    const revision = session.dirty ? session.readingEpoch === session.epoch && session.readingSnapshot?.draftRevision
      : session.remote?.baseRevision;
    if (!session.instance?.navigate || destination.fileId !== (attachment.officeFileId ?? attachment.id)
      || destination.revision !== revision) {
      toast('info', t('officeDocument.stale'));
      return;
    }
    void session.instance.navigate(destination).catch(() => toast('info', t('officeDocument.stale')));
  }, [active, session, attachment.id, attachment.officeFileId, t]);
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
  const readerDraft = !compact && renderNodeTools && (statusKey === 'officeDocument.draft' || statusKey === 'officeDocument.readingDraft');
  const status = <span data-office-status data-type-surface="portal" role="status" className="text-control text-ink-muted"
    data-idle={statusKey === 'officeDocument.reading' || statusKey === 'officeDocument.saved' || undefined}
    data-warning={(!readOnly && (session.conflict || session.dirty || session.saveFailed)) || undefined}
    data-tooltip={statusText} data-tooltip-overflow={!readerDraft || undefined}>{readerDraft ? t('docx.unsaved') : statusText}</span>;
  const openLabel = t(needsService ? 'officeDocument.checkSettings' : readOnly ? 'officeDocument.openReadonly' : session.status === 'error' ? 'officeDocument.retry'
    : session.owner ? 'officeDocument.claim' : session.status === 'ready' ? 'document.continueEditing' : 'officeDocument.open');
  const floatingEdit = !needsService && !readOnly && session.status !== 'error';
  const openInHeader = !floatingEdit && !compact && !!actionsHost && !!statusHost;
  const exportingDraft = session.dirty || (!!session.recovery && !session.remote);
  const canDownloadDraft = !session.saving && !exporting && (!!session.recovery && !session.remote
    || session.status === 'ready' && !!session.remote);
  const saveLabel = t(session.saveFailed ? 'officeDocument.retrySave' : 'officeDocument.save');
  const openButton = !ownsView && !session.conflict && <button type="button" data-office-open={needsService ? undefined : ''}
    data-office-settings-entry={needsService || undefined} data-type-surface="material-control"
    data-node-control={!openInHeader || undefined} data-office-claim={session.owner ? '' : undefined}
    data-office-floating-edit={floatingEdit || undefined}
    className={openInHeader ? 'text-control' : 'office-document-open text-control'} aria-label={openLabel}
    data-tooltip={openInHeader ? openLabel : undefined} data-tooltip-icon-only={openInHeader || undefined}
    data-button={needsService ? 'secondary' : readOnly || session.dirty ? undefined
      : floatingEdit || (openInHeader && renderNodeTools) ? 'secondary' : 'primary'}
    disabled={session.closing || session.status === 'error' && session.pendingInput} onClick={needsService ? settings : open}>
    {needsService ? <Settings size={15} strokeWidth={1.75} /> : readOnly ? <Eye size={15} strokeWidth={1.75} />
      : session.status === 'error' ? <RefreshCw size={15} strokeWidth={1.75} aria-hidden />
      : <FilePenLine size={14} strokeWidth={1.75} aria-hidden />}
    <span>{openLabel}</span>
  </button>;
  const overview = active && session.instance?.navigate && attachment.officeIndex?.entries.length
    ? attachment.officeIndex : undefined;
  const navigate = (index: number) => {
    const entry = overview?.entries[index];
    if (!overview || !entry || session.dirty) return;
    void session.instance?.navigate?.(overview.format === 'xlsx' ? { sheet: entry.title } : { page: index + 1 })
      .catch(() => toast('info', t('officeDocument.stale')));
  };
  const inMenu = !!renderNodeTools;
  const readingMarks = active && !readOnly && !session.conflict && <button type="button" data-office-show-highlights className="text-control"
      role={inMenu ? 'menuitem' : undefined} aria-label={t('officeDocument.readHighlights')} data-tooltip={t('officeDocument.showHighlights')}
      disabled={session.saving || session.closing} onClick={() => { setShowHighlights(true); read(); }}>
      <Highlighter size={15} strokeWidth={1.75} />{inMenu && t('officeDocument.readHighlights')}
    </button>;
  const primaryActions = <>
    {openInHeader && openButton}
    {ownsView && !failed && <button type="button" data-office-read data-office-hide={compact ? '' : undefined} className="text-control"
      aria-label={t('officeDocument.read')}
      data-tooltip={t(!readOnly && session.dirty ? 'officeDocument.readDraftHint' : 'officeDocument.read')}
      disabled={session.saving || session.closing}
      onClick={read}>
      <ArrowLeft size={16} strokeWidth={1.75} aria-hidden />
      <span data-return-full>{t('officeDocument.read')}</span><span data-return-short>{t('officeDocument.back')}</span>
    </button>}
    {overview && !renderNodeTools &&
      <select aria-label={t('officeDocument.overview')} data-office-overview data-editor="field" className="max-w-48"
        value="" disabled={session.dirty} onChange={event => navigate(Number(event.target.value))}>
        <option disabled value="">{t('officeDocument.overview')}</option>
        {overview.entries.map((entry, i) => <option key={entry.part} value={i}>{entry.title || String(i + 1)}</option>)}
      </select>}
    {!readOnly && (active || session.dirty || !!session.ackRevision) && session.status === 'ready' &&
      <button type="button" data-office-save className="text-control" onPointerDown={event => event.preventDefault()} onClick={() => void save()}
        data-button={!compact && (session.dirty || session.ackRevision) && !session.conflict ? 'primary' : undefined}
        disabled={session.saving || session.closing || session.conflict || (!session.dirty && !session.ackRevision)}
        aria-label={saveLabel} data-tooltip={saveLabel} data-tooltip-icon-only>
        {session.saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} strokeWidth={1.75} />}{!compact && <span>{saveLabel}</span>}
      </button>}
  </>;
  const copies = exportingDraft || hasPrevious || session.retainedDrafts.length > 0 ? <>
      {exportingDraft && <button type="button" role="menuitem" data-office-export-draft disabled={!canDownloadDraft} onClick={() => void exportFile()}>
        <Download size={15} strokeWidth={1.75} />{t('document.downloadDraft')}
      </button>}
      <DocumentOriginalButton attachment={attachment} inMenu />
      {session.retainedDrafts.map((draft, index) => <button type="button" role="menuitem" key={`${draft.access.id}:${draft.revision}`}
        data-office-export-retained={index} onClick={() => { void exportRetainedOfficeDraft(session, index)
          .catch(() => toast('error', t('richDocument.exportFailed'))); }}>
        <Download size={15} strokeWidth={1.75} />{t('officeDocument.retainedDraft')} {index + 1}
      </button>)}
      {hasPrevious && <button type="button" role="menuitem" data-office-export-previous disabled={exportingPrevious}
        onClick={() => void exportPrevious()}><Download size={15} strokeWidth={1.75} />{t('docx.exportPreviousCopy')}</button>}
  </> : null;
  const fileActions = <>
    {copies ? inMenu ? copies : <DocumentActionsMenu compact={compact} download>{copies}</DocumentActionsMenu>
      : <button type="button" data-office-export className="text-control" onClick={() => void exportFile()}
        role={inMenu ? 'menuitem' : undefined} disabled={session.saving || exporting} aria-label={t('officeDocument.export')}
        data-tooltip={inMenu ? undefined : t('officeDocument.export')} data-tooltip-icon-only={!inMenu || undefined}>
        <Download size={15} strokeWidth={1.75} />{inMenu && t('officeDocument.export')}
      </button>}
    {!readOnly && !needsService && !failed && !session.conflict && <button type="button" data-office-settings-entry
      role={inMenu ? 'menuitem' : undefined} aria-label={t('officeDocument.settings')}
      data-tooltip={inMenu ? undefined : t('officeDocument.settings')} data-tooltip-icon-only={!inMenu || undefined} onClick={settings}>
      <Settings size={15} strokeWidth={1.75} />{inMenu && t('officeDocument.settings')}
    </button>}
    {(ownsView || (!session.owner && session.status !== 'idle')) &&
      <button type="button" data-office-close data-divider={inMenu || undefined} disabled={!canRequestOfficeClose(session)}
        role={inMenu ? 'menuitem' : undefined} aria-label={t('officeDocument.close')}
        data-tooltip={inMenu ? undefined : t('officeDocument.close')} data-tooltip-icon-only={!inMenu || undefined}
        onClick={() => void requestOfficeClose(session)}><FileX2 size={15} strokeWidth={1.75} />{inMenu && t('officeDocument.close')}</button>}
  </>;
  const actions = <div className="office-document-actions" data-type-surface="portal" data-export-omit={inMenu ? undefined : 'files'}>
    <div className="contents" data-export-omit="files">
      {primaryActions}
      {!renderNodeTools && <>{readingMarks}{fileActions}</>}
    </div>
    {renderNodeTools?.(fileActions, <>{!compact && readingMarks}
      {overview && <OfficeNavigationMenu overview={overview} disabled={session.dirty} onSelect={navigate} />}</>)}
  </div>;
  return <div className={`office-document-workspace nodrag nopan nowheel${compact ? ' office-document-workspace--compact' : ''}`}
    data-office-document={attachment.id} data-office-ready={active} data-office-dirty={session.dirty}
    data-office-saving={session.saving} data-office-readonly={readOnly}
    data-cursor={ownsView || needsService ? 'neutral' : 'action'}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => { event.stopPropagation(); if (!ownsView && !needsService && !(event.target instanceof Element && event.target.closest('button, a, select'))) open(); }}>
    {sideCard ? null : actionsHost && statusHost ? <>{createPortal(actions, actionsHost)}{createPortal(status, statusHost)}</>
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
        {sideCard && <button type="button" data-button="quiet" data-card-export disabled={exporting}
          onClick={() => void exportFile()}>{t('cards.export')}</button>}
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
            slides={session.slides} sheetId={session.readingSheet?.id} sheetTitle={session.readingSheet?.title}
            onSelectSheet={sheet => selectOfficeSheet(session, sheet)}
            markOwner={attachment} highlights={{ open: showHighlights, onOpenChange: setShowHighlights }}
            canMark={!sideCard && !readOnly && !session.conflict && !session.saving
              && (!session.dirty || session.readingEpoch === session.epoch)}
            source={!session.conflict && session.remote && session.readingSnapshot
              ? { access: session.remote, revision: session.readingSnapshot.draftRevision, content: session.readingSnapshot.content } : undefined}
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
