import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { FileDown, Loader2, Save, X } from 'lucide-react';
import type { Attachment } from '../types';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { useProjects } from '../store/projects';
import { useT } from '../i18n';
import { confirmDialog, toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import {
  attachOfficeHost, claimOfficeHost, exportOfficeSession, exportRetainedOfficeDraft, getOfficeSession, hideOfficeSession,
  officeDocumentSnapshot, refreshOfficeDocumentSnapshot, reopenOfficeSession, saveOfficeSession, startOfficeSession, subscribeOfficeDocuments, updateOfficeAttachment,
} from '../lib/office-document-session';
import OfficeDocumentPreview from './OfficeDocumentPreview';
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

export function OfficeDocumentView({ projectId, nodeId, attachment, compact = false, readOnly = false,
  onEditingChange, actionsHost, statusHost, rulerMark, onRulerMarkHandled }: OfficeDocumentEditorProps & { projectId: string }) {
  const t = useT();
  const session = useMemo(() => getOfficeSession(projectId, nodeId, attachment, readOnly), [projectId, nodeId, attachment, readOnly]);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [landing, setLanding] = useState<OverviewRulerMark>();
  const rootRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const nativeRef = useMemo(() => ({ current: session.root }), [session]);
  useEffect(() => updateOfficeAttachment(session, attachment), [session, attachment]);
  useEffect(() => {
    if (!host) return;
    const detach = attachOfficeHost(session, host, !compact && !readOnly);
    if (!compact && !readOnly) void startOfficeSession(session);
    return detach;
  }, [session, host, compact, readOnly]);
  const ownsView = !!host && session.owner === host;
  const active = ownsView && session.status === 'ready';
  useEffect(() => { if (rulerMark) setLanding(rulerMark); }, [rulerMark]);
  useEffect(() => {
    if (host) return registerDocxRulerHost(host, mark => setLanding({ ...mark }));
  }, [host]);
  useEffect(() => {
    // The public editor API cannot address a native paragraph. The same
    // immutable revision's selectable reading pages own ruler navigation.
    if (landing && ownsView && !session.saving) hideOfficeSession(session, host);
  }, [landing, ownsView, session, host, session.saving]);
  useEffect(() => {
    onEditingChange?.(attachment.id, ownsView && !readOnly && (session.status !== 'idle' || session.dirty || session.saving));
    return () => onEditingChange?.(attachment.id, false);
  }, [attachment.id, onEditingChange, ownsView, readOnly, session.status, session.dirty, session.saving]);
  useDismissableLayer({
    open: compact && ownsView,
    refs: [rootRef, actionsRef, nativeRef],
    independentOutside: true,
    restoreFocus: false,
    onDismiss: () => { if (!session.saving) hideOfficeSession(session, host); },
  });
  const open = () => {
    if (!host) return;
    setLanding(undefined);
    claimOfficeHost(session, host);
    host.focus({ preventScroll: true });
    void startOfficeSession(session);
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
  const reopen = async () => {
    if (session.saving || !(await confirmDialog({ title: attachment.name, message: t('officeDocument.reopenConfirm'),
      confirmLabel: t('officeDocument.reload'), cancelLabel: t('common.cancel'), initialFocus: 'cancel' }))) return;
    try { await reopenOfficeSession(session); }
    catch { toast('error', t('officeDocument.unavailable')); }
  };
  const status = <span data-office-status data-type-surface="portal" role="status" className="text-meta text-ink-muted">{t(
    session.reopening ? 'officeDocument.loading' : session.saving ? 'officeDocument.saving' : ownsView && session.status === 'loading' ? 'officeDocument.loading'
      : session.pendingInput ? 'officeDocument.sending' : session.dirty || session.ackRevision ? 'officeDocument.draft' : 'officeDocument.saved',
  )}</span>;
  const actions = <div ref={actionsRef} className="office-document-actions" data-type-surface="portal" data-export-omit="files">
    {!readOnly && <button type="button" data-office-save className="text-control" onPointerDown={event => event.preventDefault()} onClick={() => void save()}
      disabled={session.status !== 'ready' || session.saving || session.conflict || (!session.dirty && !session.ackRevision)}
      aria-label={t('officeDocument.save')}><Save size={15} /><span>{t('officeDocument.save')}</span></button>}
    <button type="button" data-office-export className="text-control" onClick={() => void exportFile()}
      disabled={session.saving || exporting || (session.dirty && session.status !== 'ready' && !session.recovery)}
      aria-label={t('officeDocument.export')}><FileDown size={15} /></button>
    {compact && ownsView && <button type="button" data-office-hide disabled={session.saving}
      aria-label={t('officeDocument.keepDraft')} onClick={() => hideOfficeSession(session, host)}><X size={15} /></button>}
  </div>;
  return <div ref={rootRef} className={`office-document-workspace nodrag nopan nowheel${compact ? ' office-document-workspace--compact' : ''}`}
    data-office-document={attachment.id} data-office-ready={active} data-office-dirty={session.dirty}
    data-office-saving={session.saving} data-office-readonly={readOnly}
    data-cursor={ownsView ? 'neutral' : 'action'}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => { event.stopPropagation(); if (!ownsView) open(); }}>
    {compact && actionsHost && statusHost ? <>{createPortal(actions, actionsHost)}{createPortal(status, statusHost)}</>
      : <div className="office-document-chrome">{status}{actions}</div>}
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
    {!readOnly && ownsView && <p className="office-document-notice text-control">{t('officeDocument.nativeSaveHint')}</p>}
    <div className="office-document-body">
      <div ref={setHost} className="office-document-host" data-office-host data-office-ruler-host={attachment.id} data-type-surface="native-document" tabIndex={-1}
        aria-label={attachment.name}>
        {!ownsView && <>
          {(!session.dirty || session.readingSnapshot || session.conflict) && <OfficeDocumentPreview projectId={projectId} nodeId={nodeId}
            attachment={session.conflict ? attachment : session.attachment}
            source={!session.conflict && session.remote && session.readingSnapshot
              ? { access: session.remote, revision: session.readingSnapshot.draftRevision } : undefined}
            rulerMark={landing} onRulerMarkHandled={mark => {
              setLanding(current => current === mark ? undefined : current);
              onRulerMarkHandled?.(mark);
            }} onOpen={open} />}
          {session.dirty && !session.conflict && session.readingEpoch !== session.epoch &&
            <div className="office-document-reading-status text-control" role="status">
              {t(session.readingError ? 'officeDocument.previewSyncFailed' : 'officeDocument.previewUpdating')}
              {!!session.readingError && <button type="button" data-office-reading-retry
                onClick={() => { void refreshOfficeDocumentSnapshot(session).catch(() => {}); }}>{t('officeDocument.retry')}</button>}
            </div>}
        </>}
      </div>
      {!ownsView && <button type="button" data-office-open data-office-claim={session.owner ? '' : undefined}
        className="office-document-open text-control" onClick={open}>{t(session.owner ? 'officeDocument.claim'
          : readOnly ? 'officeDocument.openReadonly' : 'officeDocument.open')}</button>}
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
