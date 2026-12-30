import { cloneElement, memo, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Copy, CopyCheck, Eraser, Highlighter, List, Loader2, MessageSquare, MousePointer2, Pencil, RefreshCw, Save, Trash2 } from 'lucide-react';
import { nodeKindIcons } from '../lib/content-icons';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import type { Attachment, PdfAnnotation } from '../types';
import { documentCopyText } from '../lib/document-copy';
import { wordHighlightColor } from '../lib/document-highlights';
import { pdfPageWidth } from '../lib/material-content-height';
import { currentStructure } from '../lib/structure/model';
import { acquirePdfDocument, beginPdfDocumentSave, cachePdfPage, getCachedPdfPage, isPdfDocumentSaving, pdfDocumentKey, peekPdfDocument, readOriginalPdfBytes, releasePdfDocument, setPdfCacheFrozen, subscribePdfSaves, type PdfDocumentResource } from '../lib/pdf-document-cache';
import { alignLegacyPdfMarks, readPdfTextSelection, type PageSelection } from '../lib/pdf-text-selection';
import { fitPdfTextRuns, pdfInkAlignment } from '../lib/pdf-text-layout';
import { CanvasPdfScheduling, type CanvasPdfScheduler } from '../lib/canvas-pdf-scheduler';
import { PdfPageRenderQueue, type PdfPageView } from '../lib/pdf-page-render-queue';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { containsPdfPoint, hasPdfText, isPdfPointNote, PDF_PEN_COLOR, pdfInkGroups, pdfInkStyle, pdfQuadClip } from '../lib/pdf-mark';
import PdfLayerPicker from './PdfLayerPicker';
import PdfHighlightList, { type OfficeHighlightSource } from './PdfHighlightList';
import PdfPageTools from './PdfPageTools';
import type { SlidePosition } from '../lib/office-slides';
import { officeHighlightQuotes, pdfHighlightIndex, pdfPagePins } from '../lib/pdf-highlight-index';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { areaStyle, regionEdges, screenRegion, useRegionSelection, type ClipHandler } from '../lib/use-region-selection';
import { pdfClipSize, PdfClipTooLarge, renderPdfClip } from '../lib/pdf-region-clip';
import { confirmDeletion, toast, useUiStore } from '../lib/ui-store';
import { DocumentSourceError, documentWriteError } from '../lib/document-errors';
import { encodeBytes, savePdfFileRevision } from '../lib/attachment-vault';
import { isViewerMode } from '../lib/viewer';
import { useProjects } from '../store/projects';
import { useStore } from '../store';
import { useReadingGestures, useReadingPageScale } from '../lib/reading/use-reading';
import { recordPdfInk, usePdfReading } from '../lib/reading/pdf-tracker';
import { HistoryView, ReadingAnchor } from './pdf-reading/History';
import { generateId, isImeComposing } from '../utils';
import { fmt, useT } from '../i18n';
import { Markdown } from './Markdown';
import './PdfDocumentView.css';
import './PdfReading.css';

type Pdfjs = typeof import('pdfjs-dist');
type Rect = [number, number, number, number];
type Mode = keyof typeof tools;
const penColors = [PDF_PEN_COLOR, ...['green', 'cyan', 'magenta', 'blue', 'red', 'lightgray', 'darkgray'].map(name => wordHighlightColor(name))];
export type ReaderSelection = { button: RefObject<HTMLButtonElement | null>; pages?: PageSelection[]; dismiss: () => void };
const tools = {
  read: { icon: MousePointer2, label: 'pdfDocument.read', hint: 'pdfDocument.read' },
  highlight: { icon: Highlighter, label: 'pdfDocument.highlight', hint: 'pdfDocument.highlightHint' },
  erase: { icon: Eraser, label: 'pdfDocument.eraser', hint: 'pdfDocument.eraseHint' },
  comment: { icon: MessageSquare, label: 'pdfDocument.comment', hint: 'pdfDocument.commentHint' },
} as const;
type Anchor = { id: string; question: string; rects: Rect[] };
type CommentTarget = { id: string; anchor: HTMLButtonElement };
type ClipAction = 'copy' | 'extract';
type ClipSelection = { page: number; rect: Rect; pixels: ReturnType<typeof pdfClipSize>; copied?: boolean };
type PageInteraction = {
  frozen: boolean;
  readingScale: number;
  pageQueue: PdfPageRenderQueue;
  view: PdfPageView;
  scheduler: CanvasPdfScheduler | null;
  onTextReady: (page: number, layer: HTMLElement) => void;
  onAnnotate: (page: number, rects: Rect[]) => void;
  onErase?: (mark: PdfAnnotation) => void;
  clipMode: boolean;
  clipSelection: ClipSelection | null;
  clipBusy: ClipAction | null;
  onSelectClip: (selection: ClipSelection) => void;
  onRunClip: (action: ClipAction) => void;
  onCancelClip?: () => void;
};
const commentKey = (projectId: string | null, nodeId: string, attachmentId: string, annotationId: string) => `pdf-comment:${projectId ?? 'default'}:${nodeId}:${attachmentId}:${annotationId}`;

