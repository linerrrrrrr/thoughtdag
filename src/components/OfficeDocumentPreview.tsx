import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { Attachment, PdfAnnotation } from '../types';
import { nativeDocumentMarks, type OverviewRulerMark } from '../lib/overview-ruler';
import { useNativeReading } from '../lib/reading/use-reading';
import { useProjects } from '../store/projects';
import { useStore } from '../store';
import { useT } from '../i18n';
import type { OfficePreviewSource } from '../lib/office-document-preview';
import { OfficeDocumentError } from '../lib/office-document-client';
import { documentModeVersion, subscribeDocumentMode } from '../lib/document-engine';
import { loadOfficeReading, peekOfficeReading } from '../lib/office-reading';
import { loadDocumentContent } from '../lib/attachment-vault';
import { attachmentOfficeFormat } from '../lib/office-formats';
import type { WorkbookInfo, WorkbookSheet } from '../lib/office-workbook';
import { SlidePosition } from '../lib/office-slides';
import OfficeSheetTabs from './OfficeSheetTabs';
import { acquirePdfDocument, pdfDocumentKey, releasePdfDocument } from '../lib/pdf-document-cache';
import { locateOfficePreviewHighlight, officePreviewTextRange, type OfficePreviewLocation } from '../lib/office-preview-navigation';
import { draftDocxHighlights, subscribeDocxHighlights } from '../lib/docx-highlight-drafts';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import { revealHighlight } from '../lib/highlight-navigation';
import PdfDocumentView, { type ReaderSelection } from './PdfDocumentView';
import './OfficeDocumentPreview.css';

export interface OfficeReading {
  selection?: ReaderSelection & { revision?: string };
  officeTarget?: NonNullable<import('../types').ThoughtData['anchor']>['officeTarget'];
  page?: number;
  anchorsByPage: Map<number, { id: string; question: string; rects: PdfAnnotation['rects']; docxRevision?: string }[]>;
  activeThreadId: string | null;
  onAnchorClick: (id: string) => void;
}

export interface OfficeDocumentPreviewProps {
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  /** The current canvas attachment may differ from the shared editor's owner. */
  markOwner?: Attachment;
  highlights?: { open: boolean; onOpenChange: (open: boolean) => void };
  canMark?: boolean;
  /** Omit for the committed file; provide only an immutable retained draft. */
  source?: OfficePreviewSource & { content?: string };
  sheetId?: string;
  slides?: SlidePosition;
  sheetTitle?: string;
  onSelectSheet?: (sheet: WorkbookSheet) => void;
  reading?: OfficeReading;
  rulerMark?: OverviewRulerMark;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
  onOpen?: () => void;
  onServiceMissing?: (missing: boolean) => void;
}

interface PreviewRequest {
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  source?: OfficeDocumentPreviewProps['source'];
  sheet?: WorkbookSheet;
  attempt: number;
}

// Read the sheet directory from the same immutable bytes as the pages. Saved
// indexes can be stale after a rename, a reordered tab or an unsaved edit.
function useWorkbook(request: PreviewRequest, sheetId?: string, sheetTitle?: string) {
  const [loaded, setLoaded] = useState<{ request: PreviewRequest; book?: WorkbookInfo }>();
  const spreadsheet = attachmentOfficeFormat(request.attachment) === 'xlsx';
  useEffect(() => {
    if (!spreadsheet) return;
    let current = true;
    const { attachment, source } = request;
    const content = source ? source.content : loadDocumentContent(attachment);
    void Promise.all([import('../lib/office-workbook'), content]).then(([{ workbookInfo }, bytes]) =>
      current && bytes ? workbookInfo(bytes) : undefined
    ).then(book => {
      if (current) setLoaded({ request, book });
    }).catch(() => {
      // Leave the original file readable when its sheet directory is unsupported.
      if (current) setLoaded({ request });
    });
    return () => { current = false; };
  }, [request, spreadsheet]);
  const book = loaded?.request === request ? loaded.book : undefined;
  const selected = book?.sheets.find(item => item.id === sheetId)
    ?? book?.sheets.find(item => item.title === sheetTitle) ?? book?.active;
  const sheet = book?.needsActivation || selected !== book?.active ? selected : undefined;
  return { book, selected, sheet, pending: spreadsheet && loaded?.request !== request };
}

