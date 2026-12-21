import { cloneElement, memo, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Highlighter, Loader2, MessageSquare, MousePointer2, RefreshCw, Save, Trash2 } from 'lucide-react';
import { nodeKindIcons } from '../lib/content-icons';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import type { Attachment, PdfAnnotation } from '../types';
import { documentCopyText } from '../lib/document-copy';
import { pdfPageWidth } from '../lib/material-content-height';
import { acquirePdfDocument, beginPdfDocumentSave, cachePdfPage, getCachedPdfPage, isPdfDocumentSaving, pdfDocumentKey, peekPdfDocument, releasePdfDocument, setPdfCacheFrozen, subscribePdfSaves, type PdfDocumentResource } from '../lib/pdf-document-cache';
import { alignLegacyPdfMarks, readPdfTextSelection, type PageSelection } from '../lib/pdf-text-selection';
import { fitPdfTextRuns, pdfInkAlignment } from '../lib/pdf-text-layout';
import { CanvasPdfScheduling, type CanvasPdfScheduler } from '../lib/canvas-pdf-scheduler';
import { PdfPageRenderQueue, type PdfPageView } from '../lib/pdf-page-render-queue';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { areaStyle, cropRegion, useRegionSelection, type ClipHandler } from '../lib/use-region-selection';
import { toast, useUiStore } from '../lib/ui-store';
import { DocumentSourceError, documentWriteError } from '../lib/document-errors';
import { encodeBytes, savePdfFileRevision } from '../lib/attachment-vault';
import { isViewerMode } from '../lib/viewer';
import { useProjects } from '../store/projects';
import { useStore } from '../store';
import { generateId, isImeComposing } from '../utils';
import { fmt, useT } from '../i18n';
import { Markdown } from './Markdown';
import './PdfDocumentView.css';

type Pdfjs = typeof import('pdfjs-dist');
type Rect = [number, number, number, number];
type Mode = 'read' | 'highlight' | 'comment';
type Anchor = { id: string; question: string; rects: Rect[] };
type PageInteraction = {
  frozen: boolean;
  pageQueue: PdfPageRenderQueue;
  view: PdfPageView;
  scheduler: CanvasPdfScheduler | null;
  onTextReady: (page: number, layer: HTMLElement) => void;
  onAnnotate: (page: number, rects: Rect[], text?: string, pointNote?: boolean) => void;
  clipMode: boolean; onClipped?: ClipHandler;
};
const YELLOW = '#f4cc48';
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const pendingKey = (projectId: string | null, nodeId: string, attachmentId: string) => `pdf-comment-anchor:${projectId ?? 'default'}:${nodeId}:${attachmentId}`;
const commentKey = (projectId: string | null, nodeId: string, attachmentId: string, annotationId: string) => `pdf-comment:${projectId ?? 'default'}:${nodeId}:${attachmentId}:${annotationId}`;

const annotationRevision = (annotations?: PdfAnnotation[]) => annotations?.length ? JSON.stringify(annotations) : undefined;
const NO_ANNOTATIONS: PdfAnnotation[] = [];
const sameComment = (a: PdfAnnotation, b: PdfAnnotation) =>
  a.id === b.id || (!!a.commentGroupId && a.commentGroupId === b.commentGroupId);
function readPendingComments(raw?: string): PdfAnnotation[] {
  try {
    const marks = raw ? JSON.parse(raw) : [];
    return Array.isArray(marks) ? marks : [marks];
  } catch { return []; }
}
function annotationsByPage(annotations: PdfAnnotation[]) {
  const result = new Map<number, PdfAnnotation[]>();
  for (const mark of annotations) {
    const page = result.get(mark.page);
    if (page) page.push(mark);
    else result.set(mark.page, [mark]);
  }
  return result;
}

