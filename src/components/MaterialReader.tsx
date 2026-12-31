import { appSettings } from '../lib/disk-storage';
import { prefersReducedMotion } from '../lib/motion';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { areaStyle, cropRegion, useRegionSelection, type ClipHandler } from '../lib/use-region-selection';
import { officeDocumentBoundaryRef } from '../lib/office-document-session';
import { captureEditorResizeEscape, measureOfficeReaderWidth } from '../lib/office-embedded';
import { defaultDocxPaper, validDocxPaper } from '../lib/docx-paper';
import { useSessionDraft } from '../lib/use-session-draft';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { focusComposerBackground } from '../lib/editor-focus';
import MarkdownViewportAnchor from './MarkdownViewportAnchor';
import { AttachmentImage } from './AttachmentMenu';
import { useMarkdownDraft, useMarkdownEditSurface } from '../lib/use-markdown-draft';
import { getNodeNameSource } from '../lib/node-display-name';
import { markdownLabel } from '../lib/ruler-chapters';
import { canHighlightConversation, canHighlightText, useTextHighlighter } from '../lib/use-text-highlighter';
import { attachmentHighlights, conversationHighlights, highlightFoundIn, visibleHighlights } from '../lib/highlight-match';
import { instructionId, questionPassages } from '../lib/question-passages';
import { useProjects } from '../store/projects';
import { BookOpenText, ChevronDown, ChevronRight, Copy, Crosshair, ExternalLink, LocateFixed, Loader2, Maximize2, MessagesSquare, Minimize2, ScanText, Send, X, ZoomIn, ZoomOut } from 'lucide-react';
import { fileIconFor, nodeKindIcons } from '../lib/content-icons';
import { isRunnableKind, type Attachment, type ThoughtNode } from '../types';
import { useStore } from '../store';
import { confirmDialog, useUiStore, toast } from '../lib/ui-store';
import { useModels } from '../lib/use-models';
import { isContentKind, recognitionPageCount, recognizePdfPages, spawnContentNode, extractImage } from '../lib/content';
import { effectiveNodeGeometry } from '../lib/node-geometry';
import { isStructuralEdge } from '../lib/graph';
import { AnswerMarkdown, Markdown } from './Markdown';
import { AnswerWorkSummary, StreamingAnswer } from './ui/AgentActivityView';
import { activeAgentActivity } from '../lib/agent-activity';
import { generateId, isImeComposing } from '../utils';
import { useT, fmt } from '../i18n';
import { isViewerMode } from '../lib/viewer';
import { HtmlMaterialView } from './HtmlMaterialView';
import { webSourceUrl } from '../lib/html-material';
import { revealHtmlHighlight } from '../lib/html-highlights';
import { isHtmlFile } from '../lib/attachments';
import { NotebookView } from './NotebookView';
import { isNotebook } from '../lib/notebook';
import { attachmentOfficeFormat, hasNativeOfficeSource, isOfficeDocument } from '../lib/office-formats';
import { canExpandReader, documentCopyText, isEditableDocument } from '../lib/document-copy';
import DocumentRichBody from './DocumentRichBody';
import { StreamingFileText } from './FileTextPreview';
import { previewTextParts, useFileEditPreview } from '../lib/document-edit-preview';
import DocumentActionsMenu from './DocumentActionsMenu';
import DocumentOriginalButton from './DocumentOriginalButton';
import FileIdentity, { FileName } from './FileIdentity';
import { fileSizeLabel } from '../lib/file-identity';
import './MaterialReaderHeader.css';
import DocumentFreezeButton from './DocumentFreezeButton';
import { StructureEntry } from './StructureEntry';
import ReadingRuler from './structure/ReadingRuler';
import SearchToggles from './ui/SearchToggles';
import './ReaderQuestions.css';
import HighlighterButton from './ui/HighlighterButton';
import ReaderHighlightMenu, { type ReaderHighlightEntry } from './ReaderHighlightMenu';
import { MessageCopyButton, ResponseVersions } from './ui/ResponseActions';
import { copyText } from '../lib/export';
import { readerDockGeometry, READER_MIN_WIDTH, READER_STRIP_WIDTH, DOCK_MIN_WINDOW, type ReaderDock } from '../lib/reader-dock';
import { clampPanelWidth, DEFAULT_NODE_WIDTH } from '../lib/constants';
import { screenToUi, uiToScreen, uiViewport } from '../lib/ui-scale';
import { findHighlightedPassage, findSectionRange, revealHighlight, revealMountedPdfHighlight } from '../lib/highlight-navigation';
import { indexRulerHeadings } from '../lib/ruler-heading-navigation';
import { findRichHighlightRange } from '../lib/document-highlights';
import { readPdfTextSelection, type PageSelection } from '../lib/pdf-text-selection';
import { ReadingEntry, ReadingPopover } from './ReadingTools';
import VideoMaterial from './VideoMaterial';
import { canTrackReading, readingSource } from '../lib/reading/sources';
import { lastPassage, recordKey } from '../lib/reading/model';
import { readingRange } from '../lib/reading/range';
import { readingKey, useReadingMode, useReadingGestures, useNativeReading } from '../lib/reading/use-reading';
import { videoType } from '../lib/video';
import type { OfficeReading } from './OfficeDocumentPreview';
import './ReaderContent.css';

// The reader shows original files and extracted text. Clips keep the source
// location, and existing discussions continue on their canvas nodes.

const OfficeDocumentEditor = lazy(() => import('./OfficeDocumentEditor'));
const PdfDocumentView = lazy(() => import('./PdfDocumentView'));
const PdfHistoryEntry = lazy(() => import('./pdf-reading/History').then(m => ({ default: m.HistoryEntry })));

const PAGE_MARK_SPLIT = /<!--\s*tdag-page:(\d+)\s*-->/;

function readerVersion(data: ThoughtNode['data']) {
  return data.livePromptVersion ?? data.promptVersions?.[data.responseIndex] ?? data.responseIndex;
}

/** Split the extracted copy on page markers so each section knows its page. */
function splitByPageMarks(text: string) {
  const sections: { page: number | null; md: string; offset: number }[] = [];
  let offset = 0, page: number | null = null;
  for (const mark of text.matchAll(new RegExp(PAGE_MARK_SPLIT, 'g'))) {
    const md = text.slice(offset, mark.index);
    if (page !== null || md.trim()) sections.push({ page, md, offset });
    page = Number(mark[1]);
    offset = mark.index + mark[0].length;
  }
  sections.push({ page, md: text.slice(offset), offset });
  return sections;
}

// Where you were in each material, per session — reopening finds your place.
const scrollMemory = new Map<string, number>();