function waitForPage(root: HTMLElement, page: number, signal: AbortSignal): Promise<HTMLElement> {
  return waitForPaint(root, signal, () => root.querySelector<HTMLElement>(`[data-pdf-page][data-page="${page}"]`));
}

function waitForPaint<T>(root: HTMLElement, signal: AbortSignal, read: () => T | null): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let frame = 0;
    const observer = new MutationObserver(schedule);
    const timeout = setTimeout(() => finish(new Error('Document reading page is unavailable')), 15_000);
    function finish(error?: unknown, result?: T) {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve(result!);
    }
    function aborted() { finish(signal.reason); }
    function check() {
      frame = 0;
      const value = read();
      if (value) finish(undefined, value);
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(check); }
    signal.addEventListener('abort', aborted, { once: true });
    observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
    check();
  });
}

/** The document engine converts its own immutable DOCX revision to pages.
 * PDF.js supplies bounded page painting and a selectable text layer; this
 * component never reconstructs document styles from an extracted text copy. */
export default function OfficeDocumentPreview({ projectId, nodeId, attachment, markOwner, canMark, highlights, source, reading,
  sheetId, sheetTitle, onSelectSheet, slides, rulerMark, onRulerMarkHandled, onOpen, onServiceMissing }: OfficeDocumentPreviewProps) {
  const t = useT();
  const activeProject = useProjects(state => state.activeId);
  const root = useRef<HTMLDivElement>(null);
  useNativeReading(root, nodeId, attachment.id, '[data-pdf-reading] .tdag-textlayer,[data-office-text-preview]',
    !attachment.documentFrozen);
  const navigation = useRef<AbortController | null>(null);
  const handled = useRef(onRulerMarkHandled);
  handled.current = onRulerMarkHandled;
  const currentAttachment = useRef(attachment);
  currentAttachment.current = attachment;
  const generation = useSyncExternalStore(subscribeDocumentMode, documentModeVersion);
  const [retry, setRetry] = useState(0);
  const [jump, setJump] = useState<OverviewRulerMark>();
  const accessId = source?.access.id, accessToken = source?.access.clientToken, sourceRevision = source?.revision;
  const embeddedOrigin = source?.access.embeddedOrigin;
  const native = source?.access.native;
  const draftContent = source?.content;
  const fileRequest = useMemo<PreviewRequest>(() => ({ projectId, nodeId, attachment, attempt: retry,
    source: accessId && accessToken && sourceRevision ? { access: { id: accessId, clientToken: accessToken, embeddedOrigin, native },
      revision: sourceRevision, content: draftContent } : undefined,
    // Highlight metadata and freeze flags do not change the immutable file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [projectId, nodeId, attachment.id, attachment.name, attachment.content, attachment.contentInVault, attachment.contentVaultId,
    attachment.editedDocxContent, attachment.editedDocxRevision, attachment.nodeFileRevision,
    accessId, accessToken, embeddedOrigin, native, sourceRevision, draftContent, retry, generation]);
  const { book, selected, sheet, pending } = useWorkbook(fileRequest, sheetId, sheetTitle);
  const [localSlides] = useState(() => !slides && attachmentOfficeFormat(attachment) === 'pptx' ? new SlidePosition() : undefined);
  useEffect(() => {
    if (selected && sheetTitle && (selected.id !== sheetId || selected.title !== sheetTitle)) onSelectSheet?.(selected);
  }, [selected, sheetId, sheetTitle, onSelectSheet]);
  const request = useMemo(() => sheet ? { ...fileRequest, sheet } : fileRequest, [fileRequest, sheet]);
  const requested = useRef(request);
  requested.current = request;
  const [loaded, setLoaded] = useState<{ request: PreviewRequest; attachment: Attachment }>();
  const [failure, setFailure] = useState<PreviewRequest>();
  const [navigationFailure, setNavigationFailure] = useState<PreviewRequest>();
  // Invalidate during render, before effects run. A new highlight index may
  // never navigate the previous revision's still-mounted PDF text layer.
  const expectedRevision = request.source && (sheet ? `${request.source.revision}:sheet:${sheet.id}` : request.source.revision);
  const projection = pending ? undefined : loaded?.request === request && (!expectedRevision || loaded.attachment.pdfFileRevision === expectedRevision)
    ? loaded.attachment : peekOfficeReading(request);
  // After reflow, only show annotations linked to the displayed revision.
  const anchors = reading?.anchorsByPage;
  const revision = projection?.pdfFileRevision;
  const draftMarks = useSyncExternalStore(subscribeDocxHighlights, () => source && draftDocxHighlights(markOwner ?? attachment));
  // The draft index publishes an override only when the native marks change.
  // An empty override means the editor removed every highlight.
  const fileHighlights = draftMarks ?? (markOwner ?? attachment).documentHighlights;
  const nativeMarks = useMemo(() => fileHighlights?.length
    ? nativeDocumentMarks({ id: attachment.id, documentHighlights: fileHighlights }) : [], [attachment.id, fileHighlights]);
  // The generated PDF stays immutable. The canvas owns one independent
  // set of marks per source revision, including an assembled draft.
  const updateMarks = (marks: PdfAnnotation[]) => {
    const projects = useProjects.getState();
    if (!revision || !canMark || !markOwner || markOwner.documentFrozen || projects.switching
      || (projects.activeId ?? 'default') !== projectId || requested.current !== request) return;
    const state = useStore.getState();
    const current = state.nodes.find(n => n.id === nodeId)?.data.attachments?.find(file => file.id === markOwner.id);
    if (current !== markOwner) return;
    const next = { ...current.officeReadingMarks };
    if (marks.length) next[revision] = marks;
    else delete next[revision];
    state.pushHistory();
    state.setAttachmentData(nodeId, current.id, { officeReadingMarks: Object.keys(next).length ? next : undefined });
    state.pushHistory();
  };
  const anchorsByPage = useMemo(() => anchors && revision ? new Map(Array.from(anchors, ([page, entries]) =>
    [page, entries.filter(entry => !entry.docxRevision || entry.docxRevision === revision)])) : undefined, [anchors, revision]);
  const failed = failure === request;
  // A retained draft has no interchangeable text copy. Only show text from
  // this saved package, never an older revision or a body-only historical edit.
  const revised = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt) || attachment.editedDocxContent !== undefined;
  const readingText = failed && !source && !sheet ? (revised ? attachment.editedText : attachment.extractedText) : undefined;
  const navigationFailed = navigationFailure === request;
  useLayoutEffect(() => {
    navigation.current?.abort();
    navigation.current = null;
    return () => navigation.current?.abort();
  }, [request]);
  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadOfficeReading(request, signal).then(attachment => {
      if (signal.aborted || requested.current !== request) return;
      setLoaded({ request, attachment });
      onServiceMissing?.(false);
    }).catch(error => {
      if (signal.aborted || requested.current !== request) return;
      setFailure(request);
      // A conversion failure alone says nothing about editing availability.
      onServiceMissing?.(error instanceof OfficeDocumentError && error.code === 'document_service_not_configured');
    });
    return () => controller.abort();
  }, [request, pending, onServiceMissing]);
  useEffect(() => { setJump(rulerMark); }, [rulerMark]);
  useLayoutEffect(() => {
    if (root.current) return registerDocxRulerHost(root.current, mark => setJump({ ...mark }));
  }, []);
  useEffect(() => {
    const host = root.current;
    if (!projection || !host || !jump || jump.attachmentId !== attachment.id || !(jump.documentMarkId || jump.section)) return;
    const controller = new AbortController();
    navigation.current = controller;
    const { signal } = controller;
    const current = () => !signal.aborted && requested.current === request;
    const assertCurrent = () => { if (!current()) throw new DOMException('Document reading source changed', 'AbortError'); };
    const file = currentAttachment.current;
    const mark = jump.section ? { text: jump.section.line, prefix: jump.section.before, suffix: jump.section.after, fraction: jump.fraction }
      : jump.chapter ? file.docxChapters?.find(item => item.id === jump.documentMarkId)
      : (draftDocxHighlights(file) ?? file.documentHighlights)?.find(item => item.id === jump.documentMarkId)
        ?? { text: jump.text, fraction: jump.fraction };
    const resource = acquirePdfDocument(pdfDocumentKey(activeProject, nodeId, projection.id), projection);
    const reveal = async () => {
      const { doc } = await resource.promise;
      assertCurrent();
      const location = mark && await locateOfficePreviewHighlight(doc, mark, signal, jump?.section?.offset);
      assertCurrent();
      if (!location) throw new Error('Document passage is unavailable');
      const page = await waitForPage(host, location.page, signal);
      assertCurrent();
      const scroller = host.querySelector<HTMLElement>('.pdf-page-viewport');
      if (!scroller) throw new Error('Document viewport is unavailable');
      revealHighlight(scroller, page);
      const range = await waitForPaint<Range>(page, signal, () => {
        const layer = page.querySelector<HTMLElement>('.tdag-textlayer');
        return layer ? officePreviewTextRange(layer, location as OfficePreviewLocation) : null;
      });
      assertCurrent();
      revealHighlight(scroller, range);
    };
    setNavigationFailure(undefined);
    void reveal().catch(() => { if (current()) setNavigationFailure(request); }).finally(() => {
      releasePdfDocument(resource);
      if (!current()) return;
      handled.current?.(jump);
      setJump(current => current === jump ? undefined : current);
    });
    return () => { controller.abort(); if (navigation.current === controller) navigation.current = null; };
  }, [request, projection, activeProject, nodeId, attachment.id, jump]);
  const cancelNavigation = () => {
    navigation.current?.abort();
    if (jump) handled.current?.(jump);
    setJump(undefined);
  };
  return <div ref={root} className="office-document-preview" data-office-preview={attachment.id}
    data-office-preview-revision={projection?.pdfFileRevision}
    aria-busy={!projection && !failed} onPointerDownCapture={cancelNavigation} onWheelCapture={cancelNavigation}
    onKeyDownCapture={cancelNavigation} onDoubleClickCapture={event => {
      event.stopPropagation();
      if (!reading && !event.currentTarget.querySelector('[data-office-ink][aria-pressed="true"]')
        && !(event.target instanceof Element && event.target.closest('button, a, .pdf-navigation, .office-sheet-tabs'))) onOpen?.();
    }}>
    {projection ? <PdfDocumentView key={projection.pdfFileRevision} nodeId={nodeId} attachment={projection} compact readOnly slides={slides ?? localSlides}
      pageInk={markOwner && revision ? { marks: markOwner.officeReadingMarks?.[revision], nativeMarks,
        highlights, onLocateNative: setJump,
        onChange: canMark && !markOwner.documentFrozen ? updateMarks : undefined } : undefined}
      readerSelection={reading?.selection && { ...reading.selection,
        pages: reading.selection.revision === revision ? reading.selection.pages : undefined }}
      anchorsByPage={anchorsByPage} activeThreadId={reading?.activeThreadId} onAnchorClick={reading?.onAnchorClick} />
      : <div data-type-surface="material-control" data-node-control className="office-document-preview-state text-control text-ink-muted" role={failed ? 'alert' : 'status'}>
        {failed ? <><span>{t(readingText ? 'officeDocument.previewText' : 'officeDocument.previewFailed')}</span><button type="button" data-office-preview-retry
          onClick={() => setRetry(value => value + 1)}><RefreshCw size={15} />{t('officeDocument.retryPreview')}</button></>
          : <><Loader2 size={16} className="animate-spin" />{t('officeDocument.previewLoading')}</>}
      </div>}
    {readingText && <div className="office-document-preview-text text-body text-ink" data-office-text-preview data-cursor="text">{readingText}</div>}
    {navigationFailed && <p data-type-surface="material-control" data-node-control role="status" className="office-document-preview-notice text-control text-ink-muted">{t('officeDocument.previewLocateFailed')}</p>}
    {book && book.sheets.length > 1 && selected && onSelectSheet && <OfficeSheetTabs sheets={book.sheets} activeId={selected.id}
      onSelect={id => {
        const next = book.sheets.find(item => item.id === id);
        if (!next || next === selected) return;
        reading?.selection?.dismiss();
        onSelectSheet(next);
      }} />}
  </div>;
}
