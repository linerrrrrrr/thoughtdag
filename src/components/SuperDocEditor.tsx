import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useStoreApi as useFlowStoreApi } from '@xyflow/react';
import { FileDown, Loader2, Save, X } from 'lucide-react';
import type { Attachment } from '../types';
import { useProjects } from '../store/projects';
import { useT, fmt } from '../i18n';
import { toast } from '../lib/ui-store';
import { documentWriteError } from '../lib/document-errors';
import { useFileEditPreview } from '../lib/document-edit-preview';
import { docxChapterAddress, docxHighlightAddress, registerDocxRulerHost, revealDocxChapterAddress } from '../lib/docx-ruler-navigation';
import { anchorDocxToolbar } from '../lib/docx-toolbar-position';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import DocumentEditPreview from './DocumentEditPreview';
import DocxCardPreview, { type DocxPreviewCaret } from './DocxCardPreview';
import {
  activateDocx, activeDocxSession, attachDocxHost, claimDocxHost, docxSnapshot,
  exportDocxSession, getDocxSession, saveDocxSession, startDocxSession,
  subscribeDocx, updateDocxAttachment, updateDocxHostMode, docxReadingKey, rememberedDocxAnchor, rememberDocxAnchor, endCanvasDocxInteraction,
} from '../lib/docx-session';
import SuperDocToolbar from './SuperDocToolbar';
import './SuperDocEditor.css';

function CanvasDocxMotion({ session }: { session: ReturnType<typeof getDocxSession> }) {
  const flow = useFlowStoreApi();
  useLayoutEffect(() => {
    const canvas = flow.getState().domNode;
    let touching = false;
    const touch = (event: TouchEvent) => { touching = event.touches.length > 0; };
    canvas?.addEventListener('touchstart', touch, { passive: true, capture: true });
    canvas?.addEventListener('touchend', touch, true);
    canvas?.addEventListener('touchcancel', touch, true);
    const unsubscribe = flow.subscribe((state, previous) => {
      if (state.transform === previous.transform) return;
      if (state.transform[2] !== previous.transform[2] || state.paneDragging || touching) endCanvasDocxInteraction(session);
    });
    return () => {
      unsubscribe();
      canvas?.removeEventListener('touchstart', touch, true);
      canvas?.removeEventListener('touchend', touch, true);
      canvas?.removeEventListener('touchcancel', touch, true);
    };
  }, [flow, session]);
  return null;
}

export default function SuperDocEditor({ nodeId, attachment, compact = false, readOnly = false, onEditingChange, actionsHost, statusHost, rulerMark, onRulerMarkHandled }: {
  nodeId: string; attachment: Attachment; compact?: boolean; readOnly?: boolean;
  onEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null; statusHost?: HTMLElement | null;
  rulerMark?: OverviewRulerMark;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
}) {
  // Project hydration swaps graph data before activeId. Remove view hosts
  // through that interval; their document sessions and drafts remain alive.
  const switching = useProjects(state => state.switching);
  const projectId = useProjects(state => state.activeId) ?? 'default';
  if (switching) return null;
  if (attachment.documentFrozen) return <div className={`docx-workspace nodrag nopan nowheel ${compact ? 'docx-workspace--compact' : ''}`}
    data-docx-frozen={attachment.id} onDoubleClick={event => event.stopPropagation()}>
    <div className="docx-frozen-host">
      <DocxCardPreview key={attachment.id + (attachment.editedDocxRevision ?? '')} attachment={attachment}
        readingKey={docxReadingKey(projectId, nodeId, attachment.id)} rulerMark={rulerMark} onRulerMarkHandled={onRulerMarkHandled} readOnly opening={false} />
    </div>
  </div>;
  return <LiveDocxEditor nodeId={nodeId} attachment={attachment} compact={compact} readOnly={readOnly}
    onEditingChange={onEditingChange} actionsHost={actionsHost} statusHost={statusHost} rulerMark={rulerMark} />;
}

