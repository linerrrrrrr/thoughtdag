import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { Attachment, PdfAnnotation } from '../types';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { useProjects } from '../store/projects';
import { useI18n, useT } from '../i18n';
import { loadDocumentContent } from '../lib/attachment-vault';
import { diskStorageNamespace } from '../lib/disk-storage';
import { browserNamespace } from '../lib/managed-document-file';
import { openOfficeDocument } from '../lib/office-document-client';
import { loadOfficePreview, officePreviewAttachment, type OfficePreviewSource } from '../lib/office-document-preview';
import { acquirePdfDocument, pdfDocumentKey, releasePdfDocument } from '../lib/pdf-document-cache';
import { locateOfficePreviewHighlight, officePreviewTextRange, type OfficePreviewLocation } from '../lib/office-preview-navigation';
import { draftDocxHighlights } from '../lib/docx-highlight-drafts';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import { revealHighlight } from '../lib/highlight-navigation';
import PdfDocumentView from './PdfDocumentView';
import './OfficeDocumentPreview.css';

export interface OfficeReading {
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
  /** Omit for the committed file; provide only an immutable retained draft. */
  source?: OfficePreviewSource;
  reading?: OfficeReading;
  rulerMark?: OverviewRulerMark;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
  onOpen?: () => void;
}

