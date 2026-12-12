import { appSettings } from '../lib/disk-storage';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { officeDocumentBoundaryRef } from '../lib/office-document-session';
import { useSessionDraft } from '../lib/use-session-draft';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import MarkdownViewportAnchor from './MarkdownViewportAnchor';
import { useMarkdownDraft, useMarkdownEditSurface } from '../lib/use-markdown-draft';
import { getNodeNameSource } from '../lib/node-display-name';
import { markdownLabel } from '../lib/ruler-chapters';
import { canHighlightConversation, useTextHighlighter } from '../lib/use-text-highlighter';
import { attachmentHighlights, conversationHighlights, conversationHighlightTexts, highlightFoundIn } from '../lib/highlight-match';
import { useProjects } from '../store/projects';
import { ChevronDown, ChevronRight, Copy, Crosshair, ExternalLink, LocateFixed, Loader2, Maximize2, PanelLeft, RefreshCw, ScanText, Send, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import { fileIconFor, nodeKindIcons } from '../lib/content-icons';
import type { Attachment, ThoughtNode } from '../types';
import { useStore } from '../store';
import { useUiStore, toast } from '../lib/ui-store';
import { useModels } from '../lib/use-models';
import { generateDigest, recognitionPageCount, recognizePdfPages, spawnContentNode, extractImage } from '../lib/content';
import { effectiveNodeGeometry, newNodeWidth } from '../lib/node-geometry';
import { isStructuralEdge } from '../lib/graph';
import { AnswerMarkdown, Markdown } from './Markdown';
import { generateId, isImeComposing } from '../utils';
import { useT, fmt } from '../i18n';
import { isViewerMode } from '../lib/viewer';
import { HtmlMaterialView } from './HtmlMaterialView';
import { webSourceUrl } from '../lib/html-material';
import { isHtmlFile } from '../lib/attachments';
import { NotebookView } from './NotebookView';
import { isNotebook } from '../lib/notebook';
import { hasNativeOfficeSource, isOfficeDocument } from '../lib/office-formats';
import { documentCopyText, isEditableDocument } from '../lib/document-copy';
import DocumentRichBody from './DocumentRichBody';
import { StreamingFileText } from './FileTextPreview';
import { previewTextParts, useFileEditPreview } from '../lib/document-edit-preview';
import DocumentOriginalButton from './DocumentOriginalButton';
import FileIdentity from './FileIdentity';
import { fileSizeLabel } from '../lib/file-identity';
import './MaterialReaderHeader.css';
import DocumentFreezeButton from './DocumentFreezeButton';
import SearchToggles from './ui/SearchToggles';
import './ReaderQuestions.css';
import HighlighterButton from './ui/HighlighterButton';
import ReaderHighlightMenu, { type ReaderHighlightEntry } from './ReaderHighlightMenu';
import { MessageCopyButton, ResponseVersions } from './ui/ResponseActions';
import { copyText } from '../lib/export';
import { readerDockGeometry, READER_MIN_WIDTH, READER_DEFAULT_WIDTH, READER_STRIP_WIDTH, DOCK_MIN_WINDOW, type ReaderDock } from '../lib/reader-dock';
import { clampPanelWidth } from '../lib/constants';
import { screenToUi, uiToScreen, uiViewport } from '../lib/ui-scale';
import { findHighlightedPassage, revealHighlight, revealMountedPdfHighlight } from '../lib/highlight-navigation';
import { indexRulerHeadings } from '../lib/ruler-heading-navigation';
import { findRichHighlightRange } from '../lib/document-highlights';
import { readPdfTextSelection } from '../lib/pdf-text-selection';
import type { OfficeReading } from './OfficeDocumentPreview';
import { formatAnchorPages } from '../lib/pdf-mark';
import './ReaderContent.css';

// MaterialReader: the reading overlay — a VIEW onto a material node, never a
// container. Select a passage (in the original PDF's text layer, or in the
// extracted Markdown copy) and ask: the question lands on the canvas
// IMMEDIATELY as a branch node wired to this material (the One Rule; nothing
// happens at close time). Scanned PDFs have no text layer, so the extracted
// copy is the readable surface there; "Recognize" rewrites page images into
// Markdown through the same visible-extraction channel image nodes use.

const DocumentEditor = lazy(() => import('./DocumentEditor'));
const PdfDocumentView = lazy(() => import('./PdfDocumentView'));

const PAGE_MARK_SPLIT = /<!--\s*tdag-page:(\d+)\s*-->/;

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
  n.data.stepKind === 'file' || n.data.stepKind === 'link' || n.data.stepKind === 'markdown'
  || (!n.data.stepKind && (n.data.attachments ?? []).some((a) => a.type === 'application/pdf'));

export default function MaterialReader({ onLocate, detailsOpen = false }: { onLocate: (id: string) => void; detailsOpen?: boolean }) {
  const readerNodeId = useUiStore((s) => s.readerNodeId);
  const readerAttachmentId = useUiStore((s) => s.readerAttachmentId);
  const conversationTurn = useUiStore(s => s.readerConversationTurn);
  const node = useStore((s) => (readerNodeId ? s.nodes.find((n) => n.id === readerNodeId) : undefined));
  const mode = useUiStore(s => s.readerMode);
  const preferredWidth = useUiStore(s => s.readerWidth);
  const detailsWidth = useUiStore(s => detailsOpen ? s.panelWidth : 0);
  const [windowWidth, setWindowWidth] = useState(() => uiViewport().width);
  useEffect(() => {
    const measure = () => setWindowWidth(uiViewport().width);
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const dock = readerDockGeometry(windowWidth, !!node && mode === 'dock', preferredWidth,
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
      if (kind === 'file' && selected.data.attachments?.some(hasNativeOfficeSource)) return;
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
    // the node can be deleted from the canvas while the reader is open
    if (readerNodeId && !node) useUiStore.getState().setReaderNodeId(null);
  }, [readerNodeId, node]);
  if (!node) return null;
  const bodyOnly = !!conversationTurn || (readerAttachmentId === '' && !!node.data.attachments?.length
    && (node.data.stepKind === 'markdown' || node.data.stepKind === 'link'));
  const documents = node.data.attachments?.filter(isEditableDocument) ?? [];
  const attachment = bodyOnly ? undefined : node.data.attachments?.find(att => att.id === readerAttachmentId) ?? documents[0];
  return <ReaderOverlay key={JSON.stringify([node.id, attachment?.id, bodyOnly, conversationTurn])} node={node} onLocate={onLocate}
    dock={dock} activeAttachment={attachment} conversationTurn={conversationTurn} bodyOnly={bodyOnly} />;
}

type ExportReaderBody = { extra: string; fileId?: string; fileHtml?: string; imageSrc?: string; original?: boolean; textHtml?: string; relatedQuestions?: ThoughtNode[] };
type SelectionGeometry = Pick<NonNullable<ThoughtNode['data']['anchor']>, 'rects' | 'additionalPages' | 'docxRevision' | 'officeTarget'>;

// Keep the first material on its native reading surface. Saved annotations,
// alternate text and additional attachments remain available in the same sheet.
export function CanvasExportReader({ node, body, dock, relatedQuestions }: { node: ThoughtNode; body: string; dock: ReaderDock; relatedQuestions?: ThoughtNode[] }) {
  const att = node.data.attachments?.[0];
  const content: ExportReaderBody = { extra: body, relatedQuestions };
  if (att && node.data.stepKind === 'file' && body) {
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
    activeAttachment={markdownBody ? undefined : att} conversationTurn={node.data.stepKind ? undefined : 'response'} exportBody={content} />;
}

function ReaderOverlay({ node, onLocate, dock, activeAttachment, conversationTurn, bodyOnly, exportBody }: { node: ThoughtNode; onLocate: (id: string) => void; dock: ReaderDock; activeAttachment?: Attachment; conversationTurn?: 'question' | 'response'; bodyOnly: boolean; exportBody?: ExportReaderBody }) {
  const t = useT();
  const projectId = useProjects(s => s.activeId) ?? 'default';
  const draftPrefix = `reader:${projectId}:${node.id}`;
  const layerRef = useRef<HTMLDivElement>(null);
  const officeFrameRef = useMemo(() => ({ get current() { return officeDocumentBoundaryRef(layerRef).current; } }), []);
  const data = node.data;
  const documentAttachment = activeAttachment && isEditableDocument(activeAttachment) ? activeAttachment : undefined;
  const editableAttachment = documentAttachment && isOfficeDocument(documentAttachment) ? documentAttachment : undefined;
  const [readDocumentCopy, setReadDocumentCopy] = useState(false);
  const [documentVisit, setDocumentVisit] = useState(0);
  const nativeOffice = !readDocumentCopy && editableAttachment && hasNativeOfficeSource(editableAttachment) ? editableAttachment : undefined;
  // Three faces, one body (lib/reader-dock decides which): the full-screen
  // overlay; the column docked on the canvas's left, where the canvas and
  // the node panel stay live beside the text; and, when not even the
  // narrowest column fits, a strip that keeps the material's name. Docked,
  // a question asked here still lands on the canvas (the One Rule), but its
  // answer reads right here, in the thread view stacked under the text; the
  // canvas's selection and camera stay where they were.
  const [expandedForJump, setExpandedForJump] = useState(false);
  const docked = dock.docked && !(expandedForJump && dock.collapsed);
  const collapsed = docked && dock.collapsed;
  const [resizing, setResizing] = useState(false);
  const onResizePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setResizing(true);
  };
  const onResizePointerMove = (e: React.PointerEvent) => {
    if (!resizing) return;
    useUiStore.getState().setReaderWidth(Math.min(dock.maxWidth, Math.max(READER_MIN_WIDTH, Math.round(screenToUi(e.clientX)))));
  };
  const onResizePointerUp = (e: React.PointerEvent) => {
    if (!resizing) return;
    setResizing(false);
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    appSettings.setItem('thoughtdag.readerWidth', String(useUiStore.getState().readerWidth));
  };
  const onResizeDoubleClick = () => {
    useUiStore.getState().setReaderWidth(READER_DEFAULT_WIDTH);
    appSettings.removeItem('thoughtdag.readerWidth');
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
  const textSources = useMemo((): { text: string; attachmentId?: string; heading?: string }[] => {
    if (kind === 'response') return [{ text: data.response }];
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
  }, [documentAttachment, kind, attachments, data.question, data.response]);
  const textBody = useMemo(() => textSources.map(part => part.text).join('\n\n'), [textSources]);
  const stream = useFileEditPreview(projectId, node.id, attachments.length === 1 ? attachments[0].id : '');
  const previewParts = !documentAttachment ? previewTextParts(textBody, stream) : null;
  const { sections, bodyMarks } = useMemo(() => {
    const entries = new Map<string, ReaderHighlightEntry>();
    const sections = textSources.flatMap(({ text, attachmentId, heading }) => {
      const marks = attachmentId ? attachmentHighlights(data, attachmentId)
        : conversationHighlights(data.highlights, conversationTurn ?? 'response');
      for (const mark of marks) {
        // An older node-scoped mark may belong to another attachment.
        if (attachmentId && !mark.attachmentId && !highlightFoundIn(text, mark.text)) continue;
        entries.set(mark.id, { nodeId: node.id, mark, label: mark.attachmentId ? heading : undefined });
      }
      const highlights = new Set(marks.map(mark => mark.text));
      return splitByPageMarks(text).map((section, index) => ({ ...section, attachmentId, highlights,
        heading: index === 0 ? heading : undefined }));
    });
    return { sections, bodyMarks: [...entries.values()] };
  }, [node.id, data, textSources, conversationTurn]);

  // ── PDF document + text-layer probe ──
  const [view, setView] = useState<'original' | 'text' | 'digest'>(documentAttachment
    ? (pdfAtt ? 'original' : 'text')
    : imageAtts.length || htmlAtt || nbAtt || linkHtml ? 'original' : 'text');
  // image view zoom: 1 = fit the column; beyond it the row scrolls sideways
  const [imgZoom, setImgZoom] = useState(1);
  // zoomed past the column, the mouse drags the picture around: horizontal
  // pan on the image row, vertical on the reader body — one grab, both axes
  const imgPanRef = useRef<HTMLDivElement>(null);
  const [imageCanPan, setImageCanPan] = useState(false);
  const [imagePanning, setImagePanning] = useState(false);
  const imagePan = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const [digestBusy, setDigestBusy] = useState(false);
  // the digest works off extractedText, so HTML materials digest the same
  // way PDFs do — docAtt is whichever document this material carries
  const docAtt = documentAttachment ?? htmlAtt;
  const startDigest = async () => {
    if (!docAtt || digestBusy) return;
    setDigestBusy(true);
    setView('digest'); // the digest node streams; watch it arrive in place
    if (isViewerMode) return;
    const ok = await generateDigest(node.id, docAtt.id);
    setDigestBusy(false);
    if (!ok) setView(pdfAtt || htmlAtt ? 'original' : 'text');
  };
  // (p.N) references in the digest jump back into the original pages
  const jumpToPage = (n: number) => {
    setView('original');
    window.setTimeout(() => {
      bodyRef.current?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  };
  // ── selection → ask bar ──
  const [ask, setAsk] = useState<{ text: string; page: number | null; x: number; y: number; targetNodeId?: string; geometry?: SelectionGeometry } | null>(null);
  const askPages = ask?.page != null && !ask.geometry?.officeTarget?.sheet ? formatAnchorPages(ask.page, ask.geometry?.additionalPages) : null;
  const [draft, setDraft] = useSessionDraft(`${draftPrefix}:selection`);
  const askRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: !!ask, refs: [askRef], onDismiss: () => setAsk(null) });

  const handleMouseUp = (event: React.MouseEvent) => {
    if (isViewerMode || editingMarkdown || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const officePreview = target?.closest<HTMLElement>('[data-office-preview-revision]');
    const docxRevision = officePreview?.dataset.officePreviewRevision;
    if (target?.closest('[data-superdoc-editor], [data-reader-markdown-editor]')) return;
    if (nativeOffice && view === 'text' && (!docxRevision || officePreview?.dataset.officePreview !== nativeOffice.id
      || target?.closest('button, textarea'))) return;
    if (materialHighlighter.active) {
      const content = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-reader-highlight-content]') : null;
      const selection = window.getSelection();
      if (!content || !bodyRef.current?.contains(content) || !selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (content.contains(range.startContainer) && content.contains(range.endContainer)) {
        materialHighlighter.markSelection(selection, node.id, {
          source: conversationTurn === 'question' ? 'question' : undefined,
          attachmentId: content.dataset.readingAttachment,
        });
      }
      return;
    }
    window.setTimeout(() => {
      const sel = window.getSelection();
      // a plain click (no selection) anywhere in the reading surface
      // dismisses the ask bar — the draft survives for the next selection
      if (!sel || !sel.rangeCount || sel.isCollapsed || !bodyRef.current) { setAsk(null); return; }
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
        if (!pages.length || text.length < 2) { setAsk(null); return; }
        const [first, ...rest] = pages;
        const additionalPages = rest.map(({ page, rects }) => ({ page, rects }));
        setAsk({ text, page: first.page, x: event.clientX, y: event.clientY,
          geometry: { rects: first.rects, ...(additionalPages.length && { additionalPages }), ...(docxRevision && { docxRevision }) } });
        return;
      }
      const raw = sel.toString();
      const text = (view === 'original' ? raw.replace(/\s+/g, ' ') : raw).trim();
      if (text.length < 2) return;
      const rect = range.getBoundingClientRect();
      const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
      const pageEl = el?.closest('[data-page]') as HTMLElement | null;
      const page = pageEl?.getAttribute('data-page');
      setAsk({ text, page: page ? Number(page) : null, x: rect.left + rect.width / 2, y: rect.bottom });
    }, 0);
  };

  // ── the annotation rail: answers arrive WHERE you read. It shows one
  // thread (a question node grown from this material plus its linear
  // continuations) — a live view of canvas nodes, never a separate store.
  // A canvas p.N chip can pre-address the landing: open on that thread,
  // scroll to that page (one-shot; consumed here so reopen starts clean).
  const readerJump = useUiStore(s => s.readerJump);
  const [landing, setLanding] = useState<typeof readerJump>(null);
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

  const submitAsk = () => {
    const q = draft.trim();
    if (!q || !ask) return;
    // p.N provenance rides inside the quoted passage (document selections only)
    const passage = askPages && !ask.targetNodeId ? `(p.${askPages}) ${ask.text}` : ask.text;
    const prevSelected = useStore.getState().selectedNodeId;
    const question = passage.trim() ? `${passage.split('\n').map(line => `> ${line}`).join('\n')}\n\n${q}` : q;
    useStore.getState().addQuestion(question, { parentId: ask.targetNodeId ?? node.id });
    const freshId = useStore.getState().selectedNodeId;
    // docked, the reader keeps the floor: the canvas's selection (and so the
    // node panel) stay as they were; the answer reads in the thread view below
    if (docked) useStore.getState().setSelectedNodeId(prevSelected);
    // document selections remember the page they came from (both views);
    // original-view ones additionally leave a mark on that page
    if (!ask.targetNodeId && ask.page != null && freshId) {
      const anchor = { page: ask.page, ...ask.geometry, ...(documentAttachment && { attId: documentAttachment.id }) };
      useStore.setState((s) => ({
        nodes: s.nodes.map((n) => (n.id === freshId ? { ...n, data: { ...n.data, anchor } } : n)),
      }));
    }
    setThreadId(freshId); // the freshly landed node
    setDraft('');
    setAsk(null);
    window.getSelection()?.removeAllRanges();
  };

  // Clips land beside the material, scanning DOWN for the first free slot —
  // a fixed modulo grid overlaps as soon as clips outnumber its cells.
  const findClipSpot = (kind: 'markdown' | 'file'): { x: number; y: number } => {
    const st = useStore.getState();
    const base = st.nodes.find((n) => n.id === node.id);
    if (!base) return { x: 120, y: 120 };
    const x = base.position.x + effectiveNodeGeometry(base).width + 60;
    const width = newNodeWidth(st.nodes, kind);
    const boxes = st.nodes.map(n => ({ ...n.position, ...effectiveNodeGeometry(n) }))
      .filter(box => x < box.x + box.width && box.x < x + width)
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
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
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
    if (!ask || ask.targetNodeId) return;
    flyToCanvas({ left: ask.x - uiToScreen(90), top: ask.y - uiToScreen(40), width: uiToScreen(180), height: uiToScreen(36) });
    const freshId = spawnContentNode('markdown', findClipSpot('markdown'), { question: ask.text });
    const srcAttId = documentAttachment?.id ?? pdfAtt?.id ?? attachments?.[0]?.id;
    if (ask.page != null || srcAttId) {
      const anchor = {
        page: ask.page ?? 1,
        ...ask.geometry,
        ...(srcAttId ? { attId: srcAttId } : {}),
      };
      useStore.setState((s) => ({
        nodes: s.nodes.map((n) => (n.id === freshId ? { ...n, data: { ...n.data, anchor } } : n)),
      }));
    }
    toast('success', t('reader.clippedMarkdown'));
    setAsk(null);
    window.getSelection()?.removeAllRanges();
  };

  // ── area capture → an edge-less image node: the figure becomes its own
  // material, cropped straight from the rendered page canvas. Provenance
  // rides anchor.attId, the same as clipped Markdown nodes; wire it into a question
  // and the image flows to a vision model.
  const [clipMode, setClipMode] = useState(false);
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
  const handleClipped = (pageNo: number, rect: [number, number, number, number], dataUrl: string, screenRect?: { left: number; top: number; width: number; height: number }) => {
    const base64 = dataUrl.split(',')[1] ?? '';
    if (!base64) return;
    if (screenRect) flyToCanvas(screenRect);
    const freshId = spawnContentNode('file', findClipSpot('file'));
    const attId = generateId();
    const img = new Image();
    img.onload = () => {
      const cap = 320;
      const scale = Math.min(1, cap / img.width);
      const tc = document.createElement('canvas');
      tc.width = Math.max(1, Math.round(img.width * scale));
      tc.height = Math.max(1, Math.round(img.height * scale));
      tc.getContext('2d')!.drawImage(img, 0, 0, tc.width, tc.height);
      const thumb = tc.toDataURL('image/jpeg', 0.8);
      useStore.getState().addAttachment(freshId, {
        id: attId,
        name: `clip-p${pageNo}.png`,
        type: 'image/png',
        size: Math.round(base64.length * 0.75),
        addedAt: new Date().toISOString(),
        content: base64,
        thumbnailUrl: thumb,
      });
      // link snapshots aren't attachments — their clips point at the link node
      const anchor = { page: pageNo, rects: [rect], ...(docAtt ? { attId: docAtt.id } : kind === 'link' ? { attId: node.id } : {}) };
      useStore.setState((s) => ({
        nodes: s.nodes.map((n) => (n.id === freshId ? { ...n, data: { ...n.data, anchor } } : n)),
      }));
      // auto-read once (when a vision model exists): the companion text makes
      // the clip legible to text-only models too. The toast names the call
      // BEFORE it happens — no silent API spend from a drag.
      if (hasVisionModel) {
        toast('success', t('reader.clippedImageReading'));
        void extractImage(freshId, attId);
      } else {
        toast('success', t('reader.clippedImage'));
      }
    };
    img.src = dataUrl;
    setClipMode(false);
  };

  // area capture on an IMAGE material: crop from the original resolution,
  // same provenance grammar (anchor.attId), page is meaningless here.
  const handleImageClipped = (srcAtt: Attachment, rect: [number, number, number, number], dataUrl: string, screenRect?: { left: number; top: number; width: number; height: number }) => {
    const base64 = dataUrl.split(',')[1] ?? '';
    if (!base64) return;
    if (screenRect) flyToCanvas(screenRect);
    const freshId = spawnContentNode('file', findClipSpot('file'));
    const attId = generateId();
    const img = new Image();
    img.onload = () => {
      const cap = 320;
      const scale = Math.min(1, cap / img.width);
      const tc = document.createElement('canvas');
      tc.width = Math.max(1, Math.round(img.width * scale));
      tc.height = Math.max(1, Math.round(img.height * scale));
      tc.getContext('2d')!.drawImage(img, 0, 0, tc.width, tc.height);
      const thumb = tc.toDataURL('image/jpeg', 0.8);
      useStore.getState().addAttachment(freshId, {
        id: attId,
        name: `clip-${srcAtt.name.replace(/\.\w+$/, '')}.png`,
        type: 'image/png',
        size: Math.round(base64.length * 0.75),
        addedAt: new Date().toISOString(),
        content: base64,
        thumbnailUrl: thumb,
      });
      const anchor = { page: 1, rects: [rect], attId: srcAtt.id };
      useStore.setState((st) => ({
        nodes: st.nodes.map((n) => (n.id === freshId ? { ...n, data: { ...n.data, anchor } } : n)),
      }));
      if (hasVisionModel) {
        toast('success', t('reader.clippedImageReading'));
        void extractImage(freshId, attId);
      } else {
        toast('success', t('reader.clippedImage'));
      }
    };
    img.src = dataUrl;
    setClipMode(false);
  };

  // The pen reads either side of a turn. Passage questions branch from answers.
  const handleRailMouseUp = (event: React.MouseEvent) => {
    if (isViewerMode || event.button !== 0) return;
    if (railHighlighter.active) {
      const turn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-reader-turn]') : null;
      if (turn?.dataset.readerTurn) railHighlighter.markConversationSelection(event, turn.dataset.readerTurn);
      return;
    }
    window.setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed || !railRef.current) { setAsk((a) => (a?.targetNodeId ? null : a)); return; }
      const range = sel.getRangeAt(0);
      if (!railRef.current.contains(range.commonAncestorContainer)) return;
      const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
      const wrap = el?.closest('[data-turn-answer]');
      if (!wrap || !wrap.contains(range.endContainer)) return;
      const targetNodeId = wrap.getAttribute('data-turn-answer');
      if (!targetNodeId) return;
      const text = sel.toString().trim();
      if (text.length < 2) return;
      const rect = range.getBoundingClientRect();
      setAsk({ text, page: null, x: rect.left + rect.width / 2, y: rect.bottom, targetNodeId });
    }, 0);
  };

  // whole-material question: no passage, the full text flows along the wire.
  // Selection is the hero gesture; this keeps "the whole thing" one step away.
  const [wholeDraft, setWholeDraft] = useSessionDraft(`${draftPrefix}:whole`);
  const submitWhole = () => {
    const q = wholeDraft.trim();
    if (!q) return;
    const prevSelected = useStore.getState().selectedNodeId;
    useStore.getState().addQuestion(q, { parentId: node.id });
    const freshId = useStore.getState().selectedNodeId;
    if (docked) useStore.getState().setSelectedNodeId(prevSelected);
    setThreadId(freshId);
    setWholeDraft('');
  };

  // ── recognize (per-page vision rewrite) ──
  const hasVisionModel = (useModels()?.models ?? []).some((m) => m.vision);
  const [recog, setRecog] = useState<'idle' | 'confirm' | 'running'>('idle');
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const cancelRef = useRef(false);
  const pagesToRecognize = recognitionPageCount(pdfAtt);
  const startRecognize = async () => {
    if (!pdfAtt || !pagesToRecognize || isViewerMode) return;
    setRecog('running');
    cancelRef.current = false;
    try {
      await recognizePdfPages(node.id, pdfAtt.id, (a, b) => setProgress([a, b]), () => cancelRef.current);
    } catch {
      toast('error', t('content.extractFailed'));
    } finally {
      setRecog('idle');
      setProgress(null);
    }
  };

  const canMarkBody = !editingMarkdown && !documentAttachment && view === 'text' && !!textBody.trim()
    && (!conversationTurn || canHighlightConversation(data));
  const materialHighlighter = useTextHighlighter({
    scopeKey: `reader:${node.id}:${view}:${textBody}`,
    enabled: canMarkBody && !collapsed,
    surfaceRef: bodyRef,
  });

  // ── questions grown from this material ──
  const edges = useStore((s) => s.edges);
  const nodes = useStore((s) => s.nodes);
  const children = useMemo(() => {
    const ids = edges.filter((e) => e.source === node.id && isStructuralEdge(e)).map((e) => e.target);
    return nodes.filter((n) => ids.includes(n.id));
  }, [edges, nodes, node.id]);

  // the guided digest lives on the canvas as a child node (One Rule: wire
  // it downstream to ride the material's compression); the digest tab is
  // that node's reading view. Legacy graphs may still carry a digest on
  // the attachment itself — shown until a node replaces it.
  const digestNode = docAtt ? children.find((c) => c.data.digestOf === docAtt.id) : undefined;
  const digestText = digestNode?.data.response?.trim() || docAtt?.digest || '';
  const digesting = digestBusy || !!digestNode?.data.isLoading;
  const digestModel = digestNode
    ? digestNode.data.generatedBy?.[digestNode.data.responseIndex]
    : docAtt?.digestBy;
  // the digest node has its own tab; the footer chips list the questions
  const grownChildren = useMemo(() => exportBody?.relatedQuestions ?? children.filter((c) => !c.data.digestOf), [children, exportBody?.relatedQuestions]);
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
        .filter((n): n is ThoughtNode => !!n);
      cur = kids.length === 1 ? kids[0] : undefined;
    }
    return chain;
  }, [threadId, nodes, edges]);
  useEffect(() => {
    // the thread's node can be deleted from the canvas while the rail shows it
    if (threadId && thread.length === 0) setThreadId(null);
  }, [threadId, thread.length, setThreadId]);

  const [followDraft, setFollowDraft] = useSessionDraft(`${draftPrefix}:follow:${threadId ?? ''}`);
  const submitFollow = () => {
    const q = followDraft.trim();
    const last = thread[thread.length - 1];
    if (!q || !last) return;
    const prevSelected = useStore.getState().selectedNodeId;
    useStore.getState().addQuestion(q, { parentId: last.id });
    if (docked) useStore.getState().setSelectedNodeId(prevSelected);
    setFollowDraft('');
    setComposerOpen(false);
  };

  // stream follows the reading eye: keep the rail pinned to the newest text
  const railRef = useRef<HTMLDivElement>(null);
  const railCanHighlight = thread.some(turn => canHighlightConversation(turn.data));
  const railHighlighter = useTextHighlighter({
    scopeKey: JSON.stringify(thread.map(({ id, data }) => [id, data.responseIndex, data.question, data.response, canHighlightConversation(data)])),
    enabled: !collapsed && railCanHighlight,
    surfaceRef: railRef,
  });
  const questionLabel = t('panel.question'), responseLabel = t('panel.response'), turnLabel = t('recall.turn');
  const railMarks = useMemo(() => thread.flatMap(({ id, data }, index) =>
    (data.highlights ?? []).filter(mark => !mark.attachmentId).map(mark => {
      const part = mark.source === 'question' ? questionLabel : responseLabel;
      const label = thread.length > 1 ? `${fmt(turnLabel, { n: index + 1 })} · ${part}` : part;
      return { nodeId: id, mark, label };
    })), [thread, questionLabel, responseLabel, turnLabel]);
  const lastTurn = thread[thread.length - 1];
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
  const scrollRestored = useRef(false);

  // Take each request once, whether the reader just opened or is already docked.
  useEffect(() => {
    if (!readerJump || readerJump !== useUiStore.getState().readerJump) return;
    useUiStore.setState({ readerJump: null });
    if (readerJump.officeTarget && editableAttachment) {
      setExpandedForJump(true);
      setReadDocumentCopy(false);
      setView('text');
      setThreadId(readerJump.threadId ?? null);
      const target = readerJump.officeTarget;
      if (readerJump.officeQuote) {
        setLanding(null);
        setAsk({ text: readerJump.officeQuote, page: target.page ?? 1, x: window.innerWidth / 2, y: window.innerHeight / 3,
          geometry: { officeTarget: target, docxRevision: target.revision } });
      } else {
        setLanding(readerJump);
        setDocumentVisit(visit => visit + 1);
      }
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
      setReadDocumentCopy(!!editableAttachment && !mark.documentMarkId);
      setView(mark.page ? 'original' : 'text');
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
    if (nativeOffice && (mark?.documentMarkId || landing.officeTarget)) return; // the native viewport owns its scrolling
    const attempt = () => {
      let target: Range | Element | null;
      if (!mark) {
        target = body.querySelector(`[data-page="${landing.page}"]`);
      } else if (mark.page && mark.documentMarkId) {
        if (!revealMountedPdfHighlight(body, mark)) return false;
        setLanding(null);
        return true;
      } else if (mark.chapter) {
        const selector = mark.attachmentId
          ? `[data-reader-highlight-content][data-reading-attachment="${CSS.escape(mark.attachmentId)}"]`
          : '[data-reader-highlight-content]:not([data-reading-attachment])';
        target = indexRulerHeadings(body.querySelectorAll<HTMLElement>(selector))(mark);
      } else {
        const rich = body.querySelector<HTMLElement>('[data-document-rich-body]');
        const saved = editableAttachment?.documentHighlights?.find(item => item.id === mark.documentMarkId);
        target = rich && saved ? findRichHighlightRange(rich, saved)
          : findHighlightedPassage(body.querySelectorAll<HTMLElement>('[data-reader-highlight-content], [data-document-rich-body]'), mark.text, mark.occurrence);
      }
      if (!target) return false;
      if (mark) revealHighlight(body, target, !!mark.documentMarkId);
      else if (target instanceof Element) target.scrollIntoView({ block: 'start' });
      setLanding(null);
      return true;
    };
    if (attempt()) return;
    // Lazy PDF pages and rich document bodies arrive after the reader's shell.
    const observer = new MutationObserver(() => { if (attempt()) observer.disconnect(); });
    observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-pdf-sized', 'style'] });
    return () => observer.disconnect();
  }, [landing, nativeOffice, editableAttachment, view, collapsed]);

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
  const canStartMarkdownEdit = canEditMarkdown && !editingMarkdown && !materialHighlighter.active;
  const { previewProps: markdownPreviewProps, point: markdownPoint } = useMarkdownEditSurface(t(markdownDraft.hasDraft ? 'reader.resumeMarkdown' : 'content.editMarkdown'), 'click', () => {
    setAsk(null);
    setEditingMarkdown(true);
  });
  const KindIcon = activeAttachment && kind === 'file' ? fileIconFor(activeAttachment.name, activeAttachment.type)
    : nodeKindIcons[kind === 'question' || kind === 'response' ? 'qa' : kind];
  const headerIcon = <KindIcon size={15} strokeWidth={1.75}
    className={`shrink-0 ${kind === 'markdown' ? 'text-amber-600' : kind === 'link' ? 'text-accent' : 'text-ink-muted'}`} />;
  const headingFile = kind === 'file' ? activeAttachment ?? pdfAtt ?? attachments[0] : undefined;
  const numPages = pdfAtt?.numPages ?? htmlAtt?.numPages;

  const askLeft = ask ? Math.max(180, Math.min(screenToUi(ask.x), uiViewport().width - 200)) : 0;
  const askTop = ask ? Math.min(screenToUi(ask.y) + 10, uiViewport().height - 150) : 0;

  const shownTitle = title || markdownTitle || headingFile?.name || (kind === 'file' ? t('glyph.file') : '');
  const headingDetail = headingFile ? fileSizeLabel(headingFile.size)
    : kind === 'question' || kind === 'response' ? t(kind === 'question' ? 'panel.question' : 'panel.response')
    : kind === 'markdown' ? t(editingMarkdown ? 'reader.editingMarkdown' : 'matov.kind.markdown') : kind === 'link' ? t('glyph.link') : '';
  const hasViewControls = !!(documentAttachment || imageAtts.length || htmlAtt || nbAtt || linkHtml);
  const copyBody = view === 'digest' ? digestText : view === 'text' && !nativeOffice ? textBody : '';
  const readingHighlighter = !isViewerMode && canMarkBody && (
    <HighlighterButton
      active={materialHighlighter.active}
      buttonRef={materialHighlighter.buttonRef}
      onClick={() => {
        if (!materialHighlighter.active && railHighlighter.active) railHighlighter.toggle();
        setAsk(null);
        materialHighlighter.toggle();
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
              <ImageFigure att={att} source={exportBody?.imageSrc} zoom={imgZoom} clipMode={clipMode} onClipped={handleImageClipped} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  // the three faces share this body: header, reading column (+ rail), footer
  const showingThread = !editingMarkdown && thread.length > 0;
  const ChatIcon = nodeKindIcons.qa;
  const canAsk = !isViewerMode && !exportBody;
  const materialAction = t(conversationTurn ? 'reader.followConversation' : kind === 'markdown' ? 'reader.askMarkdown' : 'reader.askMaterial');
  const askAction = showingThread ? t('reader.continueThread') : materialAction;
  const questionDraft = showingThread ? followDraft : wholeDraft;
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
        <p id="reader-markdown-edit-hint" className={markdownDraft.canContinueWorkflow ? 'text-meta text-ink-faint' : 'sr-only'}>{t(markdownDraft.canContinueWorkflow ? 'reader.markdownWorkflowHint' : 'reader.markdownDraftHint')}</p>
      </div>
      <button type="button" data-editor-action="cancel"
        onClick={() => { markdownDraft.clear(); suspendMarkdown(); }}>{t('common.cancel')}</button>
      <button type="button" data-editor-action="save"
        onClick={saveMarkdown}>{t('common.save')}</button>
    </div>
  );
  const askButton = canAsk && (
    <button type="button" ref={composeTriggerRef} data-reader-compose-toggle data-export-omit="run"
      aria-expanded={composerOpen} aria-label={askAction}
      onClick={() => { setRelatedOpen(false); setComposerOpen(!composerOpen); }} className="reader-heading-action">
      <ChatIcon size={15} strokeWidth={1.75} />{t(showingThread || conversationTurn ? 'reader.followUp' : 'reader.ask')}
    </button>
  );
  const discussionTools = !editingMarkdown && (canAsk || grownChildren.length > 0) && (
    <div className="reader-discussion-tools text-control">
      {showingThread ? canAsk && (
        <button type="button" data-reader-ask-source data-export-omit="run" className="reader-heading-action"
          aria-label={materialAction} data-tooltip={materialAction}
          onClick={() => { setThreadId(null); setComposerOpen(true); }}>
          <ChatIcon size={15} strokeWidth={1.75} />{t('reader.ask')}
        </button>
      ) : askButton}
      {grownChildren.length > 0 && (
        <details ref={relatedRef} open={relatedOpen} className="reader-related-questions">
          <summary ref={relatedTriggerRef} className="reader-heading-action reader-history-toggle"
            aria-label={fmt(t('reader.grown'), { n: grownChildren.length })}
            data-reader-related-toggle onClick={(event) => {
            event.preventDefault();
            setComposerOpen(false);
            setRelatedOpen(!relatedOpen);
          }}>
            {t('reader.questionHistory')} <span className="tabular-nums">{grownChildren.length}</span><ChevronDown size={13} strokeWidth={1.75} />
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
  const questionBar = composerOpen && canAsk && (
    <div data-reader-question-bar data-reader-follow-up-bar={showingThread || undefined} data-export-omit="run" className="reader-workbar">
      <div className="reader-column reader-compose-row">
        <div ref={composerRef} data-editor-frame="composer" className="reader-question-composer" data-export-omit="run">
          <textarea autoFocus rows={1} value={questionDraft}
            onChange={(event) => (showingThread ? setFollowDraft : setWholeDraft)(event.target.value)}
            placeholder={askAction} aria-label={askAction} data-reader-wholeask={showingThread ? undefined : true}
            data-editor="embedded" className="reader-question-input" />
          <div className="reader-question-tools">
            <SearchToggles size={15} />
            <button type="button" className="reader-discussion-action" aria-label={t('reader.closeComposer')}
              onClick={() => { setComposerOpen(false); composeTriggerRef.current?.focus(); }}>
              <X size={14} strokeWidth={1.75} />
            </button>
            <button type="button" onClick={showingThread ? submitFollow : submitWhole} disabled={!questionDraft.trim()}
              aria-label={t(showingThread || conversationTurn ? 'reader.sendFollowUp' : 'reader.sendWholeQuestion')} className="reader-question-send">
              <Send size={14} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const inner = (
    <>
        <header data-reader-heading className="reader-heading shrink-0 border-b border-line bg-card">
          <div className="reader-heading-inner">
            <div className="reader-heading-identity">
              <div className="reader-heading-art" data-kind={kind}>
                {headingFile ? <FileIdentity name={headingFile.name} mime={headingFile.type} /> : <KindIcon size={20} strokeWidth={1.75} aria-hidden="true" />}
              </div>
              <div className="min-w-0">
                {!conversationTurn && materials.length > 1 ? (
                  <div ref={pickerRef} className="relative min-w-0" data-reader-material-picker>
                    <button data-export-reading-label
                      onClick={() => setPickerOpen((v) => !v)}
                      aria-expanded={pickerOpen} aria-controls={pickerOpen ? 'reader-material-switcher' : undefined}
                      aria-label={`${t('reader.switchMaterial')} · ${shownTitle}`} data-tooltip={shownTitle} data-tooltip-overflow
                      className="reader-heading-picker flex items-center gap-1 text-title font-semibold text-ink min-w-0 max-w-full text-left rounded-control hover:text-accent transition-colors"
                    >
                      <span className="reader-heading-name">{shownTitle}</span>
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
                  <span className="reader-heading-name text-title font-semibold text-ink" data-tooltip={shownTitle} data-tooltip-overflow>{shownTitle}</span>
                )}
                <div className="reader-heading-detail text-meta text-ink-faint">
                  {numPages != null && <span>{numPages === 1 ? t('attach.onePage') : fmt(t('attach.pages'), { n: numPages })}</span>}
                  {headingDetail && headingDetail !== shownTitle && <span>{headingDetail}</span>}
                  {canEditMarkdown && !editingMarkdown && markdownDraft.hasDraft && <span data-export-omit="edit">{t('reader.markdownDraftStatus')}</span>}
                </div>
              </div>
              {!exportBody && !isViewerMode && documentAttachment &&
                <DocumentFreezeButton nodeId={node.id} attachment={documentAttachment} />}
            </div>
            <div className="reader-heading-toolbar">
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
                  {(digestText || digesting) && (
                    <button
                      onClick={() => { setLanding(null); setView('digest'); }}
                      aria-pressed={view === 'digest'}
                    >
                      {t('reader.viewDigest')}
                    </button>
                  )}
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
                {!conversationTurn && !exportBody && kind !== 'markdown' && !!copyBody?.trim() && (
                  <button type="button" className="reader-heading-action" data-reader-copy-body
                    onClick={() => void copyText(view === 'text' ? sections.map(section => section.md).join('\n\n') : digestText)
                      .catch(() => toast('error', t('local.copyFailed')))}>
                    <Copy size={15} strokeWidth={1.75} />{t(view === 'digest' ? 'reader.copyDigest' : 'reader.copyBody')}
                  </button>
                )}
                {(pdfAtt || imageAtts.length > 0 || htmlAtt || linkHtml) && view === 'original' && !isViewerMode && (
                  <button
                    onClick={() => setClipMode((v) => !v)}
                    data-reader-clip-toggle aria-pressed={clipMode} data-tooltip={clipMode ? undefined : t('reader.clipTitle')}
                    className="reader-heading-action"
                  >
                    <Crosshair size={13} strokeWidth={1.75} />
                    {clipMode ? t('reader.clipActive') : t('reader.clip')}
                  </button>
                )}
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
                {docAtt && !digestText && !digesting && !!textBody.trim() && !isViewerMode && (
                  <button
                    data-export-omit="run" onClick={() => void startDigest()}
                    className="reader-heading-action" data-tooltip={t('reader.digestTitle')}
                  >
                    <Sparkles size={13} strokeWidth={1.75} />
                    {t('reader.digest')}
                  </button>
                )}
                {pdfAtt && view === 'text' && !isViewerMode && (
                  recog === 'running' ? (
                    <span className="flex flex-wrap items-center gap-2 text-control text-accent">
                      <Loader2 size={13} strokeWidth={1.75} className="animate-spin" />
                      {progress ? fmt(t('reader.recognizing'), { a: progress[0], b: progress[1] }) : '…'}
                      <button data-export-omit="run" onClick={() => { cancelRef.current = true; }} className="text-ink-muted hover:text-red-500 underline decoration-dotted">
                        {t('reader.stop')}
                      </button>
                    </span>
                  ) : (
                    <button
                      data-export-omit="run" onClick={() => (recog === 'confirm' ? void startRecognize() : setRecog('confirm'))}
                      onBlur={() => setRecog((r) => (r === 'confirm' ? 'idle' : r))}
                      disabled={!pagesToRecognize || !hasVisionModel}
                      className="reader-heading-action when-unavailable" data-confirming={recog === 'confirm' || undefined} data-tooltip={t('reader.recognizeTitle')}
                    >
                      <ScanText size={13} strokeWidth={1.75} />
                      {recog === 'confirm'
                        ? fmt(t(pdfAtt.extractedText?.trim() ? 'reader.recognizeReplaceConfirm' : 'reader.recognizeConfirm'), { n: pagesToRecognize })
                        : t('reader.recognize')}
                    </button>
                  )
                )}
              </div>
              {discussionTools}
            </div>
            <div className="reader-heading-window">
              {!exportBody && !editingMarkdown && <button type="button" data-reader-locate-source data-export-omit="run"
                onClick={() => locateOnCanvas(node.id)} className="canvas-toolbar-button"
                aria-label={t('reader.locate')}>
                <LocateFixed size={15} strokeWidth={1.75} />
              </button>}
              {headingFile && (activeAttachment || attachments.length === 1) && <DocumentOriginalButton attachment={headingFile} />}
              {docked ? (
                <button onClick={() => useUiStore.getState().setReaderMode('full')} aria-label={t('reader.expand')} data-reader-expand className="canvas-toolbar-button">
                  <Maximize2 size={15} strokeWidth={1.75} />
                </button>
              ) : uiViewport().width >= DOCK_MIN_WINDOW && (
                <button onClick={() => { setExpandedForJump(false); useUiStore.getState().setReaderMode('dock'); }} aria-label={t('reader.dock')} data-reader-dock className="canvas-toolbar-button">
                  <PanelLeft size={15} strokeWidth={1.75} />
                </button>
              )}
              <button onClick={close} data-material-reader-close aria-label={t('panel.close')} className="canvas-toolbar-button">
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
            {attachmentOptions.length > 1 && <select aria-label={t('document.selectAttachment')} data-reader-attachment-select
              value={activeAttachment?.id ?? ''}
              onChange={event => useUiStore.getState().setReaderNodeId(node.id, { attachmentId: event.target.value })}
              className="reader-heading-attachment text-control bg-card text-ink border border-line rounded-control px-2 py-1.5">
              {!activeAttachment && <option value="">{t('document.allAttachments')}</option>}
              {attachmentOptions.map(att => <option key={att.id} value={att.id}>{att.name}</option>)}
            </select>}
          </div>
        </header>

        {/* body: document column + (optional) thread view — beside the text
            in the overlay, stacked under it in the docked column */}
        <div className="reader-reading-space">
        <div className="reader-reading-layout">
        <div ref={bodyRef} data-cursor={canStartMarkdownEdit ? 'text' : view === 'original' && pdfAtt ? 'neutral' : 'native'}
          {...(canStartMarkdownEdit && markdownPreviewProps)}
          onBlur={editingMarkdown ? markdownEdit.onBlur : undefined}
          onMouseUp={handleMouseUp} onScroll={(e) => { if (!canEditMarkdown) scrollMemory.set(scrollKey, e.currentTarget.scrollTop); }}
          className={`flex-1 min-w-0 min-h-0 overscroll-contain ${exportBody === undefined && nativeOffice && view === 'text' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'}`}
          data-reader-body data-reader-kind={kind}>
          {canEditMarkdown && <MarkdownViewportAnchor root={bodyRef} point={markdownPoint} memoryKey={readerJump?.rulerMark || readerJump?.page || landing ? undefined : markdownDraft.key} reading=".reader-prose"
            editor="[data-reader-markdown-editor] textarea" editing={editingMarkdown} source={editingMarkdown ? markdownDraft.value : data.question} />}
          {nativeOffice && view === 'text' && <div data-docx-reader-toolbar className="shrink-0" />}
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
                activeThreadId={threadId} onAnchorClick={setThreadId} clipMode={clipMode} onClipped={handleClipped} />
            </Suspense>
          )}

          {view === 'original' && !pdfAtt && htmlAtt && (
            <HtmlMaterialView key={htmlAtt.id} source={htmlAtt.content} onSelect={(s) => setAsk(s ? { ...s } : null)} clipMode={clipMode} onClipped={handleClipped} />
          )}

          {view === 'original' && !pdfAtt && !htmlAtt && nbAtt && (
            <NotebookView key={nbAtt.id} att={nbAtt} />
          )}

          {view === 'original' && !pdfAtt && !htmlAtt && linkHtml && (
            <HtmlMaterialView key={node.id} source={linkHtml} baseUrl={data.linkUrl} onSelect={(s) => setAsk(s ? { ...s } : null)} clipMode={clipMode} onClipped={handleClipped} />
          )}

          {imagePane}

          {view === 'digest' && docAtt && (
            <div className="reader-prose">
              {digestText ? (
                <DigestBody text={digestText} onJump={jumpToPage} />
              ) : (
                <div className="flex items-center justify-center gap-2 py-16 text-control text-ink-muted">
                  <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-accent" /> {t('reader.digesting')}
                </div>
              )}
              {digestText && !digesting && (
                <div className="reader-digest-footer text-control">
                  {digestModel && <span className="text-meta text-ink-faint">{digestModel.split('/').pop()}</span>}
                  <button data-export-omit="run" onClick={() => void startDigest()}>
                    <RefreshCw size={14} strokeWidth={1.75} /> {t('reader.redigest')}
                  </button>
                  {digestNode && (
                    <button onClick={() => { if (!docked) close(); onLocate(digestNode.id); }}>
                      <LocateFixed size={14} strokeWidth={1.75} /> {t('reader.digestOnCanvas')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {view === 'text' && (
            <div className={nativeOffice ? 'flex-1 min-h-0 flex flex-col p-surface-inset' : 'reader-prose'} data-reader-highlight-surface data-highlighter-active={materialHighlighter.active || undefined}>
              {editableAttachment && !nativeOffice && !readDocumentCopy && !isViewerMode && <p className="text-control text-ink-faint mb-4">
                {t('document.legacySource')}
              </p>}
              {canEditMarkdown && editingMarkdown ? (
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
                    <DocumentEditor key={documentVisit} nodeId={node.id} attachment={nativeOffice} readOnly={isViewerMode} rulerMark={landing?.rulerMark}
                      reading={{ page: landing?.officeTarget ? undefined : landing?.page, officeTarget: landing?.officeTarget, anchorsByPage, activeThreadId: threadId, onAnchorClick: setThreadId }}
                      onRulerMarkHandled={mark => setLanding(current => current?.rulerMark === mark ? null : current)} />
                    </Suspense>
                  : <DocumentRichBody attachment={editableAttachment} />
              ) : previewParts ? <StreamingFileText parts={previewParts} /> : !textBody.trim() && !sections.some(section => section.heading) ? (
                htmlAtt?.isExtracting ? (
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
                    <div className="markdown-body text-body text-ink" data-reader-highlight-content data-reading-attachment={s.attachmentId}>
                      {kind === 'response'
                        ? <AnswerMarkdown data={data} text={s.md} highlights={s.highlights} />
                        : <Markdown highlights={s.highlights} preserveListNumbers={conversationTurn === 'question'}>{s.md}</Markdown>}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
          </>}
        </div>

        {/* thread view: the thread lives on the canvas; this is its reading
            view — quote, streaming answer, follow-up. A rail beside the text
            in the overlay; docked, a band under the text (the column has
            no width to spare, and the answer belongs where you read). */}
        {showingThread && (
          <div className="reader-discussion" data-reader-rail data-reader-thread={docked || undefined}>
            <div className="reader-column reader-discussion-heading">
              <span className="flex-1 min-w-0 text-title font-semibold text-ink">{t('harness.viewChat')}</span>
              {askButton}
              {!isViewerMode && railCanHighlight && (
                <HighlighterButton
                  active={railHighlighter.active}
                  buttonRef={railHighlighter.buttonRef}
                  onClick={() => {
                    if (!railHighlighter.active && materialHighlighter.active) materialHighlighter.toggle();
                    setAsk(null);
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
            <div ref={railRef} data-cursor="native" onMouseUp={handleRailMouseUp} className="reader-discussion-turns">
              <div className="reader-column">
                {thread.map((turn) => (
                  <div key={turn.id} data-reader-turn={turn.id}>
                    <div className="conversation-user-message markdown-body text-body ms-auto" data-turn-question={turn.id}
                      data-highlight-turn={canHighlightConversation(turn.data) ? 'question' : undefined}
                      data-highlighter-active={(railHighlighter.active && canHighlightConversation(turn.data)) || undefined}>
                      <Markdown base={turn.data.agentSession?.cwd ?? turn.data.importSource?.cwd} preserveListNumbers
                        highlights={conversationHighlightTexts(turn.data.highlights, 'question')}>{turn.data.question}</Markdown>
                    </div>
                    {turn.data.isLoading && !turn.data.response ? (
                      <div className="flex items-center gap-2 text-control text-ink-muted py-1">
                        <Loader2 size={13} strokeWidth={1.75} className="animate-spin text-accent" /> {t('common.thinking')}
                      </div>
                    ) : (
                      <div className="conversation-answer markdown-body text-body text-ink" data-turn-answer={turn.id}
                        data-highlight-turn={canHighlightConversation(turn.data) ? 'response' : undefined}
                        data-highlighter-active={(railHighlighter.active && canHighlightConversation(turn.data)) || undefined}>
                        <AnswerMarkdown data={turn.data} highlights={conversationHighlightTexts(turn.data.highlights, 'response')} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            {questionBar}
          </div>
        )}
        </div>
        </div>
        {!showingThread && (editingMarkdown ? markdownEditFooter : questionBar)}
    </>
  );

  // floating ask bar under the selection: fixed, the same in every face
  const askBar = ask && (
        <div
          ref={askRef}
          className="reader-selection-question fixed z-[95] bg-card border border-line rounded-overlay shadow-lg p-toolbar-inset animate-fade-in"
          style={{ left: askLeft - 180, top: askTop }}
          data-reader-askbar
        >
          <div className="text-control text-ink-muted mb-related line-clamp-2 border-l-2 border-warm pl-related">
            “{ask.text.slice(0, 120)}{ask.text.length > 120 ? '…' : ''}”
            {askPages && <span className="font-mono"> · p.{askPages}</span>}
          </div>
          <div data-editor-frame="composer" className="reader-question-composer">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) { e.preventDefault(); submitAsk(); }
              }}
              placeholder={t('reader.askPlaceholder')}
              aria-label={t('reader.askPlaceholder')}
              rows={1}
              autoFocus
              data-editor="embedded" className="reader-question-input"
              style={{ minHeight: 32, maxHeight: 120 }}
              onInput={(e) => {
                const ta = e.currentTarget;
                ta.style.height = 'auto';
                ta.style.height = `${Math.min(120, ta.scrollHeight)}px`;
              }}
            />
            {!ask.targetNodeId && (
              <button
                onClick={saveSelectionAsMarkdown}
                aria-label={t('reader.saveAsMarkdown')}
                data-reader-clip-markdown
                className="reader-discussion-action hover:text-warm"
              >
                <nodeKindIcons.markdown size={14} strokeWidth={1.75} />
              </button>
            )}
            <button
              onClick={submitAsk}
              aria-label={t('reader.sendSelectionQuestion')}
              disabled={!draft.trim()}
              className="reader-question-send"
            >
              <Send size={14} strokeWidth={1.75} />
            </button>
          </div>
        </div>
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
        <button onClick={() => useUiStore.getState().setReaderMode('full')} aria-label={t('reader.expand')} data-reader-expand className="canvas-toolbar-button">
          <Maximize2 size={14} strokeWidth={1.75} />
        </button>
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
        style={{ width: dock.width }} data-type-surface="reading" data-material-reader data-reader-docked>
        <div className="reader-dock-sheet">{inner}</div>
        <div
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onDoubleClick={onResizeDoubleClick}
          data-cursor="resize-column" className="absolute right-0 top-0 h-full w-[8px] -mr-[3px] z-20"
          role="separator" aria-orientation="vertical" aria-label={t('panel.resizeTitle')}
          data-reader-resize
        />
        {askBar}
      </div>
    );
  }

  // the overlay: the reader as a focused sheet over the canvas
  return (
    <div className="fixed inset-0 z-[80] bg-ink/25 flex items-center justify-center animate-fade-in" data-type-surface="reading" data-material-reader>
      <div ref={layerRef} role="dialog" aria-modal="true" aria-label={shownTitle} tabIndex={-1} className={`bg-card rounded-panel shadow-lg border border-line ${threadId ? "w-[min(1480px,calc(96*var(--ui-vw)))]" : "w-[min(1060px,calc(94*var(--ui-vw)))]"} h-[calc(93*var(--ui-dvh))] flex flex-col overflow-hidden`}>
        {inner}
      </div>
      {askBar}
    </div>
  );
}

// One image material: the picture at column width × zoom, with the same
// rubber-band capture as PDF pages — cropped from the ORIGINAL resolution,
// so a clip of a zoomed-out image loses nothing.
function ImageFigure({ att, source, zoom, clipMode, onClipped }: {
  att: Attachment; source?: string; zoom: number; clipMode: boolean;
  onClipped: (att: Attachment, rect: [number, number, number, number], dataUrl: string, screenRect?: { left: number; top: number; width: number; height: number }) => void;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const frac = (e: React.MouseEvent) => {
    const pb = holderRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - pb.left) / pb.width)), y: Math.min(1, Math.max(0, (e.clientY - pb.top) / pb.height)) };
  };
  const finishClip = () => {
    if (!band) return;
    const x = Math.min(band.x0, band.x1), y = Math.min(band.y0, band.y1);
    const w = Math.abs(band.x1 - band.x0), h = Math.abs(band.y1 - band.y0);
    setBand(null);
    if (w < 0.02 || h < 0.01) return;
    const img = imgRef.current;
    if (!img?.naturalWidth) return;
    const sx = Math.floor(x * img.naturalWidth), sy = Math.floor(y * img.naturalHeight);
    const sw = Math.max(1, Math.floor(w * img.naturalWidth)), sh = Math.max(1, Math.floor(h * img.naturalHeight));
    const out = document.createElement('canvas');
    out.width = sw; out.height = sh;
    out.getContext('2d')!.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    const pb = holderRef.current!.getBoundingClientRect();
    const screenRect = { left: pb.left + x * pb.width, top: pb.top + y * pb.height, width: w * pb.width, height: h * pb.height };
    onClipped(att, [x, y, w, h], out.toDataURL('image/png'), screenRect);
  };
  return (
    <figure className="shrink-0" data-reader-image style={{ '--reader-image-zoom': zoom } as CSSProperties}>
      <div ref={holderRef} className="relative">
        <img
          ref={imgRef}
          src={source ?? `data:${att.type};base64,${att.content}`}
          alt={att.name}
          draggable={false}
          className="w-full rounded-content border border-line bg-white select-none"
        />
        {clipMode && (
          <div
            data-cursor="crosshair" className="absolute inset-0"
            style={{ zIndex: 6 }}
            data-clip-overlay={att.id}
            onMouseDown={(e) => { e.preventDefault(); const p = frac(e); setBand({ x0: p.x, y0: p.y, x1: p.x, y1: p.y }); }}
            onMouseMove={(e) => { if (band) { const p = frac(e); setBand({ ...band, x1: p.x, y1: p.y }); } }}
            onMouseUp={finishClip}
            onMouseLeave={() => { if (band) finishClip(); }}
          >
            {band && (
              <div
                className="absolute border-2 border-warm bg-warm/10 rounded-none pointer-events-none"
                style={{
                  left: `${Math.min(band.x0, band.x1) * 100}%`,
                  top: `${Math.min(band.y0, band.y1) * 100}%`,
                  width: `${Math.abs(band.x1 - band.x0) * 100}%`,
                  height: `${Math.abs(band.y1 - band.y0) * 100}%`,
                }}
              />
            )}
          </div>
        )}
      </div>
      <figcaption className="mt-related text-meta text-ink-faint break-words">{att.name}</figcaption>
    </figure>
  );
}

// Digest markdown with (p.N) references turned into jump buttons back into
// the original pages — a digest with provenance, not a floating summary.
function DigestBody({ text, onJump }: { text: string; onJump: (page: number) => void }) {
  return (
    <div className="markdown-body text-body text-ink" data-cursor="native" onClick={event => {
      const button = event.target instanceof HTMLButtonElement ? event.target : null;
      if (button?.dataset.digestPage) onJump(Number(button.dataset.digestPage));
    }}>
      <Markdown digestPages>{text}</Markdown>
    </div>
  );
}
