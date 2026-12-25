import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReactFlow, type NodeProps } from '@xyflow/react';
import { useBatchedNodeInternals } from '../lib/use-batched-node-internals';
import { BookOpen, ChevronDown, ChevronRight, ExternalLink, FolderOpen, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { creationIcons, nodeKindIcons } from '../lib/content-icons';
import type { Attachment, ThoughtNode as ThoughtNodeType } from '../types';
import { useStore } from '../store';
import { confirmNodeDeletion } from '../lib/node-deletion';
import { useNodeDetail } from '../lib/node-detail';
import { screenZoom } from '../lib/ui-scale';
import { toast, useUiStore } from '../lib/ui-store';
import { useProjects } from '../store/projects';
import { nodeDraftKey } from '../lib/node-draft-key';
import { useSessionDraft } from '../lib/use-session-draft';
import { hasNodeFileHost, openNodeFile } from '../lib/node-files';
import { revealLocalPath } from '../lib/local-path';
import { extractImage, fetchLinkIntoNode, ingestFiles } from '../lib/content';
import MarkdownViewportAnchor from './MarkdownViewportAnchor';
import { useMarkdownDraft, useMarkdownEditSurface } from '../lib/use-markdown-draft';
import { attachmentFileAccept } from '../lib/attachments';
import { HighlightedMarkdown } from './Markdown';
import NodeOverview from './NodeOverview';
import NodeChatButton from './NodeChatButton';
import SideChatMarks from './SideChatMarks';
import OverviewRuler from './OverviewRuler';
import NodeConnectionHandles from './NodeConnectionHandles';
import NodeResizeControls from './NodeResizeControls';
import FileAttachmentHeader from './FileAttachmentHeader';
import { AttachmentImage } from './AttachmentMenu';
import FileTextPreview from './FileTextPreview';
import AgentRulesFile from './AgentRulesFile';
import { isRulesNode } from '../lib/agents/canvas-rule-source';
import { HtmlMaterialView } from './HtmlMaterialView';
import DocumentFreezeButton from './DocumentFreezeButton';
import DocumentOriginalButton from './DocumentOriginalButton';
import { fileIdentity } from '../lib/file-identity';
import { getNodeDisplayName, getNodeNameSource } from '../lib/node-display-name';
import { useT, fmt } from '../i18n';
import { isViewerMode } from '../lib/viewer';
import { recallSourceLine } from '../lib/recall';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { hasNativeOfficeSource } from '../lib/office-formats';
import { isEditableDocument } from '../lib/document-copy';
import DocumentAttachmentCard from './DocumentAttachmentCard';
import { useStableNodeViewHeight } from '../lib/use-stable-node-view-height';
import { useNodeShellSize } from '../lib/use-node-shell-size';
import { registerNodeContentHeightMeasure } from '../lib/node-content-height';
import { measureMaterialContentHeight } from '../lib/material-content-height';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { NODE_CSS_WIDTH } from '../lib/constants';
import { usePdfImportProgress } from '../lib/pdf-import-progress';

// Markdown, files and link snapshots can relay incoming context to downstream
// nodes. They never generate.

/** Where an unresized Markdown node stops growing: the answer box's cap. */
const MARKDOWN_BODY_MAX = 400;
const DOCUMENT_BODY_MAX = 520;
const isGeometryControl = (target: EventTarget | null) => target instanceof Element
  && !!target.closest('.react-flow__resize-control, .react-flow__controls');

function ExtractionEditor({ nodeId, attachment, draftKey, onClose }: { nodeId: string; attachment: Attachment; draftKey: string; onClose: () => void }) {
  const t = useT();
  const [draft, setDraft] = useSessionDraft(draftKey, attachment.extractedText);
  const hasUnsavedEdits = draft !== (attachment.extractedText ?? '');
  const editRef = useRef<HTMLDivElement>(null);
  const discard = () => { useUiStore.getState().setDraft(draftKey, ''); onClose(); };
  const isExtractToggle = (target: EventTarget | null) => target instanceof Element && target.closest('[data-extract-toggle]')?.getAttribute('data-extract-toggle') === attachment.id;
  const edit = useInlineEditDismiss({
    active: true, ref: editRef, onOutside: onClose, onCancel: discard,
    ignoreOutside: event => isExtractToggle(event.target) || isGeometryControl(event.target),
    ignoreFocusOutside: target => isExtractToggle(target) || isGeometryControl(target),
  });
  const save = () => {
    if (hasUnsavedEdits) {
      useStore.getState().pushHistory();
      useStore.getState().setAttachmentData(nodeId, attachment.id, { extractedText: draft, extractedBy: 'manual' });
      useStore.getState().pushHistory();
    }
    discard();
  };
  return (
    <div ref={editRef} onBlur={edit.onBlur} className="material-editor mt-2" onClick={event => event.stopPropagation()} data-extraction-editor>
      <textarea
        value={draft}
        aria-describedby={`extraction-hint-${attachment.id}`}
        onChange={event => setDraft(event.target.value)}
        rows={7}
        autoFocus
        data-editor="body" data-editor-border="line"
        className="min-h-0 nopan nowheel"
      />
      <div data-export-omit="edit" className="editor-actions">
        <button aria-describedby={hasUnsavedEdits ? `extraction-replace-${attachment.id}` : undefined}
          onClick={() => { discard(); void extractImage(nodeId, attachment.id); }} className="text-control text-ink-muted hover:text-ink px-2 py-1.5 rounded-control flex items-center gap-1">
          <RefreshCw size={12} strokeWidth={1.75} /> {t(attachment.extractedText ? 'content.replaceExtraction' : 'content.reExtractAgain')}
        </button>
        <div className="flex-1" />
        <button onClick={discard} data-editor-action="cancel">{t('common.cancel')}</button>
        <button onClick={save} data-editor-action="save">{t('common.save')}</button>
      </div>
      {hasUnsavedEdits && <p id={`extraction-replace-${attachment.id}`} data-export-omit="edit" className="text-control text-ink-muted">{t('content.reExtractDiscardsEdits')}</p>}
      <p id={`extraction-hint-${attachment.id}`} className="material-edit-hint editor-hint">{t('content.draftExitHint')}</p>
    </div>
  );
}

export default function ContentNode({ id, data, selected, width, height }: NodeProps<ThoughtNodeType>) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const agentRules = useProjects(state => !isViewerMode && isRulesNode(state.projects.find(p => p.id === state.activeId), id, data));
  const pdfImport = usePdfImportProgress(id);
  const removeAttachment = useStore((s) => s.removeAttachment);
  const isSelected = useStore(s => s.selectedNodeId === id) || selected;
  const setSelectedNodeId = useStore((s) => s.setSelectedNodeId);
  // Wiring material happens mostly from the overview — grow the handle there
  const { tier: zoomTier, fixed: fixedDetail } = useNodeDetail(data.detailLevel);
  const zoomedOut = zoomTier !== 'work';
  const rf = useReactFlow();
  const nodePos = useStore((s) => { const n = s.nodes.find((x) => x.id === id); return n ? n.position : null; });
  const glyphTier = zoomTier === 'glyph';
  const updateNodeInternals = useBatchedNodeInternals();
  useEffect(() => { updateNodeInternals(id); }, [zoomTier, id, updateNodeInternals]);

  const kind = data.stepKind === 'file' ? 'file' : data.stepKind === 'link' ? 'link' : 'markdown';
  const { width: customWidth, height: configuredHeight } = useNodeShellSize(id);
  const nodeRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(!isViewerMode && kind === 'markdown' && !data.question);
  const markdownDraft = useMarkdownDraft(id, data.question);
  const readingInPanel = useUiStore(state => kind === 'markdown' && state.readerNodeId === id);
  const markdownSurfaceRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLDivElement>(null);
  const [openExtract, setOpenExtract] = useState<string | null>(null); // attId whose extraction panel is open
  const [commentingDocumentId, setCommentingDocumentId] = useState<string | null>(null);
  const [activeNativeDocumentId, setActiveNativeDocumentId] = useState<string | null>(null);
  const [documentActionsHost, setDocumentActionsHost] = useState<HTMLDivElement | null>(null);
  const [documentStatusHost, setDocumentStatusHost] = useState<HTMLSpanElement | null>(null);
  const [pdfToolsHost, setPdfToolsHost] = useState<HTMLDivElement | null>(null);
  const onAnnotationEditingChange = useCallback((attachmentId: string, active: boolean) => {
    setCommentingDocumentId(current => active ? attachmentId : current === attachmentId ? null : current);
  }, []);
  const onNativeEditingChange = useCallback((attachmentId: string, active: boolean) => {
    setActiveNativeDocumentId(current => active ? attachmentId : current === attachmentId ? null : current);
  }, []);
  const fileRef = useRef<HTMLInputElement>(null);
  const commit = () => {
    if (markdownDraft.save()) setEditing(false);
  };
  const cancel = () => {
    markdownDraft.clear();
    setEditing(false);
  };
  const edit = useInlineEditDismiss({ active: editing, ref: editRef, onOutside: () => setEditing(false), onCancel: cancel,
    restoreFocusRef: markdownSurfaceRef, ignoreOutside: event => isGeometryControl(event.target), ignoreFocusOutside: isGeometryControl });
  const canStartMarkdownEdit = kind === 'markdown' && !editing && !isViewerMode;
  const { previewProps: markdownPreviewProps, point: markdownPoint } = useMarkdownEditSurface(
    t(markdownDraft.hasDraft ? 'reader.resumeMarkdown' : 'content.editMarkdown'), 'doubleClick', () => setEditing(true));

  const attachments = data.attachments || [];
  // Images keep their extraction controls next to the preview. Other single
  // files can use the drag handle as their only file heading.
  const singleFile = kind === 'file' && !agentRules && attachments.length === 1 && !attachments[0].type.startsWith('image/')
    ? attachments[0] : undefined;
  const singleDocument = singleFile && isEditableDocument(singleFile) ? singleFile : undefined;
  const singleNativeDocument = singleDocument && hasNativeOfficeSource(singleDocument);
  const documentHeader = useMemo(() => singleDocument ? { statusHost: documentStatusHost, toolsHost: pdfToolsHost } : undefined,
    [singleDocument, documentStatusHost, pdfToolsHost]);
  const fileTypes = [...new Set(attachments.map(att => fileIdentity(att.name).extension).filter(Boolean))];
  const emptyDocument = kind === 'file' && !agentRules && !pdfImport && attachments.length === 0;
  const materialLabel = t(emptyDocument ? 'content.emptyDocumentNode' : agentRules ? 'agent.rules'
    : kind === 'markdown' ? 'glyph.markdown' : kind === 'file' ? 'content.fileMaterial' : 'glyph.link');
  const linkLoading = kind === 'link' && !data.question && !data.linkSnapshotHtml && !data.linkTitle?.startsWith('⚠');
  const linkFailed = data.linkTitle?.startsWith('⚠');

  // Clip provenance: an edge-less clip finds its source through anchor.attId
  const clipAnchor = data.anchor?.attId ? data.anchor : undefined;
  const clipSource = useStore((s) => {
    if (!clipAnchor) return null;
    const src = s.nodes.find((n) => n.data.attachments?.some((a) => a.id === clipAnchor.attId));
    if (!src) {
      // link-snapshot clips carry the link NODE's id (snapshots aren't attachments)
      const link = s.nodes.find((n) => n.id === clipAnchor.attId && n.data.stepKind === 'link');
      return link ? [link.id, link.data.linkTitle || link.data.linkUrl || ''].join(String.fromCharCode(0)) : null;
    }
    const att = src.data.attachments!.find((a) => a.id === clipAnchor.attId)!;
    return `${src.id}\u0000${att.name}`;
  });
  const [clipSourceId, clipSourceName] = clipSource ? clipSource.split('\u0000') : [null, null];
  const openClipSource = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!clipAnchor || !clipSourceId) return;
    useUiStore.getState().setReaderNodeId(clipSourceId, { page: clipAnchor.page, attachmentId: clipAnchor.attId });
  };
  const linkDomain = (() => { try { return new URL(data.linkUrl ?? '').hostname; } catch { return data.linkUrl ?? ''; } })();

  const KindIcon = emptyDocument ? creationIcons.emptyDocument : nodeKindIcons[agentRules ? 'rules' : kind];
  const headerIcon = <KindIcon size={14} strokeWidth={1.75}
    className={`shrink-0 ${kind === 'markdown' ? 'text-material-markdown-ink' : kind === 'link' ? 'text-accent' : 'text-ink-muted'}`} />;

  const nodeName = getNodeDisplayName(data, emptyDocument ? materialLabel : t(kind === 'file' ? 'glyph.file' : kind === 'link' ? 'glyph.link' : 'glyph.markdown'));
  const nodeNameSource = getNodeNameSource(data, nodeName);
  const markdownBody = kind === 'markdown' ? data.question.replace(/^\s*#+\s*[^\n]+\n?/, '') : '';
  // Keep active input, empty slots and retry controls in their working form.
  const editingMaterial = !!(editing || openExtract || activeNativeDocumentId || commentingDocumentId);
  const overviewAllowed = !editingMaterial;
  const showPlaque = zoomedOut && overviewAllowed && (kind === 'markdown'
    ? !editing && !!data.question
    : kind === 'file' ? attachments.length > 0 : !linkLoading && !data.linkTitle?.startsWith('⚠'));
  const overview = (glyphTier && overviewAllowed) || showPlaque;
  const canMeasure = !overview && !editingMaterial && !linkLoading && !pdfImport &&
    !attachments.some(att => hasNativeOfficeSource(att) || att.isExtracting);
  const shortHeight = kind === 'file' ? 340 : 220;
  useLayoutEffect(() => {
    if (canMeasure) return registerNodeContentHeightMeasure(id,
      width => measureMaterialContentHeight(nodeRef.current, shortHeight, width));
  }, [id, canMeasure, shortHeight]);
  const fitContentHeight = data.fitContentHeight === true && configuredHeight == null;
  const viewHeight = useStableNodeViewHeight(nodeRef, !overview && configuredHeight == null,
    [id, data.question, data.stepKind, data.attachments, overview, fitContentHeight, agentRules], customWidth,
    editingMaterial, fitContentHeight);
  const resized = configuredHeight != null || viewHeight.height != null;
  const availableHeight = configuredHeight ?? (editingMaterial ? viewHeight.height : undefined) ?? Infinity;
  // File identity and document tools need more vertical room than a Markdown node or link.
  const shortCard = availableHeight <= shortHeight;
  // The page viewport has a canvas-space height even when the file header
  // and surrounding reading controls follow the conversation curve.
  const documentHeight = `calc(${DOCUMENT_BODY_MAX}px / var(--canvas-conversation-scale, 1))`;
  const bodyLimit = fitContentHeight ? undefined : kind === 'markdown' ? MARKDOWN_BODY_MAX
    : attachments.some(isEditableDocument) ? documentHeight : undefined;
  const nameLabel = data.displayName && <div className="material-node-name text-title font-semibold text-ink"
    data-tooltip={nodeNameSource} data-tooltip-overflow={nodeNameSource === nodeName || undefined} data-node-name>{nodeName}</div>;
  const cardStyle = { ...nodeShellMetrics(customWidth ?? width, height), height: overview ? data.overviewResizeHeight : viewHeight.height };
  const openOverview = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (kind === 'file' || kind === 'link' || fixedDetail) useUiStore.getState().setReaderNodeId(id);
    else rf.setCenter((nodePos?.x ?? 0) + (customWidth ?? width ?? NODE_CSS_WIDTH) / 2, (nodePos?.y ?? 0) + 120, { zoom: screenZoom(1), duration: 300 });
  };

  if (glyphTier && overviewAllowed) {
    // Stored dimensions belong to the complete material, not its overview.
    return (
      <div data-cursor="inherit" data-type-surface="canvas-geometry" data-node-detail-level="compact" data-node-detail-locked={data.detailLevel || undefined} className={`material-${kind} drag-handle w-full ${isSelected ? 'glyph-selected' : ''}`}
        style={cardStyle}
        data-node-overview-surface="compact" data-node-overview-kind={kind}
        data-overview-sized={data.overviewResizeHeight !== undefined || undefined}
        onClick={(event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setSelectedNodeId(id); }} data-glyph-node
        onDoubleClick={openOverview}>
        <NodeOverview name={nodeName} source={nodeNameSource} compact icon={headerIcon} variant={kind} fileTypes={kind === 'file' ? fileTypes : undefined}
          action={!!data.sideChats?.length && <NodeChatButton nodeId={id} chats={data.sideChats} />} />
        <OverviewRuler id={id} data={data} />
        <NodeConnectionHandles id={id} muted large />
        {!isViewerMode && <NodeResizeControls id={id} selected={isSelected} overview />}
      </div>
    );
  }

  if (showPlaque) {
    return (
      <div
        className={`content-card material-${kind} w-full flex flex-col animate-fade-in ${isSelected ? 'node-selected' : ''}`}
        data-cursor="inherit" data-type-surface="canvas-geometry" data-node-overview-surface="summary" data-node-overview-kind={kind}
        data-overview-sized={data.overviewResizeHeight !== undefined || undefined}
        style={cardStyle}
        onClick={(event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setSelectedNodeId(id); }}
        onDoubleClick={openOverview}
        onDrop={async (e) => {
          if (kind !== 'file' || isViewerMode) return;
          e.preventDefault();
          e.stopPropagation();
          await ingestFiles(id, Array.from(e.dataTransfer.files));
        }}
        onDragOver={(e) => { if (kind === 'file') { e.preventDefault(); e.stopPropagation(); } }}
        data-content-plaque={kind}
        data-node-detail-level="summary" data-node-detail-locked={data.detailLevel || undefined}
      >
        <div className="drag-handle overflow-hidden">
          <NodeOverview
            name={nodeName}
            action={!!data.sideChats?.length && <NodeChatButton nodeId={id} chats={data.sideChats} />}
            source={nodeNameSource}
            preview={kind === 'markdown' ? markdownBody : kind === 'link' ? data.question : undefined}
            previewAlways={!!fixedDetail}
            icon={headerIcon}
            variant={kind}
            typeLabel={materialLabel}
            fileTypes={kind === 'file' ? fileTypes : undefined}
            meta={kind === 'link' ? linkDomain : kind === 'file' ? t('glyph.file') : undefined}
          />
        </div>
        <OverviewRuler id={id} data={data} />
        <NodeConnectionHandles id={id} muted large />
        {!isViewerMode && <NodeResizeControls id={id} selected={isSelected} overview />}
      </div>
    );
  }

  const clipSourceButton = clipSourceName && (
    <button
      onClick={openClipSource}
      data-tooltip={t('content.clipSourceTitle')}
      data-clip-source data-open-export-reader={clipSourceId ?? undefined} data-export-page={clipAnchor?.page}
      className="nodrag nopan text-control font-mono text-warm-ink bg-warm/10 hover:bg-warm/20 px-1.5 py-0.5 rounded-tag truncate max-w-[180px] transition-colors shrink"
    >
      {clipSourceName} &middot; p.{clipAnchor!.page}
    </button>
  );
  const readerButton = <button
    onClick={(e) => { e.stopPropagation(); useUiStore.getState().setReaderNodeId(id, kind === 'file' && attachments[0] ? { attachmentId: attachments[0].id } : undefined); }}
    data-open-export-reader={id} aria-label={t('reader.open')}
    data-document-open={kind === 'file' && attachments[0] && isEditableDocument(attachments[0]) ? attachments[0].id : undefined}
    className="text-ink-faint hover:text-accent rounded-control w-6 h-6 flex items-center justify-center transition-colors"
  >
    <BookOpen size={13} strokeWidth={1.75} />
  </button>;
  const headerActions = <>
    {!!data.sideChats?.length && <NodeChatButton nodeId={id} chats={data.sideChats} />}
    {singleFile && readerButton}
    {(kind === 'file' || (kind === 'link' && data.linkSnapshotHtml)) &&
      <div ref={setDocumentActionsHost} className="material-document-actions" />}
    {kind === 'file' && attachments.length === 1 && !hasNativeOfficeSource(attachments[0])
      && <DocumentOriginalButton attachment={attachments[0]} compact />}
    {kind === 'file' && !isViewerMode && attachments.length === 1 && hasNodeFileHost() && window.desktopLocal?.reveal &&
      <button type="button" data-export-omit="files" aria-label={t('local.reveal')}
        onClick={event => {
          event.stopPropagation();
          void openNodeFile(useProjects.getState().activeId ?? 'default', id, attachments[0])
            .then(file => file && revealLocalPath(file.path))
            .catch(() => toast('error', t('document.openFailed')));
        }}
        className="w-6 h-6 shrink-0 rounded-control flex items-center justify-center text-ink-faint hover:text-accent">
        <FolderOpen size={14} strokeWidth={1.75} />
      </button>}
    {!singleFile && readerButton}
    {kind === 'link' && data.linkUrl && (
      <a
        href={data.linkUrl}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
        aria-label={t('content.linkOpen')}
        className="text-ink-faint hover:text-accent rounded-control w-6 h-6 flex items-center justify-center transition-colors"
      >
        <ExternalLink size={13} strokeWidth={1.75} />
      </a>
    )}
    {singleFile && clipSourceButton}
    {singleDocument && <>
      {shortCard && !isViewerMode && singleDocument.type === 'application/pdf' &&
        <div className="shrink-0 empty:hidden" ref={setPdfToolsHost} />}
      {!isViewerMode && <DocumentFreezeButton nodeId={id} attachment={singleDocument} />}
    </>}
    {!isViewerMode && <button type="button" data-node-header-delete
      onClick={(e) => { e.stopPropagation(); void confirmNodeDeletion({ nodeIds: [id] }); }}
      aria-label={t('actions.deleteNode')}
      className="rounded-control w-6 h-6 flex items-center justify-center transition-colors object-action-danger" data-icon-only
    >
      <Trash2 size={13} strokeWidth={1.75} />
    </button>}
  </>;

  return (
    <div
      ref={nodeRef}
      style={cardStyle}
      className={`content-card material-${kind} w-full h-full min-w-0 flex flex-col rounded-node border animate-fade-in transition-colors duration-200 ${isSelected ? 'node-selected' : ''}`}
      data-material-short={shortCard || undefined}
      data-material-tight={availableHeight <= 160 || undefined}
      data-cursor="inherit" data-type-surface="canvas-geometry" data-node-detail-level="full" data-node-detail-locked={data.detailLevel || undefined}
      onPointerDownCapture={viewHeight.capture}
      onKeyDownCapture={event => { if (event.key === 'Enter' || event.key === ' ') viewHeight.capture(); }}
      onClickCapture={viewHeight.capture}
      onDoubleClickCapture={viewHeight.capture}
      onClick={(event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setSelectedNodeId(id); }}
      onDoubleClick={kind === 'markdown' ? undefined : () => useUiStore.getState().setReaderNodeId(id)}
      onDrop={async (e) => {
        if (kind !== 'file' || isViewerMode) return;
        e.preventDefault();
        e.stopPropagation();
        await ingestFiles(id, Array.from(e.dataTransfer.files));
      }}
      onDragOver={(e) => { if (kind === 'file') { e.preventDefault(); e.stopPropagation(); } }}
    >
      {!!data.sideChats?.length && <SideChatMarks nodeId={id} chats={data.sideChats} />}
      <div ref={markdownSurfaceRef} className="node-reading-frame" data-cursor="inherit" data-document-card={singleDocument?.id}
        {...(canStartMarkdownEdit && markdownPreviewProps)}>
      {/* Header: drag handle, material identity and actions. */}
      <div className={`material-header flex items-center justify-between px-surface-inset py-section-gap border-b drag-handle shrink-0${singleFile ? ' material-file-header' : ''}`}
        data-file-header={singleFile?.id} data-type-surface="canvas-object">
        {singleFile ? (
          <FileAttachmentHeader attachment={singleFile} inNodeHeader nodeName={data.displayName !== singleFile.name && nameLabel}
            statusRef={singleDocument ? setDocumentStatusHost : undefined} onRemove={() => removeAttachment(id, singleFile.id)}>
            {headerActions}
          </FileAttachmentHeader>
        ) : <>
          <div className="flex items-center gap-2 min-w-0 overflow-hidden">
            {headerIcon}
            <span className="text-control font-medium material-label truncate" data-tooltip={materialLabel} data-tooltip-overflow>{materialLabel}</span>
            {shortCard && nameLabel}
            {kind === 'link'
              ? <span className="material-domain text-control text-ink-muted truncate">{linkDomain}</span>
              : kind === 'markdown' && <span className="material-token-count text-meta text-ink-faint font-mono truncate">{data.tokenCount} tokens</span>}
            {clipSourceButton}
          </div>
          <div className="nodrag nopan flex items-center gap-1 shrink-0 max-w-full overflow-x-auto [&>*]:shrink-0">
            {headerActions}
          </div>
        </>}
      </div>

      <div className="material-content p-surface-inset nodrag nopan flex-1 min-h-0 flex flex-col" data-type-surface="canvas-object"
        data-page-surface={singleNativeDocument || singleDocument?.type === 'application/pdf' || undefined}
        style={resized ? undefined : {
          maxHeight: bodyLimit,
          height: singleNativeDocument ? documentHeight : undefined,
          flex: singleNativeDocument ? `0 0 ${documentHeight}` : undefined,
        }}>
        {kind === 'markdown' && <MarkdownViewportAnchor root={markdownSurfaceRef} point={markdownPoint} memoryKey={markdownDraft.key} covered={readingInPanel}
          reading=".material-preview .markdown-body" editor="[data-markdown-editor] textarea" editing={editing}
          source={editing ? markdownDraft.value : data.question} />}
        {!singleFile && !shortCard && nameLabel}
        {/* a quote from the why layer says where it came from, above its text */}
        {kind === 'markdown' && data.recallSource && (
          <div className="text-meta text-ink-faint font-mono truncate shrink-0 mb-1.5" data-tooltip={data.recallSource.file} data-recall-source>
            {fmt(t('node.recallSource'), { s: recallSourceLine(data.recallSource) })}
          </div>
        )}
        {kind === 'markdown' && (
          editing ? (
            <div ref={editRef} onBlur={edit.onBlur} className="material-editor" data-markdown-editor>
              <textarea
                value={markdownDraft.value}
                onChange={(event) => markdownDraft.change(event.target.value)}
                placeholder={t(agentRules ? 'agent.rulesPlaceholder' : 'content.markdownPlaceholder')}
                aria-label={t(agentRules ? 'agent.rulesEdit' : 'content.editMarkdown')}
                aria-describedby={`markdown-edit-hint-${id}`}
                rows={5}
                autoFocus
                data-content-body
                data-editor="prose" data-editor-border="none"
                className="min-h-0 nopan nowheel"
              />
              <div data-export-omit="edit" className="editor-actions">
                <p id={`markdown-edit-hint-${id}`} className="material-edit-hint editor-hint">{t('content.draftExitHint')}</p>
                <button onClick={cancel} data-editor-action="cancel">{t('common.cancel')}</button>
                <button onClick={commit} data-editor-action="save">{t('common.save')}</button>
              </div>
            </div>
          ) : (
            <>
              <div className="material-preview nowheel" data-content-body>
                <div data-cursor="text" className="markdown-body text-body text-ink nopan">
                  {data.question
                    ? <HighlightedMarkdown content={data.question} highlights={(data.highlights ?? []).filter(mark => !mark.attachmentId)} />
                    : <span className="text-ink-faint italic text-body">{t(agentRules ? 'agent.rulesPlaceholder' : 'content.markdownPlaceholder')}</span>}
                </div>
              </div>
              {canStartMarkdownEdit && markdownDraft.hasDraft && <p data-export-omit="edit" className="mt-2 shrink-0 text-control text-ink-muted">{t('reader.markdownDraftStatus')}</p>}
            </>
          )
        )}

        {kind === 'link' && (
          linkLoading ? (
            <div className="flex items-center gap-2 text-control text-ink-muted py-2">
              <Loader2 size={14} strokeWidth={1.75} className="animate-spin text-accent" /> {t('content.linkFetching')}
            </div>
          ) : (
            <div className="min-h-0 flex-auto flex flex-col gap-1.5">
              {data.linkTitle && (
                <div className="shrink-0 flex items-center justify-between gap-2">
                  <div className={`material-link-title min-w-0 text-title font-semibold ${linkFailed ? 'text-danger' : 'text-ink'}`} data-tooltip={data.linkTitle} data-tooltip-overflow>{data.linkTitle}</div>
                  {linkFailed && data.linkUrl && (
                    <button data-export-omit="run" onClick={(e) => { e.stopPropagation(); void fetchLinkIntoNode(id, data.linkUrl!); }}
                      className="shrink-0 text-control bg-wash hover:bg-line text-ink-muted px-3 py-1.5 rounded-control transition-colors flex items-center gap-1.5">
                      <RefreshCw size={13} strokeWidth={1.75} /> {t('common.retry')}
                    </button>
                  )}
                </div>
              )}
              {(data.linkSnapshotHtml || data.question) && (
                <div data-content-body className={`material-preview nowheel ${resized || fitContentHeight ? '' : 'max-h-[200px]'}`}>
                  {data.linkSnapshotHtml
                    ? <HtmlMaterialView source={data.linkSnapshotHtml} baseUrl={data.linkUrl} canvas nodeId={id} actionsHost={documentActionsHost} />
                    : <div data-link-text data-cursor="text" className="text-body text-ink-muted whitespace-pre-wrap">{data.question.slice(0, 1200)}{data.question.length > 1200 ? '…' : ''}</div>}
                </div>
              )}
              {data.linkFetchedAt && (
                <div className="shrink-0 text-meta text-ink-faint font-mono">
                  {fmt(t('content.linkStamp'), { date: data.linkFetchedAt.slice(0, 10) })} · {data.tokenCount} tokens
                </div>
              )}
            </div>
          )
        )}

        {kind === 'file' && (
          <div className="material-files min-h-0 flex-auto">
            {pdfImport && <div className="flex flex-col gap-1 py-2 text-control text-ink-muted" data-pdf-import-progress data-export-omit="run" role="status">
              <span className="truncate" data-tooltip={pdfImport.name} data-tooltip-overflow>{pdfImport.name}</span>
              <span>{pdfImport.progress.phase === 'queued' ? t('content.pdfQueued')
                : pdfImport.progress.phase === 'saving' ? t('content.pdfSaving')
                : pdfImport.progress.phase === 'transfer' ? fmt(t('content.pdfTransfer'), { percent: Math.round(pdfImport.progress.done / pdfImport.progress.total * 100) })
                : pdfImport.progress.total ? fmt(t('content.pdfExtractProgress'), { done: pdfImport.progress.done, total: pdfImport.progress.total }) : t('content.pdfExtracting')}</span>
              {'done' in pdfImport.progress && pdfImport.progress.total > 0 && <div role="progressbar"
                aria-label={t('content.pdfProgress')} aria-valuemin={0} aria-valuemax={pdfImport.progress.total}
                aria-valuenow={pdfImport.progress.done} className="h-1 rounded-content bg-wash overflow-hidden">
                <div className="h-full bg-accent" style={{ width: `${Math.min(100, pdfImport.progress.done / pdfImport.progress.total * 100)}%` }} />
              </div>}
            </div>}
            {attachments.map((att) => (
              agentRules && projectId && att === attachments[0] ? (
                <AgentRulesFile key={att.id} canvasId={projectId} nodeId={id} attachment={att} fill={configuredHeight != null || fitContentHeight}
                  onEditingChange={onNativeEditingChange} />
              ) : isEditableDocument(att) ? (
                <DocumentAttachmentCard key={att.id} nodeId={id} attachment={att}
                  onNativeEditingChange={onNativeEditingChange}
                  actionsHost={documentActionsHost}
                  fill={attachments.length === 1}
                  nodeHeader={documentHeader}
                  short={shortCard}
                  onAnnotationEditingChange={onAnnotationEditingChange}
                  onRemove={removeAttachment} />
              ) : att.type.startsWith('image/') ? (
                // Pasted images live on the canvas as the image itself —
                // resize the card (right edge) to scale it
                <div key={att.id} className="flex-auto min-h-0 flex flex-col">
                  <FileAttachmentHeader attachment={att} onRemove={() => removeAttachment(id, att.id)}>
                    {!att.isExtracting && (att.extractedText !== undefined ? (
                      <button
                        onClick={(e) => { e.stopPropagation(); setOpenExtract(openExtract === att.id ? null : att.id); }}
                        data-extract-toggle={att.id}
                        aria-expanded={openExtract === att.id}
                        className="inline-flex items-center gap-1 text-control text-ink-muted hover:bg-wash px-2 py-1 rounded-control"
                      >
                        {useUiStore.getState().drafts[nodeDraftKey('extraction', projectId, id, att.id)] !== undefined
                          ? t('content.resumeDraft')
                          : <>{t('content.extracted')}{att.extractedBy ? ` · ${att.extractedBy}` : ''}</>}
                        {openExtract === att.id ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
                      </button>
                    ) : (
                      <button
                        data-export-omit="run" onClick={(e) => { e.stopPropagation(); void extractImage(id, att.id); }}
                        className="text-control text-ink-muted hover:bg-wash px-2 py-1 rounded-control flex items-center gap-1"
                      >
                        <RefreshCw size={11} strokeWidth={1.75} /> {t('content.reExtract')}
                      </button>
                    ))}
                  </FileAttachmentHeader>
                  {(!shortCard || openExtract !== att.id) && (
                    <div className="material-preview nowheel" data-content-body>
                      <AttachmentImage file={att} src={`data:${att.type};base64,${att.content}`} alt={att.name} className="w-full rounded-content border border-line/60" />
                    </div>
                  )}
                  {/* Extraction panel: SEE what the model read, fix it, or redo it —
                      this text is what downstream context receives as the image's index */}
                  {openExtract === att.id && (
                    <ExtractionEditor nodeId={id} attachment={att} draftKey={nodeDraftKey('extraction', projectId, id, att.id)} onClose={() => setOpenExtract(null)} />
                  )}
                </div>
              ) : (
                <div key={att.id} className="flex-auto min-h-0 flex flex-col">
                  {!singleFile && <FileAttachmentHeader attachment={att} onRemove={() => removeAttachment(id, att.id)} />}
                  <FileTextPreview nodeId={id} attachment={att} actionsHost={documentActionsHost} fill={resized || fitContentHeight} />
                </div>
              )
            ))}
            {!isViewerMode && attachments.length === 0 && <button
              onClick={() => fileRef.current?.click()}
              className="material-upload w-full shrink-0 border border-dashed border-line hover:border-accent/40 hover:bg-accent/5 rounded-control text-control text-ink-faint hover:text-ink-muted transition-colors py-6"
            >
              {t('attach.upload')}
              <span className="block text-control mt-1">{t('content.oneFilePerNode')}</span>
              <span className={availableHeight <= 160 ? 'sr-only' : 'block text-control mt-1'}>{t('attach.types')}</span>
            </button>}
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={attachmentFileAccept()}
              className="hidden"
              onChange={(e) => { if (e.target.files) void ingestFiles(id, Array.from(e.target.files)); e.target.value = ''; }}
            />
          </div>
        )}
      </div>

      </div>
      {!isViewerMode && <NodeResizeControls id={id} selected={isSelected} />}

      <OverviewRuler id={id} data={data} textSurface={kind === 'markdown' ? 'markdown' : undefined} />
      <NodeConnectionHandles id={id} muted />
    </div>
  );
}