const annotationRevision = (annotations?: PdfAnnotation[]) => annotations?.length ? JSON.stringify(annotations) : undefined;
const NO_ANNOTATIONS: PdfAnnotation[] = [];
const sameComment = (a: PdfAnnotation, b: PdfAnnotation) =>
  a.id === b.id || (!!a.commentGroupId && a.commentGroupId === b.commentGroupId);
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
export default function PdfDocumentView({ nodeId, attachment, compact = false, readOnly: forcedReadOnly = false, actionsHost, statusHost, anchorsByPage, activeThreadId, onAnchorClick, clipMode = false, onClipped, onCancelClip, onEditingChange, savedPages, readerSelection, pageInk, slides }: {
  nodeId: string; attachment: Attachment; compact?: boolean; readOnly?: boolean;
  actionsHost?: HTMLElement | null; statusHost?: HTMLElement | null;
  anchorsByPage?: Map<number, Anchor[]>; activeThreadId?: string | null; onAnchorClick?: (id: string) => void;
  clipMode?: boolean; onClipped?: ClipHandler; onCancelClip?: () => void; onEditingChange?: (editing: boolean) => void;
  /** Keep the same page geometry for clipping and select-first highlighting. */
  readerSelection?: ReaderSelection;
  slides?: SlidePosition;
  /** An immutable Office projection can host canvas marks, never PDF writes. */
  pageInk?: OfficeHighlightSource & {
    marks?: PdfAnnotation[];
    onChange?: (marks: PdfAnnotation[]) => void;
    highlights?: { open: boolean; onOpenChange: (open: boolean) => void };
  };
  /** Static HTML export supplies already rendered, passive pages. */
  savedPages?: string;
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const frozen = !!attachment.documentFrozen;
  const readOnly = !!pageInk || forcedReadOnly || isViewerMode || frozen;
  const canMark = pageInk ? !isViewerMode && !!pageInk.onChange : !readOnly;
  const saving = useSyncExternalStore(subscribePdfSaves, () => isPdfDocumentSaving(projectId, nodeId, attachment.id), () => false);
  const [repairs, setRepairs] = useState(() => new Map<PdfAnnotation, PdfAnnotation>());
  const localMarks = useMemo(() => attachment.pdfAnnotations?.map(mark => repairs.get(mark) ?? mark) ?? NO_ANNOTATIONS,
    [attachment.pdfAnnotations, repairs]);
  const revision = useMemo(() => annotationRevision(localMarks), [localMarks]);
  const savedRevision = useMemo(() => annotationRevision(attachment.pdfSavedAnnotations), [attachment.pdfSavedAnnotations]);
  const needsWrite = revision !== savedRevision;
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
  const [penColor, setPenColor] = useState(PDF_PEN_COLOR);
  const colorsId = useId();
  const [target, setTarget] = useState<CommentTarget | null>(null);
  const [loaded, setLoaded] = useState<{ doc: PDFDocumentProxy; pdfjs: Pdfjs; resource: PdfDocumentResource } | null>(initialResource);
  // A detached read-only viewer can display a legacy file without a writable node.
  const pendingImport = !attachment.pdfHighlightsIndexed ? loaded?.resource.imported : undefined;
  const pdfMarks = useMemo(() => pendingImport ? [...pendingImport, ...localMarks] : localMarks, [pendingImport, localMarks]);
  const annotations = pageInk ? pageInk.marks ?? NO_ANNOTATIONS : pdfMarks;
  const [error, setError] = useState<'missing' | 'failed' | null>(null);
  const [retry, setRetry] = useState(0);
  const [fitWidth, setFitWidth] = useState(() => cached?.widths.get(compact ? 'compact' : 'reader') ?? (compact ? 380 : 680));
  const [pageZoom, setPageZoom] = useState(() => compact ? cached?.canvasZoom ?? 100 : 100);
  const [slideHost, setSlideHost] = useState<HTMLDivElement | null>(null);
  const width = fitWidth * (pageZoom / 100);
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
  const marksByPage = useMemo(() => annotationsByPage(annotations), [annotations]);
  const { entries, numbers } = useMemo(() => pdfHighlightIndex(annotations), [annotations]);
  const totalHighlights = entries.length + (pageInk?.nativeMarks.length ?? 0);
  const listId = useId();
  const navigation = useRef<HTMLDivElement>(null);
  const listToggle = useRef<HTMLButtonElement>(null);
  const [listFile, setListFile] = useState<string | null>(null);
  const showList = !clipMode && (pageInk?.highlights?.open ?? (listFile === attachment.id));
  const setShowList = pageInk?.highlights?.onOpenChange ?? ((open: boolean) => setListFile(open ? attachment.id : null));
  const onTextReady = (page: number, layer: HTMLElement) => {
    const marks = marksByPage.get(page);
    if (!marks) return;
    const updates = alignLegacyPdfMarks(layer, marks);
    if (updates.size) setRepairs(previous => new Map([...previous, ...updates]));
  };
  const effectiveMode = !canMark || clipMode || error || !loaded ? 'read' : mode;
  const reading = !!loaded && !readOnly && !clipMode && !error && savedPages === undefined && attachment.type === 'application/pdf';
  usePdfReading(root, nodeId, attachment.id, !compact, reading, attachment.extractedText, attachment.numPages);
  // Pen taps still select a word. Only the committed annotation records the passage.
  useReadingGestures(pageViewport, nodeId, attachment.id, '.tdag-textlayer', reading && effectiveMode === 'highlight', true);
  const readingScale = useReadingPageScale(pageViewport, compact && reading);
  const active = target && !clipMode && (readOnly || effectiveMode === 'comment')
    ? annotations.find(mark => mark.id === target.id) : undefined;
  useEffect(() => {
    if (!canMark || clipMode) setMode('read');
  }, [canMark, clipMode]);
  const floatingList = !!pageInk && showList && !!loaded && !error;
  useDismissableLayer({ open: effectiveMode !== 'read', refs: [root], dismissOnOutside: false,
    restoreFocus: !floatingList, onDismiss: () => setMode('read') });
  useDismissableLayer({ open: floatingList, refs: [navigation], restoreFocusRef: listToggle,
    dismissOnFocusOutside: true, onDismiss: () => setShowList(false) });
  // The editor shortcut parks a focused iframe while the projection loads.
  // Move keyboard navigation back to the disclosure on this surface.
  useEffect(() => {
    if (floatingList) listToggle.current?.focus({ preventScroll: true });
  }, [floatingList]);
  const editingChanged = useRef(onEditingChange);
  editingChanged.current = onEditingChange;
  const isEditing = !!active && !!loaded && !error && !readOnly && !!active.text?.trim();
  useEffect(() => {
    editingChanged.current?.(isEditing);
    return () => editingChanged.current?.(false);
  }, [isEditing]);
  useEffect(() => { if (target && !active) setTarget(null); }, [target, active]);

  useEffect(() => {
    let dead = false;
    const retryRequested = retry !== previousRetry.current;
    previousRetry.current = retry;
    const resource = acquirePdfDocument(cacheKey, attachment, retryRequested);
    resourceRef.current = resource;
    const { document: doc, pdfjs } = resource;
    setLoaded(current => current?.resource === resource ? current : doc && pdfjs ? { doc, pdfjs, resource } : null);
    setError(null);
    // A saved revision can replace the PDF without resizing its viewport.
    // Keep the measured column until the new resource is measured below.
    setFitWidth(previous => resource.widths.get(compact ? 'compact' : 'reader') ?? previous);
    setPageZoom(compact ? resource.canvasZoom ?? 100 : 100);
    void resource.promise.then(({ doc, pdfjs }) => {
      if (dead) return;
      const imported = resource.imported;
      if (imported && !isViewerMode && useProjects.getState().activeId === projectId) {
        const state = useStore.getState();
        const live = state.nodes.find(node => node.id === nodeId)?.data.attachments?.find(item => item.id === attachment.id);
        if (live && !live.pdfHighlightsIndexed && peekPdfDocument(cacheKey, live) === resource) {
          state.setAttachmentData(nodeId, attachment.id, { pdfHighlightsIndexed: true, numPages: doc.numPages,
            pdfAnnotations: [...imported, ...(live.pdfAnnotations ?? [])],
            pdfSavedAnnotations: [...imported, ...(live.pdfSavedAnnotations ?? [])] });
        }
      }
      setLoaded(current => current?.doc === doc ? current : { doc, pdfjs, resource });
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
    const scroller = view.viewport();
    let zoom: number | undefined;
    let density = window.devicePixelRatio;
    let scrollbar = 0;
    const observer = new ResizeObserver(entries => {
      if (!element.isConnected) return;
      // The native track shares the paper's right inset. Measure its actual
      // width, including zero on systems with overlay scrollbars.
      const port = entries.find(entry => entry.target === scroller);
      if (port) {
        const gutter = Math.max(0, port.borderBoxSize[0].inlineSize - port.contentRect.width);
        if (scrollbar !== gutter) {
          scrollbar = gutter;
          element.style.setProperty('--pdf-scrollbar', gutter + 'px');
        }
      }
      const column = entries.find(entry => entry.target === element);
      if (!column || column.contentRect.width <= 0) return;
      // UI zoom or a move to another display can change hinted glyphs
      // without changing the logical width. Refit after the new layout is
      // available, without replacing any nodes in a live selection.
      if (zoom !== undefined && (zoom !== element.currentCSSZoom || density !== window.devicePixelRatio)) {
        fitPdfTextRuns(element);
      }
      zoom = element.currentCSSZoom;
      density = window.devicePixelRatio;
      const next = pdfPageWidth(column.contentRect.width + scrollbar);
      const host = compact ? 'compact' : 'reader';
      const previous = resourceRef.current?.widths.get(host);
      // Fractional CSS zoom can turn 820 into 819.97. Replacing the page
      // for this rounding noise would discard an in-progress selection.
      if (previous !== undefined && Math.abs(previous - next) < .1) return;
      resourceRef.current?.widths.set(host, next);
      setFitWidth(next);
    });
    observer.observe(element, { box: 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype
      ? 'device-pixel-content-box' : 'content-box' });
    if (scroller && scroller !== element) observer.observe(scroller);
    return () => observer.disconnect();
  }, [compact, view, cacheKey, attachment.pdfFileRevision, retry]);

  useEffect(() => {
    // Once the original has moved to the vault, the short-lived cache should
    // not keep an extra reference to its former inline base64 payload.
    if (attachment.contentInVault && resourceRef.current) resourceRef.current.source = undefined;
  }, [attachment.contentInVault]);

  useEffect(() => {
    if (!compact || slides) return;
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
  }, [cacheKey, retry, compact, slides]);

  const currentAttachment = () => {
    const projects = useProjects.getState();
    if (projects.switching || projects.activeId !== projectId) return undefined;
    return useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(item => item.id === attachment.id);
  };
  // The reader owns one request across all virtualized pages. Resizing the
  // column can replace a display bitmap without cancelling the committed area.
  const clipJob = useRef<AbortController | null>(null);
  const [clipSelection, setClipSelection] = useState<ClipSelection | null>(null);
  const [clipBusy, setClipBusy] = useState<ClipAction | null>(null);
  useLayoutEffect(() => () => {
    clipJob.current?.abort();
    clipJob.current = null;
    setClipSelection(null);
    setClipBusy(null);
  }, [clipMode, cacheKey, loaded?.resource, attachment.pdfFileRevision]);
  const runClip = async (action: ClipAction) => {
    if (clipJob.current || !clipMode || !clipSelection || !loaded || !onClipped) return;
    const { page, rect } = clipSelection;
    const sheet = pageViewport.current?.querySelector<HTMLElement>(`[data-pdf-page][data-page="${page}"]`);
    if (!sheet) return;
    const screen = screenRegion(rect, sheet.getBoundingClientRect());
    const controller = new AbortController();
    clipJob.current = controller;
    setClipBusy(action);
    const current = () => {
      const live = currentAttachment();
      return !controller.signal.aborted && !!live && peekPdfDocument(cacheKey, live) === loaded.resource;
    };
    try {
      const rendered = renderPdfClip(loaded.doc, page, rect, controller.signal);
      if (action === 'copy') {
        // Begin the clipboard write in the click gesture, before PDF rendering finishes.
        const image = rendered.then(({ bytes }) => {
          if (!current()) throw new DOMException('PDF selection expired', 'AbortError');
          return new Blob([bytes], { type: 'image/png' });
        });
        const write = async () => navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
        await Promise.all([image, write()]);
        if (current()) setClipSelection({ ...clipSelection, copied: true });
      } else {
        const { canvas, bytes } = await rendered;
        if (current()) onClipped(page, rect, canvas, screen, { content: encodeBytes(bytes), size: bytes.length });
      }
    } catch (error) {
      if (current()) {
        if (clipSelection.copied) setClipSelection({ ...clipSelection, copied: false });
        toast('error', t(error instanceof PdfClipTooLarge ? 'reader.pdfClipTooLarge'
          : action === 'copy' ? 'local.copyFailed' : 'reader.clipFailed'));
      }
      controller.abort();
    } finally {
      if (clipJob.current === controller) {
        clipJob.current = null;
        setClipBusy(null);
      }
    }
  };
  const commit = (change: (current: PdfAnnotation[]) => PdfAnnotation[]) => {
    if (pageInk) {
      if (canMark) pageInk.onChange?.(change(annotations));
      return;
    }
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
  const highlight = (pages: { page: number; rects: Rect[]; text?: string }[]) => {
    if (!canMark || clipMode || !loaded || error || !pages.length) return;
    if (!pageInk) {
      const live = currentAttachment();
      if (!live || live.documentFrozen || peekPdfDocument(cacheKey, live) !== loaded.resource) return;
    }
    // A highlight drawn across a page break remains one comment target.
    const group = pages.length > 1 ? { commentGroupId: generateId() } : {};
    const createdAt = new Date().toISOString();
    // A canvas reading mark needs only geometry. Do not copy text from an
    // unsaved Office draft into the attachment or its portable history.
    const additions = pages.map<PdfAnnotation>(({ page, rects, text }) => ({ page, rects, ...group, id: generateId(), kind: 'highlight',
      ...(!pageInk && text && { text, textAligned: true }), color: penColor, createdAt }));
    if (pageInk) additions.forEach((mark, i) => officeHighlightQuotes.set(mark, pages[i].text ?? ''));
    commit(current => [...current, ...additions]);
  };
  const applySelection = (pending?: PageSelection[]) => {
    const selection = window.getSelection();
    const viewport = pageViewport.current;
    if (!viewport) return;
    // Never fall back to an older quote over a live selection in a different document.
    const live = selection && selection.rangeCount && !selection.isCollapsed;
    const pages = live ? readPdfTextSelection(viewport, selection.getRangeAt(0)) : pending;
    if (!pages?.length) return;
    if (reading && root.current && currentAttachment()) recordPdfInk(root.current, pages, live ? selection.getRangeAt(0) : undefined);
    highlight(pages);
    if (live) selection.removeAllRanges();
  };
  const chooseMode = (value: Mode) => {
    if (pageInk) setShowList(false);
    if (effectiveMode === 'read' && value === 'highlight') {
      applySelection(readerSelection?.pages);
      readerSelection?.dismiss();
    }
    if (value === 'comment' || value === 'erase') readerSelection?.dismiss();
    setTarget(null);
    setMode(current => current === value ? 'read' : value);
  };
  const selectText = (event: MouseEvent<HTMLDivElement>) => {
    if (effectiveMode === 'read') return;
    event.stopPropagation();
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button, textarea, [data-pdf-region-layer], [data-pdf-highlight-list]'))) return;
    if (effectiveMode === 'highlight') applySelection();
  };
  const saveAnnotations = async (edit?: { annotation: PdfAnnotation; comment: string }) => {
    const current = currentAttachment();
    if (readOnly || !loaded || !current || current.documentFrozen || saving) return false;
    if (edit && !current.pdfAnnotations?.some(mark => sameComment(mark, edit.annotation))) return false;
    const finishSave = beginPdfDocumentSave(loaded.resource, { name: current.name, projectId, nodeId, attachmentId: attachment.id });
    if (!finishSave) return false;
    const previous = current.pdfAnnotations;
    const marks = previous?.map(mark => repairs.get(mark) ?? mark) ?? [];
    let next = marks;
    if (edit) {
      const matches = (mark: PdfAnnotation) => sameComment(mark, edit.annotation);
      next = marks.map(mark => matches(mark) ? { ...mark, comment: edit.comment || undefined } : mark);
    }
    const assertCurrent = () => {
      const live = currentAttachment();
      if (!live || live.documentFrozen || live.pdfAnnotations !== previous || live.pdfFileRevision !== current.pdfFileRevision
        || peekPdfDocument(cacheKey, live) !== loaded.resource) throw new DocumentSourceError('document.editChanged');
    };
    let failure: ReturnType<typeof documentWriteError> | undefined;
    try {
      const [{ writeAnnotatedPdf }, { saveNodeFile }] = await Promise.all([import('../lib/pdf-annotations'), import('../lib/node-files')]);
      const saved = current.pdfSavedAnnotations;
      const source = saved?.some(mark => mark.native) ? { bytes: await readOriginalPdfBytes(current), saved } : undefined;
      const { blob, marks: written } = await writeAnnotatedPdf(loaded.doc, next, source);
      const content = encodeBytes(new Uint8Array(await blob.arrayBuffer()));
      const pdfFileRevision = await savePdfFileRevision(content);
      assertCurrent();
      await saveNodeFile(projectId ?? 'default', nodeId, current, content, assertCurrent, nodeFileRevision => {
        const state = useStore.getState();
        state.pushHistory();
        state.setAttachmentData(nodeId, attachment.id, { pdfFileRevision, pdfFileContent: undefined,
          pdfHighlightsIndexed: true, pdfAnnotations: written, pdfSavedAnnotations: written, nodeFileRevision, size: blob.size });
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
    setTarget(current => current?.id === annotation.id ? null : current);
    return true;
  };
  const eraseReadingMark = (annotation: PdfAnnotation) => commit(current => current.filter(item => !sameComment(item, annotation)));
  const erase = async (annotation: PdfAnnotation) => {
    if (!canMark || saving || effectiveMode !== 'erase' || isPdfPointNote(annotation)) return;
    if (pageInk) return eraseReadingMark(annotation);
    const key = commentKey(projectId, nodeId, attachment.id, annotation.commentGroupId ?? annotation.id);
    const draft = useUiStore.getState().drafts[key];
    if (annotation.comment || draft?.trim()) {
      const confirmed = await confirmDeletion({
        title: t('pdfDocument.eraseTitle'), message: t('pdfDocument.eraseMessage'),
        excerpt: draft?.trim() || annotation.comment,
      });
      if (!confirmed) return;
    }
    const live = currentAttachment();
    if (!live || live.documentFrozen || live.pdfAnnotations !== attachment.pdfAnnotations ||
      isPdfDocumentSaving(projectId, nodeId, attachment.id) || useUiStore.getState().drafts[key] !== draft) return;
    commit(current => current.filter(item => !sameComment(item, annotation)));
    useUiStore.getState().setDraft(key, '');
  };

  const activeMark = active?.commentGroupId ?? active?.id;
  const pageLabel = t('pdfDocument.page'), savedLabel = t('pdfDocument.savedMark');
  const indexedPages = attachment.type === 'application/pdf' ? currentStructure(attachment)?.pageRatios : undefined;
  const pageRatios = indexedPages?.length === loaded?.doc.numPages ? indexedPages : undefined;
  const placeholders = useMemo(() => {
    if (!loaded || savedPages !== undefined || error) return [];
    return Array.from({ length: loaded.doc.numPages }, (_, index) => {
      const page = index + 1;
      return <PdfOriginalPage key={attachment.id + ':' + page} doc={loaded.doc} pdfjs={loaded.pdfjs} resource={loaded.resource} pageNo={page} width={width} mode={effectiveMode}
        indexedRatio={pageRatios?.[index]}
        annotations={marksByPage.get(page) ?? NO_ANNOTATIONS} numbers={numbers} readOnly={!canMark}
        activeId={activeMark} onAnnotationClick={setTarget} anchors={anchorsByPage?.get(page)} activeThreadId={activeThreadId} onAnchorClick={onAnchorClick}
        label={fmt(pageLabel, { page })} savedLabel={savedLabel} />;
    });
  }, [loaded, savedPages, error, attachment.id, pageRatios, width, effectiveMode, marksByPage, numbers, canMark, activeMark, anchorsByPage, activeThreadId, onAnchorClick, pageLabel, savedLabel]);
  // Changing the visible window only changes the pages that gain or lose a surface.
  const pages = placeholders.slice();
  if (loaded && placeholders.length && pageWindow?.resource === loaded.resource) {
    const interaction: PageInteraction = { frozen, onErase: saving ? undefined : erase, onAnnotate: (page, rects) => {
      highlight([{ page, rects }]);
      if (reading && root.current) recordPdfInk(root.current, [{ page, rects, text: '' }]);
    },
      onTextReady, clipMode, clipSelection, clipBusy, onSelectClip: setClipSelection, onRunClip: runClip, onCancelClip,
      pageQueue, view, readingScale, scheduler: compact && !frozen ? canvasScheduler : null };
    for (const page of pageWindow.pages) pages[page - 1] = cloneElement(placeholders[page - 1], { interaction });
  }
  const idle = !needsWrite && !saving;
  const saveButton = <button type="button" data-type-surface="portal" data-pdf-save data-idle={idle || undefined} disabled={!needsWrite || saving || !loaded}
    onClick={() => void saveAnnotations()} aria-label={t('document.saveNode')}
    className={actionsHost ? compact ? undefined : 'reader-heading-action' : 'pdf-document-tool text-control text-ink-muted hover:bg-wash'}><Save size={15} strokeWidth={1.75} /></button>;
  const statusText = t(frozen ? 'officeDocument.frozen' : saving ? 'richDocument.saving' : needsWrite ? 'docx.unsaved' : 'nativeDocument.saved');
  const status = <span data-pdf-save-status data-type-surface="portal" role="status" className="text-meta text-ink-faint"
    data-idle={idle && !frozen || undefined} data-warning={needsWrite && !saving && !frozen || undefined}
    data-tooltip={statusText} data-tooltip-overflow>{statusText}</span>;
  const fallbackNotice = error && <div className={`pdf-fallback-notice flex items-center gap-2 flex-wrap text-control text-ink-muted ${compact ? 'p-3' : ''}`}>
    <p className="flex-1 min-w-0" data-tooltip={t('pdfDocument.textFallback')} data-tooltip-overflow>{t('pdfDocument.textFallback')}</p>
    {!isViewerMode && <button type="button" onClick={() => setRetry(value => value + 1)} className="pdf-document-tool text-control text-accent"><RefreshCw size={14} />{t('pdfDocument.retry')}</button>}
  </div>;
  const modeButton = (value: Mode) => {
    const { icon: Icon, label, hint } = tools[value];
    return <button type="button" disabled={clipMode} aria-pressed={effectiveMode === value}
      data-pdf-mode={pageInk ? undefined : value} data-office-ink={pageInk ? value : undefined}
      ref={value === 'highlight' ? readerSelection?.button : undefined}
      onMouseDown={event => {
        if (event.button === 0 && value === 'highlight' && effectiveMode === 'read'
          && window.getSelection()?.isCollapsed === false) event.preventDefault();
      }}
      onClick={() => chooseMode(value)}
      aria-label={t(label)} data-tooltip={t(pageInk ? value === 'highlight' ? 'officeDocument.markHint' : 'officeDocument.eraseHint' : hint)}>
      <Icon size={14} strokeWidth={1.75} />
    </button>;
  };
  const listButton = <button ref={listToggle} type="button" className="text-control"
    data-pdf-highlight-toggle data-export-omit disabled={clipMode} aria-expanded={showList} aria-controls={showList ? listId : undefined}
    aria-label={t('highlight.title') + ' ' + totalHighlights} data-tooltip={t('highlight.title')} data-tooltip-icon-only
    onClick={event => {
      event.stopPropagation();
      if (pageInk) { setMode('read'); readerSelection?.dismiss(); }
      setShowList(!showList);
    }}>
    <List size={14} strokeWidth={1.75} aria-hidden /><span data-button-label>{t('highlight.title')}</span>
    <span className="node-highlight-number">{totalHighlights}</span><ChevronDown size={13} aria-hidden />
  </button>;
  const highlightList = showList && <PdfHighlightList id={listId} nodeId={nodeId} attachmentId={attachment.id}
    entries={entries} office={pageInk && loaded ? { ...pageInk, doc: loaded.doc, onErase: canMark ? eraseReadingMark : undefined } : undefined}
    canMark={canMark}
    onFold={() => { setShowList(false); listToggle.current?.focus({ preventScroll: true }); }} />;
  const inkTools = <div role="group" className="pdf-page-tools pdf-ink-tools" aria-label={t('officeDocument.readingMarks')}
    data-office-ink-tools={pageInk ? '' : undefined} data-pdf-ink-tools={pageInk ? undefined : ''}
    onMouseUp={event => event.stopPropagation()}>
    {canMark && <>
      {modeButton('highlight')}
      <input type="color" list={colorsId} data-office-ink-color={pageInk ? '' : undefined}
        data-pdf-ink-color={pageInk ? undefined : ''} data-cursor="action" disabled={clipMode}
        aria-label={t('officeDocument.penColor')} data-tooltip={t('officeDocument.penColor')}
        value={penColor} onChange={event => setPenColor(event.target.value)} />
      <datalist id={colorsId}>{penColors.map(color => <option key={color} value={color} />)}</datalist>
      {modeButton('erase')}
    </>}
    {listButton}
  </div>;
  const toolbar = !readOnly && (loaded || savedPages !== undefined) && !error &&
    <div data-type-surface="portal" className="pdf-document-toolbar" role="group" aria-label={t('pdfDocument.tools')}>
      {inkTools}
      <div className="pdf-page-tools">{modeButton('read')}{modeButton('comment')}</div>
    </div>;
  const enlarged = loaded && !error && pageZoom > 100;
  return <div ref={root} className={`pdf-document-view nodrag nopan nowheel ${compact ? 'pdf-document-compact' : ''}`}
    data-pdf-enlarged={enlarged || undefined} style={!compact && enlarged ? { minWidth: width + 32 } : undefined}
    data-pdf-document={attachment.id} data-reading-paper={reading || undefined} onDoubleClick={event => event.stopPropagation()} onPointerDownCapture={() => pageQueue.prefer(view)} onMouseUp={selectText}>
    <div data-type-surface="material-control" data-node-control className="pdf-document-controls">
      {reading && loaded && <HistoryView nodeId={nodeId} detail={!compact} pdf={loaded.doc} file={attachment.id} fitWidth={fitWidth} />}
      {toolbar && (actionsHost ? createPortal(saveButton, actionsHost) : <div className="flex items-center gap-2">{!statusHost && status}{saveButton}</div>)}
      {(toolbar || (compact && frozen)) && statusHost && createPortal(status, statusHost)}
      {compact && fallbackNotice}
      {loaded && !error && !clipMode && savedPages === undefined ? <div ref={navigation} className="pdf-navigation" data-export-omit>
        <PdfPageTools key={cacheKey} view={view} total={loaded.doc.numPages} zoom={pageZoom}
          slides={slides && slideHost ? { position: slides, doc: loaded.doc, host: slideHost } : undefined} onZoom={value => {
          if (compact) loaded.resource.canvasZoom = value;
          setPageZoom(value);
        }} />
        {toolbar}
        {pageInk && !isViewerMode && inkTools}
        {pageInk && !isViewerMode && highlightList}
      </div> : toolbar}
      {toolbar && highlightList}
    </div>
    {active && target && loaded && !error && <PdfComment key={active.id} annotation={active} anchor={target.anchor}
      nodeId={nodeId} attachmentId={attachment.id} saving={saving} compact={compact} readOnly={readOnly || !active.text?.trim() || isPdfPointNote(active)}
      onClose={() => setTarget(null)} onSave={comment => saveComment(active, comment)} />}
    <div ref={pageViewport} className="pdf-page-viewport" data-type-surface="native-document" data-content-body={compact || undefined}
      data-pdf-reading={effectiveMode === 'read' && !clipMode || undefined}>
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
        : <div className="pdf-document-pages" data-pdf-zoom={pageZoom} style={compact && enlarged ? { minWidth: `calc(${width + 32}px - var(--pdf-scrollbar, 0px))` } : undefined}>{pages}</div>}
    </div>
    {slides && <div ref={setSlideHost} className="contents" data-export-omit />}
  </div>;
}

function PdfComment({ annotation, anchor, nodeId, attachmentId, saving, compact, readOnly, onClose, onSave }: {
  annotation: PdfAnnotation; anchor: HTMLButtonElement; nodeId: string; attachmentId: string; saving: boolean; compact: boolean; readOnly: boolean;
  onClose: () => void; onSave: (value: string) => Promise<boolean>;
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const key = commentKey(projectId, nodeId, attachmentId, annotation.commentGroupId ?? annotation.id);
  const stored = useUiStore(state => readOnly ? undefined : state.drafts[key]);
  const draft = stored ?? annotation.comment ?? '';
  const [editing, setEditing] = useState(!readOnly && (!annotation.comment || stored !== undefined));
  const boundary = useRef<HTMLDivElement>(null);
  const closeHidden = useEffectEvent(onClose);
  useLayoutEffect(() => {
    const popover = boundary.current;
    if (!popover) return;
    const column = anchor.closest(compact ? '.pdf-page-viewport' : '[data-reader-body]');
    const stop = followAnchoredMenu(anchor, popover, (rect, width, scale) => {
      const bounds = column?.getBoundingClientRect();
      const inset = 8 * scale;
      if (!bounds || bounds.width < width + 2 * inset) return rect.left;
      return Math.max(bounds.left + inset, Math.min(rect.left, bounds.right - width - inset));
    });
    const observer = new IntersectionObserver(entries => {
      if (!entries[0].isIntersecting) closeHidden();
    });
    observer.observe(anchor);
    return () => { observer.disconnect(); stop(); };
  }, [anchor, compact]);
  const cancel = () => {
    if (editing && !saving) useUiStore.getState().setDraft(key, '');
    onClose();
  };
  const save = async (value: string) => {
    if (readOnly || saving) return;
    if (await onSave(value) && useUiStore.getState().drafts[key] === stored) useUiStore.getState().setDraft(key, '');
  };
  const canSave = editing && !saving && !!draft.trim() && draft !== annotation.comment;
  const dismiss = useInlineEditDismiss({ active: true, ref: boundary, onOutside: onClose, onCancel: cancel,
    independentOutside: compact, restoreFocusRef: { current: anchor } });
  useLayoutEffect(() => {
    if (!editing && !readOnly && anchor.matches(':focus-visible')) {
      boundary.current?.querySelector<HTMLButtonElement>('[data-pdf-edit-comment]')?.focus({ preventScroll: true });
    }
  }, [anchor, editing, readOnly]);
  return createPortal(<div ref={boundary} onBlur={dismiss.onBlur} role="dialog" aria-label={t('pdfDocument.comment')}
    data-editor-frame={editing ? 'composer' : undefined}
    className="pdf-document-comment nodrag nopan nowheel" data-type-surface="portal" data-cursor="neutral"
    data-action-scope data-pdf-comment-editor={editing ? annotation.id : undefined} data-pdf-comment-preview={editing ? undefined : annotation.id}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onMouseUp={event => event.stopPropagation()} onKeyDown={event => {
      if (!isImeComposing(event) && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation();
        if (canSave) void save(draft);
      }
    }}>
    {editing ? <textarea value={draft} readOnly={saving} onChange={event => useUiStore.getState().setDraft(key, event.target.value, true)}
      autoFocus rows={1} aria-label={t('pdfDocument.commentBody')} placeholder={t('pdfDocument.addComment')}
      data-editor="embedded" className="text-body" />
      : <p className="text-body text-ink whitespace-pre-wrap" data-cursor="text">{annotation.comment}</p>}
    {!readOnly && <div className="pdf-comment-actions" data-reveal-action={!editing || undefined}>
      {editing ? <button type="button" onClick={() => void save(draft)} disabled={!canSave} data-button="quiet" data-icon-only
        aria-label={t('common.save')} data-tooltip={t('common.save')}><Check size={17} /></button> : <>
        <button type="button" disabled={saving} onClick={() => setEditing(true)} aria-label={t('pdfDocument.editComment')}
          data-tooltip={t('pdfDocument.editComment')} data-button="quiet" data-icon-only data-pdf-edit-comment><Pencil size={15} /></button>
        <button type="button" disabled={saving} onClick={() => void save('')} aria-label={t('pdfDocument.deleteComment')}
          data-tooltip={t('pdfDocument.deleteComment')} data-button="quiet" data-icon-only data-pdf-delete-comment><Trash2 size={15} /></button>
      </>}
    </div>}
  </div>, document.body);
}

const PdfOriginalPage = memo(function PdfOriginalPage({ doc, pdfjs, resource, pageNo, width, indexedRatio, mode, annotations, numbers, readOnly, activeId, onAnnotationClick, anchors, activeThreadId, onAnchorClick, interaction, label, savedLabel }: {
  doc: PDFDocumentProxy; pdfjs: Pdfjs; resource: PdfDocumentResource; pageNo: number; width: number; mode: Mode;
  indexedRatio?: number;
  label: string; savedLabel: string;
  annotations: PdfAnnotation[]; numbers: ReadonlyMap<string, number>; readOnly: boolean; activeId?: string;
  onAnnotationClick: (target: CommentTarget) => void; interaction?: PageInteraction;
  anchors?: Anchor[]; activeThreadId?: string | null; onAnchorClick?: (id: string) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(() => resource.pageRatios.get(pageNo));
  // The chapter index already knows the dimensions of mixed-size sheets.
  // Reserve their space without loading them or marking them as rendered.
  const estimate = indexedRatio !== undefined && indexedRatio > 0 && Number.isFinite(indexedRatio)
    ? indexedRatio : resource.pageRatios.get(1);
  const height = width * (ratio ?? estimate ?? 1.4142);
  const press = useRef<{ x: number; y: number } | null>(null);
  const footprints = useMemo(() => pdfInkGroups(annotations), [annotations]);
  // Keep lightweight anchors on sparse pages. Dense pages mount with the page surface.
  const groups = interaction || footprints.length <= 64 ? footprints : [];
  const pins = useMemo(() => pdfPagePins(annotations, numbers, height), [annotations, numbers, height]);
  const [choice, setChoice] = useState<{ entries: PdfAnnotation[]; anchor: HTMLButtonElement; mode: Mode; source: PdfAnnotation[] } | null>(null);
  if (choice && (choice.mode !== mode || choice.source !== annotations)) setChoice(null);
  const choose = (mark: PdfAnnotation, anchor: HTMLButtonElement) => {
    setChoice(null);
    if (mode === 'erase' && !readOnly) interaction?.onErase?.(mark);
    else onAnnotationClick({ id: mark.id, anchor });
  };
  const selectLayer = (entries: PdfAnnotation[], anchor: HTMLButtonElement) => {
    if (entries.length === 1) choose(entries[0], anchor);
    else if (entries.length > 1) setChoice({ entries, anchor, mode, source: annotations });
  };
  const openMark = (event: MouseEvent<HTMLButtonElement>, group: PdfAnnotation[]) => {
    event.stopPropagation();
    if (event.detail && (!press.current || Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 4)) return;
    press.current = null;
    const rect = holder.current?.getBoundingClientRect();
    const atPoint = (mark: PdfAnnotation) => !!rect && containsPdfPoint(mark,
      (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    const entries = event.detail && rect ? annotations.filter(atPoint) : group;
    selectLayer((entries.length ? entries : group).filter(mark => readOnly ? !!mark.comment :
      mode === 'erase' ? !isPdfPointNote(mark) : hasPdfText(mark)), event.currentTarget);
  };
  return <div className="pdf-document-page-wrap" role="group" aria-label={label}>
    <div ref={holder} data-pdf-page data-page={pageNo} data-cursor="neutral" data-pdf-sized={ratio !== undefined || undefined} className="pdf-document-page" style={{ width, height }}>
      {interaction && !interaction.frozen && <ReadingAnchor view={interaction.view} width={width} height={height} />}
      {interaction ? <PdfPageSurface holder={holder} doc={doc} pdfjs={pdfjs} resource={resource} pageNo={pageNo}
        width={width} mode={mode} onRatio={setRatio} {...interaction} />
        : <img className="pdf-document-canvas" data-export-missing-pdf-page alt="" />}
      {choice && choice.mode === mode && choice.source === annotations && <PdfLayerPicker
        anchor={choice.anchor} entries={choice.entries} action={readOnly ? 'jump' : mode === 'erase' ? 'erase' : 'comment'}
        onPick={mark => choose(mark, choice.anchor)} onClose={() => setChoice(null)} />}
      {groups.length > 0 && <div className="pdf-document-ink">
      {groups.map(group => {
        const annotation = group[0];
        const textMark = group.some(hasPdfText);
        const erasable = mode === 'erase' && !!interaction?.onErase && !isPdfPointNote(annotation);
        const available = readOnly ? group.some(mark => !!mark.comment) && !textMark : erasable || (mode === 'comment' && textMark);
        const selected = activeId && group.some(mark => activeId === (mark.commentGroupId ?? mark.id));
        const ink = pdfInkStyle(group);
        return <div key={annotation.id} data-pdf-highlight-ink={numbers.get(annotation.id)}>
          {annotation.rects.map((rect, index) => <button key={index} type="button" data-pdf-annotation={annotation.id}
            aria-label={annotation.comment || annotation.text || savedLabel} data-tooltip="" data-pdf-erasable={erasable || undefined}
            data-pdf-layer-count={group.length}
            disabled={!available} tabIndex={available && index === 0 ? 0 : -1}
            onPointerDown={event => { press.current = { x: event.clientX, y: event.clientY }; }}
            onPointerMove={event => {
              if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 4) press.current = null;
            }}
            onClick={event => { if (available) openMark(event, group); }}
            className={`pdf-document-mark ${selected ? 'pdf-document-mark-active' : ''}`}
            style={{ ...areaStyle(rect), ...ink, clipPath: pdfQuadClip(annotation, index), pointerEvents: available ? 'auto' : 'none' }} />)}
        </div>;
      })}
      </div>}
      {groups.length > 0 && !interaction?.clipMode && pins.map(({ number, top, left }) =>
        <span key={number} data-pdf-highlight-pin={number} aria-hidden="true"
          style={{ top, left }}>{String(number).padStart(2, '0')}</span>)}
      {groups.map(group => {
        const comments = group.filter(mark => !!mark.comment);
        const annotation = comments[0];
        const first = annotation?.rects[0];
        if (!first) return null;
        const position = { top: first[1] * 100 + '%' };
        return readOnly || (!group.some(hasPdfText) && mode === 'comment')
          ? <button key={annotation.id} type="button" className="pdf-document-comment-pin" data-pdf-comment-pin={annotation.id}
              style={position} aria-label={annotation.comment}
              onClick={event => { event.stopPropagation(); selectLayer(comments, event.currentTarget); }}>
              <MessageSquare size={13} />
            </button>
          : <span key={annotation.id} className="pdf-document-comment-pin" data-pdf-comment-pin={annotation.id} aria-hidden="true"
              style={position}><MessageSquare size={13} /></span>;
      })}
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

function PdfPageSurface({ holder, doc, pdfjs, resource, pageNo, width, mode, onRatio, onAnnotate, onTextReady, clipMode, clipSelection, clipBusy, onSelectClip, onRunClip, onCancelClip, scheduler, pageQueue, view, frozen, readingScale }: {
  holder: RefObject<HTMLDivElement | null>; doc: PDFDocumentProxy; pdfjs: Pdfjs; resource: PdfDocumentResource;
  pageNo: number; width: number; mode: Mode; onRatio: (ratio: number) => void;
} & PageInteraction) {
  const t = useT();
  const bitmapHost = useRef<HTMLSpanElement>(null);
  const privateCanvas = useRef<HTMLCanvasElement>(null);
  const textLayer = useRef<HTMLDivElement>(null);
  const displayed = useRef<{ resource: PdfDocumentResource; width: number; factor: number } | null>(null);
  // Keep the physical size with the visible page even after cache eviction.
  const [pageSize, setPageSize] = useState<{ width: number; height: number }>();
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
    const base = Math.min(window.devicePixelRatio || 1, 1.75);
    const ratio = resource.pageRatios.get(pageNo) ?? resource.pageRatios.get(1) ?? 1.4142;
    // Match live zoom-out on remount. A sharper bitmap at the same page width
    // can restore its text layer without rerendering while the canvas is moving.
    const cached = !frozen && !view.reader ? resource.pages.get(pageNo) : undefined;
    const targetScale = cached?.width === width ? Math.max(readingScale, cached.pixelRatio) : readingScale;
    const factor = Math.max(base, Math.min(targetScale, 1440 / width, 2048 / (width * ratio)));
    const output = bitmapHost.current, target = textLayer.current, sheet = holder.current;
    if (!output || !target || !sheet) return;
    // A scheduling change leaves a finished page and its native selection intact.
    const previous = displayed.current;
    const repaint = previous?.resource === resource && previous.width === width;
    if (repaint && (previous.factor === factor || (!frozen && previous.factor > factor))) return;
    if (!repaint) displayed.current = null;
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
          if (repaint) {
            displayed.current = { resource, width, factor };
            return;
          }
          if (view.reader) setPageSize(snapshot.pageSize);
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
          if (repaint) {
            // Only pixels changed. Keep the live text nodes and any selection.
            const prior = resource.pages.get(pageNo);
            cachePdfPage(resource, pageNo, { width, pixelRatio: factor, ratio, canvas: bitmap,
              pageSize: { width: natural.width, height: natural.height }, text: prior?.width === width ? prior.text : undefined });
            displayed.current = { resource, width, factor };
            return;
          }
          target.replaceChildren();
          // A page may leave the viewport again before its text gets a turn.
          snapshot = { width, pixelRatio: factor, ratio, canvas: bitmap, pageSize: { width: natural.width, height: natural.height } };
          if (view.reader) setPageSize(snapshot.pageSize);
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
        if (!signal.aborted && !repaint) setRenderError(true);
      } finally { release?.(); page?.cleanup(); }
    })();
    return () => { controller.abort(); render?.cancel(); layer?.cancel(); };
  }, [width, doc, pdfjs, resource, pageNo, onRatio, scheduler, pageQueue, view, holder, frozen, readingScale]);
  const regionMode = !isViewerMode && (clipMode ? 'clip' : hasText === false && mode === 'highlight' && 'highlight');
  const editable = clipMode && clipSelection?.page === pageNo ? clipSelection.rect : undefined;
  const clipTools = useRef<HTMLDivElement>(null);
  const revealTools = useRef(false);
  const { band, activeHandle, regionProps } = useRegionSelection(holder, !clipBusy && regionMode, rect => {
    if (rect[2] + Number.EPSILON < .01 || rect[3] + Number.EPSILON < .005) return;
    if (clipMode) {
      if (!pageSize) return;
      revealTools.current = true;
      onSelectClip({ page: pageNo, rect, pixels: pdfClipSize(pageSize, rect) });
    } else onAnnotate(pageNo, [rect]);
  }, editable);
  useLayoutEffect(() => {
    // Only reveal after a gesture. Remounting a virtualized page must not steal scroll.
    const bar = clipTools.current;
    if (!revealTools.current || !bar) return;
    revealTools.current = false;
    bar.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [editable, band]);
  const selection = band ?? editable;
  const adjustable = editable && !clipBusy && (!band || !!activeHandle);
  const pixels = clipMode && pageSize && band && pdfClipSize(pageSize, band);
  const clipPosition = selection ? {
    top: `calc(${(selection[1] + selection[3]) * 100}% + var(--spacing-section-gap))`,
    maxWidth: `min(100%, max(15rem, ${(selection[0] + selection[2]) * 100}%))`,
    transform: `translateX(max(0px, ${(selection[0] + selection[2]) * width}px - 100%))`,
  } : undefined;
  return <>
      <span ref={bitmapHost} />
      <div ref={textLayer} data-type-surface="native-document" data-cursor="neutral" className="tdag-textlayer"
        data-highlighter-active={mode === 'highlight' || undefined} />
      {renderError && <p className="pdf-document-render-error text-control">{t('pdfDocument.failed')}</p>}
      {regionMode && <div data-pdf-region-layer data-highlighter-active={regionMode === 'highlight' || undefined}
        data-clip-overlay={clipMode ? pageNo : undefined} data-region-drag={activeHandle} aria-busy={!!clipBusy || undefined} className="pdf-document-region-layer" {...regionProps}>
        {selection && <div className="pdf-document-region-band" style={areaStyle(selection)}
          data-region-handle={adjustable ? 'move' : undefined}>
          {adjustable && regionEdges.map(edge =>
            <span key={edge} className="pdf-clip-grip" data-region-handle={edge} />)}
        </div>}
        {pixels && <span className="pdf-document-clip-size text-meta" style={clipPosition}>{pixels.width} × {pixels.height} px</span>}
      </div>}
      {editable && !band && clipSelection && onCancelClip && <div ref={clipTools} style={clipPosition}
        className="pdf-clip-toolbar" data-type-surface="portal" data-export-omit="edit" role="group" aria-label={t('reader.clip')}>
        <span className="text-control text-ink-muted" data-pdf-clip-pixels>{clipSelection.pixels.width} × {clipSelection.pixels.height} px</span>
        <div className="pdf-clip-actions" data-action-group="tool">
          <button type="button" data-pdf-clip-cancel onClick={onCancelClip}
            data-button="quiet">{t('common.cancel')}</button>
          <button type="button" data-pdf-clip-copy disabled={!!clipBusy}
            data-button="secondary" onClick={() => onRunClip('copy')}>
            {clipBusy === 'copy' ? <Loader2 size={15} className="animate-spin" />
              : clipSelection.copied ? <CopyCheck size={15} className="text-accent" aria-label={t('toast.copied')} /> : <Copy size={15} />}
            {t('actions.copy')}
          </button>
          <button type="button" data-pdf-clip-confirm disabled={!!clipBusy}
            data-button="primary" onClick={() => onRunClip('extract')}>
            {clipBusy === 'extract' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
            {t('reader.pdfClipConfirm')}
          </button>
        </div>
      </div>}
  </>;
}