/** A material's name as the reader's header and its material switcher show it. */
function materialTitle(n: ThoughtNode, markdownFallback: string): string {
  const d = n.data;
  if (d.stepKind === 'markdown') return getNodeNameSource(d, markdownFallback, markdownLabel);
  const pdf = d.attachments?.find((a) => a.type === 'application/pdf');
  if (pdf?.name) return pdf.name;
  if (d.stepKind === 'link') return d.linkTitle || d.linkUrl || '';
  return d.attachments?.[0]?.name || d.question.split('\n')[0].replace(/^#+\s*/, '') || '…';
}

/** Material bodies and legacy conversation nodes carrying a PDF. */
const isReadable = (n: ThoughtNode): boolean =>
  (n.data.stepKind === 'file' && !!n.data.attachments?.length) || n.data.stepKind === 'link' || (n.data.stepKind === 'markdown' && !n.data.mindMap)
  || (!n.data.stepKind && (n.data.attachments ?? []).some((a) => a.type === 'application/pdf'));

export default function MaterialReader({ onLocate, detailsOpen = false }: { onLocate: (id: string) => void; detailsOpen?: boolean }) {
  const projectId = useProjects(s => s.activeId);
  const readerNodeId = useUiStore((s) => s.readerNodeId);
  const readerAttachmentId = useUiStore((s) => s.readerAttachmentId);
  const conversationTurn = useUiStore(s => s.readerConversationTurn);
  const node = useStore((s) => (readerNodeId ? s.nodes.find((n) => n.id === readerNodeId && !n.data.mindMap) : undefined));
  const mode = useUiStore(s => s.readerMode);
  const preferredWidth = useUiStore(s => s.readerWidth);
  const detailsWidth = useUiStore(s => detailsOpen ? s.panelWidth : 0);
  const [windowWidth, setWindowWidth] = useState(() => uiViewport().width);
  useEffect(() => {
    const measure = () => setWindowWidth(uiViewport().width);
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const files = node?.data.attachments;
  const bodyOnly = !!conversationTurn || (readerAttachmentId === '' && !!files?.length
    && (node?.data.stepKind === 'markdown' || node?.data.stepKind === 'link'));
  const attachment = bodyOnly ? undefined : files?.find(att => att.id === readerAttachmentId) ?? files?.find(isEditableDocument);
  const readingFile = attachment ?? (node?.data.stepKind === 'file' && !bodyOnly ? files?.[0] : undefined);
  // Keep the saved preference for other materials. Narrow windows still use the overlay.
  const dock = readerDockGeometry(windowWidth, !!node && (mode === 'dock' || !canExpandReader(readingFile)), preferredWidth,
    detailsOpen ? clampPanelWidth(detailsWidth, windowWidth) : 0);
  const selectedNodeId = useStore(s => s.selectedNodeId);
  const previousSelection = useRef(selectedNodeId);
  useEffect(() => {
    // An explicit reading destination lasts until the next canvas selection.
    if (previousSelection.current === selectedNodeId) return;
    previousSelection.current = selectedNodeId;
    if (!dock.docked || !selectedNodeId) return;
    const { nodes, edges } = useStore.getState();
    const selected = nodes.find(item => item.id === selectedNodeId);
    if (!selected) return;
    const ui = useUiStore.getState();
    const kind = selected.data.stepKind;
    if (kind === 'file' || kind === 'link') {
      // Native documents move their editor only through the explicit reading entry.
      if (kind === 'file' && (!isReadable(selected) || selected.data.attachments?.some(hasNativeOfficeSource))) return;
      if (ui.readerNodeId !== selected.id) ui.setReaderNodeId(selected.id);
      return;
    }
    const anchor = selected.data.anchor;
    if (!anchor?.page) return;
    const grownFrom = edges.find(edge => edge.target === selected.id && isStructuralEdge(edge)
      && nodes.some(item => item.id === edge.source && ['file', 'link', 'markdown'].includes(item.data.stepKind ?? '')))?.source;
    const clippedFrom = anchor.attId ? nodes.find(item => item.data.attachments?.some(att => att.id === anchor.attId))?.id : undefined;
    const material = clippedFrom ?? grownFrom;
    if (material) ui.setReaderNodeId(material, { page: anchor.page, attachmentId: anchor.attId, officeTarget: anchor.officeTarget });
  }, [dock.docked, selectedNodeId]);
  useEffect(() => {
    // The canvas can lose the node or its last file while reading.
    if (readerNodeId && (!node || (node.data.stepKind === 'file' && !isReadable(node)))) useUiStore.getState().setReaderNodeId(null);
  }, [readerNodeId, node]);
  if (!node) return null;
  return <ReaderOverlay key={JSON.stringify([projectId, node.id, attachment?.id, bodyOnly, conversationTurn])} node={node} onLocate={onLocate}
    dock={dock} activeAttachment={attachment} conversationTurn={conversationTurn} bodyOnly={bodyOnly} />;
}

type ExportReaderBody = { extra: string; fileId?: string; fileHtml?: string; imageSrc?: string; original?: boolean; textHtml?: string; relatedQuestions?: ThoughtNode[] };
type SelectionGeometry = Pick<NonNullable<ThoughtNode['data']['anchor']>, 'rects' | 'additionalPages' | 'docxRevision'>;

// Keep the first material on its native reading surface. Saved annotations,
// alternate text and additional attachments remain available in the same sheet.
export function CanvasExportReader({ node, body, dock, relatedQuestions }: { node: ThoughtNode; body: string; dock: ReaderDock; relatedQuestions?: ThoughtNode[] }) {
  const att = node.data.stepKind === 'file' ? node.data.attachments?.[0] : undefined;
  const content: ExportReaderBody = { extra: body, relatedQuestions };
  if (att && body) {
    const template = document.createElement('template');
    template.innerHTML = body;
    const file = template.content.querySelector<HTMLElement>('[data-reading-file="' + CSS.escape(att.id) + '"]');
    if (file) {
      const section = file.closest('.reading-attachment')!;
      const image = att.type.startsWith('image/') ? file.querySelector('img') : null;
      if (image?.getAttribute('src')) {
        content.imageSrc = image.getAttribute('src')!;
        image.remove();
      }
      content.original = !!(content.imageSrc || file.querySelector('[data-notebook], .pdf-sheet, .document-page'));
      content.fileId = att.id;
      content.fileHtml = file.innerHTML;
      file.remove();
      section.querySelector('[data-file-header]')?.remove();
      section.replaceWith(...section.childNodes);
      content.extra = template.innerHTML;
    }
  } else if (body && (node.data.stepKind === 'markdown' || !node.data.stepKind)) {
    const template = document.createElement('template');
    template.innerHTML = body;
    const primary = template.content.querySelector(node.data.stepKind === 'markdown' ? '[data-reading-primary]' : '[data-reading-answer]');
    if (primary) {
      primary.classList.add('markdown-body', 'text-body', 'text-ink');
      primary.setAttribute('data-reader-highlight-content', '');
      content.textHtml = primary.outerHTML;
      primary.remove();
      content.extra = template.innerHTML;
    }
  }
  const markdownBody = node.data.stepKind === 'markdown';
  return <ReaderOverlay node={node} onLocate={() => {}} dock={dock} bodyOnly={markdownBody}
    activeAttachment={att} conversationTurn={node.data.stepKind ? undefined : 'response'} exportBody={content} />;
}

function ReaderOverlay({ node, onLocate, dock, activeAttachment, conversationTurn, bodyOnly, exportBody }: { node: ThoughtNode; onLocate: (id: string) => void; dock: ReaderDock; activeAttachment?: Attachment; conversationTurn?: 'question' | 'response'; bodyOnly: boolean; exportBody?: ExportReaderBody }) {
  const t = useT();
  const projectId = useProjects(s => s.activeId) ?? 'default';
  const version = conversationTurn && readerVersion(node.data);
  const draftPrefix = `reader:${JSON.stringify([projectId, node.id, activeAttachment?.id, bodyOnly, conversationTurn, version])}`;
  const layerRef = useRef<HTMLDivElement>(null);
  const officeFrameRef = useMemo(() => ({ get current() { return officeDocumentBoundaryRef(layerRef).current; } }), []);
  const data = node.data;
  const documentAttachment = activeAttachment && isEditableDocument(activeAttachment) ? activeAttachment : undefined;
  const editableAttachment = documentAttachment && isOfficeDocument(documentAttachment) ? documentAttachment : undefined;
  const [readDocumentCopy, setReadDocumentCopy] = useState(false);
  const [documentActions, setDocumentActions] = useState<HTMLDivElement | null>(null);
  const [documentStatus, setDocumentStatus] = useState<HTMLSpanElement | null>(null);
  const documentMenuRef = useRef<HTMLButtonElement>(null);
  const [readingHistoryOpen, setReadingHistoryOpen] = useState(false);
  const [documentVisit, setDocumentVisit] = useState(0);
  const nativeOffice = !readDocumentCopy && editableAttachment && hasNativeOfficeSource(editableAttachment) ? editableAttachment : undefined;
  // Three faces, one body (lib/reader-dock decides which): the full-screen
  // overlay; the column docked on the canvas's left, where the canvas and
  // the node panel stay live beside the text; and, when not even the
  // narrowest column fits, a strip that keeps the material's name. Reading
  // a discussion in the dock preserves the canvas selection and camera.
  const [expandedForJump, setExpandedForJump] = useState(false);
  const docked = dock.docked && !(expandedForJump && dock.collapsed);
  const collapsed = docked && dock.collapsed;
  const resizeHandle = useRef<HTMLDivElement>(null);
  // Fit belongs to this open material. Only a completed drag changes the
  // saved preference, which remains available for a second double-click.
  const [fittedWidth, setFittedWidth] = useState<number>();
  const fitRequest = useRef(0);
  const dockWidth = Math.min(dock.maxWidth, fittedWidth ?? dock.width);
  const resizeDrag = useRef<{ pointerId: number; startX: number; width: number; preference: number; fitted?: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const finishResize = useCallback((commit: boolean, event?: React.PointerEvent) => {
    const drag = resizeDrag.current;
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    resizeDrag.current = null;
    setResizing(false);
    const handle = resizeHandle.current;
    if (handle?.hasPointerCapture(drag.pointerId)) handle.releasePointerCapture(drag.pointerId);
    const ui = useUiStore.getState();
    if (!commit) {
      setFittedWidth(drag.fitted);
      ui.setReaderWidth(drag.preference);
    } else if (ui.readerWidth !== drag.preference) appSettings.setItem('thoughtdag.readerWidth', String(ui.readerWidth));
  }, []);
  useDismissableLayer({ open: resizing, refs: [resizeHandle], priority: 10, dismissOnOutside: false,
    restoreFocus: false, onDismiss: () => finishResize(false) });
  useLayoutEffect(() => {
    if (!resizing || !docked || collapsed) return;
    const release = captureEditorResizeEscape(() => finishResize(false));
    return () => {
      release?.();
      // A folded or undocked reader removes the handle before it can
      // receive lostpointercapture. Never leave a drag active on return.
      finishResize(false);
    };
  }, [resizing, docked, collapsed, finishResize]);
  const onResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || resizeDrag.current) return;
    e.preventDefault();
    fitRequest.current++;
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeDrag.current = { pointerId: e.pointerId, startX: e.clientX, width: dockWidth, fitted: fittedWidth,
      preference: useUiStore.getState().readerWidth };
    setResizing(true);
  };
  const onResizePointerMove = (e: React.PointerEvent) => {
    const drag = resizeDrag.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const width = Math.round(drag.width + screenToUi(e.clientX - drag.startX));
    const next = Math.min(dock.maxWidth, Math.max(READER_MIN_WIDTH, width));
    if (next === dockWidth) return;
    setFittedWidth(undefined);
    useUiStore.getState().setReaderWidth(next);
  };
  const onResizeDoubleClick = async () => {
    if (fittedWidth !== undefined) return setFittedWidth(undefined);
    const handle = resizeHandle.current;
    if (!handle || dock.width >= dock.maxWidth) return;
    const request = ++fitRequest.current;
    const editor = officeFrameRef.current;
    const format = nativeOffice && attachmentOfficeFormat(nativeOffice);
    let width: number;
    if (format === 'docx') {
      const paper = validDocxPaper(nativeOffice?.docxPaper) ? nativeOffice.docxPaper : defaultDocxPaper;
      const measured = editor && await measureOfficeReaderWidth(editor);
      if (request !== fitRequest.current || handle !== resizeHandle.current || editor !== officeFrameRef.current) return;
      // Older editors and previews have no live measurements. Reserve room
      // for the rulers, scrollbars and paper margins at normal zoom.
      width = measured ? measured + 1 : Math.ceil(paper.width) + 84;
    } else if (format === 'xlsx' || format === 'pptx') {
      // Sheets and slides need a wider working area for the grid or filmstrip.
      width = 1120;
    } else {
      // The reading column caps the page and centers it between two gutters.
      const style = getComputedStyle(handle);
      width = parseFloat(style.getPropertyValue('--reader-page-width'))
        + 2 * parseFloat(style.getPropertyValue('--spacing-surface-inset')) + 16;
    }
    if (width > dock.width) setFittedWidth(width);
  };
  // the material switcher: every readable node on the canvas, this one marked
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ dismissOnFocusOutside: true, open: pickerOpen, refs: [pickerRef], onDismiss: () => setPickerOpen(false) });
  // Plain thought nodes carrying a PDF read as files too — the reading
  // loop belongs to the material, not to the node kind.
  const kind = conversationTurn ?? (activeAttachment || data.stepKind === 'file' || (!data.stepKind && (data.attachments ?? []).some((a) => a.type === 'application/pdf'))
    ? 'file' : data.stepKind === 'link' ? 'link' : 'markdown');
  const attachments = useMemo(() => bodyOnly ? [] : activeAttachment ? [activeAttachment] : data.attachments ?? [], [bodyOnly, activeAttachment, data.attachments]);
  const attachmentOptions = conversationTurn ? [] : data.attachments ?? [];
  const scrollKey = JSON.stringify([node.id, activeAttachment?.id, conversationTurn]);
  const pdfAtt = attachments.find((a) => a.type === 'application/pdf');
  const video = !exportBody && !isViewerMode ? attachments.find(a => videoType(a)) : undefined;
  // HTML material: original view renders the sanitized page(s), the text
  // view its extracted Markdown — the same dual channel PDFs use
  const htmlAtt = attachments.find(a => isHtmlFile(a) && a.content);
  // Notebook: original view draws its cells, outputs and figures; the text
  // view is the converted copy the model reads
  const nbAtt = attachments.find(isNotebook);
  // Link snapshots carry the same dual channel: the page HTML captured at
  // fetch time renders as the original view, `question` (the extracted
  // Markdown) stays the model channel.
  const linkHtml = kind === 'link' ? data.linkSnapshotHtml : undefined;
  const linkSource = kind === 'link' && data.linkUrl ? webSourceUrl(data.linkUrl) : null;
  // Image material reads as material too: the original view shows the
  // image itself (canvas cards only show it small), the text view its
  // vision companion. Image payloads are never vaulted — content is here.
  const imageAtts = useMemo(() => attachments.filter((a) => a.type.startsWith('image/')), [attachments]);
  const close = () => useUiStore.getState().setReaderNodeId(null);
  const [editingMarkdown, setEditingMarkdown] = useState(false);
  const markdownDraft = useMarkdownDraft(node.id, data.question);
  const bodyRef = useRef<HTMLDivElement>(null);
  const markdownActionsRef = useRef<HTMLDivElement>(null);
  const suspendMarkdown = () => setEditingMarkdown(false);
  const markdownEdit = useInlineEditDismiss({ active: editingMarkdown, ref: bodyRef, actionsRef: markdownActionsRef,
    onOutside: suspendMarkdown, onCancel: suspendMarkdown, restoreFocusRef: bodyRef });
  const saveMarkdown = () => { if (markdownDraft.save()) suspendMarkdown(); };

  // ── the readable copy for the text view ──
  const textSources = useMemo((): { text: string; attachmentId?: string; guidanceId?: string; heading?: string }[] => {
    if (kind === 'response') return [{ text: data.response }];
    if (kind === 'question') return questionPassages(data);
    if (documentAttachment) return [{ text: documentCopyText(documentAttachment), attachmentId: documentAttachment.id }];
    if (kind === 'file') {
      const textAtts = attachments.filter((a) => !a.type.startsWith('image/') && a.type !== 'application/pdf');
      // an HTML file's or a notebook's readable copy is its extracted text, never the source
      const parts = textAtts.map((a) => {
        const body = a.opaqueFile || isHtmlFile(a) || isNotebook(a) ? (a.extractedText ?? '') : a.content;
        return { text: body ?? '', attachmentId: a.id, heading: textAtts.length > 1 ? a.name : undefined };
      });
      // an image's readable copy is its extraction companion
      for (const a of attachments) {
        if (a.type.startsWith('image/') && a.extractedText?.trim()) parts.push({
          text: a.extractedText, attachmentId: a.id, heading: attachments.length > 1 ? a.name : undefined,
        });
      }
      return parts;
    }
    return [{ text: data.question }];
  }, [documentAttachment, kind, attachments, data]);
  const textBody = useMemo(() => textSources.map(part => part.text).join('\n\n'), [textSources]);
  const activity = kind === 'response' && !exportBody ? activeAgentActivity(data) : [];
  const stream = useFileEditPreview(projectId, node.id, attachments.length === 1 ? attachments[0].id : '');
  const previewParts = !documentAttachment ? previewTextParts(textBody, stream) : null;
  const { sections, bodyMarks } = useMemo(() => {
    const entries = new Map<string, ReaderHighlightEntry>();
    const highlights = visibleHighlights(data);
    const sections = textSources.flatMap(({ text, attachmentId, guidanceId, heading }) => {
      const marks = attachmentId ? attachmentHighlights(data, attachmentId)
        : conversationHighlights(highlights, conversationTurn ?? 'response', guidanceId);
      for (const mark of marks) {
        // An older node-scoped mark may belong to another attachment.
        if (attachmentId && !mark.attachmentId && !highlightFoundIn(text, mark.text, !!mark.codeBlock)) continue;
        entries.set(mark.id, { nodeId: node.id, mark, label: mark.attachmentId ? heading : undefined });
      }
      return splitByPageMarks(text).map((section, index) => ({ ...section, attachmentId, guidanceId, highlights: marks,
        heading: index === 0 ? heading : undefined }));
    });
    return { sections, bodyMarks: [...entries.values()] };
  }, [node.id, data, textSources, conversationTurn]);

  // ── PDF document + text-layer probe ──
  const [view, setView] = useState<'original' | 'text'>(documentAttachment
    ? (pdfAtt ? 'original' : 'text')
    : imageAtts.length || htmlAtt || nbAtt || linkHtml ? 'original' : 'text');
  const htmlOriginal = view === 'original' && !pdfAtt ? htmlAtt?.content || linkHtml : undefined;
  const [scriptOnly, setScriptOnly] = useState(false);
  // image view zoom: 1 = fit the column; beyond it the row scrolls sideways
  const [imgZoom, setImgZoom] = useState(1);
  // zoomed past the column, the mouse drags the picture around: horizontal
  // pan on the image row, vertical on the reader body — one grab, both axes
  const imgPanRef = useRef<HTMLDivElement>(null);
  const [imageCanPan, setImageCanPan] = useState(false);
  const [imagePanning, setImagePanning] = useState(false);
  const imagePan = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const docAtt = documentAttachment ?? htmlAtt;
  const selectionFile = nativeOffice ?? pdfAtt;
  // Store the selection geometry for clipping and select-first highlights.
  const [excerpt, setExcerpt] = useState<{
    text: string; range?: Range; page: number | null; x: number; y: number;
    attachmentId?: string; geometry?: SelectionGeometry;
    sourceVersion?: string | number; sourceText?: string; htmlSource?: string;
    pdfSelection?: { attachment: Attachment; pages: PageSelection[] };
  } | null>(null);
  const excerptRef = useRef<HTMLButtonElement>(null);
  const pdfPenRef = useRef<HTMLButtonElement>(null);

  const handleMouseUp = (event: React.MouseEvent) => {
    if (isViewerMode || editingMarkdown || clipMode || previewParts || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const officePreview = target?.closest<HTMLElement>('[data-office-preview-revision]');
    const docxRevision = officePreview?.dataset.officePreviewRevision;
    if (target?.closest('[data-reader-markdown-editor], [data-pdf-mode]')) return;
    if (nativeOffice && view === 'text' && (!docxRevision || officePreview?.dataset.officePreview !== nativeOffice.id
      || target?.closest('button, textarea'))) return;
    if (materialHighlighter.active) return materialHighlighter.markSelection(event);
    // A reading gesture only records contact with the passage. Do not enter
    // the excerpt workflow or put actions under the next pointer movement.
    if (guidedReading || video) return;
    window.setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed || !bodyRef.current) { setExcerpt(null); return; }
      const range = sel.getRangeAt(0);
      if (!bodyRef.current.contains(range.commonAncestorContainer)) return;
      // Read only glyphs from the selected revision, never page labels, editor
      // controls or a replacement projection mounted after the pointer event.
      if (officePreview && officePreview.dataset.officePreviewRevision !== docxRevision) return;
      const pdfPages = officePreview ? officePreview.querySelector<HTMLElement>('.pdf-document-pages')
        : pdfAtt && view === 'original' && bodyRef.current.querySelector<HTMLElement>('[data-pdf-document] .pdf-document-pages');
      if (officePreview && !pdfPages) return;
      if (pdfPages) {
        const pages = readPdfTextSelection(pdfPages, range);
        const text = pages.map(passage => passage.text).join('\n\n');
        if (!pages.length || text.length < 2) { setExcerpt(null); return; }
        const [first, ...rest] = pages;
        const additionalPages = rest.map(({ page, rects }) => ({ page, rects }));
        setExcerpt({ text, range: range.cloneRange(), page: first.page, x: event.clientX, y: event.clientY, attachmentId: docAtt?.id,
          pdfSelection: selectionFile ? { attachment: selectionFile, pages } : undefined,
          geometry: { rects: first.rects, ...(additionalPages.length && { additionalPages }), ...(docxRevision && { docxRevision }) } });
        return;
      }
      const raw = sel.toString();
      const text = (view === 'original' ? raw.replace(/\s+/g, ' ') : raw).trim();
      if (text.length < 2) return;
      const rect = range.getBoundingClientRect();
      const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
      const end = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
      const source = el?.closest<HTMLElement>('[data-reader-highlight-content]')?.dataset;
      const last = end?.closest<HTMLElement>('[data-reader-highlight-content]')?.dataset;
      if (source?.readingAttachment !== last?.readingAttachment || source?.promptGuidanceTurn !== last?.promptGuidanceTurn) return;
      const pageEl = el?.closest('[data-page]') as HTMLElement | null;
      const page = pageEl?.getAttribute('data-page');
      setExcerpt({ text, range: range.cloneRange(), attachmentId: source?.readingAttachment,
        sourceVersion: version, sourceText: view === 'text' && !conversationTurn ? textBody : undefined,
        page: page ? Number(page) : null, x: rect.left + rect.width / 2, y: rect.bottom });
    }, 0);
  };

  // ── the annotation rail: answers arrive WHERE you read. It shows one
  // thread (a question node grown from this material plus its linear
  // continuations) — a live view of canvas nodes, never a separate store.
  // A canvas p.N chip can pre-address the landing: open on that thread,
  // scroll to that page (one-shot; consumed here so reopen starts clean).
  const readerJump = useUiStore(s => s.readerJump);
  const [videoJump, setVideoJump] = useState<typeof readerJump>(readerJump);
  const [landing, setLanding] = useState<typeof readerJump>(() => {
    if (isViewerMode || exportBody || conversationTurn || video || !canTrackReading(data)
      || (readerJump && Object.keys(readerJump).some(k => k !== 'attachmentId'))) return null;
    const file = kind === 'file' ? activeAttachment ?? pdfAtt ?? attachments[0] : undefined;
    if (file && file !== pdfAtt && !file.type.startsWith('text/')) return null;
    const record = useStore.getState().readingRecords[recordKey(readingSource(node.id, data, file))];
    const last = lastPassage(record);
    if (record?.paused || !last || (pdfAtt && !last.page)) return null;
    return { attachmentId: file?.id, page: last.page, passageText: last.text, passageStart: last.start };
  });
  const [threadId, setActiveThread] = useState<string | null>(readerJump?.threadId ?? null);
  const [composerOpen, setComposerOpen] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  const composeTriggerRef = useRef<HTMLButtonElement>(null);
  useDismissableLayer({
    open: composerOpen, refs: [composerRef, composeTriggerRef], restoreFocusRef: composeTriggerRef,
    onDismiss: () => setComposerOpen(false),
  });
  const [relatedOpen, setRelatedOpen] = useState(false);
  const relatedRef = useRef<HTMLDetailsElement>(null);
  const relatedTriggerRef = useRef<HTMLElement>(null);
  useDismissableLayer({
    open: relatedOpen, refs: [relatedRef], restoreFocusRef: relatedTriggerRef, dismissOnFocusOutside: true,
    onDismiss: () => setRelatedOpen(false),
  });
  const setThreadId = useCallback((id: string | null) => {
    setActiveThread(id);
    setComposerOpen(false);
    setRelatedOpen(false);
  }, []);

  // Clips land beside the material, scanning DOWN for the first free slot —
  // a fixed modulo grid overlaps as soon as clips outnumber its cells.
  const findClipSpot = (): { x: number; y: number } => {
    const st = useStore.getState();
    const base = st.nodes.find((n) => n.id === node.id);
    if (!base) return { x: 120, y: 120 };
    const x = base.position.x + effectiveNodeGeometry(base).width + 60;
    const boxes = st.nodes.map(n => ({ ...n.position, ...effectiveNodeGeometry(n) }))
      .filter(box => x < box.x + box.width && box.x < x + DEFAULT_NODE_WIDTH)
      .sort((a, b) => a.y - b.y);
    let y = base.position.y;
    for (const box of boxes) {
      if (y + 280 <= box.y) break;
      if (y < box.y + box.height) y = box.y + box.height + 24;
    }
    return { x, y };
  };

  // A short "the selection flies onto the canvas" ghost: makes it legible
  // that the clip became a node behind the reader. Skipped under
  // prefers-reduced-motion.
  const flyToCanvas = (from: { left: number; top: number; width: number; height: number }) => {
    if (prefersReducedMotion()) return;
    const ghost = document.createElement('div');
    ghost.style.cssText = `position:fixed;left:${screenToUi(from.left)}px;top:${screenToUi(from.top)}px;width:${Math.max(60, screenToUi(from.width))}px;height:${Math.max(28, screenToUi(from.height))}px;border:2px solid var(--color-warm);background:color-mix(in srgb, var(--color-warm) 12%, white);border-radius:var(--radius-control);z-index:200;pointer-events:none;`;
    document.body.appendChild(ghost);
    const dx = screenToUi(window.innerWidth * 0.82 - from.left), dy = screenToUi(window.innerHeight * 0.85 - from.top);
    ghost.animate(
      [
        { transform: 'translate(0,0) scale(1)', opacity: 0.95 },
        { transform: `translate(${dx}px,${dy}px) scale(0.12)`, opacity: 0 },
      ],
      { duration: 460, easing: 'cubic-bezier(.45,0,.65,1)' },
    ).onfinish = () => ghost.remove();
  };

  // ── selection → an edge-less Markdown node (clip): the passage becomes its
  // own material on the canvas, provenance rides anchor.attId instead of a
  // wire — wiring the Markdown node to the document would drag the WHOLE document
  // back into any context the clipped node joins, defeating the point of clipping.
  const saveSelectionAsMarkdown = () => {
    if (!excerpt) return;
    flyToCanvas({ left: excerpt.x - uiToScreen(90), top: excerpt.y - uiToScreen(40), width: uiToScreen(180), height: uiToScreen(36) });
    const srcAttId = excerpt.attachmentId ?? activeAttachment?.id ?? docAtt?.id;
    const anchor = excerpt.page != null || srcAttId ? {
      page: excerpt.page ?? 1, ...excerpt.geometry, ...(srcAttId && { attId: srcAttId }),
    } : undefined;
    spawnContentNode('markdown', findClipSpot(), { question: excerpt.text, anchor });
    toast('success', t('reader.clippedMarkdown'));
    setExcerpt(null);
    (excerpt.range?.startContainer.ownerDocument ?? document).getSelection()?.removeAllRanges();
  };

  // ── area capture → an edge-less image node: the figure becomes its own
  // material. PDF selections are rendered separately from the preview. Provenance
  // rides anchor.attId, the same as clipped Markdown nodes; wire it into a question
  // and the image flows to a vision model.
  const [clipMode, setClipMode] = useState(false);
  if (clipMode && view !== 'original') setClipMode(false);
  useDismissableLayer({ open: clipMode, refs: [bodyRef], dismissOnOutside: false,
    restoreFocus: false, onDismiss: () => setClipMode(false) });
  const updateImagePanAvailability = useCallback(() => {
    const scroller = imgPanRef.current, body = bodyRef.current;
    setImageCanPan(!!scroller && !!body && (scroller.scrollWidth > scroller.clientWidth + 1 || body.scrollHeight > body.clientHeight + 1));
  }, []);
  useEffect(() => {
    const scroller = imgPanRef.current, body = bodyRef.current;
    if (!scroller || !body) return;
    // Both viewport and intrinsic image sizes can change after rendering.
    const observer = new ResizeObserver(updateImagePanAvailability);
    observer.observe(scroller);
    observer.observe(body);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    scroller.addEventListener('load', updateImagePanAvailability, true);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('load', updateImagePanAvailability, true);
      imagePan.current = null;
      setImagePanning(false);
    };
  }, [view, collapsed, docked, imageAtts, updateImagePanAvailability]);
  const startImagePan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (clipMode || event.button !== 0) return;
    const scroller = imgPanRef.current, body = bodyRef.current;
    if (!scroller || !body || (scroller.scrollWidth <= scroller.clientWidth + 1 && body.scrollHeight <= body.clientHeight + 1)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    imagePan.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: body.scrollTop };
    setImagePanning(false);
  };
  const moveImagePan = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = imagePan.current, scroller = imgPanRef.current, body = bodyRef.current;
    if (!drag || event.pointerId !== drag.pointerId || !scroller || !body) return;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    setImagePanning(true);
    scroller.scrollLeft = drag.left - screenToUi(event.clientX - drag.x);
    body.scrollTop = drag.top - screenToUi(event.clientY - drag.y);
  };
  const finishImagePan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== imagePan.current?.pointerId) return;
    imagePan.current = null;
    setImagePanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  // Publish the pixels and provenance together. A delayed decode must never
  // fill an empty node after undo or after a switch to another canvas.
  const saveClip = (image?: Attachment): ClipHandler => (page, rect, crop, screen, png) => {
    const project = useProjects.getState();
    if ((project.activeId ?? 'default') !== projectId || project.switching || !layerRef.current?.isConnected) return;
    const original = useStore.getState().nodes.find(current => current.id === node.id);
    const source = image ?? docAtt;
    if (!original || (source && !original.data.attachments?.some(att => att.id === source.id && att.content === source.content))
      || (!source && kind === 'link' && original.data.linkSnapshotHtml !== linkHtml)) return;
    const content = png?.content ?? crop.toDataURL('image/png').split(',')[1];
    if (!content) return;
    const scale = Math.min(1, 320 / crop.width);
    const preview = document.createElement('canvas');
    preview.width = Math.max(1, Math.round(crop.width * scale));
    preview.height = Math.max(1, Math.round(crop.height * scale));
    preview.getContext('2d')!.drawImage(crop, 0, 0, preview.width, preview.height);
    const attachment = {
      id: generateId(), name: image ? `clip-${image.name.replace(/\.\w+$/, '')}.png` : `clip-p${page}.png`,
      type: 'image/png', size: png?.size ?? Math.round(content.length * 0.75), addedAt: new Date().toISOString(),
      content, thumbnailUrl: preview.toDataURL('image/jpeg', 0.8),
    };
    const attId = source?.id ?? (kind === 'link' ? node.id : undefined);
    const freshId = spawnContentNode('file', findClipSpot(), {
      attachment, anchor: { page, rects: [rect], ...(attId && { attId }) },
    });
    setClipMode(false);
    flyToCanvas(screen);
    if (hasVisionModel && !useUiStore.getState().explicitContextOnly) {
      toast('success', t('reader.clippedImageReading'));
      void extractImage(freshId, attachment.id, { automatic: true });
    } else toast('success', t('reader.clippedImage'));
  };
  const handleClipped = saveClip();

  // ── recognize (per-page vision rewrite) ──
  const hasVisionModel = (useModels()?.models ?? []).some((m) => m.vision);
  const [recognizing, setRecognizing] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const cancelRef = useRef(false);
  const pagesToRecognize = recognitionPageCount(pdfAtt);
  const showPdfRecognition = !!pdfAtt && view === 'text' && !isViewerMode && !exportBody;
  // Page markers alone do not count as readable text.
  const hasBodyText = pdfAtt ? sections.some(section => !!section.md.trim()) : !!textBody.trim();
  const recognizeLabel = t(hasBodyText ? 'reader.recognizeReplace' : 'reader.recognize');
  const startRecognize = async () => {
    if (!showPdfRecognition || !pdfAtt || !pagesToRecognize || !hasVisionModel || recognizing) return;
    if (!await confirmDialog({
      title: recognizeLabel,
      message: fmt(t(hasBodyText ? 'reader.recognizeReplaceConfirm' : 'reader.recognizeConfirm'), { n: pagesToRecognize }),
      danger: hasBodyText,
    })) return;
    setRecognizing(true);
    cancelRef.current = false;
    try {
      await recognizePdfPages(node.id, pdfAtt.id, (a, b) => setProgress([a, b]), () => cancelRef.current);
    } catch {
      toast('error', t('reader.recognizeFailed'));
    } finally {
      setRecognizing(false);
      setProgress(null);
    }
  };

  const canMarkBody = !video && !editingMarkdown && !documentAttachment && !previewParts && !exportBody
    && ((!!htmlOriginal && !scriptOnly) || (view === 'text' && !!textBody.trim()))
    && (conversationTurn ? canHighlightConversation(data) : canHighlightText(data));
  const materialHighlighter = useTextHighlighter({
    nodeId: node.id,
    materialTurn: conversationTurn ?? 'response',
    scopeKey: htmlOriginal ?? `${draftPrefix}:${view}:${textBody}`,
    enabled: canMarkBody && !collapsed,
    surfaceRef: bodyRef,
  });
  const readingFileId = kind === 'file' ? activeAttachment?.id ?? attachments[0]?.id : undefined;
  const readingModeKey = readingKey(node.id, readingFileId);
  const guidedReading = useReadingMode(s => s.key === readingModeKey);
  useReadingGestures(bodyRef, node.id, readingFileId, '[data-reader-highlight-content]',
    !collapsed && !video && !conversationTurn && !editingMarkdown && !previewParts && !exportBody && view === 'text',
    materialHighlighter.active);
  useNativeReading(bodyRef, node.id, undefined, '[data-reader-markdown-editor] textarea',
    !collapsed && editingMarkdown && !conversationTurn && !exportBody, markdownDraft.reads);
  useNativeReading(bodyRef, node.id, readingFileId, '[data-document-rich-body]',
    !collapsed && !conversationTurn && !exportBody && !materialHighlighter.active && kind === 'file');

  // ── questions grown from this material ──
  const edges = useStore((s) => s.edges);
  const nodes = useStore((s) => s.nodes);
  const children = useMemo(() => {
    const ids = edges.filter((e) => e.source === node.id && isStructuralEdge(e)).map((e) => e.target);
    return nodes.filter((n) => ids.includes(n.id) && !isContentKind(n.data.stepKind) && !isRunnableKind(n.data.stepKind));
  }, [edges, nodes, node.id]);

  // Historical digests remain on the canvas, outside the question list.
  const grownChildren = useMemo(() => (exportBody?.relatedQuestions ?? children).filter(c => !c.data.digestOf), [children, exportBody?.relatedQuestions]);
  // every material on the canvas, for the header's switcher (docked, the
  // reader stays up across materials; the switcher is how you move between them)
  const materials = useMemo(() => nodes.filter(isReadable), [nodes]);

  // interacted places wear marks on the original pages: every child of this
  // material that carries an anchor, grouped by page
  const anchorsByPage = useMemo(() => {
    const map: OfficeReading['anchorsByPage'] = new Map();
    const attIds = new Set((attachments ?? []).map((a) => a.id));
    // children carry anchors via their edge; edge-less clips (Markdown nodes/images
    // extracted from this document) carry them via anchor.attId instead
    const childIds = new Set(children.map((c) => c.id));
    const anchored = [
      ...children,
      ...nodes.filter((n) => !childIds.has(n.id) && n.data.anchor?.attId && attIds.has(n.data.anchor.attId)),
    ];
    for (const c of anchored) {
      const a = c.data.anchor;
      if (!a?.rects?.length) continue;
      if (documentAttachment && (a.attId ? a.attId !== documentAttachment.id
        : documentAttachment.id !== data.attachments?.find(isEditableDocument)?.id)) continue;
      for (const { page, rects } of [{ page: a.page, rects: a.rects }, ...(a.additionalPages ?? [])]) {
        const list = map.get(page) ?? [];
        list.push({ id: c.id, question: c.data.question, rects, docxRevision: a.docxRevision });
        map.set(page, list);
      }
    }
    return map;
  }, [children, nodes, attachments, documentAttachment, data.attachments]);

  // the rail's thread: the asked node plus its linear structural
  // continuations (follow-ups append here; forks belong to the canvas)
  const thread = useMemo(() => {
    if (!threadId) return [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const chain: ThoughtNode[] = [];
    let cur = byId.get(threadId);
    while (cur) {
      chain.push(cur);
      const kids = edges
        .filter((e) => e.source === cur!.id && isStructuralEdge(e))
        .map((e) => byId.get(e.target))
        .filter((n): n is ThoughtNode => !!n && !isContentKind(n.data.stepKind) && !isRunnableKind(n.data.stepKind));
      cur = kids.length === 1 ? kids[0] : undefined;
    }
    return chain.map(turn => {
      const questions = questionPassages(turn.data);
      // The rail already displays canonical instructions as question bubbles.
      const entries = (turn.data.isLoading ? turn.data.agentActivity ?? [] : activeAgentActivity(turn.data)).filter(entry =>
        entry.kind !== 'user' || !questions.some(part => part.guidanceId === instructionId(entry)));
      return { ...turn, questions, entries, marks: visibleHighlights(turn.data) };
    });
  }, [threadId, nodes, edges]);
  useEffect(() => {
    // the thread's node can be deleted from the canvas while the rail shows it
    if (threadId && thread.length === 0) setThreadId(null);
  }, [threadId, thread.length, setThreadId]);

  const lastTurn = thread[thread.length - 1];
  // Discard a stale excerpt if the original changes while the reader is docked.
  if (excerpt && (guidedReading || (excerpt.sourceVersion !== undefined && excerpt.sourceVersion !== version)
    || (excerpt.sourceText !== undefined && (previewParts || excerpt.sourceText !== textBody))
    || (excerpt.htmlSource !== undefined && (previewParts || excerpt.htmlSource !== htmlOriginal))
    || (excerpt.pdfSelection && excerpt.pdfSelection.attachment !== selectionFile))) setExcerpt(null);
  // Keep the existing draft key for a conversation opened directly.
  const followTarget = lastTurn ?? (conversationTurn ? node : undefined);
  const [followDraft, setFollowDraft] = useSessionDraft(conversationTurn && !lastTurn
    ? `${draftPrefix}:whole`
    : `${draftPrefix}:follow:${JSON.stringify([threadId, lastTurn?.id, lastTurn && readerVersion(lastTurn.data)])}`);
  const submitFollow = () => {
    const q = followDraft.trim();
    if (!q || !followTarget) return;
    useStore.getState().addQuestion(q, {
      parentId: followTarget.id, preserveSelection: docked,
      onCreated: id => {
        setFollowDraft('');
        if (lastTurn) setComposerOpen(false);
        else setThreadId(id);
      },
    });
  };

  // stream follows the reading eye: keep the rail pinned to the newest text
  const railRef = useRef<HTMLDivElement>(null);
  const railCanHighlight = thread.some(turn => canHighlightConversation(turn.data));
  const railHighlighter = useTextHighlighter({
    scopeKey: JSON.stringify(thread.map(({ id, data, questions }) => [id, data.responseIndex, questions, data.response, canHighlightConversation(data)])),
    enabled: !collapsed && railCanHighlight,
    surfaceRef: railRef,
  });
  useDismissableLayer({
    open: !!excerpt, refs: [excerptRef, materialHighlighter.buttonRef, railHighlighter.buttonRef, pdfPenRef],
    onDismiss: reason => {
      if (excerpt?.htmlSource) excerpt.range?.startContainer.ownerDocument?.getSelection()?.removeAllRanges();
      if (reason === 'escape') {
        const selection = window.getSelection();
        if (bodyRef.current?.contains(selection?.anchorNode ?? null)) selection?.removeAllRanges();
      }
      setExcerpt(null);
    },
  });
  const pendingPassage = excerpt?.range ? { text: excerpt.text, range: excerpt.range } : undefined;
  const questionLabel = t('panel.question'), responseLabel = t('panel.response'), turnLabel = t('recall.turn');
  const railMarks = useMemo(() => thread.flatMap(({ id, marks }, index) =>
    marks.filter(mark => !mark.attachmentId).map(mark => {
      const part = mark.source === 'question' ? questionLabel : responseLabel;
      const label = thread.length > 1 ? `${fmt(turnLabel, { n: index + 1 })} · ${part}` : part;
      return { nodeId: id, mark, label };
    })), [thread, questionLabel, responseLabel, turnLabel]);
  useEffect(() => {
    const el = railRef.current;
    if (!lastTurn?.data.isLoading || !el) return;
    // follow the stream only while the reader is near the bottom
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastTurn?.data.response, lastTurn?.data.isLoading]);

  // per-material scroll memory (session): reopening finds your place.
  // Recorded live on scroll (at unmount the DOM is already detached and
  // reads 0); restored once the document has grown tall enough to hold it.
  const scrollRestored = useRef(!!landing);

  // Take each request once, whether the reader just opened or is already docked.
  useEffect(() => {
    if (!readerJump || readerJump !== useUiStore.getState().readerJump) return;
    useUiStore.setState({ readerJump: null });
    if (readerJump.videoTime !== undefined) { setVideoJump(readerJump); return; }
    if (readerJump.passageText && !readerJump.page) {
      scrollRestored.current = true;
      setReadDocumentCopy(!!editableAttachment);
      setView('text');
      setLanding(readerJump);
      return;
    }
    if (readerJump.officeTarget && editableAttachment) {
      setExpandedForJump(true);
      setReadDocumentCopy(false);
      setView('text');
      setThreadId(readerJump.threadId ?? null);
      setLanding(readerJump);
      setDocumentVisit(visit => visit + 1);
      return;
    }
    if (readerJump.editDocument) {
      setLanding(null);
      setExpandedForJump(true);
      setThreadId(null);
      setReadDocumentCopy(false);
      setView(pdfAtt ? 'original' : 'text');
      setDocumentVisit(visit => visit + 1);
      requestAnimationFrame(() => layerRef.current?.focus({ preventScroll: true }));
      return;
    }
    if (readerJump.threadId) setThreadId(readerJump.threadId);
    if (!readerJump.page && !readerJump.rulerMark) return;
    scrollRestored.current = true;
    const mark = readerJump.rulerMark;
    if (mark) {
      if (dock.collapsed) setExpandedForJump(true);
      // Legacy text highlights may refer to the extracted copy of a native file.
      setReadDocumentCopy(!!editableAttachment && !mark.documentMarkId && !mark.section && !mark.previewAnchor?.page);
      setView(mark.page || mark.htmlAnchor ? 'original' : 'text');
    } else if (pdfAtt) setView('original');
    else if (editableAttachment) {
      setReadDocumentCopy(false);
      setView('text');
    }
    setLanding(mark ? { ...readerJump, rulerMark: { ...mark } } : readerJump);
  }, [readerJump, pdfAtt, editableAttachment, dock.collapsed, setThreadId]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!landing || !body) return;
    const mark = landing.rulerMark;
    if (nativeOffice && (mark?.documentMarkId || mark?.section || landing.officeTarget)) return; // the native viewport owns its scrolling
    const attempt = () => {
      let target: Range | Element | null;
      if (landing.passageText && !landing.page) {
        const scopes = body.querySelectorAll<HTMLElement>('[data-reader-highlight-content], [data-reading-text]');
        target = (scopes.length === 1 && readingRange(scopes[0], landing.passageText, landing.passageStart))
          || findHighlightedPassage(scopes, landing.passageText);
      } else if (!mark) {
        target = body.querySelector(`[data-page="${landing.page}"]`);
      } else if (mark.htmlAnchor) {
        if (revealHtmlHighlight(body, mark) === undefined) return false;
        setLanding(null);
        return true;
      } else if (mark.page && (mark.documentMarkId || mark.section || mark.previewAnchor)) {
        if (!revealMountedPdfHighlight(body, mark)) return false;
        setLanding(null);
        return true;
      } else if (mark.chapter) {
        const selector = mark.attachmentId
          ? `[data-reader-highlight-content][data-reading-attachment="${CSS.escape(mark.attachmentId)}"]`
          : '[data-reader-highlight-content]:not([data-reading-attachment])';
        target = mark.section ? findSectionRange(body.querySelectorAll<HTMLElement>(selector + ', [data-document-rich-body]'), mark.section)
          : indexRulerHeadings(body.querySelectorAll<HTMLElement>(selector))(mark);
      } else {
        const rich = body.querySelector<HTMLElement>('[data-document-rich-body]');
        const saved = editableAttachment?.documentHighlights?.find(item => item.id === mark.documentMarkId);
        target = rich && saved ? findRichHighlightRange(rich, saved)
          : findHighlightedPassage(body.querySelectorAll<HTMLElement>('[data-reader-highlight-content], [data-document-rich-body]'), mark.text, mark.occurrence, mark.guidanceId);
      }
      if (!target) return false;
      if (mark || target instanceof Range) revealHighlight(body, target);
      else if (target instanceof Element) {
        const page = target.getBoundingClientRect(), viewport = body.getBoundingClientRect();
        if (!page.height || !viewport.height) return false;
        // Keep the zoomed application shell stationary when jumping to a PDF page.
        const toolbar = body.querySelector('.pdf-document-toolbar')?.getBoundingClientRect().height ?? 0;
        body.scrollTop += (page.top - viewport.top - toolbar) * body.offsetHeight / viewport.height - 24;
        // A lazy page can first mount at the default width. The observer below
        // follows the resize until the real page and its text layer arrive.
        if (target.hasAttribute('data-pdf-page') && !target.hasAttribute('data-pdf-sized')
          && !target.querySelector('.pdf-document-render-error')) return false;
        if (landing.passageText && pdfAtt) {
          const layer = target.querySelector('.tdag-textlayer');
          if (!layer?.textContent && !target.querySelector('.pdf-document-render-error')) return false;
          const first = readingSource(node.id, data, pdfAtt).parts.find(part => part.page === landing.page);
          const offset = first && landing.passageStart !== undefined ? landing.passageStart - first.start : undefined;
          const match = layer && readingRange(layer, landing.passageText, offset);
          if (match) revealHighlight(body, match);
        }
      }
      setLanding(null);
      return true;
    };
    if (attempt()) return;
    // Lazy PDF pages and rich document bodies arrive after the reader's shell.
    const observer = new MutationObserver(() => { if (attempt()) observer.disconnect(); });
    observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-pdf-sized', 'data-html-loaded', 'style'] });
    const stop = () => { observer.disconnect(); setLanding(null); };
    const timeout = window.setTimeout(stop, 12000);
    body.addEventListener('wheel', stop, { once: true, passive: true });
    body.addEventListener('pointerdown', stop, { once: true });
    return () => {
      clearTimeout(timeout);
      observer.disconnect();
      body.removeEventListener('wheel', stop);
      body.removeEventListener('pointerdown', stop);
    };
  }, [landing, nativeOffice, editableAttachment, view, collapsed, node.id, data, pdfAtt]);

  const canEditMarkdown = kind === 'markdown' && data.stepKind === 'markdown' && view === 'text' && !isViewerMode && !exportBody;
  useEffect(() => {
    const el = bodyRef.current;
    const saved = scrollMemory.get(scrollKey);
    if (canEditMarkdown || !el || !saved || scrollRestored.current) return;
    let tries = 0;
    const attempt = () => {
      if (scrollRestored.current) return;
      if (el.scrollHeight - el.clientHeight >= saved) {
        el.scrollTop = saved;
        scrollRestored.current = true;
        return;
      }
      if (++tries < 25) window.setTimeout(attempt, 100);
    };
    window.setTimeout(attempt, 100);
  }, [scrollKey, view, canEditMarkdown]);

  // Docked reading is a workspace: canvas clicks keep it open. Child
  // editors and selection popups own their own Escape before this layer.
  useDismissableLayer({
    open: !docked || !!threadId, refs: [layerRef, officeFrameRef], dismissOnOutside: false, modal: !docked,
    onDismiss: () => { if (threadId) setThreadId(null); else close(); },
  });

  const title = (conversationTurn ? data.displayName || t('reader.conversation') : undefined) ?? activeAttachment?.name
    ?? (kind === 'link' ? (data.linkTitle || data.linkUrl || '') : '')
    ?? '';
  const markdownFallback = t('glyph.markdown');
  const markdownTitle = useMemo(() => kind === 'markdown' ? getNodeNameSource(data, markdownFallback, markdownLabel) : '', [data, kind, markdownFallback]);
  const canStartMarkdownEdit = canEditMarkdown && !editingMarkdown && !materialHighlighter.active && !guidedReading;
  const { previewProps: markdownPreviewProps, point: markdownPoint } = useMarkdownEditSurface(t(markdownDraft.hasDraft ? 'reader.resumeMarkdown' : 'content.editMarkdown'), 'click', () => {
    setExcerpt(null);
    setEditingMarkdown(true);
  });
  const KindIcon = activeAttachment && kind === 'file' ? fileIconFor(activeAttachment.name, activeAttachment.type)
    : nodeKindIcons[kind === 'question' || kind === 'response' ? 'qa' : kind];
  const headerIcon = <KindIcon size={15} strokeWidth={1.75}
    className={`shrink-0 ${kind === 'markdown' ? 'text-material-markdown-ink' : kind === 'link' ? 'text-accent' : 'text-ink-muted'}`} />;
  const headingFile = kind === 'file' ? activeAttachment ?? pdfAtt ?? attachments[0] : undefined;
  const expandButton = docked && canExpandReader(headingFile) && (
    <button onClick={() => useUiStore.getState().setReaderMode('full')} aria-label={t('reader.expand')} data-reader-expand className="canvas-toolbar-button">
      <Maximize2 size={collapsed ? 14 : 15} strokeWidth={1.75} />
    </button>
  );
  const numPages = pdfAtt?.numPages ?? htmlAtt?.numPages;

  const excerptLeft = excerpt ? Math.max(72, Math.min(screenToUi(excerpt.x), uiViewport().width - 72)) : 0;
  const excerptTop = excerpt ? Math.max(8, Math.min(screenToUi(excerpt.y) + 10, uiViewport().height - 48)) : 0;

  const shownTitle = title || markdownTitle || headingFile?.name || (kind === 'file' ? t('glyph.file') : '');
  const headingDetail = headingFile ? fileSizeLabel(headingFile.size)
    : kind === 'question' || kind === 'response' ? t(kind === 'question' ? 'panel.question' : 'panel.response')
    : kind === 'markdown' ? t(editingMarkdown ? 'reader.editingMarkdown' : 'matov.kind.markdown') : kind === 'link' ? t('glyph.link') : '';
  const officeBody = !!nativeOffice && !exportBody && view === 'text';
  const pdfOriginal = !!pdfAtt && !exportBody && view === 'original' && !isViewerMode && !pdfAtt.documentFrozen;
  const readerDocument = !isViewerMode && !exportBody && (officeBody || pdfAtt) ? documentAttachment : undefined;
  const fileHint = readerDocument && headingDetail ? shownTitle + ' · ' + headingDetail : shownTitle;
  const hasViewControls = !!(pdfAtt || imageAtts.length || htmlAtt || nbAtt || linkHtml
    || (documentAttachment && readDocumentCopy));
  const headingName = headingFile ? <FileName name={shownTitle} /> : shownTitle;
  // The native editor owns its downloads, including the unsaved draft.
  const downloadFile = !officeBody && (activeAttachment || attachments.length === 1) ? headingFile : undefined;
  const canCopy = !conversationTurn && !exportBody && kind !== 'markdown' && view === 'text' && !nativeOffice && hasBodyText;
  const reviewPdf = pdfOriginal && !conversationTurn && !data.archived;
  const moreActions = !!readerDocument || (!!downloadFile && !isViewerMode && (canCopy || showPdfRecognition || reviewPdf));
  const copyAction = canCopy && (
    <button type="button" className={moreActions ? undefined : 'reader-heading-action'} data-reader-copy-body
      role={moreActions ? 'menuitem' : undefined}
      onClick={() => void copyText(sections.map(section => section.md).join('\n\n'))
        .catch(() => toast('error', t('local.copyFailed')))}>
      <Copy size={15} strokeWidth={1.75} />{t('reader.copyBody')}
    </button>
  );
  const documentMenu = (officeCommands?: ReactNode, navigation?: ReactNode) => (
    <DocumentActionsMenu triggerRef={documentMenuRef}>
      {readerDocument && <StructureEntry nodeId={node.id} file={readerDocument} label role="menuitem" restoreFocusRef={documentMenuRef} />}
      {navigation}
      {reviewPdf ? <Suspense fallback={null}><PdfHistoryEntry nodeId={node.id} file={pdfAtt.id} detail /></Suspense>
        : readerDocument && canTrackReading(data) && <button type="button" role="menuitem" data-reading-entry={node.id}
          aria-haspopup="dialog" onClick={() => setReadingHistoryOpen(true)}>
          <BookOpenText size={15} strokeWidth={1.75} />{t('reading.entry')}
        </button>}
      {readerDocument && <DocumentFreezeButton nodeId={node.id} attachment={readerDocument} inMenu />}
      {officeCommands}
      {copyAction}
      {downloadFile && <DocumentOriginalButton attachment={downloadFile} inMenu />}
      {showPdfRecognition && <button type="button" role="menuitem" data-pdf-recognize data-divider
        className="when-unavailable" disabled={recognizing || !pagesToRecognize || !hasVisionModel}
        data-tooltip={t(!pagesToRecognize ? 'reader.noImages' : !hasVisionModel ? 'model.settingsNoVision' : 'reader.recognizeTitle')}
        onClick={() => void startRecognize()}>
        <ScanText size={15} strokeWidth={1.75} />{recognizeLabel}
      </button>}
    </DocumentActionsMenu>
  );
  const readingHighlighter = !isViewerMode && canMarkBody && (
    <HighlighterButton
      active={materialHighlighter.active}
      buttonRef={materialHighlighter.buttonRef}
      onClick={() => {
        if (!materialHighlighter.active && railHighlighter.active) railHighlighter.toggle();
        if (htmlOriginal) setClipMode(false);
        setExcerpt(null);
        materialHighlighter.toggle(pendingPassage);
      }}
      showLabel className="reader-heading-action"
    />
  );

  const imagePane = view === 'original' && !pdfAtt && !htmlAtt && imageAtts.length > 0 && (
    <div className="relative">
      <div data-image-zoom>
        <button onClick={() => setImgZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))} aria-label={t('reader.imageZoomOut')} data-zoom-out
          className="canvas-toolbar-button"><ZoomOut size={15} strokeWidth={1.75} /></button>
        <button onClick={() => setImgZoom(1)} aria-label={`${Math.round(imgZoom * 100)}% · ${t('reader.imageZoomFit')}`} data-tooltip={t('reader.imageZoomFit')} data-zoom-fit
          className="px-2 h-control-size rounded-control hover:bg-wash tabular-nums text-control text-ink-muted hover:text-ink transition-colors min-w-[52px]">{Math.round(imgZoom * 100)}%</button>
        <button onClick={() => setImgZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))} aria-label={t('reader.imageZoomIn')} data-zoom-in
          className="canvas-toolbar-button"><ZoomIn size={15} strokeWidth={1.75} /></button>
      </div>
      <div
        ref={imgPanRef}
        onPointerDown={startImagePan}
        onPointerMove={moveImagePan}
        onPointerUp={finishImagePan}
        onPointerCancel={finishImagePan}
        onLostPointerCapture={finishImagePan}
        data-cursor={!clipMode && imageCanPan ? imagePanning ? 'dragging' : 'draggable' : 'neutral'} className="overflow-x-auto"
        style={{ touchAction: !clipMode && imageCanPan ? 'none' : undefined }}
        data-image-pan
      >
        {/* w-max + mx-auto instead of items-center: a centered flex
            child that overflows spills PAST scrollLeft 0 — its left
            half becomes unreachable. Auto margins center when there
            is room and pin to 0 when there is not. */}
        <div className="flex flex-col gap-6 p-surface-inset w-max min-w-full">
          {imageAtts.map((att) => (
            <div key={att.id} className="mx-auto">
              <ImageFigure att={att} source={exportBody?.imageSrc} zoom={imgZoom} clipMode={clipMode} onClipped={saveClip(att)} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  // the three faces share this body: header, reading column (+ rail), footer
  const showingThread = !editingMarkdown && thread.length > 0;
  const ChatIcon = nodeKindIcons.qa;
  const canFollow = !!followTarget && !editingMarkdown && !isViewerMode && !exportBody;
  const followAction = t(showingThread ? 'reader.continueThread' : 'reader.followConversation');
  const locateOnCanvas = (id: string) => {
    setComposerOpen(false);
    setRelatedOpen(false);
    if (!docked) close();
    onLocate(id);
  };
  const markdownEditFooter = (
    <div ref={markdownActionsRef} onBlur={markdownEdit.onBlur} data-reader-markdown-footer data-export-omit="edit" className="reader-workbar reader-edit-actions editor-actions">
      <div className="reader-edit-status">
        <p role="status" className="text-control text-ink-muted">{t(markdownDraft.value === data.question ? 'reader.markdownSavedStatus' : 'reader.markdownDraftStatus')}</p>
        <p id="reader-markdown-edit-hint" className="sr-only">{t('reader.markdownDraftHint')}</p>
      </div>
      <div data-action-pair>
        <button type="button" data-editor-action="cancel"
          onClick={() => { markdownDraft.clear(); suspendMarkdown(); }}>{t('common.cancel')}</button>
        <button type="button" data-editor-action="save"
          onClick={saveMarkdown}>{t('common.save')}</button>
      </div>
    </div>
  );
  const followButton = canFollow && (
    <button type="button" ref={composeTriggerRef} data-reader-compose-toggle data-export-omit="run"
      aria-expanded={composerOpen} aria-label={followAction}
      onClick={() => { setRelatedOpen(false); setComposerOpen(!composerOpen); }} className="reader-heading-action">
      <ChatIcon size={15} strokeWidth={1.75} />{t('reader.followUp')}
    </button>
  );
  const discussionTools = !editingMarkdown && ((!showingThread && canFollow) || grownChildren.length > 0) && (
    <div className="reader-discussion-tools text-control">
      {!showingThread && followButton}
      {grownChildren.length > 0 && (
        <details ref={relatedRef} open={relatedOpen} className="reader-related-questions">
          <summary ref={relatedTriggerRef} className="reader-heading-action reader-history-toggle"
            aria-label={fmt(t('reader.grown'), { n: grownChildren.length })}
            data-tooltip={headingFile ? fmt(t('reader.grown'), { n: grownChildren.length }) : undefined}
            data-reader-related-toggle onClick={(event) => {
            event.preventDefault();
            setComposerOpen(false);
            setRelatedOpen(!relatedOpen);
          }}>
            <span className="reader-history-label">{t('reader.questionHistory')}</span>
            {headingFile && <span className="reader-history-icon"><MessagesSquare size={15} strokeWidth={1.75} /></span>}
            <span className="tabular-nums">{grownChildren.length}</span><ChevronDown size={13} strokeWidth={1.75} />
          </summary>
          <div className="reader-related-list" data-grown-chips>
            {grownChildren.map((child) => (
              <div key={child.id} className="reader-related-question" data-current={threadId === child.id || undefined}>
                <button type="button" data-export-reading-label data-open-export-reader={child.id} onClick={() => setThreadId(child.id)}
                  aria-expanded={threadId === child.id} className="reader-related-open" data-tooltip={child.data.question} data-tooltip-overflow>
                  {child.data.isLoading && !exportBody && <Loader2 data-export-omit="run" size={13} strokeWidth={1.75} className="animate-spin text-accent shrink-0" />}
                  {child.data.anchor && <span className="font-mono shrink-0 text-ink-faint">{`p.${child.data.anchor.page}`}</span>}
                  <span className="truncate">{child.data.question || '…'}</span>
                </button>
                {!exportBody && <button type="button" data-export-omit="run" onClick={() => locateOnCanvas(child.id)}
                  aria-label={t('reader.locate')} className="reader-related-locate">
                  <LocateFixed size={14} strokeWidth={1.75} />
                </button>}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
  const followBar = composerOpen && canFollow && (
    <div data-reader-follow-up-bar data-export-omit="run" className="reader-workbar">
      <div className="reader-column reader-compose-row">
        <div ref={composerRef} data-editor-frame="composer" className="reader-question-composer" data-export-omit="run"
          data-cursor="text" onMouseDown={focusComposerBackground}>
          <textarea autoFocus rows={1} value={followDraft}
            onChange={(event) => setFollowDraft(event.target.value)}
            placeholder={followAction} aria-label={followAction}
            data-editor="embedded" className="reader-question-input" />
          <div className="reader-question-tools" data-cursor="native">
            <SearchToggles size={15} />
            <button type="button" className="reader-discussion-action" aria-label={t('reader.closeComposer')}
              onClick={() => { setComposerOpen(false); composeTriggerRef.current?.focus(); }}>
              <X size={14} strokeWidth={1.75} />
            </button>
            <button type="button" onClick={submitFollow} disabled={!followDraft.trim()}
              aria-label={t('reader.sendFollowUp')} className="reader-question-send">
              <Send size={14} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const inner = (
    <>
        <header data-reader-heading data-reader-file={!!headingFile || undefined}
          data-reader-document={readerDocument?.id}
          data-reader-office={officeBody ? attachmentOfficeFormat(nativeOffice) : undefined}
          className="reader-heading shrink-0 border-b border-line bg-card">
          <div className="reader-heading-inner">
            <div className="reader-heading-leading">
              <div className="reader-heading-identity">
                <div className="reader-heading-art" data-kind={kind}>
                  {headingFile ? <FileIdentity name={headingFile.name} mime={headingFile.type} /> : <KindIcon size={20} strokeWidth={1.75} aria-hidden="true" />}
                </div>
                <div className="reader-heading-title min-w-0">
                  {!conversationTurn && materials.length > 1 ? (
                    <div ref={pickerRef} className="relative min-w-0" data-reader-material-picker>
                      <button data-export-reading-label
                        onClick={() => setPickerOpen((v) => !v)}
                        aria-expanded={pickerOpen} aria-controls={pickerOpen ? 'reader-material-switcher' : undefined}
                        aria-label={`${t('reader.switchMaterial')} · ${shownTitle}`} data-tooltip={fileHint} data-tooltip-overflow={!readerDocument || undefined}
                        className="reader-heading-picker flex items-center gap-1 text-title font-semibold text-ink min-w-0 max-w-full text-left rounded-control hover:text-accent transition-colors"
                      >
                        <span className="reader-heading-name">{headingName}</span>
                        <ChevronDown size={13} strokeWidth={1.75} className="shrink-0 text-ink-faint" />
                      </button>
                      {pickerOpen && (
                        <div id="reader-material-switcher" data-reader-material-menu className="reader-heading-menu absolute left-0 top-full mt-1 z-50 bg-card border border-line rounded-overlay shadow-lg p-1 max-h-[calc(50*var(--ui-vh))] overflow-y-auto">
                          {materials.map((m) => {
                            const name = materialTitle(m, markdownFallback);
                            return (
                              <button key={m.id}
                                onClick={() => { setPickerOpen(false); if (m.id !== node.id) useUiStore.getState().setReaderNodeId(m.id, m.data.stepKind === 'markdown' ? { attachmentId: '' } : undefined); }}
                                aria-current={m.id === node.id || undefined} data-tooltip={name} data-tooltip-overflow
                                className={`w-full text-left px-3 py-1.5 text-control truncate rounded-control transition-colors ${m.id === node.id ? 'text-accent bg-accent/10' : 'text-ink hover:bg-wash'}`}
                              >
                                {name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className="reader-heading-name text-title font-semibold text-ink" data-cursor="neutral" tabIndex={headingFile ? 0 : undefined}
                      data-tooltip={fileHint} data-tooltip-overflow={!readerDocument || undefined}>{headingName}</span>
                  )}
                  <div className="reader-heading-detail text-meta text-ink-faint" data-cursor="neutral">
                    {!readerDocument && numPages != null && <span>{numPages === 1 ? t('attach.onePage') : fmt(t('attach.pages'), { n: numPages })}</span>}
                    {(officeBody || pdfOriginal) && <span ref={setDocumentStatus} className="reader-heading-status" />}
                    {readerDocument?.documentFrozen && !officeBody && <span className="reader-heading-status">{t('officeDocument.frozen')}</span>}
                    {!readerDocument && headingDetail && headingDetail !== shownTitle && <span className="reader-heading-meta">{headingDetail}</span>}
                    {canEditMarkdown && !editingMarkdown && markdownDraft.hasDraft && <span data-export-omit="edit">{t('reader.markdownDraftStatus')}</span>}
                  </div>
                </div>
              </div>
              {!readerDocument && <div className="reader-heading-file-tools">
                {!exportBody && !isViewerMode && documentAttachment &&
                  <DocumentFreezeButton nodeId={node.id} attachment={documentAttachment} />}
                {!exportBody && (conversationTurn || kind === 'markdown' || kind === 'link'
                  ? <StructureEntry nodeId={node.id} data={data} />
                  : attachments.length === 1 && <StructureEntry nodeId={node.id} file={attachments[0]} />)}
                {!exportBody && !conversationTurn && !isViewerMode && !reviewPdf && <ReadingEntry nodeId={node.id} data={data} />}
              </div>}
            </div>
            <div className="reader-heading-toolbar">
              {officeBody && <div className="reader-office-tools" ref={setDocumentActions} />}
              {conversationTurn && !exportBody && (
                <div role="group" aria-label={t('reader.conversation')} className="reader-heading-views text-control">
                  {(['question', 'response'] as const).map(turn => (
                    <button key={turn} type="button" aria-pressed={turn === conversationTurn}
                      onClick={() => useUiStore.getState().setReaderNodeId(node.id, { conversationTurn: turn })}>
                      {t(turn === 'question' ? 'panel.question' : 'panel.response')}
                    </button>
                  ))}
                </div>
              )}
              {hasViewControls && (
                <div className="reader-heading-views text-control">
                  {(!documentAttachment || !!pdfAtt) && <button
                    onClick={() => { setLanding(null); setView('original'); }}
                    aria-pressed={view === 'original'}
                  >
                    {t('reader.viewOriginal')}
                  </button>}
                  <button
                    onClick={() => { setLanding(null); setReadDocumentCopy(false); setView('text'); }}
                    aria-pressed={view === 'text'}
                  >
                    {documentAttachment ? t('document.body') : t('reader.viewText')}
                  </button>
                </div>
              )}
              <div className="reader-heading-tools">
                {linkSource && <a href={linkSource} target="_blank" rel="noopener noreferrer"
                  className="reader-heading-action" data-reader-source-link>
                  <ExternalLink size={15} strokeWidth={1.75} />{t('reader.openSourcePage')}
                </a>}
                {readingHighlighter}
                {readingHighlighter && bodyMarks.length > 0 && <ReaderHighlightMenu entries={bodyMarks} penRef={materialHighlighter.buttonRef} />}
                {conversationTurn && !exportBody && !!textBody.trim() && <MessageCopyButton kind={conversationTurn} text={textBody} />}
                {kind === 'response' && !exportBody && !isViewerMode && !data.isLoading && data.responses?.length > 1 &&
                  <ResponseVersions nodeId={node.id} index={data.responseIndex} count={data.responses.length} allowDelete={false} />}
                {!moreActions && copyAction}
                {(pdfAtt || imageAtts.length > 0 || htmlAtt || linkHtml) && !(htmlOriginal && scriptOnly) && view === 'original' && !isViewerMode && (
                  <button
                    onClick={() => {
                      if (materialHighlighter.active) materialHighlighter.toggle();
                      setExcerpt(null);
                      setClipMode(v => !v);
                    }}
                    data-reader-clip-toggle aria-pressed={clipMode} aria-label={pdfAtt ? t('reader.clip') : undefined}
                    data-tooltip={pdfAtt ? t(clipMode ? 'reader.pdfClipExit' : 'reader.pdfClipTitle') : clipMode ? undefined : t('reader.clipTitle')}
                    className="reader-heading-action"
                  >
                    <Crosshair size={13} strokeWidth={1.75} />
                    <span>{clipMode && !pdfAtt ? t('reader.clipActive') : t('reader.clip')}</span>
                  </button>
                )}
                {pdfOriginal && <div ref={setDocumentActions} className="reader-heading-tools empty:hidden" />}
                {!pdfAtt && imageAtts.length > 0 && !isViewerMode && (
                  <button
                    onClick={() => { if (hasVisionModel) imageAtts.forEach((a) => void extractImage(node.id, a.id)); }}
                    disabled={!hasVisionModel || imageAtts.some((a) => a.isExtracting)}
                    data-image-recognize data-tooltip={t('reader.imageRecognizeTitle')}
                    className="reader-heading-action"
                  >
                    {imageAtts.some((a) => a.isExtracting)
                      ? <Loader2 size={13} strokeWidth={1.75} className="animate-spin" />
                      : <ScanText size={13} strokeWidth={1.75} />}
                    {t(imageAtts.some((a) => a.extractedText?.trim()) ? 'reader.imageReRecognize' : 'reader.imageRecognize')}
                  </button>
                )}
                {showPdfRecognition && recognizing && (
                  <span className="flex flex-wrap items-center gap-2 text-control text-accent">
                    <Loader2 size={13} strokeWidth={1.75} className="animate-spin" />
                    {progress ? fmt(t('reader.recognizing'), { a: progress[0], b: progress[1] }) : '…'}
                    <button type="button" data-export-omit="run" onClick={() => { cancelRef.current = true; }} className="text-ink-muted hover:text-danger underline decoration-dotted">
                      {t('reader.stop')}
                    </button>
                  </span>
                )}
              </div>
              {!(readerDocument && officeBody) && discussionTools}
              {readerDocument && !officeBody && documentMenu()}
            </div>
            <div className="reader-heading-window">
              {!exportBody && !editingMarkdown && <button type="button" data-reader-locate-source data-export-omit="run"
                onClick={() => locateOnCanvas(node.id)} className="canvas-toolbar-button"
                aria-label={t('reader.locate')}>
                <LocateFixed size={15} strokeWidth={1.75} />
              </button>}
              {!readerDocument && (moreActions ? documentMenu() : downloadFile && <DocumentOriginalButton attachment={downloadFile} />)}
              {docked ? expandButton : uiViewport().width >= DOCK_MIN_WINDOW && (
                <button onClick={() => { setExpandedForJump(false); useUiStore.getState().setReaderMode('dock'); }} aria-label={t('reader.dock')} data-reader-dock className="canvas-toolbar-button">
                  <Minimize2 size={15} strokeWidth={1.75} />
                </button>
              )}
              <button onPointerDown={event => { if (officeBody) event.preventDefault(); }}
                onClick={close} data-material-reader-close aria-label={t(readerDocument ? 'reader.closeDetails' : 'panel.close')} className="canvas-toolbar-button">
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
            {attachmentOptions.length > 1 && <select aria-label={t('document.selectAttachment')} data-reader-attachment-select
              value={activeAttachment?.id ?? ''}
              onChange={event => useUiStore.getState().setReaderNodeId(node.id, { attachmentId: event.target.value })}
              data-editor="field" className="reader-heading-attachment">
              {!activeAttachment && <option value="">{t('document.allAttachments')}</option>}
              {attachmentOptions.map(att => <option key={att.id} value={att.id}>{att.name}</option>)}
            </select>}
          </div>
        </header>
        {readerDocument && readingHistoryOpen && <ReadingPopover anchor={documentMenuRef}
          source={readingSource(node.id, data, readerDocument)} close={() => setReadingHistoryOpen(false)} />}

        {/* body: document column + (optional) thread view — beside the text
            in the overlay, stacked under it in the docked column */}
        <div className="reader-reading-space">
        <div className="reader-reading-layout relative">
        <div className="reader-document-column">
        <div ref={bodyRef} data-cursor={canStartMarkdownEdit ? 'text' : view === 'original' && pdfAtt ? 'neutral' : 'native'}
          {...(canStartMarkdownEdit && markdownPreviewProps)}
          onBlur={editingMarkdown ? markdownEdit.onBlur : undefined}
          onMouseUp={handleMouseUp} onScroll={(e) => { if (!canEditMarkdown) scrollMemory.set(scrollKey, e.currentTarget.scrollTop); }}
          className={`flex-1 min-w-0 min-h-0 overscroll-contain ${officeBody || video ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'}`}
          data-reader-body data-reader-source={node.id} data-reader-kind={kind}>
          {canEditMarkdown && <MarkdownViewportAnchor root={bodyRef} point={markdownPoint} memoryKey={readerJump?.rulerMark || readerJump?.page || landing ? undefined : markdownDraft.key} reading=".reader-prose"
            editor="[data-reader-markdown-editor] textarea" editing={editingMarkdown} source={editingMarkdown ? markdownDraft.value : data.question} />}
          {exportBody !== undefined ? <div data-export-reading-body>
            {exportBody.textHtml && <div className="reader-prose" data-reader-highlight-surface>
              <div dangerouslySetInnerHTML={{ __html: exportBody.textHtml }} />
            </div>}
            {exportBody.fileId && <div data-reading-file={exportBody.fileId}>
              {exportBody.imageSrc && imagePane}
              {exportBody.fileHtml && <div className={exportBody.original && !exportBody.imageSrc ? undefined : 'reader-prose markdown-body text-body text-ink'}
                dangerouslySetInnerHTML={{ __html: exportBody.fileHtml }} />}
            </div>}
            {exportBody.extra && <div className="reader-prose markdown-body text-body text-ink" dangerouslySetInnerHTML={{ __html: exportBody.extra }} />}
          </div> : <>
          {view === 'original' && pdfAtt && (
            <Suspense fallback={<p className="p-4 text-control text-ink-faint">{t('reader.loading')}</p>}>
              <PdfDocumentView nodeId={node.id} attachment={pdfAtt} anchorsByPage={anchorsByPage}
                actionsHost={documentActions} statusHost={documentStatus}
                readerSelection={{ button: pdfPenRef, pages: excerpt?.pdfSelection?.attachment === pdfAtt ? excerpt.pdfSelection.pages : undefined, dismiss: () => setExcerpt(null) }}
                activeThreadId={threadId} onAnchorClick={setThreadId} clipMode={clipMode} onClipped={handleClipped}
                onCancelClip={() => setClipMode(false)} />
            </Suspense>
          )}

          {htmlOriginal && (
            <HtmlMaterialView key={htmlAtt?.id ?? node.id} source={htmlOriginal} baseUrl={htmlAtt ? undefined : data.linkUrl}
              nodeId={node.id} attachmentId={htmlAtt?.id} highlighter={materialHighlighter} onScriptOnlyChange={setScriptOnly}
              onSelect={previewParts ? undefined : s => setExcerpt(s ? { ...s, attachmentId: htmlAtt?.id, htmlSource: htmlOriginal } : null)}
              clipMode={clipMode} onClipped={handleClipped} />
          )}

          {view === 'original' && !pdfAtt && !htmlAtt && nbAtt && (
            <NotebookView key={nbAtt.id} att={nbAtt} />
          )}

          {imagePane}

          {video && <VideoMaterial nodeId={node.id} file={video} jump={videoJump} />}
          {view === 'text' && !video && (
            <div className={nativeOffice ? 'flex-1 min-h-0 flex flex-col' : 'reader-prose'} data-reader-highlight-surface data-highlighter-active={materialHighlighter.active || undefined}>
              {editableAttachment && !nativeOffice && !readDocumentCopy && !isViewerMode && <p className="text-control text-ink-faint mb-4">
                {t('document.legacySource')}
              </p>}
              {kind === 'response' && !exportBody && !data.isLoading && <AnswerWorkSummary key={data.responseIndex} data={data} />}
              {kind === 'response' && !exportBody && data.isLoading ? (
                <StreamingAnswer data={data}>
                  <div className="markdown-body text-body text-ink" data-reader-highlight-content aria-busy="true">
                    <AnswerMarkdown data={data} />
                  </div>
                </StreamingAnswer>
              ) : canEditMarkdown && editingMarkdown ? (
                <div data-reader-markdown-editor={node.id} className="flex min-w-0 flex-col gap-related">
                  <textarea rows={12} value={markdownDraft.value} aria-label={t('content.editMarkdown')}
                    aria-describedby="reader-markdown-edit-hint" placeholder={t('content.markdownPlaceholder')}
                    data-editor="prose" data-editor-border="none" className="resize-none"
                    onChange={event => markdownDraft.change(event.target.value)} onKeyDown={event => {
                      if (!isImeComposing(event) && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        saveMarkdown();
                      }
                    }} />
                </div>
              ) : editableAttachment && !readDocumentCopy ? (
                nativeOffice
                  ? <Suspense fallback={<p className="text-control text-ink-faint">{t('richDocument.loading')}</p>}>
                    <OfficeDocumentEditor key={documentVisit} editDocument={documentVisit > 0} nodeId={node.id} attachment={nativeOffice} readOnly={isViewerMode} rulerMark={landing?.rulerMark}
                      renderNodeTools={readerDocument ? (commands, navigation) => <>{discussionTools}{documentMenu(commands, navigation)}</> : undefined}
                      actionsHost={documentActions} statusHost={documentStatus}
                      reading={{ page: landing?.officeTarget ? undefined : landing?.page, officeTarget: landing?.officeTarget, anchorsByPage,
                        activeThreadId: threadId, onAnchorClick: setThreadId,
                        selection: { button: pdfPenRef, pages: excerpt?.pdfSelection?.pages, revision: excerpt?.geometry?.docxRevision,
                          dismiss: () => setExcerpt(null) } }}
                      onRulerMarkHandled={mark => setLanding(current => current?.rulerMark === mark ? null : current)} />
                    </Suspense>
                  : <DocumentRichBody attachment={editableAttachment} />
              ) : previewParts ? <StreamingFileText parts={previewParts} /> : !hasBodyText && !sections.some(section => section.heading) ? (
                activity.length ? null : htmlAtt?.isExtracting ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-control text-ink-muted">
                    <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-accent" /> {t('reader.loading')}
                  </div>
                ) : (
                  <p className="text-body text-ink-muted">
                    {htmlAtt ? t('reader.htmlNoText') : t('reader.empty')}
                  </p>
                )
              ) : (
                sections.map((s, i) => (
                  <div key={i} data-page={s.page ?? undefined} data-md-base={s.offset || undefined}>
                    {s.heading && <div className="markdown-body text-body text-ink"><h3>{s.heading}</h3></div>}
                    {s.page != null && !documentAttachment && (
                      <div className="reader-page-caption text-meta">{fmt(t('pdfDocument.page'), { page: s.page })}</div>
                    )}
                    <div className="markdown-body text-body text-ink" data-reader-highlight-content data-reading-attachment={s.attachmentId}
                      data-prompt-guidance-turn={s.guidanceId}>
                      {kind === 'response'
                        ? <AnswerMarkdown data={data} text={s.md} highlights={s.highlights} />
                        : <Markdown highlights={s.highlights} chat={conversationTurn === 'question'} preserveQuestionLayout={conversationTurn === 'question'}
                            preserveLineBreaks={kind === 'markdown' && data.stepKind === 'markdown'}>{s.md}</Markdown>}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
          </>}
        </div>

        {!exportBody && !isViewerMode && !video && !editingMarkdown &&
          (conversationTurn || kind === 'markdown' || kind === 'link'
            ? <ReadingRuler key={scrollKey} nodeId={node.id} data={data} turn={conversationTurn} />
            : attachments.length === 1 && <ReadingRuler key={attachments[0].id} nodeId={node.id} data={data} fileId={attachments[0].id} />)}
        </div>

        {/* thread view: the thread lives on the canvas; this is its reading
            view — quote, streaming answer, follow-up. A rail beside the text
            in the overlay; docked, a band under the text (the column has
            no width to spare, and the answer belongs where you read). */}
        {showingThread && (
          <div className="reader-discussion" data-reader-rail data-reader-thread={docked || undefined}>
            <div className="reader-column reader-discussion-heading">
              <span className="flex-1 min-w-0 text-title font-semibold text-ink">{t('harness.viewChat')}</span>
              {followButton}
              {!isViewerMode && railCanHighlight && (
                <HighlighterButton
                  active={railHighlighter.active}
                  buttonRef={railHighlighter.buttonRef}
                  onClick={() => {
                    if (!railHighlighter.active && materialHighlighter.active) materialHighlighter.toggle();
                    setExcerpt(null);
                    railHighlighter.toggle();
                  }}
                  className="size-control-size shrink-0"
                />
              )}
              {!isViewerMode && railCanHighlight && railMarks.length > 0 && <ReaderHighlightMenu entries={railMarks} penRef={railHighlighter.buttonRef} />}
              <button
                onClick={() => locateOnCanvas(thread[0].id)}
                aria-label={t('reader.locate')}
                className="reader-discussion-action"
              >
                <LocateFixed size={13} strokeWidth={1.75} />
              </button>
              <button
                onClick={() => setThreadId(null)}
                aria-label={t('reader.threadClose')}
                className="reader-discussion-action"
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            </div>
            <div ref={railRef} data-cursor="native" onMouseUp={railHighlighter.markSelection} className="reader-discussion-turns">
              <div className="reader-column">
                {thread.map((turn) => (
                  <div key={turn.id} data-reader-turn={turn.id} className="relative">
                    {turn.questions.map(part => <div key={part.guidanceId ?? ''} className="conversation-user-message markdown-body text-body ms-auto"
                      data-turn-question={turn.id} data-prompt-guidance-turn={part.guidanceId}
                      data-highlight-turn={canHighlightConversation(turn.data) ? 'question' : undefined}
                      data-highlighter-active={(railHighlighter.active && canHighlightConversation(turn.data)) || undefined}>
                      <Markdown chat base={turn.data.agentSession?.cwd ?? turn.data.importSource?.cwd} preserveQuestionLayout
                        highlights={conversationHighlights(turn.marks, 'question', part.guidanceId)}>{part.text}</Markdown>
                    </div>)}
                    {!turn.data.isLoading && <AnswerWorkSummary key={turn.data.responseIndex} data={turn.data}
                      entries={turn.entries} compact penActive={railHighlighter.active} />}
                    <StreamingAnswer data={turn.data} entries={turn.entries} compact>
                      <div className="conversation-answer markdown-body text-body text-ink" data-turn-answer={turn.id}
                        data-highlight-turn={canHighlightConversation(turn.data) ? 'response' : undefined}
                        data-highlighter-active={(railHighlighter.active && canHighlightConversation(turn.data)) || undefined}>
                        <AnswerMarkdown data={turn.data} highlights={conversationHighlights(turn.marks, 'response')} />
                      </div>
                    </StreamingAnswer>
                  </div>
                ))}
              </div>
            </div>
            {followBar}
          </div>
        )}
        </div>
        </div>
        {!showingThread && (editingMarkdown ? markdownEditFooter : followBar)}
    </>
  );

  const excerptAction = !guidedReading && excerpt && (
    <button type="button" ref={excerptRef} data-reader-clip-markdown data-export-omit="edit"
      className="fixed z-[95] -translate-x-1/2 inline-flex items-center gap-control-gap min-h-control-size px-related bg-card text-control text-ink border border-line rounded-control shadow-md hover:bg-wash"
      style={{ left: excerptLeft, top: excerptTop }}
      onMouseDown={event => event.preventDefault()} onClick={saveSelectionAsMarkdown}
      data-tooltip={t('reader.saveAsMarkdown')}>
      <nodeKindIcons.markdown size={14} strokeWidth={1.75} aria-hidden="true" />{t('reader.clipText')}
    </button>
  );

  // the strip: not even the narrowest column fits beside the node panel. The
  // material's name stays in view; the chevron closes the details column
  // so the column returns.
  if (docked && collapsed) {
    return (
      <div role="complementary" aria-label={shownTitle} className="absolute inset-y-0 left-0 z-[30] bg-card border-r border-line flex flex-col items-center py-related gap-related" style={{ width: READER_STRIP_WIDTH }} data-type-surface="reading" data-material-reader data-reader-strip>
        <button onClick={() => useUiStore.getState().setPanelOpen(false)} aria-label={t('reader.stripExpand')} data-reader-strip-expand className="canvas-toolbar-button">
          <ChevronRight size={15} strokeWidth={1.75} />
        </button>
        {headerIcon}
        <span className="text-title font-medium text-ink truncate [writing-mode:vertical-rl] min-h-0" data-tooltip={shownTitle} data-tooltip-overflow>{shownTitle}</span>
        <div className="flex-1" />
        {expandButton}
        <button onClick={close} data-material-reader-close aria-label={t('panel.close')} className="canvas-toolbar-button">
          <X size={15} strokeWidth={1.75} />
        </button>
      </div>
    );
  }

  // The docked sheet occupies the first workspace column.
  if (docked) {
    return (
      <div ref={layerRef} role="complementary" tabIndex={-1} aria-label={shownTitle} className={`absolute inset-y-0 left-0 z-[30] flex flex-col ${resizing ? 'select-none' : ''}`}
        style={{ width: dockWidth }} data-type-surface="reading" data-material-reader data-reader-docked>
        <div className="reader-dock-sheet">{inner}</div>
        <div ref={resizeHandle}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={event => finishResize(true, event)}
          onPointerCancel={event => finishResize(false, event)}
          onLostPointerCapture={event => finishResize(false, event)}
          onDoubleClick={onResizeDoubleClick}
          data-cursor="resize-column" data-resizing={resizing || undefined}
          className="absolute right-0 top-0 h-full w-[8px] -mr-[3px] z-20 touch-none"
          role="separator" aria-orientation="vertical"
          aria-label={t(fittedWidth === undefined ? 'reader.resizeFit' : 'reader.resizeRestore')}
          data-reader-resize
        />
        {/* Older engines position the editor above the dock. Cover both the
            iframe and canvas until capture ends, even at a width limit. */}
        {resizing && createPortal(<div aria-hidden="true" data-reader-resize-overlay data-type-surface="portal" data-cursor="resize-column"
          className="fixed inset-0 z-40 select-none" />, document.body)}
        {excerptAction}
      </div>
    );
  }

  // the overlay: the reader as a focused sheet over the canvas
  return (
    <div data-scrim="viewport" data-scrim-light="soft" className="fixed inset-0 z-[80] flex items-center justify-center animate-fade-in" data-type-surface="reading" data-material-reader>
      <div ref={layerRef} role="dialog" aria-modal="true" aria-label={shownTitle} tabIndex={-1} className={`bg-card rounded-panel shadow-lg border border-line ${threadId ? "w-[min(1480px,calc(96*var(--ui-vw)))]" : "w-[min(1060px,calc(94*var(--ui-vw)))]"} h-[calc(93*var(--ui-dvh))] flex flex-col overflow-hidden`}>
        {inner}
      </div>
      {excerptAction}
    </div>
  );
}

// One image material: the picture at column width × zoom, with the same
// rubber-band capture as PDF pages — cropped from the ORIGINAL resolution,
// so a clip of a zoomed-out image loses nothing.
function ImageFigure({ att, source, zoom, clipMode, onClipped }: {
  att: Attachment; source?: string; zoom: number; clipMode: boolean;
  onClipped: ClipHandler;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const { band, regionProps } = useRegionSelection(holderRef, clipMode && 'clip', (rect, screen) => {
    const image = imgRef.current;
    if (rect[2] < 0.02 || rect[3] < 0.01 || !image?.naturalWidth) return;
    onClipped(1, rect, cropRegion(image, rect), screen);
  });
  return (
    <figure className="shrink-0" data-reader-image style={{ '--reader-image-zoom': zoom } as CSSProperties}>
      <div ref={holderRef} className="relative">
        <AttachmentImage file={source ? undefined : att}
          ref={imgRef}
          src={source ?? `data:${att.type};base64,${att.content}`}
          alt={att.name}
          draggable={false}
          className="w-full rounded-content border border-line bg-white select-none"
        />
        {clipMode && (
          <div
            data-cursor="crosshair" className="absolute inset-0"
            style={{ zIndex: 6, touchAction: 'none' }}
            data-clip-overlay={att.id}
            {...regionProps}
          >
            {band && <div className="absolute border-2 border-warm bg-warm/10 rounded-none pointer-events-none" style={areaStyle(band)} />}
          </div>
        )}
      </div>
      <figcaption className="mt-related text-meta text-ink-faint break-words">{att.name}</figcaption>
    </figure>
  );
}