function LiveDocxEditor({ nodeId, attachment, compact, readOnly, onEditingChange, actionsHost, statusHost, rulerMark }: {
  nodeId: string; attachment: Attachment; compact: boolean; readOnly: boolean;
  onEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null; statusHost?: HTMLElement | null;
  rulerMark?: OverviewRulerMark;
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId) ?? 'default';
  const session = useMemo(() => getDocxSession(projectId, nodeId, attachment), [projectId, nodeId, attachment]); // the registry retains identity across saved revisions
  const preview = useFileEditPreview(projectId, nodeId, attachment.id);
  const needsSave = session.dirty;
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [exportingPrevious, setExportingPrevious] = useState(false);
  useSyncExternalStore(subscribeDocx, docxSnapshot);
  useEffect(() => updateDocxAttachment(session, attachment), [session, attachment]);
  useEffect(() => {
    if (!host) return;
    if (!compact && !readOnly) activateDocx(session);
    return attachDocxHost(session, host, compact, readOnly);
  }, [session, host, compact, readOnly]);
  useEffect(() => { if (host) updateDocxHostMode(session, host, readOnly); }, [session, host, readOnly]);
  const ownsView = !!host && session.owner === host;
  const readyInstance = session.status === 'ready' && ownsView ? session.instance : null;
  const pendingRuler = useRef<{ session: typeof session; mark: OverviewRulerMark } | null>(null);
  useEffect(() => {
    if (!compact || !host || readyInstance || (session.owner && !ownsView)) return;
    return registerDocxRulerHost(host, mark => {
      pendingRuler.current = { session, mark };
      claimDocxHost(session, host);
      void startDocxSession(session);
    });
  }, [compact, host, readyInstance, session, ownsView]);
  // Focus the native input after an explicit open only if the user is still
  // waiting in this card. A slow load must not steal focus from another node.
  const previewCaret = useRef<DocxPreviewCaret | undefined>(undefined);
  useLayoutEffect(() => {
    if (!readyInstance || !host) return;
    const key = docxReadingKey(projectId, nodeId, attachment.id);
    const anchor = rememberedDocxAnchor(key);
    if (!anchor) return;
    const openedAtCaret = !!previewCaret.current;
    const frame = requestAnimationFrame(() => {
      if (session.owner !== host) return;
      if (!openedAtCaret) session.viewport.restoreReadingAnchor(anchor);
      rememberDocxAnchor(key);
    });
    return () => cancelAnimationFrame(frame);
  }, [readyInstance, host, session, projectId, nodeId, attachment.id]);
  useEffect(() => {
    if (!readyInstance || !host || document.activeElement !== host) return;
    let cancelled = false;
    const caret = previewCaret.current;
    previewCaret.current = undefined;
    const stillWaiting = () => !cancelled && session.owner === host && document.activeElement === host;
    const enter = async () => {
      try {
        const matches = caret && await readyInstance.activeEditor?.doc?.query.match({
          select: { type: 'text', pattern: caret.phrase, caseSensitive: true }, limit: 2,
        });
        const item = matches?.total === 1 ? matches.items[0] : undefined;
        if (caret && item?.matchKind === 'text' && item.blocks.length === 1 && stillWaiting()) {
          const block = item.blocks[0];
          const point = { kind: 'text' as const, blockId: block.blockId, offset: block.range.start + caret.offset };
          readyInstance.ui.selection.apply({ kind: 'selection', start: point, end: point });
          session.viewport.beginNavigation();
          void readyInstance.ui.viewport.scrollIntoView({ target: { kind: 'text', blockId: point.blockId,
            range: { start: point.offset, end: point.offset } }, block: 'nearest', behavior: 'instant' }).catch(() => {});
        }
      } finally {
        if (stillWaiting() && !readOnly) readyInstance.focus({ preventScroll: true, restoreSelection: true });
      }
    };
    void enter().catch(() => {});
    return () => { cancelled = true; };
  }, [readyInstance, host, readOnly, session]);
  const openPreview = (caret?: DocxPreviewCaret) => {
    if (!host) return;
    previewCaret.current = caret;
    claimDocxHost(session, host, !caret);
    if (!readOnly) activateDocx(session);
    host.focus({ preventScroll: true });
    void startDocxSession(session);
  };
  useEffect(() => {
    if (!readyInstance || !host) return;
    let request: AbortController | undefined;
    const reveal = (mark: OverviewRulerMark) => {
      if ((!mark.documentMarkId && !mark.documentAnchor) || session.attachment.id !== mark.attachmentId) return;
      request?.abort();
      request = new AbortController();
      const signal = AbortSignal.any([request.signal, session.viewport.beginNavigation()]);
      const address = mark.documentAnchor ? docxChapterAddress(readyInstance, session.attachment, mark, signal)
        : docxHighlightAddress(readyInstance, session.attachment, mark.documentMarkId!, signal);
      void address.then(async target => {
        if (signal.aborted || !target || session.owner !== host) return;
        if (mark.documentAnchor) {
          await revealDocxChapterAddress(readyInstance, target, host, signal,
            () => session.owner === host && session.instance === readyInstance);
        } else await readyInstance.ui.viewport.scrollIntoView({ target, block: 'center', behavior: 'instant' });
      }).catch(() => { /* The native session may be disposed while its query is running. */ });
    };
    const unregister = registerDocxRulerHost(session.element, reveal);
    const pending = pendingRuler.current;
    pendingRuler.current = null;
    const mark = rulerMark ?? (pending?.session === session ? pending.mark : undefined);
    if (mark) reveal(mark);
    return () => { request?.abort(); unregister(); };
  }, [readyInstance, host, session, rulerMark]);
  const active = activeDocxSession() === session && ownsView && !readOnly;
  // Only an active or unsaved editing session protects the working card.
  // An idle document follows the same overview preference as other files.
  const protectsWorkingCard = ownsView && !readOnly && (active || session.dirty || session.saving);
  useEffect(() => {
    onEditingChange?.(attachment.id, protectsWorkingCard);
    return () => onEditingChange?.(attachment.id, false);
  }, [attachment.id, onEditingChange, protectsWorkingCard]);
  const readerToolbar = !compact ? host?.closest('[data-reader-body]')?.querySelector('[data-docx-reader-toolbar]') : null;
  const toolbarRef = useRef<HTMLDivElement>(null);
  const toolbarInstance = active ? readyInstance : null;
  useLayoutEffect(() => {
    if (compact && toolbarInstance && host && toolbarRef.current) return anchorDocxToolbar(host, toolbarRef.current);
  }, [compact, toolbarInstance, host]);
  const save = () => { void saveDocxSession(session).catch(error => toast('error', t(documentWriteError(error)))); };
  const exportFile = () => { void exportDocxSession(session).catch(() => toast('error', t('richDocument.exportFailed'))); };
  const hasNativeRevision = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt)
    || attachment.editedDocxContent !== undefined;
  const previousHtml = attachment.legacyDocumentHtml ?? (!hasNativeRevision ? attachment.editedHtml : undefined);
  const previousText = attachment.legacyDocumentText ?? (!hasNativeRevision ? attachment.editedText : undefined);
  const hasPreviousCopy = previousHtml !== undefined || previousText !== undefined;
  const exportPrevious = async () => {
    if (exportingPrevious || !hasPreviousCopy) return;
    setExportingPrevious(true);
    try {
      const { exportDocumentDocx } = await import('../lib/docx-export');
      let html = previousHtml;
      if (html === undefined) {
        const [{ micromark }, { gfm, gfmHtml }] = await Promise.all([
          import('micromark'), import('micromark-extension-gfm'),
        ]);
        html = micromark(previousText ?? '', { extensions: [gfm()], htmlExtensions: [gfmHtml()] });
      }
      await exportDocumentDocx(html, `${attachment.name.replace(/\.docx$/i, '')}-previous-copy.docx`);
    } catch { toast('error', t('richDocument.exportFailed')); }
    finally { setExportingPrevious(false); }
  };
  const openingInCard = compact && !session.suspended && session.started && session.status === 'loading';
  const status = <span data-superdoc-save-status data-type-surface="portal" role="status">{t(openingInCard ? 'richDocument.loading' :
    session.saving ? 'richDocument.saving' : needsSave ? 'docx.unsaved' : 'nativeDocument.saved')}</span>;
  const showToolbar = !!toolbarInstance && (compact || !!readerToolbar);
  const hideToolbar = () => activateDocx(null);
  const actions = showToolbar ? <button type="button" data-type-surface="portal" data-export-omit="files" data-docx-hide-tools
    aria-label={t('nativeDocument.hideTools')} onClick={hideToolbar}><X size={15} /></button> : <>
    {!readOnly && <button type="button" data-type-surface="portal" data-superdoc-save disabled={session.saving || session.conflict || session.status !== 'ready' || !needsSave}
      onClick={save} aria-label={t('document.saveNode')}><Save size={15} /></button>}
    <button type="button" data-type-surface="portal" data-superdoc-export disabled={session.started && session.status !== 'ready'} onClick={exportFile}
      aria-label={t('richDocument.exportDocx')}><FileDown size={15} /></button>
  </>;
  return <div className={`docx-workspace nodrag nopan nowheel ${compact ? 'docx-workspace--compact' : ''}`}
    data-superdoc-editor={attachment.id} data-superdoc-ready={session.status === 'ready'}
    data-superdoc-active={active} data-superdoc-dirty={session.dirty}
    onClick={event => event.stopPropagation()}
    onPointerDown={event => event.stopPropagation()}
    onFocus={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}>
    {compact && ownsView && <CanvasDocxMotion session={session} />}
    {compact ? <>
      {statusHost && createPortal(status, statusHost)}
      {actionsHost && createPortal(actions, actionsHost)}
    </> : !showToolbar && <div className="docx-document-actions">
      <span className="text-meta text-ink-muted">{status}</span><div className="flex-1" />{actions}
    </div>}
    {hasPreviousCopy && <p className="docx-notice">{t('docx.previousCopy')} <button type="button"
      className="text-accent hover:underline disabled:opacity-50" disabled={exportingPrevious}
      data-superdoc-export-previous onClick={() => void exportPrevious()}>{t('docx.exportPreviousCopy')}</button></p>}
    {session.missingFonts.length > 0 && <p className="docx-notice">{fmt(t('docx.missingFonts'), { fonts: session.missingFonts.join('、') })}</p>}
    {session.conflict && <div className="docx-notice">{t('docx.conflict')} <button type="button" onClick={() => void startDocxSession(session, true)}>{t('docx.reloadSaved')}</button></div>}
    <div className="docx-view-area">
      <div data-type-surface="docx-viewport" data-docx-preview-host={compact && !readyInstance ? attachment.id : undefined}
        className="docx-view-host" data-editor-border="none" ref={setHost} tabIndex={-1}>
        {compact && (!session.started || session.suspended || (ownsView && session.status === 'loading')) &&
          <DocxCardPreview key={session.key + (attachment.editedDocxRevision ?? '')}
            attachment={attachment} readingKey={session.key} readOnly={readOnly} opening={openingInCard}
            draftText={session.suspended?.text} resumeAnchor={session.suspended?.anchor} onOpen={openPreview} />}
      </div>
      {!ownsView && (!session.suspended ? session.status === 'ready' : !compact) && <button type="button" className="docx-return-view text-control"
        onClick={() => { if (host) { claimDocxHost(session, host); if (!readOnly) activateDocx(session); void startDocxSession(session); } }}>{t('docx.editHere')}</button>}
      {preview && !session.dirty && !session.saving && <DocumentEditPreview attachment={attachment} preview={preview} />}
      {session.started && !session.suspended && session.status === 'loading' && !(openingInCard && statusHost) &&
        <div className="docx-load-state text-control"><Loader2 size={18} className="animate-spin" />{t('richDocument.loading')}</div>}
      {session.status === 'error' && <div className="docx-load-state text-control" role="alert">{t('document.originalUnavailable')}
        <button type="button" onClick={() => void startDocxSession(session, true)}>{t('docx.retry')}</button></div>}
    </div>
    {toolbarInstance && showToolbar && createPortal(<div ref={toolbarRef} className={`${compact ? 'docx-toolbar-dock' : 'docx-toolbar-inline'}${readerToolbar ? ' reader-column' : ''} nodrag nopan nowheel`} data-type-surface="portal" data-superdoc-toolbar>
      <SuperDocToolbar key={toolbarInstance.superdocId} instance={toolbarInstance} viewport={session.viewport} name={attachment.name} dirty={needsSave} saving={session.saving} canSave={!session.conflict} equationDraftKey={session.key}
        readerStatus={readerToolbar ? status : undefined}
        onSave={save} onExport={exportFile} onHide={hideToolbar} />
    </div>, readerToolbar ?? document.body)}
  </div>;
}