/** Render the imported pages and the undoable canvas marks exactly once. */
export default function PdfDocumentView({ nodeId, attachment, compact = false, readOnly: forcedReadOnly = false, actionsHost, statusHost, toolsHost, anchorsByPage, activeThreadId, onAnchorClick, clipMode = false, onClipped, onEditingChange, savedPages, readerSelection }: {
  nodeId: string; attachment: Attachment; compact?: boolean; readOnly?: boolean;
  actionsHost?: HTMLElement | null; statusHost?: HTMLElement | null; toolsHost?: HTMLElement | null;
  anchorsByPage?: Map<number, Anchor[]>; activeThreadId?: string | null; onAnchorClick?: (id: string) => void;
  clipMode?: boolean; onClipped?: ClipHandler; onEditingChange?: (editing: boolean) => void;
  /** The reader's ask box owns focus after a selection. Its cached page
   * geometry is available only while that exact box is still open. */
  readerSelection?: { button: RefObject<HTMLButtonElement | null>; pages?: PageSelection[]; dismiss: () => void };
  /** Static HTML export supplies already rendered, passive pages. */
  savedPages?: string;
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const frozen = !!attachment.documentFrozen;
  const readOnly = forcedReadOnly || isViewerMode || frozen;
  const saving = useSyncExternalStore(subscribePdfSaves, () => isPdfDocumentSaving(projectId, nodeId, attachment.id), () => false);
  const [repairs, setRepairs] = useState(() => new Map<PdfAnnotation, PdfAnnotation>());
  const annotations = useMemo(() => attachment.pdfAnnotations?.map(mark => repairs.get(mark) ?? mark) ?? NO_ANNOTATIONS,
    [attachment.pdfAnnotations, repairs]);
  const revision = useMemo(() => annotationRevision(annotations), [annotations]);
  const needsWrite = revision !== annotationRevision(attachment.pdfSavedAnnotations);
  const cacheKey = pdfDocumentKey(projectId, nodeId, attachment.id);
  const cached = peekPdfDocument(cacheKey, attachment);
  const initialResource = cached?.document && cached.pdfjs ? { doc: cached.document, pdfjs: cached.pdfjs, resource: cached } : null;
  const root = useRef<HTMLDivElement>(null);
  const pageViewport = useRef<HTMLDivElement>(null);
  const view = useMemo<PdfPageView>(() => ({ reader: !compact, viewport: () =>
    compact ? pageViewport.current : pageViewport.current?.closest('[data-reader-body]') ?? null }), [compact]);
  const canvasScheduler = useContext(CanvasPdfScheduling);
  const pageQueue = useMemo(() => frozen && canvasScheduler ? canvasScheduler.frozenPages : new PdfPageRenderQueue(frozen), [frozen, canvasScheduler]);
  const resourceRef = useRef<PdfDocumentResource | null>(null);
  const previousRetry = useRef(0);
  const [mode, setMode] = useState<Mode>('read');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ doc: PDFDocumentProxy; pdfjs: Pdfjs; resource: PdfDocumentResource } | null>(initialResource);
  const [error, setError] = useState<'missing' | 'failed' | null>(null);
  const [retry, setRetry] = useState(0);
  const [width, setWidth] = useState(() => cached?.widths.get(compact ? 'compact' : 'reader') ?? (compact ? 380 : 680));
  const [pageWindow, setPageWindow] = useState<{ resource: PdfDocumentResource; pages: Set<number> }>();
  useEffect(() => {
    const viewport = pageViewport.current;
    if (!loaded || !viewport || savedPages !== undefined) return;
    const nearby = new Set<number>();
    const selected = new Map<number, Element>();
    const publish = () => setPageWindow({ resource: loaded.resource, pages: new Set([...nearby, ...selected.keys()]) });
    const includesSelection = (sheet: Element) => {
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return false;
      const layer = sheet.querySelector('.tdag-textlayer');
      return !!layer && selection.getRangeAt(0).intersectsNode(layer);
    };
    const releaseSelection = () => {
      const size = selected.size;
      for (const [page, sheet] of selected) {
        if (!includesSelection(sheet)) selected.delete(page);
      }
      if (size !== selected.size) publish();
    };
    const scrollRoot = compact ? viewport : viewport.closest('[data-reader-body]');
    const scrollTarget = scrollRoot ?? window;
    const scrolled = () => pageQueue.scrolled(view);
    scrollTarget.addEventListener('scroll', scrolled, { passive: true });
    let first = true;
    const observer = new IntersectionObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const page = Number((entry.target as HTMLElement).dataset.page);
        if (!first && entry.isIntersecting === nearby.has(page)) continue;
        if (entry.isIntersecting) {
          nearby.add(page);
          selected.delete(page);
        } else {
          nearby.delete(page);
          // Keep a native selection intact while dragging across page breaks.
          if (includesSelection(entry.target)) selected.set(page, entry.target);
        }
        changed = true;
      }
      if (changed) publish();
      first = false;
    }, frozen ? { root: null } : { root: scrollRoot, rootMargin: '700px 0px' });
    viewport.querySelectorAll('[data-pdf-page]').forEach(page => observer.observe(page));
    document.addEventListener('selectionchange', releaseSelection);
    return () => {
      document.removeEventListener('selectionchange', releaseSelection);
      observer.disconnect();
      scrollTarget.removeEventListener('scroll', scrolled);
    };
  }, [loaded, compact, savedPages, pageQueue, view, frozen]);
  const selectedComment = useRef(false);
  const anchorDraftKey = pendingKey(projectId, nodeId, attachment.id);
  const pendingRaw = useUiStore(state => readOnly ? undefined : state.drafts[anchorDraftKey]);
  const pendingAnnotations = useMemo(() => readOnly ? NO_ANNOTATIONS : readPendingComments(pendingRaw), [pendingRaw, readOnly]);
  const marksByPage = useMemo(() => annotationsByPage(annotations), [annotations]);
  const onTextReady = (page: number, layer: HTMLElement) => {
    const marks = marksByPage.get(page);
    if (!marks) return;
    const updates = alignLegacyPdfMarks(layer, marks);
    if (updates.size) setRepairs(previous => new Map([...previous, ...updates]));
  };
  const draftsByPage = useMemo(() => annotationsByPage(pendingAnnotations), [pendingAnnotations]);
  const pending = pendingAnnotations.find(annotation => annotation.id === activeId);
  const active = annotations.find(annotation => annotation.id === activeId) ?? pending;
  const quote = active?.commentGroupId
    ? (pending ? pendingAnnotations : annotations).filter(mark => sameComment(mark, active)).map(mark => mark.text).join('\n\n')
    : active?.text;
  const effectiveMode = readOnly || clipMode || error || !loaded ? 'read' : mode;
  useEffect(() => {
    if (frozen) { setMode('read'); setActiveId(null); }
  }, [frozen]);
  useDismissableLayer({ open: effectiveMode !== 'read', refs: [root], dismissOnOutside: false, onDismiss: () => setMode('read') });
  const editingChanged = useRef(onEditingChange);
  editingChanged.current = onEditingChange;
  const isEditing = !!active && !!loaded && !error && !readOnly;
  useEffect(() => {
    editingChanged.current?.(isEditing);
    return () => editingChanged.current?.(false);
  }, [isEditing]);
  useEffect(() => { if (activeId && !active) setActiveId(null); }, [activeId, active]);

  useEffect(() => {
    let dead = false;
    const retryRequested = retry !== previousRetry.current;
    previousRetry.current = retry;
    const resource = acquirePdfDocument(cacheKey, attachment, retryRequested);
    resourceRef.current = resource;
    const { document: doc, pdfjs } = resource;
    setLoaded(current => current?.resource === resource ? current : doc && pdfjs ? { doc, pdfjs, resource } : null);
    setError(null);
    setWidth(resource.widths.get(compact ? 'compact' : 'reader') ?? (compact ? 380 : 680));
    void resource.promise.then(({ doc, pdfjs }) => {
      if (!dead) setLoaded(current => current?.doc === doc ? current : { doc, pdfjs, resource });
    }).catch((error: unknown) => {
      if (!dead) setError(error instanceof Error && error.message === 'PDF source missing' ? 'missing' : 'failed');
    });
    return () => {
      dead = true;
      if (resourceRef.current === resource) resourceRef.current = null;
      releasePdfDocument(resource);
    };
    // Vault migrations change storage location, not the immutable PDF identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, attachment.pdfFileRevision, retry]);

  useEffect(() => {
    if (loaded) setPdfCacheFrozen(loaded.resource, projectId, frozen);
  }, [loaded, projectId, frozen]);

  useEffect(() => {
    const element = pageViewport.current;
    if (!element) return;
    let zoom: number | undefined;
    let density = window.devicePixelRatio;
    const observer = new ResizeObserver(entries => {
      if (!element.isConnected || entries[0].contentRect.width <= 0) return;
      // UI zoom or a move to another display can change hinted glyphs
      // without changing the logical width. Refit after the new layout is
      // available, without replacing any nodes in a live selection.
      if (zoom !== undefined && (zoom !== element.currentCSSZoom || density !== window.devicePixelRatio)) {
        fitPdfTextRuns(element);
      }
      zoom = element.currentCSSZoom;
      density = window.devicePixelRatio;
      const next = pdfPageWidth(entries[0].contentRect.width);
      const host = compact ? 'compact' : 'reader';
      const previous = resourceRef.current?.widths.get(host);
      // Fractional CSS zoom can turn 820 into 819.97. Replacing the page
      // for this rounding noise would discard an in-progress selection.
      if (previous !== undefined && Math.abs(previous - next) < .1) return;
      resourceRef.current?.widths.set(host, next);
      setWidth(next);
    });
    observer.observe(element, { box: 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype
      ? 'device-pixel-content-box' : 'content-box' });
    return () => observer.disconnect();
  }, [compact]);

  useEffect(() => {
    // Once the original has moved to the vault, the short-lived cache should
    // not keep an extra reference to its former inline base64 payload.
    if (attachment.contentInVault && resourceRef.current) resourceRef.current.source = undefined;
  }, [attachment.contentInVault]);

  useEffect(() => {
    if (!compact) return;
    const scroller = pageViewport.current;
    const resource = resourceRef.current;
    if (!scroller || !resource) return;
    if (resource.canvasScroll) {
      scroller.scrollTop = resource.canvasScroll.top;
      scroller.scrollLeft = resource.canvasScroll.left;
    }
    const remember = () => { resource.canvasScroll = { top: scroller.scrollTop, left: scroller.scrollLeft }; };
    scroller.addEventListener('scroll', remember, { passive: true });
    return () => {
      if (scroller.isConnected) remember();
      scroller.removeEventListener('scroll', remember);
    };
  }, [cacheKey, retry, compact]);

  const currentAttachment = () => {
    const projects = useProjects.getState();
    if (projects.switching || projects.activeId !== projectId) return undefined;
    return useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(item => item.id === attachment.id);
  };
  const commit = (change: (current: PdfAnnotation[]) => PdfAnnotation[]) => {
    if (readOnly) return;
    const state = useStore.getState();
    const current = currentAttachment();
    if (!current || current.documentFrozen) return;
    state.pushHistory();
    state.setAttachmentData(nodeId, attachment.id, {
      pdfAnnotations: change(current.pdfAnnotations ?? []),
      ...(loaded && { numPages: loaded.doc.numPages }),
    });
    state.pushHistory();
  };
  const addAnnotations = (additions: PdfAnnotation[], action: Exclude<Mode, 'read'>) => {
    if (readOnly || clipMode || !loaded || error || !additions.length) return;
    const live = currentAttachment();
    if (!live || live.documentFrozen || peekPdfDocument(cacheKey, live) !== loaded.resource) return;
    if (action === 'highlight') {
      commit(current => [...current, ...additions]);
    } else {
      const ui = useUiStore.getState();
      ui.setDraft(anchorDraftKey, JSON.stringify([...readPendingComments(ui.drafts[anchorDraftKey]), ...additions]), true);
      setActiveId(additions[0].id);
    }
  };
  const annotate = (page: number, rects: Rect[], text?: string, pointNote = false) => {
    if (effectiveMode === 'read' || !rects.length || (pointNote && selectedComment.current)) return;
    addAnnotations([{ id: generateId(), page, rects, text, kind: pointNote ? 'note' : 'highlight', color: YELLOW, createdAt: new Date().toISOString() }], effectiveMode);
  };
  const applySelection = (action: Exclude<Mode, 'read'>, pending?: PageSelection[]) => {
    const selection = window.getSelection();
    const viewport = pageViewport.current;
    if (!viewport) return;
    // Never fall back to an older quote over a live selection in a different document.
    const live = selection && selection.rangeCount && !selection.isCollapsed;
    const pages = live ? readPdfTextSelection(viewport, selection.getRangeAt(0)) : pending;
    if (!pages?.length) return;
    selectedComment.current = action === 'comment';
    const groupId = selectedComment.current && pages.length > 1 ? generateId() : undefined;
    const createdAt = new Date().toISOString();
    addAnnotations(pages.map(page => ({ ...page, id: generateId(), kind: 'highlight', textAligned: true, color: YELLOW, createdAt,
      ...(groupId && { commentGroupId: groupId }) })), action);
    if (live) selection.removeAllRanges();
  };
  const chooseMode = (value: Mode) => {
    if (effectiveMode === 'read' && value === 'highlight') {
      applySelection('highlight', readerSelection?.pages);
      readerSelection?.dismiss();
    }
    setMode(current => current === value ? 'read' : value);
  };
  const selectText = (event: MouseEvent<HTMLDivElement>) => {
    if (effectiveMode === 'read') return;
    event.stopPropagation();
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button, textarea, [data-pdf-region-layer]'))) return;
    applySelection(effectiveMode);
  };
  const saveAnnotations = async (edit?: { annotation: PdfAnnotation; comment: string }) => {
    const current = currentAttachment();
    if (readOnly || !loaded || !current || current.documentFrozen || saving) return false;
    const finishSave = beginPdfDocumentSave(loaded.resource, { name: current.name, projectId, nodeId, attachmentId: attachment.id });
    if (!finishSave) return false;
    const previous = current.pdfAnnotations;
    const marks = previous?.map(mark => repairs.get(mark) ?? mark) ?? [];
    let next = marks;
    if (edit) {
      const matches = (mark: PdfAnnotation) => sameComment(mark, edit.annotation);
      const update = (mark: PdfAnnotation) => ({ ...mark, comment: edit.comment });
      next = marks.some(matches) ? marks.map(mark => matches(mark) ? update(mark) : mark)
        : [...marks, ...pendingAnnotations.filter(matches).map(update)];
    }
    const assertCurrent = () => {
      const live = currentAttachment();
      if (!live || live.documentFrozen || live.pdfAnnotations !== previous || live.pdfFileRevision !== current.pdfFileRevision
        || peekPdfDocument(cacheKey, live) !== loaded.resource) throw new DocumentSourceError('document.editChanged');
    };
    let failure: ReturnType<typeof documentWriteError> | undefined;
    try {
      const [{ annotatedPdf }, { saveNodeFile }] = await Promise.all([import('../lib/pdf-annotations'), import('../lib/node-files')]);
      const blob = await annotatedPdf(loaded.doc, next);
      const content = encodeBytes(new Uint8Array(await blob.arrayBuffer()));
      const pdfFileRevision = await savePdfFileRevision(content);
      assertCurrent();
      await saveNodeFile(projectId ?? 'default', nodeId, current, content, assertCurrent, nodeFileRevision => {
        const state = useStore.getState();
        state.pushHistory();
        state.setAttachmentData(nodeId, attachment.id, { pdfFileRevision, pdfFileContent: undefined,
          pdfAnnotations: next, pdfSavedAnnotations: next, nodeFileRevision, size: blob.size });
        state.pushHistory();
      });
      return true;
    } catch (error) {
      failure = documentWriteError(error);
      toast('error', current.name + ' · ' + t(failure));
      return false;
    } finally { finishSave(failure); }
  };
  const saveComment = async (annotation: PdfAnnotation, comment: string) => {
    if (!await saveAnnotations({ annotation, comment })) return false;
    clearPending(annotation);
    setActiveId(current => current === annotation.id ? null : current);
    return true;
  };
  const clearPending = (annotation: PdfAnnotation) => {
    if (readOnly) return;
    const ui = useUiStore.getState();
    const next = readPendingComments(ui.drafts[anchorDraftKey]).filter(mark => !sameComment(mark, annotation));
    ui.setDraft(anchorDraftKey, next.length ? JSON.stringify(next) : '');
  };
  const cancelComment = (annotation: PdfAnnotation) => {
    clearPending(annotation);
    setActiveId(null);
  };
  const removeAnnotation = (annotation: PdfAnnotation) => {
    if (readOnly) return;
    if (!pending) commit(current => current.filter(item => !sameComment(item, annotation)));
    useUiStore.getState().setDraft(commentKey(projectId, nodeId, attachment.id, annotation.commentGroupId ?? annotation.id), '');
    cancelComment(annotation);
  };

  const activeMark = active?.commentGroupId ?? activeId;
  const pageLabel = t('pdfDocument.page'), draftLabel = t('pdfDocument.commentDraft'), savedLabel = t('pdfDocument.savedMark');
  const placeholders = useMemo(() => {
    if (!loaded || savedPages !== undefined || error) return [];
    return Array.from({ length: loaded.doc.numPages }, (_, index) => {
      const page = index + 1;
      return <PdfOriginalPage key={attachment.id + ':' + page} doc={loaded.doc} pdfjs={loaded.pdfjs} resource={loaded.resource} pageNo={page} width={width} mode={effectiveMode}
        annotations={marksByPage.get(page) ?? NO_ANNOTATIONS} pending={draftsByPage.get(page) ?? NO_ANNOTATIONS}
        activeId={activeMark} onAnnotationClick={setActiveId} anchors={anchorsByPage?.get(page)} activeThreadId={activeThreadId} onAnchorClick={onAnchorClick}
        label={fmt(pageLabel, { page })} draftLabel={draftLabel} savedLabel={savedLabel} />;
    });
  }, [loaded, savedPages, error, attachment.id, width, effectiveMode, marksByPage, draftsByPage, activeMark, anchorsByPage, activeThreadId, onAnchorClick, pageLabel, draftLabel, savedLabel]);
  // Changing the visible window only changes the pages that gain or lose a surface.
  const pages = placeholders.slice();
  if (loaded && placeholders.length && pageWindow?.resource === loaded.resource) {
    const interaction: PageInteraction = { frozen, onAnnotate: annotate, onTextReady, clipMode, onClipped, pageQueue, view, scheduler: compact && !frozen ? canvasScheduler : null };
    for (const page of pageWindow.pages) pages[page - 1] = cloneElement(placeholders[page - 1], { interaction });
  }
  const saveButton = <button type="button" data-type-surface="portal" data-pdf-save disabled={!needsWrite || saving || !loaded}
    onClick={() => void saveAnnotations()} aria-label={t('document.saveNode')}
    className={actionsHost ? undefined : 'pdf-document-tool text-control text-ink-muted hover:bg-wash'}><Save size={15} strokeWidth={1.75} /></button>;
  const status = <span data-pdf-save-status data-type-surface="portal" role="status" className="text-meta text-ink-faint">{saving ? t('richDocument.saving')
    : needsWrite ? t('docx.unsaved') : t('nativeDocument.saved')}</span>;
  const fallbackNotice = error && <div className={`pdf-fallback-notice flex items-center gap-2 flex-wrap text-control text-ink-muted ${compact ? 'p-3' : ''}`}>
    <p className="flex-1 min-w-0">{t('pdfDocument.textFallback')}</p>
    {!isViewerMode && <button type="button" onClick={() => setRetry(value => value + 1)} className="pdf-document-tool text-control text-accent"><RefreshCw size={14} />{t('pdfDocument.retry')}</button>}
  </div>;
  const toolbar = !readOnly && (loaded || savedPages !== undefined) && !error && <div data-type-surface="portal" className="pdf-document-toolbar" role="group" aria-label={t('pdfDocument.read')}>
    {([{ value: 'read', icon: MousePointer2, label: 'pdfDocument.read' }, { value: 'highlight', icon: Highlighter, label: 'pdfDocument.highlight' }, { value: 'comment', icon: MessageSquare, label: 'pdfDocument.comment' }] as const).map(({ value, icon: Icon, label }) => (
      <button key={value} type="button" disabled={clipMode} aria-pressed={effectiveMode === value} data-pdf-mode={value}
        ref={value === 'highlight' ? readerSelection?.button : undefined}
        onMouseDown={event => {
          if (event.button === 0 && value === 'highlight' && effectiveMode === 'read'
            && window.getSelection()?.isCollapsed === false) event.preventDefault();
        }}
        onClick={() => chooseMode(value)}
        aria-label={toolsHost ? t(label) : undefined}
        className={`pdf-document-tool text-control ${effectiveMode === value ? 'bg-accent/10 text-accent' : 'text-ink-muted hover:bg-wash'}`}>
        <Icon size={15} strokeWidth={1.75} />{!toolsHost && t(label)}
      </button>
    ))}
    {actionsHost ? createPortal(saveButton, actionsHost) : <div className="ml-auto flex items-center gap-2">{!statusHost && status}{saveButton}</div>}
    {statusHost && createPortal(status, statusHost)}
  </div>;
  return <div ref={root} className={`pdf-document-view nodrag nopan nowheel ${compact ? 'pdf-document-compact' : ''}`}
    data-pdf-document={attachment.id} onDoubleClick={event => event.stopPropagation()} onPointerDownCapture={() => { selectedComment.current = false; pageQueue.prefer(view); }} onMouseUp={selectText}>
    <div className="pdf-document-controls">
      {toolsHost ? createPortal(toolbar, toolsHost) : toolbar}
      {!isViewerMode && effectiveMode !== 'read' && <p className="pdf-document-mode-hint text-control text-ink-faint">{t(effectiveMode === 'highlight' ? 'pdfDocument.highlightHint' : 'pdfDocument.commentHint')}</p>}
      {active && loaded && !error && <PdfComment key={active.commentGroupId ?? active.id} annotation={active} quote={quote} nodeId={nodeId} attachmentId={attachment.id} isNew={!!pending} saving={saving} compact={compact} readOnly={readOnly}
        onClose={() => setActiveId(null)} onCancel={() => cancelComment(active)} onSave={comment => saveComment(active, comment)} onDelete={() => removeAnnotation(active)} />}
      {compact && fallbackNotice}
    </div>
    <div ref={pageViewport} className="pdf-page-viewport" data-type-surface="native-document" data-content-body={compact || undefined}>
      {savedPages !== undefined ? <div className="pdf-document-pages" dangerouslySetInnerHTML={{ __html: savedPages }} />
      : error ? <div className="pdf-document-fallback" data-pdf-fallback>
        {!compact && fallbackNotice}
        {documentCopyText(attachment).trim() && <div className="markdown-body text-body text-ink" data-pdf-fallback-text><Markdown>{documentCopyText(attachment)}</Markdown></div>}
        {annotations.length > 0 && <section className="pdf-document-fallback-comments" aria-label={t('pdfDocument.comment')} data-pdf-fallback-annotations>
          {annotations.map(annotation => <article key={annotation.id} className="pdf-document-fallback-comment" data-pdf-fallback-annotation={annotation.id}>
            <div className="text-meta text-ink-faint">{fmt(t('pdfDocument.page'), { page: annotation.page })}</div>
            {annotation.text && <blockquote className="pdf-document-quote text-body text-ink-muted">{annotation.text}</blockquote>}
            {annotation.comment && <p className="text-body text-ink whitespace-pre-wrap">{annotation.comment}</p>}
            {!annotation.text && !annotation.comment && <p className="text-control text-ink-muted">{t('pdfDocument.savedMark')}</p>}
          </article>)}
        </section>}
      </div> : !loaded ? <div className="pdf-document-status text-control text-ink-muted"><Loader2 size={16} className="animate-spin" />{t('pdfDocument.loading')}</div>
        : <div className="pdf-document-pages">{pages}</div>}
    </div>
  </div>;
}

function PdfComment({ annotation, quote, nodeId, attachmentId, isNew, saving, compact, readOnly, onClose, onCancel, onSave, onDelete }: {
  annotation: PdfAnnotation; quote?: string; nodeId: string; attachmentId: string; isNew: boolean; saving: boolean; compact: boolean; readOnly: boolean;
  onClose: () => void; onCancel: () => void; onSave: (value: string) => Promise<boolean>; onDelete: () => void;
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const key = commentKey(projectId, nodeId, attachmentId, annotation.commentGroupId ?? annotation.id);
  const draft = useUiStore(state => (readOnly ? undefined : state.drafts[key]) ?? annotation.comment ?? '');
  const boundary = useRef<HTMLDivElement>(null);
  const cancel = () => { if (!saving) { useUiStore.getState().setDraft(key, ''); onCancel(); } };
  const save = async () => {
    if (readOnly || saving || (isNew && !draft.trim())) return;
    if (await onSave(draft) && useUiStore.getState().drafts[key] === draft) useUiStore.getState().setDraft(key, '');
  };
  const dismiss = useInlineEditDismiss({ active: true, ref: boundary, onOutside: onClose, onCancel: readOnly ? onClose : cancel, independentOutside: compact });
  return <div ref={boundary} onBlur={dismiss.onBlur} className="pdf-document-comment" data-pdf-comment-editor={annotation.id}
    onMouseUp={event => event.stopPropagation()} onKeyDown={event => {
      if (!isImeComposing(event) && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); save(); }
    }}>
    <div className="flex items-center gap-2 text-control text-ink-muted"><MessageSquare size={15} />{fmt(t('pdfDocument.page'), { page: annotation.page })}{isNew && <span className="text-ink-faint">{t('pdfDocument.commentDraft')}</span>}</div>
    {quote && <blockquote className="pdf-document-quote text-control text-ink-muted">{quote}</blockquote>}
    {readOnly ? <p className="text-body whitespace-pre-wrap text-ink">{annotation.comment || annotation.text || t('pdfDocument.savedMark')}</p>
      : <textarea value={draft} readOnly={saving} onChange={event => useUiStore.getState().setDraft(key, event.target.value, true)} autoFocus rows={3} aria-label={t('pdfDocument.commentBody')}
        data-editor="body" className="min-h-[80px]" />}
    <div className="editor-actions">
      {!readOnly && <button type="button" disabled={saving} onClick={onDelete} className="mr-auto pdf-document-tool text-control text-ink-muted hover:text-red-500" data-pdf-delete-annotation><Trash2 size={14} />{t('pdfDocument.delete')}</button>}
      <button type="button" disabled={saving} onClick={readOnly ? onClose : cancel} data-editor-action="cancel">{t(readOnly ? 'panel.close' : 'common.cancel')}</button>
      {!readOnly && <button type="button" onClick={save} disabled={saving || (isNew && !draft.trim())} data-editor-action="save">{t('common.save')}</button>}
    </div>
  </div>;
}

const PdfOriginalPage = memo(function PdfOriginalPage({ doc, pdfjs, resource, pageNo, width, mode, annotations, pending, activeId, onAnnotationClick, anchors, activeThreadId, onAnchorClick, interaction, label, draftLabel, savedLabel }: {
  doc: PDFDocumentProxy; pdfjs: Pdfjs; resource: PdfDocumentResource; pageNo: number; width: number; mode: Mode;
  label: string; draftLabel: string; savedLabel: string;
  annotations: PdfAnnotation[]; pending: PdfAnnotation[]; activeId: string | null;
  onAnnotationClick: (id: string) => void; interaction?: PageInteraction;
  anchors?: Anchor[]; activeThreadId?: string | null; onAnchorClick?: (id: string) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(() => resource.pageRatios.get(pageNo));
  const height = width * (ratio ?? resource.pageRatios.get(1) ?? 1.4142);
  const allAnnotations = [...annotations, ...pending];
  // Let the browser start and end a selection on the actual text. Only a
  // completed click can open a text mark. The topmost rectangle wins.
  const openTextMark = (event: MouseEvent<HTMLDivElement>) => {
    if (mode !== 'read' || !allAnnotations.length || window.getSelection()?.isCollapsed === false
      || !(event.target instanceof Element && event.target.closest('.tdag-textlayer'))) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    for (let i = allAnnotations.length - 1; i >= 0; i--) {
      const mark = allAnnotations[i];
      if (mark.text && mark.rects.some(([left, top, w, h]) => x >= left && x <= left + w && y >= top && y <= top + h)) {
        event.stopPropagation();
        onAnnotationClick(mark.id);
        return;
      }
    }
  };
  return <div className="pdf-document-page-wrap">
    <div className="pdf-document-page-label text-meta text-ink-faint">{label}</div>
    <div ref={holder} data-pdf-page data-page={pageNo} data-cursor="neutral" data-pdf-sized={ratio !== undefined || undefined} className="pdf-document-page" style={{ width, height }} onClick={openTextMark}>
      {interaction ? <PdfPageSurface holder={holder} doc={doc} pdfjs={pdfjs} resource={resource} pageNo={pageNo}
        width={width} mode={mode} onRatio={setRatio} {...interaction} />
        : <img className="pdf-document-canvas" data-export-missing-pdf-page alt="" />}
      {allAnnotations.map(annotation => <div key={annotation.id}>
        {annotation.rects.map((rect, index) => <button key={index} type="button" data-pdf-annotation={annotation.id}
          aria-label={annotation.comment || annotation.text || (pending.some(item => item.id === annotation.id) ? draftLabel : savedLabel)}
          tabIndex={index === 0 ? 0 : -1} onClick={event => { event.stopPropagation(); onAnnotationClick(annotation.id); }}
          className={`pdf-document-mark ${activeId === (annotation.commentGroupId ?? annotation.id) ? 'pdf-document-mark-active' : ''} ${pending.some(item => item.id === annotation.id) ? 'pdf-document-mark-draft' : ''}`}
          style={{ ...areaStyle(rect), backgroundColor: annotation.color || YELLOW, pointerEvents: mode === 'read' && !annotation.text ? 'auto' : 'none' }} />)}
        {annotation.rects[0] && <button type="button" className="pdf-document-comment-pin" data-pdf-comment-pin={annotation.id}
          style={{ top: `${annotation.rects[0][1] * 100}%` }} aria-label={annotation.comment || savedLabel}
          onClick={event => { event.stopPropagation(); onAnnotationClick(annotation.id); }}><MessageSquare size={13} /></button>}
      </div>)}
      {anchors?.map(anchor => <div key={anchor.id}>{anchor.rects.map((rect, index) => <div key={index} className="pdf-document-thread-mark" style={{ ...areaStyle(rect), opacity: activeThreadId === anchor.id ? .25 : .12 }} />)}
        <button type="button" className="pdf-document-thread-pin" data-anchor-bubble={anchor.id} style={{ top: `${(anchor.rects[0]?.[1] ?? 0) * 100}%` }}
          aria-label={anchor.question} onClick={event => { event.stopPropagation(); onAnchorClick?.(anchor.id); }}><nodeKindIcons.qa size={13} /></button></div>)}
    </div>
  </div>;
});

function displayPdfTextLayer(target: HTMLDivElement, source: HTMLElement) {
  const contents = source.ownerDocument.createRange();
  contents.selectNodeContents(source);
  target.replaceChildren(contents.cloneContents());
  target.style.cssText = source.style.cssText;
  target.lang = source.lang;
  const rotation = source.getAttribute('data-main-rotation');
  if (rotation === null) target.removeAttribute('data-main-rotation');
  else target.setAttribute('data-main-rotation', rotation);
  fitPdfTextRuns(target);
}

function PdfPageSurface({ holder, doc, pdfjs, resource, pageNo, width, mode, onRatio, onAnnotate, onTextReady, clipMode, onClipped, scheduler, pageQueue, view, frozen }: {
  holder: RefObject<HTMLDivElement | null>; doc: PDFDocumentProxy; pdfjs: Pdfjs; resource: PdfDocumentResource;
  pageNo: number; width: number; mode: Mode; onRatio: (ratio: number) => void;
} & PageInteraction) {
  const t = useT();
  const bitmapHost = useRef<HTMLSpanElement>(null);
  const privateCanvas = useRef<HTMLCanvasElement>(null);
  const textLayer = useRef<HTMLDivElement>(null);
  const displayed = useRef<{ resource: PdfDocumentResource; width: number; factor: number } | null>(null);
  const [hasText, setHasText] = useState<boolean | null>(null);
  const [renderError, setRenderError] = useState(false);
  const publishText = useEffectEvent((target: HTMLDivElement, source: HTMLElement) => {
    displayPdfTextLayer(target, source);
    onTextReady(pageNo, target);
  });
  useEffect(() => {
    const host = bitmapHost.current!;
    const placeholder = document.createElement('canvas');
    placeholder.className = 'pdf-document-canvas';
    placeholder.width = placeholder.height = 0;
    privateCanvas.current = placeholder;
    host.replaceChildren(placeholder);
    // The cache can outlive a culled node. Release its reference to the host tree.
    return () => { host.replaceChildren(); privateCanvas.current = null; displayed.current = null; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let render: RenderTask | undefined;
    let layer: InstanceType<Pdfjs['TextLayer']> | undefined;
    const factor = Math.min(window.devicePixelRatio || 1, 1.75);
    const output = bitmapHost.current, target = textLayer.current, sheet = holder.current;
    if (!output || !target || !sheet) return;
    // A scheduling change leaves a finished page and its native selection intact.
    if (displayed.current?.resource === resource && displayed.current.width === width && displayed.current.factor === factor) return;
    displayed.current = null;
    const displayBitmap = (bitmap: HTMLCanvasElement) => {
      if (bitmap.parentElement === output) return;
      let visible = bitmap;
      // Live pages keep their display canvas through repaints. A frozen page can
      // show the cache directly unless another host is already displaying it.
      if (!frozen || bitmap.parentElement) {
        visible = privateCanvas.current ?? document.createElement('canvas');
        privateCanvas.current = visible;
        visible.width = bitmap.width;
        visible.height = bitmap.height;
        visible.getContext('2d')?.drawImage(bitmap, 0, 0);
      } else privateCanvas.current = null;
      visible.className = 'pdf-document-canvas';
      if (visible.parentElement !== output) output.replaceChildren(visible);
    };
    void (async () => {
      let page: PDFPageProxy | undefined;
      let release: (() => void) | undefined;
      try {
        let snapshot = getCachedPdfPage(resource, pageNo, width, factor);
        if (snapshot) {
          displayBitmap(snapshot.canvas);
          onRatio(snapshot.ratio);
          if (scheduler?.busy || !snapshot.text) target.replaceChildren();
          if (scheduler?.busy) await scheduler.wait(signal);
          if (signal.aborted) return;
          release = await pageQueue.acquire(view, sheet, 'text', signal);
          if (signal.aborted) return;
          if (snapshot.text) {
            publishText(target, snapshot.text.layer);
            displayed.current = { resource, width, factor };
            setHasText(snapshot.text.hasText); setRenderError(false);
            return;
          }
        } else {
          release = await pageQueue.acquire(view, sheet, 'bitmap', signal);
          if (signal.aborted) return;
        }
        page = await doc.getPage(pageNo);
        if (signal.aborted) return;
        const natural = page.getViewport({ scale: 1 });
        const ratio = natural.height / natural.width;
        resource.pageRatios.set(pageNo, ratio);
        onRatio(ratio);
        const scale = width / natural.width;
        const viewport = page.getViewport({ scale });
        if (!snapshot) {
          const bitmap = document.createElement('canvas');
          bitmap.width = Math.ceil(viewport.width * factor); bitmap.height = Math.ceil(viewport.height * factor);
          const context = bitmap.getContext('2d');
          if (!context) return;
          render = page.render({ canvasContext: context, viewport, transform: [bitmap.width / viewport.width, 0, 0, bitmap.height / viewport.height, 0, 0] });
          await render.promise;
          if (signal.aborted) return;
          displayBitmap(bitmap);
          target.replaceChildren();
          // A page may leave the viewport again before its text gets a turn.
          snapshot = { width, pixelRatio: factor, ratio, canvas: bitmap };
          cachePdfPage(resource, pageNo, snapshot);
          release();
          release = undefined;
          if (scheduler?.busy) await scheduler.wait(signal);
          release = await pageQueue.acquire(view, sheet, 'text', signal);
          if (signal.aborted) return;
        }
        setHasText(null);
        if (scheduler?.busy) await scheduler.wait(signal);
        if (signal.aborted) return;
        const text = await page.getTextContent();
        if (scheduler?.busy) await scheduler.wait(signal);
        if (signal.aborted) return;
        // PDF.js alternates font measurements with DOM inserts. Build outside
        // the displayed document so a measurement cannot flush each insert.
        const stagedText = document.createElement('div');
        stagedText.className = target.className;
        stagedText.style.setProperty('--scale-factor', String(scale));
        // Match the language PDF.js uses to measure fallback fonts, including CJK punctuation.
        stagedText.lang = text.lang ?? '';
        // TextLayer positions its runs in the viewport's unrotated, physical
        // page dimensions. TextContent itself uses the file's default units.
        const unit = page.userUnit;
        if (unit !== 1) {
          for (const item of text.items) {
            if (!('str' in item)) continue;
            item.transform = item.transform.map(value => value * unit);
            item.width *= unit;
            item.height *= unit;
          }
        }
        layer = new pdfjs.TextLayer({ textContentSource: text, container: stagedText, viewport });
        await layer.render();
        if (scheduler?.busy) await scheduler.wait(signal);
        if (signal.aborted) return;
        const items = text.items.filter(item => 'str' in item);
        const alignInk = viewport.rotation === 0 && pdfInkAlignment(snapshot.canvas, viewport.width, viewport.height);
        // PDF.js measures its minimum font using a 1px probe on document.body.
        // Under the app's CSS zoom it can report less than one logical pixel.
        // Keep its browser minimum-font compensation, with the authored
        // logical font height as a floor for every selectable run.
        for (const [index, item] of items.entries()) {
          const span = layer.textDivs[index];
          if (!span || !item.str) continue;
          const fontHeight = Math.hypot(item.transform[2], item.transform[3]) * scale;
          const vertical = text.styles[item.fontName].vertical;
          let advance = (vertical ? item.height : item.width) * scale;
          if (alignInk && !vertical && item.dir === 'ltr' && !item.transform[1] && !item.transform[2]) {
            advance = alignInk(span, item.str, advance, fontHeight);
          }
          if (advance > 0) span.dataset.pdfAdvance = String(advance);
          span.style.setProperty('--pdf-run-font-size', `max(${span.style.fontSize}, ${fontHeight}px)`);
          span.style.removeProperty('font-size');
        }
        const unrotated = page.getViewport({ scale, rotation: 0 });
        stagedText.style.width = `${unrotated.width}px`;
        stagedText.style.height = `${unrotated.height}px`;
        publishText(target, stagedText);
        displayed.current = { resource, width, factor };
        const hasPageText = items.some(item => item.str.trim());
        setHasText(hasPageText); setRenderError(false);
        snapshot.text = { layer: stagedText, hasText: hasPageText };
      } catch {
        if (!signal.aborted) setRenderError(true);
      } finally { release?.(); page?.cleanup(); }
    })();
    return () => { controller.abort(); render?.cancel(); layer?.cancel(); };
  }, [width, doc, pdfjs, resource, pageNo, onRatio, scheduler, pageQueue, view, holder, frozen]);
  const regionMode = isViewerMode ? false : clipMode ? 'clip' : hasText === false && mode !== 'read' && mode;
  const { band, regionProps } = useRegionSelection(holder, regionMode, (rect, screen, start) => {
    const small = rect[2] < .01 || rect[3] < .005;
    if (clipMode) {
      const source = bitmapHost.current?.firstElementChild;
      if (small || !(source instanceof HTMLCanvasElement) || !source.width || !source.height) return;
      onClipped?.(pageNo, rect, cropRegion(source, rect), screen);
    } else if (mode === 'comment') {
      onAnnotate(pageNo, small ? [[Math.min(.97, start.x), Math.min(.98, start.y), .025, .018]] : [rect], undefined, small);
    } else if (!small) onAnnotate(pageNo, [rect]);
  });
  return <>
      <span ref={bitmapHost} />
      <div ref={textLayer} data-type-surface="native-document" data-cursor="neutral" className="tdag-textlayer"
      onClick={event => {
        if (mode !== 'comment' || clipMode || hasText === false || (event.target instanceof Element && event.target.closest('button'))) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        onAnnotate(pageNo, [[Math.min(.97, clamp((event.clientX - bounds.left) / bounds.width)), Math.min(.98, clamp((event.clientY - bounds.top) / bounds.height)), .025, .018]], undefined, true);
      }} />
      {renderError && <p className="pdf-document-render-error text-control">{t('pdfDocument.failed')}</p>}
      {regionMode && <div data-pdf-region-layer data-clip-overlay={clipMode ? pageNo : undefined} className="pdf-document-region-layer" {...regionProps}>
        {band && <div className="pdf-document-region-band" style={areaStyle(band)} />}
      </div>}
  </>;
}