interface PreviewRequest {
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  source?: OfficePreviewSource;
  attempt: number;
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
export default function OfficeDocumentPreview({ projectId, nodeId, attachment, source, reading,
  rulerMark, onRulerMarkHandled, onOpen }: OfficeDocumentPreviewProps) {
  const t = useT();
  const activeProject = useProjects(state => state.activeId);
  const root = useRef<HTMLDivElement>(null);
  const navigation = useRef<AbortController | null>(null);
  const handled = useRef(onRulerMarkHandled);
  handled.current = onRulerMarkHandled;
  const currentAttachment = useRef(attachment);
  currentAttachment.current = attachment;
  const [retry, setRetry] = useState(0);
  const [jump, setJump] = useState<OverviewRulerMark>();
  const accessId = source?.access.id, accessToken = source?.access.clientToken, sourceRevision = source?.revision;
  const embeddedOrigin = source?.access.embeddedOrigin;
  const native = source?.access.native;
  const request = useMemo<PreviewRequest>(() => ({ projectId, nodeId, attachment, attempt: retry,
    source: accessId && accessToken && sourceRevision ? { access: { id: accessId, clientToken: accessToken, embeddedOrigin, native }, revision: sourceRevision } : undefined,
    // Highlight metadata and freeze flags do not change the immutable file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [projectId, nodeId, attachment.id, attachment.name, attachment.content, attachment.contentInVault, attachment.contentVaultId,
    attachment.editedDocxContent, attachment.editedDocxRevision, accessId, accessToken, embeddedOrigin, native, sourceRevision, retry]);
  const requested = useRef(request);
  requested.current = request;
  const [loaded, setLoaded] = useState<{ request: PreviewRequest; attachment: Attachment }>();
  const [failure, setFailure] = useState<PreviewRequest>();
  const [navigationFailure, setNavigationFailure] = useState<PreviewRequest>();
  // Invalidate during render, before effects run. A new highlight index may
  // never navigate the previous revision's still-mounted PDF text layer.
  const projection = loaded?.request === request && (!request.source || loaded.attachment.pdfFileRevision === request.source.revision)
    ? loaded.attachment : undefined;
  // A reflow invalidates page geometry. Retain the original quote in its
  // question but never paint a stale highlight on an unrelated passage.
  const anchors = reading?.anchorsByPage;
  const revision = projection?.pdfFileRevision;
  const anchorsByPage = useMemo(() => anchors && revision ? new Map(Array.from(anchors, ([page, entries]) =>
    [page, entries.filter(entry => !entry.docxRevision || entry.docxRevision === revision)])) : undefined, [anchors, revision]);
  const failed = failure === request;
  // A retained draft has no interchangeable text copy. Only show text from
  // this saved package, never an older revision or a body-only historical edit.
  const revised = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt) || attachment.editedDocxContent !== undefined;
  const readingText = failed && !source ? (revised ? attachment.editedText : attachment.extractedText) : undefined;
  const navigationFailed = navigationFailure === request;
  useLayoutEffect(() => {
    navigation.current?.abort();
    navigation.current = null;
    return () => navigation.current?.abort();
  }, [request]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { attachment: file, projectId, nodeId } = request;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (requested.current !== request) throw new DOMException('Document reading source changed', 'AbortError');
    };
    const load = async () => {
      let reading: OfficePreviewSource;
      if (request.source) reading = request.source;
      else {
        const content = await loadDocumentContent(file);
        assertCurrent();
        if (!content) throw new Error('Document bytes are unavailable');
        const session = await openOfficeDocument({
          scope: { projectId, nodeId, attachmentId: file.id,
            namespace: diskStorageNamespace() === 'browser' ? browserNamespace() : diskStorageNamespace() },
          name: file.name, content, mode: 'view', previewOnly: true, lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en',
        }, signal);
        reading = { access: session, revision: session.baseRevision };
      }
      assertCurrent();
      const bytes = await loadOfficePreview(reading, signal);
      assertCurrent();
      setLoaded({ request, attachment: officePreviewAttachment(file, reading.revision, bytes) });
    };
    void load().catch(() => { if (!signal.aborted && requested.current === request) setFailure(request); });
    return () => controller.abort();
  }, [request]);
  useEffect(() => { setJump(rulerMark); }, [rulerMark]);
  useLayoutEffect(() => {
    if (root.current) return registerDocxRulerHost(root.current, mark => setJump({ ...mark }));
  }, []);
  useEffect(() => {
    const host = root.current;
    if (!projection || !host || !jump || jump.attachmentId !== attachment.id || !jump.documentMarkId) return;
    const controller = new AbortController();
    navigation.current = controller;
    const { signal } = controller;
    const current = () => !signal.aborted && requested.current === request;
    const assertCurrent = () => { if (!current()) throw new DOMException('Document reading source changed', 'AbortError'); };
    const file = currentAttachment.current;
    const mark = jump.chapter ? file.docxChapters?.find(item => item.id === jump.documentMarkId)
      : (draftDocxHighlights(file) ?? file.documentHighlights)?.find(item => item.id === jump.documentMarkId)
        ?? { text: jump.text, fraction: jump.fraction };
    const resource = acquirePdfDocument(pdfDocumentKey(activeProject, nodeId, projection.id), projection);
    const reveal = async () => {
      const { doc } = await resource.promise;
      assertCurrent();
      const location = mark && await locateOfficePreviewHighlight(doc, mark, signal);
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
      if (!reading) onOpen?.();
    }}>
    {projection ? <PdfDocumentView key={projection.pdfFileRevision} nodeId={nodeId} attachment={projection} compact readOnly
      anchorsByPage={anchorsByPage} activeThreadId={reading?.activeThreadId} onAnchorClick={reading?.onAnchorClick} />
      : <div className="office-document-preview-state text-control text-ink-muted" role={failed ? 'alert' : 'status'}>
        {failed ? <><span>{t(readingText ? 'officeDocument.previewText' : 'officeDocument.previewFailed')}</span><button type="button" data-office-preview-retry
          onClick={() => setRetry(value => value + 1)}><RefreshCw size={15} />{t('officeDocument.retry')}</button></>
          : <><Loader2 size={16} className="animate-spin" />{t('officeDocument.previewLoading')}</>}
      </div>}
    {readingText && <div className="office-document-preview-text text-body text-ink" data-office-text-preview data-cursor="text">{readingText}</div>}
    {navigationFailed && <p role="status" className="office-document-preview-notice text-control text-ink-muted">{t('officeDocument.previewLocateFailed')}</p>}
  </div>;
}
