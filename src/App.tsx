import { appSettings } from './lib/disk-storage';
import { bindCanvasView } from './lib/agents/canvas-view';
import { currentHighlights } from './lib/question-passages';
import { createPortal } from 'react-dom';
import { useContextMenuPosition } from './lib/anchored-menu';
import { navigateActionMenu } from './lib/menu-keyboard';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ReactFlow,
  useStoreApi as useFlowStoreApi,
  Background,
  MiniMap,
  SelectionMode,
  type OnNodesChange,
  type OnEdgesChange,
  type OnConnect,
  type OnNodeDrag,
  type NodeMouseHandler,
  type EdgeMouseHandler,
  type ReactFlowInstance,
  type Viewport,
  applyNodeChanges,
  applyEdgeChanges,
  BackgroundVariant,
} from '@xyflow/react';
import { Brain, CircleHelp, Download, ExternalLink, FileDown, Eye, FolderSync, Frame, Highlighter, History as HistoryIcon, Loader2, MessageCircleQuestion, Minimize2, MoreHorizontal, Paperclip, Redo2, Rewind, Search, Share2, Settings, SlidersHorizontal, Star, Stethoscope, Trash2, Undo2, Workflow } from 'lucide-react';
import './index.css';
import VisualWorkspace from './components/ui/VisualWorkspace';
import { inVisualFrame } from './lib/visual-frame';
import { nodeKindIcons } from './lib/content-icons';
import MindMapTopic from './components/MindMapTopic';
import { TopicSelectionTools } from './components/MindMapToolbar';
import ResearchPanel from './components/ResearchPanel';
import { revealTopic, showResearch } from './lib/research/session';
import { createTopicDrop } from './lib/mind-map-drop';
import { addTopic, createMindMap, foldTopic, reparentTopic, useTopicEdit } from './lib/mind-map';
import { pasteTopicBody } from './lib/mind-map-body';
import { useTopicBodyEdit } from './lib/mind-map-editing';
import { foldedMindMapIds, mindMapBranchIds, mindMapIndex } from './lib/mind-map-layout';
import { useTopicViewport } from './lib/use-topic-viewport';
import { Link2Off, ListFilter, Network } from 'lucide-react';
import ThoughtNode from './components/ThoughtNode';
import TodoNode from './components/TodoNode';
import { createTodo } from './lib/todo-canvas';
import CanvasWheelZoom from './components/CanvasWheelZoom';
import CanvasAlignmentGuides from './components/CanvasAlignmentGuides';
import CanvasControls from './components/CanvasControls';
import CanvasCreationMenu from './components/CanvasCreationMenu';
import CanvasDetailControl from './components/CanvasDetailControl';
import { CanvasPromptQueues, type QueueReveal } from './components/prompt-queue/CanvasPromptQueues';
import { ensurePromptQueue, supportsPromptQueue } from './store/prompt-queues';
import { useAppearance, edgePalette, LEGACY_EDGE_HEX } from './lib/appearance';
import { useCanvasViewportStyles } from './lib/use-canvas-viewport-styles';
import { observeCanvasSidebarCamera } from './lib/canvas-sidebar-camera';
import { postponeCanvasAutosave } from './lib/persistence';
import { CanvasPdfScheduler, CanvasPdfScheduling, useCanvasPdfMotion } from './lib/canvas-pdf-scheduler';
import { canvasGrid } from './lib/canvas-grid';
import { minimapNodeClass } from './lib/canvas-minimap';
import { holdCanvasDragCursor } from './lib/canvas-drag-cursor';
import ContentNode from './components/ContentNode';
import RunnableNode from './components/RunnableNode';
import RunnableDetails from './components/RunnableDetails';
import { confirmNodeDeletion } from './lib/node-deletion';
import FrameNode, { FrameNavigationMenu } from './components/FrameNode';
import ThoughtEdgeView from './components/ThoughtEdgeView';
import SelectionInspector from './components/SelectionInspector';
import CanvasLayoutPanel, { type CanvasLayoutPanelHandle } from './components/CanvasLayoutPanel';
import CanvasFilesPanel from './components/CanvasFilesPanel';
import FolderNode from './components/FolderNode';
import { FolderTree } from 'lucide-react';
import { closeFilePanel, placeTreeFile, readTreeDrag, showFilePanel, treeMime, useFilePanel } from './lib/canvas-files';
import { hasCanvasFileHost } from './lib/canvas-file-layout';
import { canvasToolViewport, useCanvasPanelPosition, useFocusPanelSpace } from './lib/use-canvas-panel-position';
import { CanvasToolbarOverflowContext, restoreCanvasToolbarFocus, useResponsiveCanvasHeader } from './lib/use-responsive-canvas-header';
import CanvasToolbarOverflowAction from './components/CanvasToolbarOverflowAction';
import { useCanvasSelectionCard, useCanvasToolCard } from './lib/use-canvas-tool-card';
import { applyRegionSelection, leaveRegionForObjectPick, useCanvasEditing } from './lib/canvas-editing';
import { useContextInspection } from './lib/context-inspection';
import { canvasLayoutBounds, CanvasQuickLayoutContext, layoutViewport, quickCanvasLayout } from './lib/canvas-layout-preferences';
import { createEdgeAnchorResolver, handleSide, positionNodeAtConnectionEnd, supportsFixedPorts } from './lib/edge-anchors';
import { createEdgeRoutingPlanner } from './lib/edge-path';
import { docxHighlightsVersion, subscribeDocxHighlights } from './lib/docx-highlight-drafts';
import { liveDocxRulerNode } from './lib/docx-ruler-data';
import { CanvasConnectionLayout, CanvasEdgeRouting } from './lib/edge-routing-context';
import { useConnectionLayoutPreferences } from './lib/connection-layout-preferences';
import { useEdgeRoutingPreferences } from './lib/edge-routing-preferences';
import AttachmentHost from './components/AttachmentHost';
import { StructureHost } from './components/StructureEntry';
import { foldedBranches } from './lib/structure/ruler';
import { isOverviewRulerHandle, rulerDisplay } from './lib/overview-ruler';
import { useAttachmentNavigation } from './lib/open-attachment';
import FocusPanel from './components/focus-panel';
import { translatedNodes, type GroupOffset } from './lib/selection-move';
import SelectionResizeControls from './components/SelectionResizeControls';
import SelectionRegion from './components/SelectionRegion';
import NodeContextMenu from './components/NodeContextMenu';
import HighlightsOverviewModal from './components/ui/HighlightsOverviewModal';
import MaterialsOverviewModal from './components/ui/MaterialsOverviewModal';
import SearchBar from './components/SearchBar';
import CanvasChat from './components/CanvasChat';
import { REPO_URL, useGithubStars, formatStars } from './lib/github-stars';
import DiagnosticsPanel from './components/DiagnosticsPanel';
import MaterialReader from './components/MaterialReader';
import { NativeGraphSource } from './lib/canvas-html-native-source';
import ProjectSwitcher from './components/ProjectSwitcher';
import TaskMonitor from './components/TaskMonitor';
import type { RunningTask } from './store/running-tasks';
import { stripTransient, useStore } from './store';
import { onlyObservedDimensions } from './store/node-measurements';
import type { AddQuestionOptions } from './store/types';
import { undoState } from './store/slices/history';
import { allowsSelectionDeletion, canvasHistoryCommand, canvasShortcuts, hasAlignmentModifier, isTextEditingTarget, ownsLocalKeys } from './lib/canvas-shortcuts';
import { isFrameNode, resolveCarriedNodeIds } from './lib/frames';
import { insertInView, type CanvasInsertion } from './lib/canvas-insertion';
import { canvasSelectionFragment, hasSelectionModifier, resolveCanvasSelection, resolveSelectionGeometry, type CanvasFragment, type SelectionKind } from './lib/canvas-selection';
import { canvasGeometryPress, useCanvasSelectionModifiers } from './lib/use-canvas-selection-modifiers';
import { useNodeSelectionClick } from './lib/use-node-selection-click';
import { clientPoint, type CanvasFlowStore } from './lib/canvas-alignment-scene';
import { rememberGeometryPick, useCanvasGeometry } from './lib/canvas-geometry-session';
import { startCanvasMove } from './lib/canvas-move-gesture';
import { useCanvasMarquee } from './lib/use-canvas-marquee';
import { nodeDetailScope } from './lib/node-detail';
import type { ArrangeRect } from './lib/arrange-selection';
import { nodeLayerIndices } from './lib/node-layer';
import { useProjects, switchProject } from './store/projects';
import { isContentKind, spawnContentNode, ingestFiles, fetchLinkIntoNode, clipboardTextToMarkdown } from './lib/content';
import { openCanvasRules } from './lib/agents/canvas-rules';
import { createQuestionDraft } from './lib/question-draft';
import { RulerDropMenu } from './components/RulerReferencePicker';
import { RulerWiring, useRulerWiring } from './lib/use-ruler-wiring';
import { generateId, isImeComposing } from './utils';
import { recapToMarkdown, recapCamera } from './lib/recap';
import { isRunnableKind, type Attachment, type ThoughtNode as ThoughtNodeType, type ThoughtEdge } from './types';
import { hasPendingAttachmentFiles, importQuestionFiles, removePendingAttachmentFile, usePendingAttachmentFiles } from './lib/node-file-import';
import { isOfficeDocument } from './lib/office-formats';
import { isHtmlFile } from './lib/attachments';
import { incomingContextEdges, isConversationStart, isStructuralEdge } from './lib/graph';
import { contextFocusForSelection } from './lib/context-focus';
import { exportActiveProjectHtml, exportActiveProjectJson, exportEventLogCsv } from './lib/export';
import { buildExampleGraph } from './lib/example-graph';
import { DEFAULT_NODE_WIDTH, EDGE_ARROW_GEOMETRY, LAYOUT_V_GAP } from './lib/constants';
import { initialFileHeight, renderResizeNodes, repeatsNodeMeasurements } from './lib/node-geometry';
import { locateCanvasNode, viewportUnchanged } from './lib/canvas-node-navigation';
import { motionDuration } from './lib/motion';
import { resetSideView } from './components/side-chat/side-chat-view';
import { CardStudioHost } from './components/side-chat/SideChatSlot';
import { SideChatPick } from './components/side-chat/SideChatSelection';
import { panelShift } from './lib/panel-shift';
import { browserZoom, canvasZoom, screenZoom, screenToUi, uiToScreen } from './lib/ui-scale';
import { handleDismissableLayerKeyDown, hasModalDismissableLayer, useDismissableLayer } from './lib/use-dismissable-layer';
import { migrateActiveCanvasToVault, gcVaultAtBoot } from './lib/attachment-vault-boot';
import { watchNodeFiles } from './lib/node-files';
import { consumeOpenRouterCallback, handMintedKeyToModal } from './lib/openrouter-oauth';
import { bootDesktopUpdateUI } from './lib/desktop-update-ui';
import { confirmDeletion, toast, useUiStore } from './lib/ui-store';
import OfficeReviewDialog from './components/ui/OfficeReviewDialog';
import OfficeCloseDialog from './components/ui/OfficeCloseDialog';
import ConfirmDialog from './components/ui/ConfirmDialog';
import WindowExitDialog from './components/ui/WindowExitDialog';
import { exitReviewRequested, subscribeExitReview } from './lib/window-exit';
import Toaster from './components/ui/Toaster';
import GlobalTooltip from './components/ui/GlobalTooltip';
import MemoryManagerModal from './components/ui/MemoryManagerModal';
import WorkspaceSettings from './components/ui/WorkspaceSettings';
import ShareDialog from './components/ui/ShareDialog';
import BackupDialog from './components/ui/BackupDialog';
import CondenseDialog from './components/ui/CondenseDialog';
import { cancelCondenseRun } from './lib/condense';
import { backupCapable } from './lib/local-backup';
import LangSwitch from './components/ui/LangSwitch';
import ModelPicker from './components/ui/ModelPicker';
import LandingPage from './components/LandingPage';
import Tutorial from './components/Tutorial';
import WhatsNewDialog from './components/ui/WhatsNewDialog';
if (import.meta.env.DEV) void import('./lib/ladder-lab');
import ReleaseNotesDialog from './components/ui/ReleaseNotesDialog';
import WaitingPill from './components/ui/WaitingPill';
import { pluginUpdateCommand } from './lib/plugin-update';
import { useT, t as ti, fmt, useI18n } from './i18n';
import { isViewerMode, isViewerUnavailable } from './lib/viewer';
import { useZoomTier } from './lib/use-map-mode';
import { semanticZoomStateFor } from './lib/semantic-zoom-state';
import { TimelineBar } from './components/ui/TimelineBar';
import TimelineOverviewModal from './components/ui/TimelineOverviewModal';
import { useReactFlow } from '@xyflow/react';

// memo matters at scale: a 555-node canvas re-rendering every visible card
// on each React Flow store tick is the difference between smooth and stuck
const NodeDispatch = memo(function NodeDispatch(props: Parameters<typeof ThoughtNode>[0]) {
  const projectId = useProjects(s => s.activeId);
  if (props.data?.mindMap) return <MindMapTopic key={projectId} {...props} />;
  if (props.data?.stepKind === 'frame') return <FrameNode key={projectId} {...props} />;
  if (props.data?.stepKind === 'folder') return <FolderNode key={projectId} {...props} />;
  if (props.data?.stepKind === 'todo') return <TodoNode key={projectId} {...props} />;
  if (isRunnableKind(props.data?.stepKind)) return <RunnableNode key={projectId} {...props} />;
  if (isContentKind(props.data?.stepKind)) return <ContentNode key={projectId} {...props} />;
  return <ThoughtNode key={projectId} {...props} />;
});
const nodeTypes = { thought: NodeDispatch };
const canvasSnapGrid: [number, number] = [22, 22];
const canvasClipboardType = 'application/x-thoughtdag-canvas-selection';
const outputPortSelector = '[data-connection-role="source"].connectablestart';
function hasReadingPanel(node: ThoughtNodeType) {
  const kind = node.data.stepKind;
  return kind !== 'frame' && kind !== 'folder' && !isContentKind(kind);
}
// Overrides the built-in smoothstep so persisted edges need no migration
const edgeTypes = { smoothstep: memo(ThoughtEdgeView) };

// Gate on rehydration: the store loads asynchronously from IndexedDB, and
// mounting the canvas only after hydration lets ReactFlow's fitView see the
// restored graph (and avoids flashing the landing input).
export default function App({ initialViewport }: { initialViewport?: Viewport }) {
  const reviewExit = useSyncExternalStore(subscribeExitReview, exitReviewRequested);
  const [hydrated, setHydrated] = useState(isViewerMode || useStore.persist.hasHydrated());
  useEffect(() => {
    if (hydrated) return;
    const unsubscribe = useStore.persist.onFinishHydration(() => setHydrated(true));
    // Hydration can finish between the initial render and this subscription.
    if (useStore.persist.hasHydrated()) setHydrated(true);
    return unsubscribe;
  }, [hydrated]);
  useEffect(() => {
    if (hydrated && !isViewerMode) return watchNodeFiles();
  }, [hydrated]);
  // Attachment vault: whenever the graph changes (hydration, project
  // switch, seed load, import), lighten any PDF still carrying its bytes
  // inline. The check is one cheap some() pass and the migration itself is
  // idempotent, so a debounced subscription beats racing load timings.
  useEffect(() => {
    if (!hydrated || isViewerMode) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const kick = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void migrateActiveCanvasToVault(), 800);
    };
    const unsub = useStore.subscribe((s, prev) => { if (s.nodes !== prev.nodes) kick(); });
    kick();
    return () => { unsub(); clearTimeout(timer); };
  }, [hydrated]);
  // A background copy belongs to the canvas that started it.
  useEffect(() => useStore.persist.onHydrate(() => {
    cancelCondenseRun();
    useUiStore.getState().setCondenseDialogOpen(false);
  }), []);
  // Sweep orphaned vault payloads once per boot, off the critical path.
  useEffect(() => {
    if (isViewerMode) return;
    const timer = setTimeout(() => void gcVaultAtBoot(), 6000);
    return () => clearTimeout(timer);
  }, []);
  // Desktop shell: update prompts render as in-app toasts (no-op on web)
  useEffect(() => { bootDesktopUpdateUI(); }, []);

  // A pending Sign-in-with-OpenRouter callback (?code=) resolves here: the
  // exchange runs entirely in the browser, then the answer-model settings open on
  // the model-picking view for the user to confirm what to enable.
  useEffect(() => {
    if (isViewerMode) return;
    // desktop only: the canvas writes its own source record for the why
    // layer, whether or not a backup folder was ever chosen
    void import('./lib/canvas-record').then((m) => m.startCanvasRecord());
    void import('./lib/source-navigation').then((m) => m.startSourceNavigation());
  }, []);

  useEffect(() => {
    if (isViewerMode) return;
    void consumeOpenRouterCallback().then((r) => {
      if (!r) return;
      if (r.status === 'minted') {
        toast('success', ti('provider.oauthMinted'));
        handMintedKeyToModal(r.key);
      } else {
        toast('error', fmt(ti('provider.oauthFailed'), { error: r.error }));
      }
    });
  }, []);
  return (
    <>
      {hydrated && <Canvas initialViewport={initialViewport} />}
      <Toaster />
      <GlobalTooltip />
      <MemoryManagerModal />
      {!inVisualFrame() && <WorkspaceSettings />}
      {!window.frameElement?.hasAttribute('data-visual-frame') && <VisualWorkspace />}
      <ShareDialog />
      <BackupDialog />
      <StructureHost />
      <ConfirmDialog />
      <OfficeCloseDialog />
      <OfficeReviewDialog />
      <Tutorial />
      <WhatsNewDialog />
      <ReleaseNotesDialog />
      {reviewExit && <WindowExitDialog request={reviewExit} />}
    </>
  );
}

function Canvas({ initialViewport }: { initialViewport?: Viewport }) {
  const geometryFlow = useRef<CanvasFlowStore | null>(null);
  const bindGeometryFlow = useCallback((flow: CanvasFlowStore | null) => { geometryFlow.current = flow; }, []);
  const [groupOffset, setGroupOffset] = useState<GroupOffset | null>(null);
  const sizePreview = useCanvasGeometry(state => state.sizes);
  const geometryActive = useCanvasGeometry(state => !!state.session);
  const [pdfScheduler] = useState(() => new CanvasPdfScheduler());
  const { nodes, edges, setNodes, setEdges, addQuestion, undo, redo, addCrossLink, selectedNodeId, selectedNodeIds, setSelectedNodeId, setSelectedNodeIds, history, historyIndex, queueEntries } = useStore();
  const sizedNodes = useMemo(() => renderResizeNodes(nodes, sizePreview), [nodes, sizePreview]);
  const { propertiesRequest, layoutOpen, layoutPreview, selectionRegion, selectionTarget, selectionRegionMode } = useCanvasEditing();
  const activeTarget = selectionRegionMode === 'inactive' ? null : selectionTarget;
  const marqueeFrameIds = activeTarget === 'nodes' ? selectionRegion?.frameIds : undefined;
  const canvasSelection = useMemo(() => resolveCanvasSelection(sizedNodes, edges, selectedNodeIds, activeTarget),
    [sizedNodes, edges, selectedNodeIds, activeTarget]);
  const detailScope = nodeDetailScope(canvasSelection);
  const selectedEdges = canvasSelection.edges;
  const editingEdge = selectedEdges.length === 1 ? selectedEdges[0] : undefined;
  const anchorResolver = useRef(createEdgeAnchorResolver());
  const pendingConnectionDrops = useRef(new Map<string, {
    parentId: string; sourceHandle?: string | null; end: { x: number; y: number }; node: ThoughtNodeType;
  }>());
  const settingsOpen = useUiStore(s => s.apiKeyModalOpen);
  const askInToolbar = useUiStore(s => s.askInToolbar);
  const askOnSelection = useUiStore(s => s.askOnSelection);
  const activeProjectId = useProjects((s) => s.activeId);
  const treeCanvasId = useFilePanel(s => s.canvasId);
  const treeVisible = useCanvasToolCard('canvas-files', !!activeProjectId && treeCanvasId === activeProjectId, closeFilePanel, { placement: 'left' });
  const previousSettingsProject = useRef(activeProjectId);
  useEffect(() => {
    if (previousSettingsProject.current && previousSettingsProject.current !== activeProjectId) {
      closeFilePanel();
      useUiStore.getState().setApiKeyModalOpen(false);
    }
    previousSettingsProject.current = activeProjectId;
    resetSideView();
    anchorResolver.current.clear();
    pendingConnectionDrops.current.clear();
    useCanvasEditing.getState().reset();
    useUiStore.getState().setPanelOpen(false);
  }, [activeProjectId]);
  const cancelRulerWire = useCallback(() => geometryFlow.current?.getState().cancelConnection(), []);
  const { bridge, start: startRuler, finish: finishRuler, active: activeRuler, release: releaseRuler,
    drop: rulerDrop, dismiss: dismissRuler, wireIds, wires } = useRulerWiring(edges, cancelRulerWire);
  const openEdgeEditor = useCallback((id: string) => {
    if (isViewerMode) return;
    useCanvasEditing.getState().detachSelectionRegion();
    useStore.getState().setSelectedNodeIds([]);
    const ids = new Set(wireIds(id));
    useStore.setState((state) => ({ edges: state.edges.map((edge) => ({ ...edge, selected: ids.has(edge.id) })) }));
    useCanvasEditing.getState().requestProperties();
  }, [wireIds]);
  const undoable = useMemo(() => undoState({ nodes, edges, history, historyIndex, queueEntries }), [nodes, edges, history, historyIndex, queueEntries]);
  const t = useT();
  const undoHint = fmt(t('canvas.shortcutHint'), { action: t('canvas.undo'), shortcut: canvasShortcuts.undo.display });
  const redoHint = fmt(t('canvas.shortcutHint'), { action: t('canvas.redo'), shortcut: canvasShortcuts.redo.display });
  const searchHint = fmt(t('canvas.shortcutHint'), { action: t('search.entryTitle'), shortcut: canvasShortcuts.search.display });
  const setTutorialOpen = useUiStore((s) => s.setTutorialOpen);
  const annotationsHidden = useUiStore((s) => s.annotationsHidden);
  const wheelPans = useUiStore((s) => s.wheelPans);
  const [leftDragPans, setLeftDragPans] = useState(isViewerMode);
  const marqueeOnDrag = !isViewerMode && !leftDragPans;
  const panButtons = useMemo(() => [
    ...(leftDragPans ? [0] : []), 1, ...(!isViewerMode ? [2] : []),
  ], [leftDragPans]);
  const [inputValue, setInputValue] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  // the ⋯ menu's GitHub entry carries the star count: the cached number at once, a fresh one within the hour
  const githubStars = useGithubStars();
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const landingAttachmentsRef = useRef(pendingAttachments);
  const landingFileReads = usePendingAttachmentFiles('landing');
  const [isDraggingLanding, setIsDraggingLanding] = useState(false);
  const hasNodes = nodes.length > 0;
  const hasEvents = useStore((s) => s.events.length > 0);
  const highlightCount = useStore((s) => s.nodes.reduce((sum, n) => sum + currentHighlights(n.data).length, 0));
  const materialCount = useStore((s) => s.nodes.reduce((sum, n) =>
    sum + (n.data.attachments?.length ?? 0) + (['markdown', 'link'].includes(n.data.stepKind ?? '') ? 1 : 0), 0));
  const rfInstance = useRef<ReactFlowInstance<ThoughtNodeType, ThoughtEdge> | null>(null);
  const pageScale = useSyncExternalStore(browserZoom.subscribe, browserZoom.getState);
  useLayoutEffect(() => browserZoom.subscribe((next, previous) => {
    // React Flow consumes client pixels. Reproject its entire view from the
    // top left so pointer coordinates and the logical camera stay aligned.
    const flow = rfInstance.current;
    if (!flow) return;
    const { x, y, zoom } = flow.getViewport();
    const ratio = next / previous;
    void flow.setViewport({ x: x * ratio, y: y * ratio, zoom: zoom * ratio });
  }), []);
  const canvasRef = useRef<HTMLDivElement>(null);
  const queueGesture = useRef<{ projectId: string; nodeId: string } | null>(null);
  const [queueReveal, setQueueReveal] = useState<QueueReveal | null>(null);
  const revealedQueueSequence = useRef(-1);
  useLayoutEffect(() => {
    if (!canvasRef.current) return;
    return observeCanvasSidebarCamera(canvasRef.current, (dx, dy) => {
      const rf = rfInstance.current;
      if (!rf) return;
      const { x, y, zoom } = rf.getViewport();
      void rf.setViewport({ x: x + dx, y: y + dy, zoom });
    }, id => {
      const rf = rfInstance.current;
      const node = rf?.getInternalNode(id);
      if (!rf || !node || node.hidden) return;
      const bounds = rf.getNodesBounds([id]);
      const { x, y } = rf.flowToScreenPosition(bounds);
      const zoom = rf.getZoom();
      return { left: x, top: y, right: x + bounds.width * zoom, bottom: y + bounds.height * zoom };
    });
  }, []);
  const layoutPanelRef = useRef<CanvasLayoutPanelHandle>(null);
  const quickLayout = useCallback((ids?: string[]) => quickCanvasLayout(rfInstance.current, ids), []);
  const getViewportRect = useCallback((): ArrangeRect | undefined => {
    const viewport = rfInstance.current?.getViewport();
    const canvas = document.querySelector<HTMLElement>('.react-flow');
    if (!viewport || !canvas) return undefined;
    const canvasBounds = canvas.getBoundingClientRect();
    const panelBounds = document.querySelector<HTMLElement>('[data-edge-inspector]')?.getBoundingClientRect();
    const visibleRight = panelBounds ? Math.min(canvasBounds.right, panelBounds.left) : canvasBounds.right;
    return { x: -viewport.x / viewport.zoom, y: -viewport.y / viewport.zoom, width: Math.max(0, visibleRight - canvasBounds.left) / viewport.zoom, height: canvas.clientHeight / viewport.zoom };
  }, []);
  useLayoutEffect(() => {
    if (activeProjectId) return bindCanvasView({ id: activeProjectId, flow: () => rfInstance.current, rect: getViewportRect });
  }, [activeProjectId, getViewportRect]);
  // Arrival focus, runtime lane: a harvest appends to the LIVE canvas (no
  // remount, so onInit never fires) — consume the one-shot here instead.
  const arrivalFocus = useUiStore((s) => s.arrivalFocusNodeId);
  useEffect(() => {
    if (!arrivalFocus) return;
    const n = useStore.getState().nodes.find((x) => x.id === arrivalFocus);
    if (!n) return;
    useUiStore.getState().setArrivalFocusNodeId(null);
    window.setTimeout(() => {
      const canvas = canvasRef.current;
      const files = document.querySelector<HTMLElement>('[data-canvas-files-panel]');
      const bounds = files && canvasLayoutBounds([n]);
      if (canvas && files && bounds) {
        // A file link should reveal its node beside the directory the user is browsing.
        const area = canvas.getBoundingClientRect();
        const gap = uiToScreen(16);
        const panel = files.getBoundingClientRect();
        const right = panel.right - area.left + gap;
        const top = panel.top - area.top;
        const width = area.width - right - gap;
        if (width >= uiToScreen(240)) {
          void rfInstance.current?.setViewport(layoutViewport(bounds, {
            x: right, y: top, width, height: area.height - top - gap,
          }), { duration: motionDuration(400) });
          return;
        }
        closeFilePanel();
      }
      rfInstance.current?.setCenter(n.position.x + 260, n.position.y + 140, { zoom: screenZoom(0.9), duration: motionDuration(400) });
    }, 150);
  }, [arrivalFocus]);
  // Appearance: lighting swaps the token set, paper swaps the canvas texture
  // (and turns the grid's snapping on). Edge colors resolve per theme.
  const paperTexture = useAppearance((s) => s.paper);
  const resolvedTheme = useAppearance((s) => s.resolved);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const themePalette = useMemo(() => edgePalette(), [resolvedTheme]);
  // React Flow broadcasts each changed option to every mounted card and port.
  const defaultEdgeOptions = useMemo(() => ({
    type: 'smoothstep',
    animated: false,
    style: { stroke: themePalette.accent, strokeWidth: 2 },
    markerEnd: { type: 'arrowclosed' as const, color: themePalette.accent, ...EDGE_ARROW_GEOMETRY },
  }), [themePalette.accent]);
  // The minimap viewport uses a light tint and an explicit boundary, not a shadow-like slab.
  const minimapColors = useMemo(() => {
    const cs = getComputedStyle(document.documentElement);
    const ink = (cs.getPropertyValue('--color-ink-muted').trim() || '#515E70').replace('#', '');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(ink.slice(i, i + 2), 16));
    return {
      mask: `rgba(${r},${g},${b},0.10)`,
      viewportBorder: cs.getPropertyValue('--color-line-strong').trim() || '#939FAF',
      archived: cs.getPropertyValue('--color-wash').trim() || '#EBEEF3',
      ordinary: resolvedTheme === 'dark' ? '#728098' : '#939FAF',
    };

  }, [resolvedTheme]);
  const prevNodeCount = useRef(nodes.length);
  const centerNode = useCallback((n: { id: string }, opts: { zoom?: number; duration?: number } = {}) => {
    const rf = rfInstance.current;
    if (rf) void locateCanvasNode(rf, n.id, { zoom: opts.zoom === undefined ? undefined : screenZoom(opts.zoom), duration: opts.duration });
  }, []);
  const lang = useI18n((s) => s.lang);
  const condenseRunState = useUiStore((s) => s.condenseRun);
  const condenseBuilding = condenseRunState.status === 'building';
  const condenseProgressLabel = condenseBuilding ? fmt(t('condense.entryBuilding'), { i: condenseRunState.current, n: condenseRunState.total }) : '';

  const showLanding = !hasNodes && !isViewerMode;
  const [hasCopiedNodes, setHasCopiedNodes] = useState(false);
  const fixedLayout = useConnectionLayoutPreferences(({ settings }) =>
    settings.enabled ? settings.layout : undefined);

  const loadExample = useCallback(() => {
    const { nodes: exNodes, edges: exEdges } = buildExampleGraph(lang);
    const st = useStore.getState();
    st.pushHistory();
    st.setNodes([...st.nodes, ...exNodes.filter((n) => !st.nodes.some((x) => x.id === n.id))]);
    st.setEdges([...st.edges, ...exEdges.filter((e) => !st.edges.some((x) => x.id === e.id))]);
    st.pushHistory();
    setTimeout(() => {
      const inst = rfInstance.current;
      if (!inst) return;
      inst.fitView({ duration: motionDuration(500), padding: 0.1 });
      // A laptop-sized window fits the whole example only at glyph zoom,
      // where every teaching card is unreadable. After the overview beat,
      // land on the oldest node (the welcome card) at takeaway zoom.
      setTimeout(() => {
        if (canvasZoom(inst.getZoom()) < 0.34) {
          const first = [...useStore.getState().nodes]
            .sort((x, y) => (x.data.createdAt ?? '').localeCompare(y.data.createdAt ?? ''))[0];
          if (first) inst.setCenter(first.position.x + 300, first.position.y + 240, { zoom: screenZoom(0.6), duration: motionDuration(550) });
        }
      }, 680);
    }, 100);
    // the example canvas is the classroom: first visit opens the lesson
    if (!appSettings.getItem('thoughtdag.tutorialDone')) setTutorialOpen(true);
  }, [lang, setTutorialOpen]);

  // After a project switch (from the switcher or the landing shortcuts):
  // reset the recenter baseline and refit the viewport.
  const projectFitTimer = useRef<number | undefined>(undefined);
  const newNodeTimer = useRef<number | undefined>(undefined);
  const afterProjectSwitch = useCallback(() => {
    anchorResolver.current.clear();
    useCanvasEditing.getState().reset();
    useUiStore.getState().setPanelOpen(false);
    prevNodeCount.current = useStore.getState().nodes.length;
    window.clearTimeout(projectFitTimer.current);
    window.clearTimeout(newNodeTimer.current);
    if (prevNodeCount.current) {
      const start = rfInstance.current?.getViewport();
      projectFitTimer.current = window.setTimeout(() => {
        if (viewportUnchanged(rfInstance.current, start)) void rfInstance.current?.fitView({ duration: motionDuration(300), padding: 0.2 });
      }, 50);
    }
  }, []);
  // the memory page (rendered outside this component) switches canvases too
  useEffect(() => {
    const h = () => afterProjectSwitch();
    window.addEventListener('td:project-switched', h);
    return () => window.removeEventListener('td:project-switched', h);
  }, [afterProjectSwitch]);

  // ── Content palette + canvas paste/drop: material lands where you point ──
  const lastMouse = useRef<{ x: number; y: number } | null>(null);

  // Frame: a labeled background region for wayfinding — never in context
  const spawnFrame = useCallback((place: CanvasInsertion) => {
    const st = useStore.getState();
    const id = generateId();
    const frame: ThoughtNodeType = {
      id, type: 'thought', position: { x: 0, y: 0 }, width: 640, height: 420, zIndex: -1, dragHandle: '.drag-handle',
      data: {
        question: '', stepKind: 'frame',
        // spawn unlinked: the frame is adjusted over its nodes first, then linked
        frameCarry: false,
        response: '', responses: [], responseIndex: -1,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
        tokenCount: 0, highlights: [], highlightMode: 'tag',
        attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      },
    };
    frame.position = place(frame, st.nodes);
    st.pushHistory();
    st.setNodes([...st.nodes, frame]);
    st.pushHistory();
  }, []);

  // Dropped-file gate: accept supported documents, images, notebooks and text.
  const filterDroppedFiles = useCallback((list: FileList | File[]): File[] => {
    if (hasCanvasFileHost()) return Array.from(list);
    const ok: File[] = [];
    for (const f of Array.from(list)) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
      if (f.type.startsWith('image/') || f.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(f.name)
        || f.type === 'application/pdf' || f.type.startsWith('text/') || isHtmlFile(f)
        || ['pdf', 'docx', 'xlsx', 'pptx', 'ipynb', 'txt', 'md', 'csv', 'json', 'yaml', 'yml', 'toml', 'js', 'ts', 'tsx', 'jsx', 'py', 'sh', 'c', 'cpp', 'h', 'java', 'rs', 'go', 'rb', 'swift', 'css', 'xml', 'sql', 'tex', 'bib'].includes(ext)) {
        ok.push(f);
      } else {
        toast('info', fmt(ti('toast.unsupportedFile'), { name: f.name }));
      }
    }
    return ok;
  }, []);

  // A placement action owns its initial camera. Do not also run the restored
  // project's fit or the default animation for newly appended conversation turns.
  const prepareInsertion = useCallback((prior: number, count = 1) => {
    window.clearTimeout(newNodeTimer.current);
    window.clearTimeout(projectFitTimer.current);
    prevNodeCount.current = prior + count;
    if (!prior && geometryFlow.current?.getState().fitViewQueued) {
      geometryFlow.current.setState({ fitViewQueued: false });
    }
  }, []);

  // Empty turns become requests only when their question is explicitly sent.
  const spawnAskNode = useCallback((position: CanvasInsertion) => createQuestionDraft({ position }), []);
  // Material-first entry: every dropped document becomes a material node.
  // HTML and Office files open directly in the node; other readable files can open
  // the reader while extraction fills the model channel. Attachments to
  // the root question remain an EXPLICIT action (the paperclip).
  const startFromDocuments = useCallback((list: FileList | File[]) => {
    const files = filterDroppedFiles(list);
    if (files.length === 0) return;
    const project = useProjects.getState().activeId;
    const selection = useStore.getState().selectedNodeId;
    let superseded = false;
    const readerIndex = files.findIndex(f => !f.type.startsWith('image/') && !isOfficeDocument(f) && !isHtmlFile(f));
    const initialNodes = useStore.getState().nodes;
    prepareInsertion(initialNodes.length, files.length);
    const initialView = rfInstance.current?.getViewport();
    const batch = initialNodes.map(node => node.id);
    const stillHere = () => {
      if (superseded || useProjects.getState().activeId !== project || useProjects.getState().switching
        || useStore.getState().selectedNodeId !== selection) return false;
      const current = useStore.getState().nodes;
      return current.length === batch.length && current.every((node, index) => node.id === batch[index])
        && viewportUnchanged(rfInstance.current, initialView);
    };
    let rowY = 120;
    const imports = files.map((f, i) => {
      if (i > 0 && i % 3 === 0) {
        const heights = files.slice(i - 3, i).map(file => initialFileHeight(file) ?? 0);
        rowY += Math.max(620, Math.max(...heights) + LAYOUT_V_GAP);
      }
      const id = spawnContentNode('file', { x: 120 + (i % 3) * (DEFAULT_NODE_WIDTH + 80), y: rowY });
      batch.push(id);
      if (i !== readerIndex) return ingestFiles(id, [f]);
      // Empty file slots are not readable. Open only once the attachment is
      // committed, without taking over a newer destination during the read.
      // Closing a newer reader is a decision too. Observe only until the
      // first attachment arrives or fails, not throughout PDF extraction.
      const stopWatching = useUiStore.subscribe(ui => {
        if (ui.readerNodeId || ui.attachmentTarget || ui.panelOpen) superseded = true;
      });
      return ingestFiles(id, [f], target => {
        stopWatching();
        const ui = useUiStore.getState();
        if (stillHere() && target === id && !ui.readerNodeId && !ui.attachmentTarget && !ui.panelOpen) ui.setReaderNodeId(id);
      }).finally(stopWatching);
    });
    // Only fit this batch. A later pan, insertion or project change owns the
    // camera. A small document should not magnify the next card past the tools.
    void Promise.allSettled(imports).then(() => {
      setTimeout(() => {
        if (stillHere()) void rfInstance.current?.fitView({ duration: motionDuration(400), padding: 0.2, maxZoom: screenZoom(1) });
      }, 120);
    });
  }, [filterDroppedFiles, prepareInsertion]);

  // Palette click-or-drag via pointer events (native DnD's click race lost
  // us real clicks): press = arm; move past 6px = drag with a ghost badge;
  // release = create at the drop point, or find room in view for a click.
  const paletteDragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => { paletteDragCleanup.current?.(); }, []);
  const paletteDrag = useCallback((e: React.PointerEvent, create: (screen: { x: number; y: number } | null) => void) => {
    if (e.button !== 0) return;
    paletteDragCleanup.current?.();
    const startX = e.clientX, startY = e.clientY;
    const pointerId = e.pointerId;
    const source = e.currentTarget as HTMLElement;
    const listeners = new AbortController();
    let ghost: HTMLElement | null = null;
    let releaseCursor: (() => void) | undefined;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!ghost && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
        ghost = document.createElement('div');
        ghost.dataset.paletteDragPreview = '';
        const icon = source.querySelector('svg');
        if (icon) ghost.appendChild(icon.cloneNode(true));
        ghost.style.cssText = 'position:fixed;z-index:300;pointer-events:none;width:36px;height:36px;display:flex;align-items:center;justify-content:center;background:var(--color-card);border:1px solid var(--color-accent);border-radius:var(--radius-control);box-shadow:var(--shadow-lg);opacity:.92;';
        document.body.appendChild(ghost);
        releaseCursor = holdCanvasDragCursor(document.body, 'palette');
      }
      if (ghost) { ghost.style.left = `${screenToUi(ev.clientX) - 18}px`; ghost.style.top = `${screenToUi(ev.clientY) - 18}px`; }
    };
    const finish = () => {
      listeners.abort();
      ghost?.remove();
      releaseCursor?.();
      releaseCursor = undefined;
      if (paletteDragCleanup.current === finish) paletteDragCleanup.current = null;
    };
    paletteDragCleanup.current = finish;
    const options = { signal: listeners.signal };
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', ev => {
      if (ev.pointerId !== pointerId) return;
      const position = ghost ? { x: ev.clientX, y: ev.clientY } : null;
      finish();
      create(position);
    }, options);
    window.addEventListener('pointercancel', ev => { if (ev.pointerId === pointerId) finish(); }, options);
    window.addEventListener('blur', finish, options);
    return finish;
  }, []);

  const flowPosAt = useCallback((screen?: { x: number; y: number } | null) => {
    const canvas = !screen && document.querySelector('.react-flow')?.getBoundingClientRect();
    const point = screen ?? (canvas ? { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 } : null);
    const at = (point && rfInstance.current?.screenToFlowPosition(point)) ?? { x: 140, y: 140 };
    return { x: at.x - 200, y: at.y - 60 };
  }, []);

  // Capture a drop before asynchronous file work. Resolve clicks when the
  // card is ready, and skip the generic new-node camera animation for both.
  const insertionAt = useCallback((screen: { x: number; y: number } | null, paste = false): CanvasInsertion => {
    const drop = screen && flowPosAt(screen);
    return (node, existing) => {
      prepareInsertion(existing.length);
      if (drop && !paste) return drop;
      const canvas = canvasRef.current, flow = rfInstance.current;
      return canvas && flow ? insertInView(canvas, flow, node, existing, drop) : drop ?? flowPosAt(null);
    };
  }, [flowPosAt, prepareInsertion]);

  const spawnMap = (point: { x: number; y: number } | null) => {
    const at = flowPosAt(point);
    createMindMap({ x: at.x + 200, y: at.y + 60 }, !point);
  };

  useEffect(() => {
    // A private clipboard marker refers to a snapshot in this tab. Document
    // payloads and file bindings never have to travel through the OS clipboard.
    let copied: (CanvasFragment & { token: string }) | undefined;
    const ownsTextClipboard = (target: EventTarget | null) => target instanceof Element
      && (isTextEditingTarget(target) || target.closest('input, textarea, select, [role="textbox"], [data-office-host], [data-runnable-code-editor]'));
    const acceptsClipboard = (event: ClipboardEvent) =>
      !isViewerMode && !event.defaultPrevented && !hasModalDismissableLayer() && !useTopicBodyEdit.getState().session
      && useStore.persist.hasHydrated() && !useProjects.getState().switching
      && !ownsTextClipboard(document.activeElement) && !ownsTextClipboard(event.target);
    const onCopy = (e: ClipboardEvent) => {
      const { clipboardData } = e;
      if (!clipboardData || !acceptsClipboard(e) || window.getSelection()?.isCollapsed === false) return;
      const { nodes, edges, selectedNodeIds } = useStore.getState();
      if (!selectedNodeIds.length) return;
      const selection = resolveCanvasSelection(nodes, edges, selectedNodeIds, null);
      const fragment = canvasSelectionFragment(nodes, edges, selection.nodes.map(node => node.id));
      if (!fragment.nodes.length) return;
      const token = crypto.randomUUID();
      clipboardData.setData(canvasClipboardType, token);
      e.preventDefault();
      copied = { ...fragment, nodes: stripTransient(fragment.nodes), token };
      setHasCopiedNodes(true);
    };
    const onMove = (e: MouseEvent) => { lastMouse.current = { x: e.clientX, y: e.clientY }; };
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt || !acceptsClipboard(e)) return;
      const store = useStore.getState();
      if (copied && dt.getData(canvasClipboardType) === copied.token) {
        const flow = rfInstance.current;
        const bounds = canvasRef.current?.getBoundingClientRect();
        if (!flow || !bounds) return;
        const pointer = lastMouse.current;
        const point = pointer && pointer.x >= bounds.left && pointer.x < bounds.right && pointer.y >= bounds.top && pointer.y < bounds.bottom
          ? pointer : { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        e.preventDefault();
        if (store.insertSelectionCopy(copied, flow.screenToFlowPosition(point, { snapToGrid: false }))) {
          window.clearTimeout(projectFitTimer.current);
          prevNodeCount.current = useStore.getState().nodes.length;
          const editing = useCanvasEditing.getState();
          editing.setSelectionRegion(null);
          editing.requestProperties();
        }
        return;
      }
      setHasCopiedNodes(false);
      if (store.nodes.length === 0) return; // the landing owns external paste
      const target = store.selectedNodeIds.length === 1 && !useCanvasEditing.getState().layoutPreview
        ? store.nodes.find(n => n.id === store.selectedNodeId && n.draggable !== false && n.data.mindMap) : undefined;
      if (target?.data.mindMap && pasteTopicBody(target.id, target.data.mindMap, dt)) {
        e.preventDefault();
        return;
      }
      const pos = insertionAt(lastMouse.current, true);
      const text = dt.getData('text/plain').trim();
      const files = Array.from(dt.files);
      // FILES WIN when a real document rides along: a Finder/Explorer copy
      // puts the file's PATH in text/plain and the file itself in files —
      // the user copied a file, not its path (regression fixed: the plain
      // text-wins rule ate these). TEXT wins only over image-only files:
      // Word/Excel selections carry text plus a bitmap rendering of it,
      // and there the user copied words, not a picture of words.
      const hasDocFile = files.some((f) => !f.type.startsWith('image/'));
      if (files.length > 0 && (hasDocFile || !text)) {
        e.preventDefault();
        const id = spawnContentNode('file', pos);
        void ingestFiles(id, files);
        return;
      }
      if (text) {
        e.preventDefault();
        if (/^https?:\/\/\S+$/.test(text)) {
          const id = spawnContentNode('link', pos, { linkUrl: text });
          void fetchLinkIntoNode(id, text);
        } else {
          spawnContentNode('markdown', pos, { question: clipboardTextToMarkdown(text) });
        }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('copy', onCopy);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('paste', onPaste);
      window.clearTimeout(projectFitTimer.current);
    };
  }, [insertionAt]);

  // First visit lands on the LANDING page — the example canvas is one
  // labeled click away there, not an ambush.
  useEffect(() => {
    // The seeded flag is write-only in app code; it stays as the hook
    // scripts/smoke.mjs uses to suppress the landing flow in tests.
    if (nodes.length === 0 && !appSettings.getItem('thoughtdag.seeded')) {
      appSettings.setItem('thoughtdag.seeded', 'yes');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (nodes.length > prevNodeCount.current && rfInstance.current) {
      const newest = nodes[nodes.length - 1];
      if (newest && !newest.hidden && !newest.data.mindMap && !newest.data.promptReservation && newest.data.initialDraftText === undefined) {
        window.clearTimeout(newNodeTimer.current);
        const start = rfInstance.current.getViewport();
        newNodeTimer.current = window.setTimeout(() => {
          if (useProjects.getState().activeId !== activeProjectId || !viewportUnchanged(rfInstance.current, start)) return;
          const current = useStore.getState().nodes.at(-1);
          if (current?.id !== newest.id || current.position.x !== newest.position.x || current.position.y !== newest.position.y) return;
          // New cards land on the writing area even if the rest of the card is tall.
          const zoom = screenZoom(1);
          void rfInstance.current?.setCenter(newest.position.x + 220 + panelShift(newest.id) / (2 * zoom),
            newest.position.y + 110, { zoom, duration: motionDuration(400) });
        }, 100);
      }
    }
    prevNodeCount.current = nodes.length;
  }, [nodes, activeProjectId]);

  const pressedTopic = useRef<string | undefined>(undefined);
  const nativeMove = useRef<{ topic?: string; drop?: ReturnType<typeof createTopicDrop>; grid: boolean; autoPan: boolean; session?: ReturnType<typeof startCanvasMove> } | null>(null);
  // Apply React Flow changes against the LIVE store state, never the render
  // closure: a click that both mutates a node
  // and emits a selection change in the same tick would otherwise clobber
  // the mutation with the stale pre-render snapshot.
  const onNodesChange: OnNodesChange = useCallback(
    (changes) => {
      const current = useStore.getState().nodes;
      // Preview dimensions belong to the rendered overlay, not to the saved
      // graph. Keep the rendered flag through dismissal until React Flow has
      // received the original geometry again; its observer may still be queued.
      const previewing = layoutPreview || useCanvasEditing.getState().layoutPreview;
      const session = useCanvasGeometry.getState().session;
      const resizing = session?.kind === 'resize' ? session.members : undefined;
      const accepted = changes.filter(change => {
        if (change.type === 'position') return !previewing && !nativeMove.current;
        if (change.type === 'dimensions') return !previewing && !resizing?.has(change.id);
        return true;
      });
      if (!accepted.length) return;
      let next = applyNodeChanges(accepted, current) as typeof current;
      if (repeatsNodeMeasurements(accepted, current, next)) next = current;
      const settled = new Map<ThoughtNodeType, ThoughtNodeType['position']>();
      for (const [id, pending] of pendingConnectionDrops.current) {
        const node = next.find(item => item.id === id);
        const parent = next.find(item => item.id === pending.parentId);
        if (!node || !parent || node.dragging || node.position.x !== pending.node.position.x || node.position.y !== pending.node.position.y) {
          pendingConnectionDrops.current.delete(id);
          continue;
        }
        const handles = rfInstance.current?.getInternalNode(id)?.internals.handleBounds?.target;
        if (!node.measured?.width || !node.measured.height || !handles?.length) continue;
        const position = positionNodeAtConnectionEnd(liveDocxRulerNode(parent), node, pending.end, handles, fixedLayout,
          pending.sourceHandle, useEdgeRoutingPreferences.getState().settings);
        next = next.map(item => item.id === id ? { ...item, position } : item);
        settled.set(pending.node, position);
        pendingConnectionDrops.current.delete(id);
      }
      if (settled.size) {
        // The first real measurement completes creation (not a second move).
        // Keep its undo/redo snapshot at the same final port-anchored position.
        useStore.setState(state => ({ nodes: next, history: state.history.map(snapshot => snapshot.nodes.some(node => settled.has(node)) ? {
          ...snapshot, nodes: snapshot.nodes.map(node => settled.has(node) ? { ...node, position: settled.get(node)! } : node),
        } : snapshot) }));
      } else if (next !== current) {
        if (onlyObservedDimensions(accepted)) {
          useStore.getState().setMeasuredNodes(next);
        } else setNodes(next);
      }
    },
    [setNodes, layoutPreview, fixedLayout]
  );

  const onEdgesChange: OnEdgesChange = useCallback(
    (changes) => {
      if (changes.length) setEdges(applyEdgeChanges(changes.flatMap<typeof changes[number]>(change =>
        change.type === 'select' || change.type === 'remove'
          ? wireIds(change.id).map(id => ({ ...change, id })) : [change]), useStore.getState().edges));
    },
    [setEdges, wireIds]
  );

  // Use React Flow's native press, drag threshold and edge panning. The
  // canvas owns the resulting positions so grid and object snapping run once.
  const onNodeDragStart: OnNodeDrag<ThoughtNodeType> = useCallback((event, anchor, dragged) => {
    const flowStore = geometryFlow.current;
    if (!flowStore) return;
    const state = flowStore.getState();
    const root = state.domNode;
    const pointer = clientPoint(event);
    if (!root || !pointer || !anchor || nativeMove.current) return;
    const drag: NonNullable<(typeof nativeMove)['current']> = { grid: state.snapToGrid, autoPan: state.autoPanOnNodeDrag };
    nativeMove.current = drag;
    if (canvasGeometryPress(root)?.additive || isViewerMode || useCanvasEditing.getState().layoutPreview) {
      flowStore.setState({ autoPanOnNodeDrag: false });
      return;
    }
    const editing = useCanvasEditing.getState();
    const region = editing.selectionRegion;
    const st = useStore.getState();
    const regionRoots = region && editing.selectionRegionMode === 'editing'
      ? resolveSelectionGeometry(st.nodes, st.selectedNodeIds, region, editing.selectionTarget).move : [];
    const draggingRegion = regionRoots.some(node => node.id === anchor.id);
    const direct = draggingRegion ? regionRoots : dragged.length ? dragged : [anchor];
    const carried = new Set(direct.map(node => node.id));
    // Direct topic drags carry their subtree. Alt-drag moves just the chosen object.
    if (!draggingRegion && anchor.data.mindMap && !event.altKey) {
      for (const id of mindMapBranchIds(st.edges, anchor.id)) carried.add(id);
    }
    const roots = resolveCarriedNodeIds(st.nodes, [...carried]);
    drag.session = startCanvasMove({ flow: flowStore, roots, anchor: dragged[0] ?? anchor, pointer, threshold: 0,
      held: hasAlignmentModifier(event), grid: drag.grid ? state.snapGrid : undefined, projectPositions: setGroupOffset,
      region: draggingRegion ? region : null, regionMode: editing.selectionRegionMode, target: editing.selectionTarget,
      finish: cancel => {
        drag.drop?.clear();
        flowStore.setState({ autoPanOnNodeDrag: false });
        if (!cancel && region && !draggingRegion && useCanvasEditing.getState().selectionRegion === region) editing.setSelectionRegion(null);
      } });
    if (drag.session) {
      flowStore.setState({ snapToGrid: false });
      if (anchor.data.mindMap && anchor.id === pressedTopic.current && !draggingRegion && direct.length === 1
          && !event.altKey && st.selectedNodeIds.length <= 1) {
        drag.topic = anchor.id;
        drag.drop = createTopicDrop(anchor.id);
      }
    }
  }, []);
  const onNodeDrag: OnNodeDrag<ThoughtNodeType> = useCallback(event => {
    const point = clientPoint(event);
    if (point) {
      nativeMove.current?.session?.step(point);
      nativeMove.current?.drop?.update(event, point);
    }
  }, []);
  const restoreNativeMove = useCallback(() => {
    const drag = nativeMove.current;
    if (!drag) return;
    nativeMove.current = null;
    geometryFlow.current?.setState({ snapToGrid: drag.grid, autoPanOnNodeDrag: drag.autoPan });
  }, []);
  const onNodeDragStop: OnNodeDrag<ThoughtNodeType> = useCallback(event => {
    const drag = nativeMove.current;
    if (!drag) return;
    const cancelled = event.type === 'touchcancel';
    const point = clientPoint(event);
    if (!cancelled && point) drag.session?.step(point);
    const target = !cancelled && point ? drag.drop?.update(event, point) : undefined;
    drag.session?.finish(cancelled || !!target);
    restoreNativeMove();
    if (target && drag.topic) reparentTopic(drag.topic, target);
  }, [restoreNativeMove]);
  useLayoutEffect(() => () => nativeMove.current?.session?.finish(true), [activeProjectId]);

  // Edge right-click context menu
  const [edgeMenu, setEdgeMenu] = useState<{ x: number; y: number; edgeId: string } | null>(null);
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  const clearFromPane = () => {
    const editing = useCanvasEditing.getState();
    if (editing.selectionRegion || !layoutOpen) {
      editing.setSelectionRegion(null);
      applyRegionSelection('nodes', []);
    }
    setNodeMenu(null);
  };
  const marqueeHandlers = useCanvasMarquee(rfInstance, marqueeOnDrag, activeProjectId, clearFromPane);
  const onNodeContextMenu = useCallback((e: React.MouseEvent, node: { id: string }) => {
    if (isViewerMode) return; // read-only: keep the browser menu
    // Right-click on selected TEXT keeps the native menu (copy must work)
    if (window.getSelection()?.toString()) return;
    e.preventDefault();
    useCanvasEditing.getState().suspendSelectionRegion();
    setNodeMenu({ x: e.clientX, y: e.clientY, nodeId: node.id });
  }, []);

  const onEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: { id: string }) => {
      if (isViewerMode) return;
      event.preventDefault();
      useCanvasEditing.getState().suspendSelectionRegion();
      setEdgeMenu({ x: event.clientX, y: event.clientY, edgeId: edge.id });
    },
    []
  );

  const edgeMenuRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: !!edgeMenu, refs: [edgeMenuRef], dismissOnFocusOutside: true,
    dismissOnRightClickOutside: true, onDismiss: () => setEdgeMenu(null) });
  useContextMenuPosition(edgeMenuRef, edgeMenu);
  useEffect(() => {
    if (edgeMenu) edgeMenuRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [edgeMenu]);

  const deleteEdges = useStore((s) => s.deleteEdges);

  const deleteEdge = useCallback(
    (edgeId: string) => {
      setEdgeMenu(null);
      const ids = wireIds(edgeId);
      void confirmDeletion({ title: ti('selection.deleteEdges'), message: fmt(ti('selection.deleteEdgesConfirm'), { n: 1 }) })
        .then(ok => { if (ok) deleteEdges(ids); });
    },
    [deleteEdges, wireIds]
  );

  const onConnect: OnConnect = useCallback(
    (connection) => {
      if (!activeRuler.current && connection.source && connection.target) {
        addCrossLink(connection.source, connection.target, connection.sourceHandle);
      }
    },
    [addCrossLink, activeRuler]
  );

  const revealPromptQueue = useCallback((projectId: string, nodeId: string) => {
    const flow = rfInstance.current;
    if (!flow?.getInternalNode(nodeId)) return;
    const queueId = ensurePromptQueue(projectId, nodeId, { nodeId, side: 'bottom', offsetY: 0 }, flow.getNodesBounds([nodeId]));
    if (queueId) setQueueReveal(previous => ({ queueId, sequence: (previous?.sequence ?? 0) + 1 }));
  }, []);

  const activateOutput = useCallback((port: HTMLElement) => {
    const { nodeid: parentId, handleid: sourceHandle } = port.dataset;
    const side = handleSide(sourceHandle);
    if (isViewerMode || useCanvasEditing.getState().layoutPreview || !parentId || !side) return;
    const project = useProjects.getState();
    const parent = useStore.getState().nodes.find(node => node.id === parentId);
    if (!project.activeId || project.switching || !parent || parent.data.mindMap) return;
    if (supportsPromptQueue(parent) && parent.data.isLoading) revealPromptQueue(project.activeId, parentId);
    else createQuestionDraft({ parentId, sourceHandle, extensionSide: side });
  }, [revealPromptQueue]);

  const onOutputDoubleClick = useCallback((event: React.MouseEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const port = event.target.closest<HTMLElement>(outputPortSelector);
    if (!port) return;
    event.preventDefault();
    event.stopPropagation();
    activateOutput(port);
  }, [activateOutput]);

  // Wire-drag must never start a text selection in the cards it crosses
  const onConnectStart = useCallback<NonNullable<React.ComponentProps<typeof ReactFlow>['onConnectStart']>>((event, start) => {
    // A touch release can synthesize a click on the original tick after wiring.
    const tick = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-overview-ruler-mark]') : null;
    if (tick) tick.dataset.rulerDragged = 'true';
    startRuler(start.nodeId, start.handleId);
    queueGesture.current = null;
    if (!isViewerMode && !isOverviewRulerHandle(start.handleId) && start.nodeId && start.handleType === 'source') {
      const node = useStore.getState().nodes.find(item => item.id === start.nodeId);
      const project = useProjects.getState();
      if (!project.switching && project.activeId && supportsPromptQueue(node) && node.data.isLoading) {
        queueGesture.current = { projectId: project.activeId, nodeId: node.id };
      }
    }
    window.getSelection()?.removeAllRanges();
    document.body.classList.add('tdag-connecting');
  }, [startRuler]);
  // A blank drop creates an unsent question. A heading carries its selected
  // section into that draft; an ordinary source starts a follow-up.
  const onConnectEnd = useCallback<NonNullable<React.ComponentProps<typeof ReactFlow>['onConnectEnd']>>((event, connectionState) => {
    document.body.classList.remove('tdag-connecting');
    const queueOrigin = queueGesture.current;
    queueGesture.current = null;
    const origin = finishRuler();
    if (origin === 'cancelled' || (connectionState.isValid && !origin)) return;
    if (connectionState.fromHandle?.type !== 'source' || !connectionState.fromNode) return;
    const parentId = connectionState.fromNode.id;
    const sourceHandle = connectionState.fromHandle.id;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!point) return;
    const { clientX, clientY } = point;
    // Touch events retain the original target throughout a gesture.
    const hit = 'changedTouches' in event ? document.elementFromPoint(clientX, clientY) : event.target;
    const surface = hit instanceof Element ? hit : null;
    // A dock shares its owner's layer but is outside the node's connection target.
    if (surface?.closest('[data-queue-owner]')) return;
    const overNode = surface?.closest('.react-flow__node');
    const destination = connectionState.isValid ? connectionState.toNode?.id : undefined;
    if (overNode || destination) {
      const targetId = destination ?? overNode?.getAttribute('data-id');
      if (targetId && targetId !== parentId) {
        const tgt = useStore.getState().nodes.find((n) => n.id === targetId);
        if (!tgt || tgt.connectable === false || tgt.data.stepKind === 'frame') return;
        if (!destination && fixedLayout && !tgt.data.mindMap && supportsFixedPorts(tgt.data.stepKind) && !surface?.closest('[data-node-input-region]')) return;
        if (origin) releaseRuler(origin, { x: clientX, y: clientY }, targetId, rows =>
          addCrossLink(parentId, targetId, rows[0].id, {
            additional: rows.slice(1).map(m => m.id), order: origin.entries.map(m => m.id),
          }));
        else addCrossLink(parentId, targetId, sourceHandle);
      }
      return;
    }
    if (queueOrigin?.nodeId === parentId) {
      if (surface?.matches('.react-flow__pane') && canvasRef.current?.contains(surface)) revealPromptQueue(queueOrigin.projectId, parentId);
      return;
    }
    if ((origin || fixedLayout) && !surface?.matches('.react-flow__pane')) return;
    const end = rfInstance.current?.screenToFlowPosition({ x: clientX, y: clientY }, { snapToGrid: false });
    if (!end) return;
    if (connectionState.fromNode.data.mindMap) return;
    const create = (handle: typeof sourceHandle, additionalHandles?: string[]) => {
      const id = createQuestionDraft({ connectionEnd: end, connectionLayout: fixedLayout, parentId, sourceHandle: handle, additionalHandles });
      const node = useStore.getState().nodes.find(item => item.id === id);
      if (node) {
        pendingConnectionDrops.current.set(node.id, { parentId, sourceHandle: handle, end, node });
        // The pointer already chose a visible location; keep this viewport and zoom.
        prevNodeCount.current = useStore.getState().nodes.length;
      }
    };
    if (origin) releaseRuler(origin, { x: clientX, y: clientY }, undefined, rows => create(rows[0].id, rows.slice(1).map(m => m.id)));
    else create(sourceHandle);
  }, [fixedLayout, addCrossLink, revealPromptQueue, finishRuler, releaseRuler]);

  // Reading and formatting have independent targets. Single clicks only select.
  const attachmentNavigation = useAttachmentNavigation(pendingAttachments);
  const attachmentDetailsOpen = attachmentNavigation.resolved?.surface === 'right-details';
  const panelMode = useUiStore((s) => s.panelOpen);
  const panelFits = useFocusPanelSpace();
  const panelNodeId = useUiStore((s) => s.panelNodeId);
  const viewerLoadError = useUiStore((s) => s.viewerLoadError);
  const selectedNode = nodes.find((nd) => nd.id === selectedNodeId);
  const selectionClick = useNodeSelectionClick(canvasSelection, selectedNode);
  const readingNode = nodes.find((node) => node.id === panelNodeId);
  const panelOpen = panelMode && panelFits && !!readingNode && hasReadingPanel(readingNode);
  useEffect(() => {
    // Closing leaves session drafts intact and never reopens on a wider window.
    if (panelMode && !panelFits) useUiStore.setState({ panelOpen: false, panelNodeId: null });
  }, [panelMode, panelFits]);
  const selectionKey = canvasSelection.nodes.length || canvasSelection.frames.length || selectedEdges.length
    ? JSON.stringify([activeProjectId, canvasSelection.nodes.map(node => node.id).sort(),
      canvasSelection.frames.map(frame => frame.id).sort(), selectedEdges.map(edge => edge.id).sort()]) : '';
  const { open: showProperties, close: closeProperties } = useCanvasSelectionCard(selectionKey,
    !isViewerMode && selectionRegionMode !== 'selected', propertiesRequest);
  async function locateTask({ projectId, nodeId }: RunningTask) {
    try {
      if (projectId !== useProjects.getState().activeId) await switchProject(projectId);
      const state = useStore.getState();
      const node = state.nodes.find(n => n.id === nodeId);
      if (useProjects.getState().activeId !== projectId || !node) {
        toast('error', t('memory.sourceUnavailable'));
        return;
      }
      window.clearTimeout(projectFitTimer.current);
      window.clearTimeout(newNodeTimer.current);
      prevNodeCount.current = state.nodes.length;
      useCanvasEditing.getState().detachSelectionRegion();
      if (state.edges.some(edge => edge.selected)) state.setEdges(state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge));
      state.setSelectedNodeId(nodeId);
      // Let the new graph and workspace width reach React Flow. A tall answer
      // should land with its header and progress in view.
      requestAnimationFrame(() => {
        const flow = rfInstance.current;
        if (!flow || useProjects.getState().activeId !== projectId || useStore.getState().selectedNodeId !== nodeId) return;
        closeProperties();
        if (node.data.mindMap) {
          // Let the topic viewport fit the tree beside its panel. A second
          // flight to the center would cover the new branches with the card.
          showResearch(nodeId);
          revealTopic(nodeId);
          return;
        }
        const bounds = flow.getNodesBounds([nodeId]);
        const width = bounds.width || node.width || 520;
        const height = Math.min(bounds.height || 280, 420);
        const zoom = Math.min(screenZoom(1), (canvasRef.current?.clientWidth || window.innerWidth) * 0.85 / width);
        void flow.setCenter(node.position.x + width / 2, node.position.y + height / 2, { zoom, duration: motionDuration(300) });
      });
    } catch {
      toast('error', t('library.actionFailed'));
    }
  }
  const showLayoutPanel = useCanvasToolCard('layout', layoutOpen && !isViewerMode,
    () => {
      if (layoutPanelRef.current) layoutPanelRef.current.close();
      else useCanvasEditing.getState().setLayoutOpen(false);
    });
  const showChatPanel = useCanvasToolCard('chat', chatOpen, () => setChatOpen(false));
  const [formatPanelReady, setFormatPanelReady] = useState(false);
  const inspectedTopic = showProperties && formatPanelReady && selectedNode?.data.mindMap ? selectedNode.id : null;
  useTopicViewport(canvasRef, rfInstance, inspectedTopic, activeProjectId);
  useEffect(() => {
    // Let a double-click reach the card before a newly opened inspector can
    // cover it on a narrow canvas. Changing an existing selection stays live.
    const timer = window.setTimeout(() => setFormatPanelReady(showProperties), showProperties ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [showProperties]);
  const toolbarPanelPosition = useCanvasPanelPosition(true, 'right');
  const canvasHeaderRef = useResponsiveCanvasHeader();
  useEffect(() => {
    // a selection that names no node is stale; drop it so nothing else keys off it
    if (selectedNodeId && !selectedNode) useStore.getState().setSelectedNodeId(null);
  }, [selectedNodeId, selectedNode]);
  useEffect(() => {
    if (panelNodeId && !readingNode) useUiStore.setState({ panelOpen: false, panelNodeId: null });
  }, [panelNodeId, readingNode]);

  // React Flow consumes Space at window for panning. Only a standalone
  // press and release on the canvas should toggle the selected card or branch.
  const foldableTopic = !isViewerMode && selectedNodeIds.length === 1 && selectedNode?.data.mindMap
    && selectedNode.draggable !== false && mindMapIndex(edges).children.has(selectedNode.id)
    ? selectedNode.id : null;
  const foldableCard = !isViewerMode && selectedNodeIds.length === 1 && selectedNode && !selectedNode.data.mindMap
    && (!selectedNode.data.stepKind || selectedNode.data.stepKind === 'todo') ? selectedNode.id : null;
  useEffect(() => {
    const id = foldableTopic ?? foldableCard;
    if (!id) return;
    let pressed = false;
    const cancel = () => { pressed = false; };
    const onSpace = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const release = pressed && event.type === 'keyup';
      cancel();
      if (event.key !== ' ' || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || hasModalDismissableLayer()
        || useUiStore.getState().confirmRequest || useTopicBodyEdit.getState().session
        || useCanvasEditing.getState().layoutPreview || useCanvasGeometry.getState().session) return;
      const target = event.target;
      const canvasFocus = target === document.body || target instanceof HTMLElement
        && (target.matches('.react-flow, .react-flow__pane') || target.matches('.react-flow__node') && target.dataset.id === id);
      if (!canvasFocus) return;
      if (release) {
        if (foldableTopic) foldTopic(id);
        else if (geometryFlow.current) {
          const { tier } = semanticZoomStateFor(geometryFlow.current).getSnapshot();
          useStore.getState().toggleCollapse(id, { tier });
        }
      } else if (event.type === 'keydown') {
        event.preventDefault();
        pressed = true;
      }
    };
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener('keydown', onSpace, { signal });
    document.addEventListener('keyup', onSpace, { signal });
    document.addEventListener('pointerdown', cancel, { capture: true, signal });
    window.addEventListener('blur', cancel, { signal });
    return () => controller.abort();
  }, [foldableTopic, foldableCard]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      // While the confirm dialog is open it owns the keyboard
      if (useUiStore.getState().confirmRequest) return;
      // Native document editors own their keyboard and history, including
      // runtimes using a canvas/textbox instead of a contenteditable element.
      if (useTopicBodyEdit.getState().session) return;
      if (e.target instanceof Element && e.target.closest('[data-office-host], [data-runnable-code-editor]')) return;
      if (e.key !== 'Escape' && e.target instanceof Element && e.target.closest('[data-runnable-source-view], [data-runnable-output]')) return;
      // Viewer: only Cmd+F search survives; every mutating shortcut is inert
      if (isViewerMode && !((e.metaKey || e.ctrlKey) && e.key === 'f')) return;
      // Undo belongs to a text field while it has focus: the field takes back
      // its own typing, and the canvas steps once the edit is committed.
      // Redo answers to Shift+Cmd/Ctrl+Z (the key reads 'Z' with Shift held
      // on some systems) and to Ctrl+Y.
      const key = e.key.toLowerCase();
      const target = e.target instanceof Element ? e.target : document.body;
      const inField = ownsLocalKeys(target);
      if (selectedNodeId && !inField && !isViewerMode && !e.metaKey && !e.ctrlKey && !e.altKey
        && !hasModalDismissableLayer() && !useCanvasEditing.getState().layoutPreview
        && !target.closest('button, a, [role="button"], [role="menuitem"], [role="dialog"]')
        && useStore.getState().nodes.some(n => n.id === selectedNodeId && n.data.mindMap)) {
        if (key === 'tab' || key === 'enter' || key === 'f2') {
          e.preventDefault();
          if (e.repeat) return;
          if (key === 'f2') useTopicEdit.setState({ id: selectedNodeId });
          else {
            const sibling = key === 'enter' && useStore.getState().edges.some(edge => edge.target === selectedNodeId && edge.data?.mindMap);
            addTopic(selectedNodeId, sibling);
          }
          return;
        }
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && key === 'a' && !inField) {
        e.preventDefault();
        const st = useStore.getState();
        const editing = useCanvasEditing.getState();
        const selectedKinds = new Set<SelectionKind>();
        if (editing.selectionRegionMode !== 'inactive') {
          if (editing.selectionTarget === 'spatial') {
            selectedKinds.add('nodes');
            selectedKinds.add('frames');
          } else selectedKinds.add(editing.selectionTarget);
        } else {
          for (const node of st.nodes) if (st.selectedNodeIds.includes(node.id)) selectedKinds.add(isFrameNode(node) ? 'frames' : 'nodes');
          if (st.edges.some(edge => edge.selected)) selectedKinds.add('edges');
        }
        if (!selectedKinds.size) selectedKinds.add('nodes');
        editing.setSelectionRegion(null);
        const shownEdges = new Set((rfInstance.current?.getEdges() ?? st.edges).filter(edge => !edge.hidden && edge.selectable !== false).map(edge => edge.id));
        st.setEdges(st.edges.map(edge => ({ ...edge, selected: selectedKinds.has('edges') && shownEdges.has(edge.id) })));
        const shown = rfInstance.current?.getNodes() ?? st.nodes;
        st.setSelectedNodeIds(shown.filter(node => !node.hidden && node.selectable !== false
          && selectedKinds.has(isFrameNode(node) ? 'frames' : 'nodes')).map(node => node.id));
        editing.requestProperties();
        return;
      }
      // Controls keep native Tab navigation. Only an enabled bottom output
      // on the sole selected object takes precedence over canvas navigation.
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey && !inField && !hasModalDismissableLayer()
        && (target === document.body || (canvasRef.current?.contains(target)
          && target.matches('.react-flow, .react-flow__pane, .react-flow__node, .react-flow__nodesselection-rect')))) {
        const st = useStore.getState();
        if (!e.shiftKey && st.selectedNodeId && st.selectedNodeIds.length === 1 && !st.edges.some(edge => edge.selected)) {
          const port = canvasRef.current?.querySelector<HTMLElement>(
            `${outputPortSelector}[data-nodeid="${CSS.escape(st.selectedNodeId)}"][data-connection-side="bottom"]`);
          if (port) {
            e.preventDefault();
            if (!e.repeat && !useCanvasGeometry.getState().session && !document.body.classList.contains('tdag-connecting')) activateOutput(port);
            return;
          }
        }
        const selectable = (rfInstance.current?.getNodes() ?? st.nodes).filter(node => !node.hidden && node.selectable !== false);
        if (selectable.length) {
          e.preventDefault();
          const selected = new Set(st.selectedNodeIds);
          let index = selectable.findIndex(node => selected.has(node.id));
          if (!e.shiftKey) selectable.forEach((node, i) => { if (selected.has(node.id)) index = i; });
          const next = index < 0 ? (e.shiftKey ? selectable.length - 1 : 0)
            : (index + (e.shiftKey ? -1 : 1) + selectable.length) % selectable.length;
          useCanvasEditing.getState().setSelectionRegion(null);
          useCanvasEditing.getState().requestProperties();
          st.setEdges(st.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge));
          st.setSelectedNodeId(selectable[next].id);
          (document.activeElement as HTMLElement | null)?.blur();
        }
        return;
      }
      const historyCommand = canvasHistoryCommand(e);
      if (historyCommand) {
        if (isTextEditingTarget(e.target)) return;
        e.preventDefault();
        if (historyCommand === 'redo') redo(); else undo();
        return;
      }
      // Cmd+F: node search (replaces browser find on the canvas)
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      {
        const activeNode = useStore.getState().nodes.find(node => node.id === selectedNodeId);
        if (!inField && !target.closest('button, a, summary, [role="button"]') && selectedNodeId && activeNode && !isFrameNode(activeNode)
          && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const { nodes: ns, edges: es } = useStore.getState();
          // R: regenerate in place (same semantic as the UI button)
          if ((e.key === 'r' || e.key === 'R') && activeNode.data.stepKind !== 'folder' && !isRunnableKind(activeNode.data.stepKind)) {
            e.preventDefault();
            void useStore.getState().rerunNode(selectedNodeId);
            return;
          }
          // Arrow keys: walk the DAG (structural edges only)
          if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            const structural = es.filter(isStructuralEdge);
            let nextId: string | undefined;
            if (e.key === 'ArrowUp') {
              nextId = structural.find((ed) => ed.target === selectedNodeId)?.source;
            } else if (e.key === 'ArrowDown') {
              nextId = structural.find((ed) => ed.source === selectedNodeId)?.target;
            } else {
              const parentEdge = structural.find((ed) => ed.target === selectedNodeId);
              const siblings = parentEdge
                ? structural.filter((ed) => ed.source === parentEdge.source).map((ed) => ed.target)
                : ns.filter((n) => !isFrameNode(n) && !structural.some((ed) => ed.target === n.id)).map((n) => n.id);
              const idx = siblings.indexOf(selectedNodeId);
              if (idx !== -1 && siblings.length > 1) {
                nextId = siblings[(idx + (e.key === 'ArrowRight' ? 1 : siblings.length - 1)) % siblings.length];
              }
            }
            if (nextId) {
              e.preventDefault();
              useCanvasEditing.getState().setSelectionRegion(null);
              setSelectedNodeId(nextId);
              const target2 = ns.find((n) => n.id === nextId);
              if (target2) centerNode(target2, { zoom: 1, duration: 300 });
            }
            return;
          }
        }
      }
      // Card and nested-editor layers consume Escape first; the canvas then clears selection.
      if (e.key === 'Escape') {
        if (inField) return;
        if (selectedNodeIds.length > 1) {
          setSelectedNodeIds([]);
        } else if (selectedNodeId) {
          setSelectedNodeId(null);
        }
        useStore.getState().setEdges(useStore.getState().edges.map(edge => edge.selected ? { ...edge, selected: false } : edge));
        return;
      }
      // Frames delete only their explicitly selected bounds, never contents.
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (inField || hasModalDismissableLayer() || useCanvasGeometry.getState().session) return;
        const selectedEdgeIds = edges.filter(edge => edge.selected).map(edge => edge.id);
        if (!allowsSelectionDeletion(target, selectedNodeIds, selectedEdgeIds)) return;
        if (selectedNodeIds.length) {
          e.preventDefault();
          void confirmNodeDeletion({ nodeIds: selectedNodeIds, edgeIds: selectedEdgeIds });
        } else if (selectedEdgeIds.length) {
          e.preventDefault();
          void confirmDeletion({ title: ti('selection.deleteEdges'), message: fmt(ti('selection.deleteEdgesConfirm'), { n: wires.filter(edge => edge.selected).length }) })
            .then(ok => { if (ok) deleteEdges(selectedEdgeIds); });
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, selectedNodeId, selectedNodeIds, setSelectedNodeId, setSelectedNodeIds, edges, wires, deleteEdges, centerNode, activateOutput]);

  const handleSubmit = (execution?: AddQuestionOptions['execution']) => {
    const attachments = landingAttachmentsRef.current;
    if (!inputValue.trim() || hasPendingAttachmentFiles('landing') || attachments.some(attachment => attachment.isExtracting)) return;
    addQuestion(inputValue.trim(), {
      execution,
      initialAttachments: attachments.length > 0 ? attachments : undefined,
      onCreated: () => {
        setInputValue('');
        changeLandingAttachments([]);
      },
    });
  };

  const changeLandingAttachments = (items: Attachment[]) => {
    landingAttachmentsRef.current = items;
    setPendingAttachments(items);
  };

  const updatePendingAttachment = (id: string, patch: Partial<Attachment>) => {
    changeLandingAttachments(landingAttachmentsRef.current.map(item => item.id === id ? { ...item, ...patch } : item));
  };

  const handleFileUpload = (files: FileList | File[]) => importQuestionFiles('landing', Array.from(files), {
    add: attachment => changeLandingAttachments([...landingAttachmentsRef.current, attachment]),
    update: updatePendingAttachment,
  });

  const onSelectionChange = useCallback(({ nodes: selectedNodes }: { nodes: { id: string }[] }) => {
    const ids = selectedNodes.map((n) => n.id);
    const state = useStore.getState();
    // React Flow echoes a committed selection after its controlled nodes update.
    if (state.selectedNodeId === (ids.length === 1 ? ids[0] : null)
      && ids.length === state.selectedNodeIds.length && ids.every((id, i) => id === state.selectedNodeIds[i])) return;
    if (ids.length > 1) {
      setSelectedNodeIds(ids);
    } else if (ids.length === 1) {
      setSelectedNodeId(ids[0]);
    } else if (useStore.getState().nodes.every((node) => !node.selected)) {
      // Shift-click can clear the selection without a pane click. Ignore
      // stale empty callbacks while a programmatic selection is pending.
      setSelectedNodeIds([]);
    }
  }, [setSelectedNodeId, setSelectedNodeIds]);

  // Highlight ancestor edges for selected node(s)
  // Frame navigator: named regions become a jumpable table of contents
  const frames = useMemo(() => nodes.filter((n) => n.data.stepKind === 'frame'), [nodes]);
  const [frameNavRequested, setFrameNavOpen] = useState(false);
  const frameNavOpen = useCanvasToolCard('frames', frameNavRequested, () => setFrameNavOpen(false));
  const frameNavRef = useRef<HTMLDivElement>(null);
  const frameNavPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (frameNavOpen) frameNavPanelRef.current?.focus({ preventScroll: true }); }, [frameNavOpen]);
  useDismissableLayer({ open: frameNavOpen, refs: [frameNavRef], onDismiss: reason => {
    setFrameNavOpen(false);
    if (reason === 'escape') restoreCanvasToolbarFocus(frameNavRef.current?.querySelector('[data-frame-nav-trigger]') ?? null);
  }, dismissOnFocusOutside: true, restoreFocus: false });

  // Toolbar overflow menu: low-frequency actions live behind one ⋯ button
  // so the action toolbar stays short in both languages and with the panel
  // dragged wide.
  const [moreRequested, setMoreOpen] = useState(false);
  const [exportingHtml, setExportingHtml] = useState(false);
  const [overflowMenu, setOverflowMenu] = useState<HTMLDivElement | null>(null);
  const overflowContext = useMemo(() => ({ target: overflowMenu, close: () => setMoreOpen(false) }), [overflowMenu]);
  const moreOpen = useCanvasToolCard('more', moreRequested, () => setMoreOpen(false));
  const showBackup = moreOpen && backupCapable();
  const hasOverviewActions = showBackup || highlightCount > 0 || materialCount > 0;
  const pluginUpdate = useUiStore((s) => s.pluginUpdate);
  const harnessDesktop = useUiStore((s) => !!s.harnessHost?.desktop);
  const [diagPing, setDiagPing] = useState(0);
  const [detailPing, setDetailPing] = useState(0);
  const searching = useUiStore((s2) => s2.searchHitIds !== null);
  const moreRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: moreOpen, refs: [moreRef], onDismiss: () => setMoreOpen(false), dismissOnFocusOutside: true });

  // Annotation view mode: hide frames + UNLINKED content nodes (linked
  // material stays — it's part of the reasoning record). A filter over the
  // render, not a layer system: the semantic layering already lives in edges.
  const searchHitIds = useUiStore((s2) => s2.searchHitIds);
  const inspectedTarget = useContextInspection(state => state.targetId);
  const inspectedEdgeId = useContextInspection(state => state.activeEdgeId);
  const inspectedSource = inspectedTarget && inspectedEdgeId
    ? incomingContextEdges(inspectedTarget, edges).find(edge => edge.id === inspectedEdgeId)?.source
    : undefined;
  // Mixed spatial picks are for arranging the canvas. Dimming unrelated
  // conversations here would obscure the very frame contents being picked.
  const focusSets = useMemo(() => {
    if (inspectedTarget || layoutOpen || canvasSelection.frames.length || edges.some(edge => edge.selected)) return null;
    const ids = selectedNodeIds.length ? selectedNodeIds : selectedNodeId ? [selectedNodeId] : [];
    if (ids.length === 1 && nodes.find(n => n.id === ids[0])?.data.mindMap) return null;
    const focus = contextFocusForSelection(ids, nodes, edges);
    return focus.targets.size ? focus : null;
  }, [selectedNodeId, selectedNodeIds, nodes, edges, layoutOpen, inspectedTarget, canvasSelection.frames.length]);

  // Only automatic frame stacking depends on the size of a resized object.
  // For ordinary cards apply the preview after decoration so unrelated nodes
  // retain their React Flow identities throughout the drag.
  const resizeFrames = sizePreview && Array.from(sizePreview.values()).some(item => isFrameNode(item.node));
  const layerNodes = resizeFrames ? sizedNodes : nodes;
  const renderNodes = useMemo(() => {
    if (groupOffset) return translatedNodes(nodes, groupOffset);
    if (!layoutPreview) return layerNodes;
    const planned = new Map(layoutPreview.map((node) => [node.id, node]));
    return nodes.map((node) => {
      const draft = planned.get(node.id);
      return draft ? { ...node, position: draft.position, width: draft.width, height: draft.height,
        measured: draft.measured, style: { ...node.style, width: draft.style?.width, height: draft.style?.height }, data: { ...node.data,
        layoutDirection: draft.data.layoutDirection, edgeRouteDefault: draft.data.edgeRouteDefault } } : node;
    });
  }, [nodes, layoutPreview, groupOffset, layerNodes]);

  const canvasNodesDraggable = !isViewerMode && !layoutPreview && !condenseBuilding;
  useLayoutEffect(() => {
    if (!canvasNodesDraggable) useCanvasGeometry.getState().session?.finish(true);
  }, [canvasNodesDraggable]);
  const foldedRuler = useMemo(() => foldedBranches(nodes, edges, data => rulerDisplay(data).hidden), [nodes, edges]);
  const foldedTopics = useMemo(() => !isViewerMode && edges.some(e => e.data?.mindMap)
    ? foldedMindMapIds(nodes, edges) : new Set<string>(), [nodes, edges]);
  const decoratedNodes = useMemo((): typeof nodes => {
    const layers = nodeLayerIndices(renderNodes, { prioritizeSelection: !isViewerMode, selectedNodeId });
    let out = renderNodes.map(node => ({ ...node, zIndex: layers.get(node.id),
      ...(node.data.stepKind === 'frame' ? { style: { ...node.style, pointerEvents: 'none' as const } } : {}) }));
    if (foldedTopics.size || foldedRuler.nodes.size) out = out.map(n =>
      foldedTopics.has(n.id) || foldedRuler.nodes.has(n.id) ? { ...n, hidden: true } : n);
    if (annotationsHidden) {
      out = out.map((n) => {
        const k = n.data.stepKind;
        const unlinkedContent = !n.data.mindMap && isContentKind(k) && !edges.some((e) => e.source === n.id || e.target === n.id);
        return (k === 'frame' || unlinkedContent) ? { ...n, hidden: true } : n;
      });
    }
    // The searchlight: hits stay lit, everything else dims (CSS does the
    // dimming via [data-searching]; frames stay out — they are the ground).
    if (searchHitIds !== null) {
      out = out.map((n) => (
        searchHitIds.has(n.id) || n.data.stepKind === 'frame'
          ? { ...n, className: 'search-hit' }
          : n.className === 'search-hit' ? { ...n, className: undefined } : n
      ));
    }
    if (focusSets) {
      out = out.map((n) => {
        const role = focusSets.targets.has(n.id) ? 'target'
          : focusSets.ctx.has(n.id) ? 'ctx'
          : focusSets.down.has(n.id) ? 'down'
          : n.data.stepKind === 'frame' ? undefined : 'dim';
        if (!role) return n;
        return {
          ...n,
          className: [n.className, `focus-${role}`].filter(Boolean).join(' '),
          ...(role !== 'dim' ? { data: { ...n.data, focusRole: role as 'target' | 'ctx' | 'down' } } : {}),
        };
      });
    }
    if (editingEdge) out = out.map((node) => node.id === editingEdge.source || node.id === editingEdge.target
      ? { ...node, className: [node.className, 'edge-endpoint'].filter(Boolean).join(' ') } : node);
    if (inspectedTarget) out = out.map(node => node.id === inspectedTarget || node.id === inspectedSource
      ? { ...node, className: [node.className, node.id === inspectedTarget ? 'context-target-active' : 'context-source-active'].filter(Boolean).join(' ') }
      : node);
    if (marqueeFrameIds?.length) {
      const frames = new Set(marqueeFrameIds);
      out = out.map(node => frames.has(node.id) && isFrameNode(node) && !node.hidden && node.selectable !== false
        ? { ...node, className: [node.className, 'frame-in-marquee'].filter(Boolean).join(' ') }
        : node);
    }
    // Per-node flags override React Flow's global setting. The rendered graph
    // must honor temporary locks even for an imported explicit draggable=true.
    return canvasNodesDraggable ? out : out.map(node => ({ ...node, draggable: false }));
  }, [renderNodes, edges, foldedTopics, foldedRuler, annotationsHidden, searchHitIds, focusSets, editingEdge, canvasNodesDraggable, inspectedTarget, inspectedSource, marqueeFrameIds, selectedNodeId]);

  const displayNodes = useMemo(() => groupOffset || layoutPreview || resizeFrames
    ? decoratedNodes : renderResizeNodes(decoratedNodes, sizePreview),
  [decoratedNodes, groupOffset, layoutPreview, resizeFrames, sizePreview]);

  const highlightedEdges = useMemo((): ThoughtEdge[] => {
    // Theme mapping: storage keeps the canonical light hex
    // as the edge's semantic identity, the render layer resolves it against
    // the active theme — old backups need no migration.
    const base = wires.map((e) => {
      const strokeSlot = typeof e.style?.stroke === 'string' ? LEGACY_EDGE_HEX[e.style.stroke.toUpperCase()] : undefined;
      const marker = e.markerEnd && typeof e.markerEnd === 'object' ? { ...e.markerEnd, ...EDGE_ARROW_GEOMETRY } : undefined;
      const markerSlot = typeof marker?.color === 'string' ? LEGACY_EDGE_HEX[marker.color.toUpperCase()] : undefined;
      if (!strokeSlot && !marker) return e;
      return {
        ...e,
        ...(strokeSlot ? { style: { ...e.style, stroke: themePalette[strokeSlot] } } : {}),
        ...(marker ? { markerEnd: { ...marker, ...(markerSlot ? { color: themePalette[markerSlot] } : {}) } } : {}),
      };
    });
    if (focusSets) {
      return base.map((e) => {
        if (focusSets.pathEdgeIds.has(e.id)) {
          return {
            ...e,
            className: 'focus-e-path',
            style: { ...e.style, stroke: themePalette.accent, strokeWidth: 2.5, opacity: 1 },
            markerEnd: { type: 'arrowclosed' as const, ...((e.markerEnd && typeof e.markerEnd === 'object') ? e.markerEnd : {}), ...EDGE_ARROW_GEOMETRY, color: themePalette.accent },
            zIndex: 10,
            data: { ...e.data, focusRole: 'path' as const },
          };
        }
        if (focusSets.refEdgeIds.has(e.id)) {
          // Reference sources stop here; preserve their dashed identity.
          return { ...e, className: 'focus-e-ref',
            style: { ...e.style, stroke: themePalette.accent, strokeWidth: 2.5, opacity: 1 },
            markerEnd: { type: 'arrowclosed' as const, ...((e.markerEnd && typeof e.markerEnd === 'object') ? e.markerEnd : {}), ...EDGE_ARROW_GEOMETRY, color: themePalette.accent },
            zIndex: 10, data: { ...e.data, focusRole: 'ref' as const } };
        }
        if (focusSets.downEdgeIds.has(e.id)) {
          return {
            ...e,
            className: 'focus-e-down',
            style: { ...e.style, strokeWidth: 2.5, opacity: 0.85 },
            markerEnd: { type: 'arrowclosed' as const, ...((e.markerEnd && typeof e.markerEnd === 'object') ? e.markerEnd : {}), ...EDGE_ARROW_GEOMETRY },
            zIndex: 5,
            data: { ...e.data, focusRole: 'down' as const },
          };
        }
        return { ...e, style: { ...e.style, strokeWidth: 1.5, opacity: 0.2 }, zIndex: 0 };
      });
    }
    return base;
  }, [wires, themePalette, focusSets]);

  const highlightsVersion = useSyncExternalStore(subscribeDocxHighlights, docxHighlightsVersion);
  const routingNodes = useMemo(() => displayNodes.map(node => liveDocxRulerNode(node, highlightsVersion)), [displayNodes, highlightsVersion]);
  const edgeRoutingSettings = useEdgeRoutingPreferences(state => state.settings);
  const displayEdges = useMemo(() => {
    anchorResolver.current.prune(highlightedEdges);
    const lookup = new Map(routingNodes.map((node) => [node.id, node]));
    return highlightedEdges.map((edge) => {
      if (foldedRuler.edges.has(edge.id) || foldedTopics.has(edge.source) || foldedTopics.has(edge.target)) return { ...edge, hidden: true };
      const anchors = anchorResolver.current.resolve(edge, lookup, undefined, fixedLayout, edgeRoutingSettings);
      return anchors ? { ...edge, sourceHandle: anchors.sourceHandle, targetHandle: anchors.targetHandle } : edge;
    });
  }, [highlightedEdges, routingNodes, fixedLayout, edgeRoutingSettings, foldedTopics, foldedRuler]);
  const [planRoutes] = useState(createEdgeRoutingPlanner);
  const routingContext = useMemo(() => planRoutes(routingNodes, displayEdges, edgeRoutingSettings),
    [planRoutes, routingNodes, displayEdges, edgeRoutingSettings]);

  const onEdgeClick = useCallback<EdgeMouseHandler<ThoughtEdge>>((event, edge) => {
    if (isViewerMode) return;
    if (hasSelectionModifier(event)) {
      leaveRegionForObjectPick(true);
      useCanvasEditing.getState().requestProperties();
    } else openEdgeEditor(edge.id);
  }, [openEdgeEditor]);
  const onEdgeDoubleClick = useCallback<EdgeMouseHandler<ThoughtEdge>>((_event, edge) => openEdgeEditor(edge.id), [openEdgeEditor]);
  const onNodeClick = useCallback<NodeMouseHandler<ThoughtNodeType>>((event, node) => {
    rememberGeometryPick(canvasRef.current, node.id);
    useCanvasEditing.getState().requestProperties();
    const additive = hasSelectionModifier(event);
    leaveRegionForObjectPick(additive);
    if (!additive && useStore.getState().edges.some(edge => edge.selected)) {
      useStore.setState(state => ({ edges: state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }));
    }
  }, []);
  const onNodeDoubleClick = useCallback<NodeMouseHandler<ThoughtNodeType>>((event, node) => {
    const target = event.target as Element;
    if (!hasReadingPanel(node) || !target.closest('[data-node-details-header]')
      || target.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"], .nodrag')) return;
    const ui = useUiStore.getState();
    ui.setPanelOpen(!(ui.panelOpen && ui.panelNodeId === node.id), node.id);
  }, []);

  return (
    <div className="relative w-full h-full" inert={settingsOpen} data-canvas-workspace data-searching={searching || undefined}>
      <CanvasPdfScheduling.Provider value={pdfScheduler}>
      <div
        data-canvas-pane data-cursor="neutral"
        {...(!isViewerMode && selectionClick)}
        onDoubleClick={(e) => {
          // Double-click on empty canvas → drop an ask node right there
          // Node headers handle their own reading gesture.
          if ((e.target as HTMLElement).classList.contains('react-flow__pane')) {
            spawnAskNode(insertionAt({ x: e.clientX, y: e.clientY }));
          }
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(treeMime) || e.dataTransfer.types.includes('application/thoughtdag-content') || e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!hasNodes && e.dataTransfer.types.includes('Files')) setIsDraggingLanding(true);
          }
        }}
        onDragLeave={(e) => {
          if (isDraggingLanding && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
            setIsDraggingLanding(false);
          }
        }}
        onDrop={(e) => {
          if (isViewerMode) return;
          if (activeProjectId && e.dataTransfer.types.includes(treeMime)) {
            e.preventDefault();
            const item = readTreeDrag(e.dataTransfer, activeProjectId);
            if (item && !item.folder) void placeTreeFile(activeProjectId, item.path, insertionAt({ x: e.clientX, y: e.clientY }))
              .catch(error => toast('error', String(error.message)));
            return;
          }
          const el = e.target as HTMLElement;
          // Landing (empty canvas): dropping a document means "start from
          // this material" — file nodes + the reader, not attachments
          if (!hasNodes && e.dataTransfer.files.length > 0) {
            e.preventDefault();
            setIsDraggingLanding(false);
            startFromDocuments(Array.from(e.dataTransfer.files));
            return;
          }
          // Drops land on the empty pane OR inside a frame region (frames
          // cover large areas; a file dropped there should still land)
          const overNode = el.closest?.('.react-flow__node');
          const overFrame = overNode && useStore.getState().nodes.find((n) => n.id === overNode.getAttribute('data-id'))?.data.stepKind === 'frame';
          if (!el.classList?.contains('react-flow__pane') && !overFrame) return;
          const pos = insertionAt({ x: e.clientX, y: e.clientY });
          const paletteKind = e.dataTransfer.getData('application/thoughtdag-content');
          if (paletteKind === 'ask') {
            e.preventDefault();
            spawnAskNode(pos);
            return;
          }
          if (paletteKind === 'frame') {
            e.preventDefault();
            spawnFrame(pos);
            return;
          }
          if (paletteKind === 'markdown') {
            e.preventDefault();
            spawnContentNode(paletteKind, pos);
            return;
          }
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault();
            const files = filterDroppedFiles(Array.from(e.dataTransfer.files));
            if (files.length === 0) return;
            const id = spawnContentNode('file', pos);
            void ingestFiles(id, files);
          }
        }}
      >
      <RulerWiring.Provider value={bridge}>
      <CanvasEdgeRouting.Provider value={routingContext}>
      <CanvasConnectionLayout.Provider value={fixedLayout}>
      <ReactFlow
        ref={canvasRef}
        onDoubleClickCapture={onOutputDoubleClick}
        data-type-surface="canvas-viewport"
        data-fixed-connection-layout={fixedLayout}
        onKeyDownCapture={event => {
          // Resolve our active editor before the library deselects a focused node.
          if (event.key !== 'Escape' || isImeComposing(event)) return;
          if (event.target instanceof Element && event.target.closest('[data-runnable-code-editor]')) return;
          handleDismissableLayerKeyDown(event.nativeEvent);
          if (event.nativeEvent.defaultPrevented) { event.preventDefault(); event.stopPropagation(); }
        }}
        onMouseDownCapture={event => {
          const target = event.target;
          if (isViewerMode || event.button !== 0 || !event.shiftKey || !(target instanceof Element)
            || !target.closest('.react-flow__node, .react-flow__edge, .react-flow__pane')
            || isTextEditingTarget(target)
            || target.closest('input, textarea, select, button, a, label, summary, [role="button"], [data-office-host], [data-runnable-code-editor], [data-runnable-source-view], [data-runnable-output]')) return;
          // Shift selects canvas objects. Cancel native range extension without
          // stopping the mouse/click events that React Flow needs for selection.
          event.preventDefault();
          window.getSelection()?.removeAllRanges();
        }}
        {...marqueeHandlers}
        onPointerDownCapture={event => {
          if (event.isPrimary && event.button === 0 && !useCanvasGeometry.getState().session) {
            restoreNativeMove();
            const target = event.target as Element;
            pressedTopic.current = !target.closest('button, input, .nodrag') ?
              target.closest<HTMLElement>('.mind-map-topic-label')?.closest<HTMLElement>('[data-mindmap-topic]')?.dataset.nodeId : undefined;
          }
          marqueeHandlers.onPointerDownCapture(event);
        }}
        onInit={(instance) => {
          rfInstance.current = instance;
          recapCamera.current = instance;
          // Debug: expose the flow instance for screenshot/e2e scripts (DEV only)
          if (import.meta.env.DEV) (window as unknown as { __rf?: typeof instance }).__rf = instance;
          // A freshly imported session arrives at its working tail, not a
          // bird's-eye column (one-shot, set by the importer)
          const focusId = useUiStore.getState().arrivalFocusNodeId;
          if (focusId) {
            useUiStore.getState().setArrivalFocusNodeId(null);
            const n = useStore.getState().nodes.find((x) => x.id === focusId);
            if (n) {
              window.setTimeout(() => {
                instance.setCenter(n.position.x + 260, n.position.y + 140, { zoom: screenZoom(0.9), duration: motionDuration(400) });
              }, 150);
            }
          }
        }}
        nodes={displayNodes}
        edges={displayEdges}
        elevateNodesOnSelect={false}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        onEdgeContextMenu={onEdgeContextMenu}
        onEdgeClick={onEdgeClick}
        onEdgeDoubleClick={onEdgeDoubleClick}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeContextMenu={onNodeContextMenu}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        deleteKeyCode={null}
        fitView={!initialViewport}
        // Panning must preserve distant cards, their reading state and their connections.
        onlyRenderVisibleElements={false}
        onMove={postponeCanvasAutosave}
        // 0.04, not 0.1: a canvas with a condensed copy beside the original
        // doubles in width — the overview must still fit in one screen for
        // whole-branch selection and cleanup.
        defaultViewport={initialViewport ?? { x: 0, y: 0, zoom: pageScale }}
        minZoom={0.04 * pageScale}
        maxZoom={2 * pageScale}
        defaultEdgeOptions={defaultEdgeOptions}
        snapToGrid={paperTexture === 'grid'}
        snapGrid={canvasSnapGrid}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={{
          'controls.zoomIn.ariaLabel': t('canvas.zoomIn'),
          'controls.zoomOut.ariaLabel': t('canvas.zoomOut'),
          'controls.fitView.ariaLabel': t('canvas.fitView'),
          'controls.interactive.ariaLabel': t('canvas.toggleInteraction'),
        }}
        nodeDragThreshold={5}
        connectionRadius={40}
        selectionMode={SelectionMode.Full}
        selectionKeyCode={null}
        // useCanvasSelectionModifiers owns the shared click and cursor state.
        multiSelectionKeyCode={null}
        selectionOnDrag={marqueeOnDrag}
        nodesDraggable={canvasNodesDraggable}
        nodesConnectable={!isViewerMode && !layoutPreview}
        panOnDrag={panButtons}
        // Ordinary scrolling respects node scroll regions. Modified scrolling is
        // captured by CanvasWheelZoom, including over node editors and the minimap.
        panOnScroll={wheelPans}
        zoomOnScroll={!wheelPans}
        zoomOnPinch
        zoomOnDoubleClick={false}
        connectionLineStyle={{ stroke: themePalette.accent, strokeDasharray: '8 4', strokeWidth: 2 }}
        onSelectionChange={onSelectionChange}
        onPaneClick={clearFromPane}
      >
        {paperTexture === 'grid' ? (
          <>
            {/* the drafting board: fine grid + a major line every 5 cells */}
            <Background id="grid-fine" variant={BackgroundVariant.Lines} gap={canvasGrid.fine} color="var(--canvas-grid-fine)" />
            <Background id="grid-major" variant={BackgroundVariant.Lines} gap={canvasGrid.major} color="var(--canvas-grid-major)" />
          </>
        ) : (
          <Background variant={BackgroundVariant.Dots} gap={canvasGrid.dots} size={1} color="var(--canvas-dot)" />
        )}
        <ZoomTierTag onGeometryFlow={bindGeometryFlow} />
        <NativeGraphSource />
        {canvasNodesDraggable && !selectionRegion && !canvasSelection.frames.length && !layoutOpen && (
          editingEdge?.data?.mindMap && !canvasSelection.nodes.length
            ? <TopicSelectionTools key={editingEdge.id} edgeId={editingEdge.id} id={editingEdge.target}/>
            : !selectedEdges.length && canvasSelection.nodes.length === 2 && canvasSelection.nodes.every(n => n.data.mindMap)
              ? <TopicSelectionTools id={canvasSelection.nodes[0].id} other={canvasSelection.nodes[1].id}/> : null
        )}
        <CanvasWheelZoom />
        {!isViewerMode && <CardStudioHost />}
        {!isViewerMode && geometryActive && <CanvasAlignmentGuides />}
        {!isViewerMode && Object.keys(queueEntries).length > 0 && <CanvasPromptQueues canvas={canvasRef} projectId={activeProjectId}
          reveal={queueReveal} revealedSequence={revealedQueueSequence} disabled={!!layoutPreview} />}
        {!isViewerMode && <SelectionRegion leftDragPans={leftDragPans} canResize={canvasNodesDraggable} />}
        {canvasNodesDraggable && (!layoutOpen || selectionRegion) && <SelectionResizeControls key={activeProjectId} projectPositions={setGroupOffset} leftDragPans={leftDragPans} onNodeContextMenu={onNodeContextMenu} />}
        <ContinueLastThread />
        <TimelineBar />
        {!showLanding && !isViewerUnavailable && <CanvasControls leftDragPans={leftDragPans} onTogglePan={() => setLeftDragPans(active => !active)}>
        {nodes.length > 0 && <MiniMap className="canvas-pannable-minimap" nodeClassName={minimapNodeClass}
          nodeColor={(node) => {
            const data = node.data as Record<string, unknown>;
            // information density over decoration: type is color, archived
            // fades to paper, ordinary turns stay a readable mid-gray
            if (data.archived) return minimapColors.archived;
            const topic = (node.data as ThoughtNodeType['data']).mindMap;
            if (topic) return topic.color;
            const sk = data.stepKind as string | undefined;
            if (sk === 'markdown') return '#D97706';
            if (sk === 'file' || sk === 'folder' || sk === 'link') return '#64748B';
            return isConversationStart(node.id, edges) ? themePalette.accent : minimapColors.ordinary;
          }}
          maskColor={minimapColors.mask}
          maskStrokeColor={minimapColors.viewportBorder}
          maskStrokeWidth={uiToScreen(1)}
          offsetScale={uiToScreen(5)}
          // Its pan handler consumes screen deltas, so size the minimap in
          // screen pixels instead of applying an ancestor CSS zoom.
          style={{ width: uiToScreen(200), height: uiToScreen(140) }}
          pannable
          zoomable
          position="bottom-right"
        />}
        </CanvasControls>}
      </ReactFlow>
      </CanvasConnectionLayout.Provider>
      </CanvasEdgeRouting.Provider>
      </RulerWiring.Provider>
      {rulerDrop && <RulerDropMenu drop={rulerDrop} onClose={dismissRuler} />}

      {/* Initial input */}
      {isViewerMode && !hasNodes && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="text-center max-w-[420px] px-6">
            {isViewerUnavailable ? (
              <>
                <div data-type-surface="entry-display" className="viewer-error-symbol mb-3"><Link2Off size="1em" strokeWidth={1.75} className="mx-auto" aria-hidden /></div>
                <div className="text-title font-semibold text-ink mb-1.5">{t('viewer.unavailable')}</div>
                <p className="text-control text-ink-muted">{t('viewer.unavailableHint')}</p>
              </>
            ) : viewerLoadError ? (
              <>
                <div data-type-surface="entry-display" className="viewer-error-symbol mb-3"><Link2Off size="1em" strokeWidth={1.75} className="mx-auto" aria-hidden /></div>
                <div className="text-title font-semibold text-ink mb-1.5">{t('viewer.loadError')}</div>
                <p className="text-control text-ink-muted">{t('viewer.loadErrorHint')}</p>
              </>
            ) : (
              <div className="flex items-center gap-2 text-control text-ink-muted justify-center">
                <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-accent" /> {t('viewer.loading')}
              </div>
            )}
          </div>
        </div>
      )}
      {showLanding && (
        <LandingPage
          key={activeProjectId}
          autoFocusQuestion={!hasCopiedNodes}
          question={inputValue}
          onQuestionChange={setInputValue}
          attachments={pendingAttachments}
          pendingFiles={landingFileReads}
          onAttach={handleFileUpload}
          onRemoveAttachment={id => {
            if (!removePendingAttachmentFile('landing', id)) changeLandingAttachments(landingAttachmentsRef.current.filter(item => item.id !== id));
          }}
          onSubmit={handleSubmit}
          onOpenDocuments={startFromDocuments}
          onOpenExample={loadExample}
          draggingFiles={isDraggingLanding}
        />
      )}

      {/* The two menu triggers stay last, including on the empty canvas.
          Only their choices create nodes. Importing existing files stays independent. */}
      {!isViewerMode && (
        <div className="canvas-toolbar canvas-palette" role="group" aria-label={t('palette.title')}
          data-content-palette data-landing={showLanding || undefined}>
          {hasNodes && (
            <button type="button"
              onClick={() => spawnAskNode(insertionAt(null))}
              draggable
              onDragStart={(e) => { e.dataTransfer.setData('application/thoughtdag-content', 'ask'); e.dataTransfer.effectAllowed = 'copy'; }}
              aria-label={t('palette.askTitle')}
              data-cursor="draggable" className="w-9 h-9 rounded-control flex items-center justify-center text-accent hover:bg-accent/10 transition-colors"
            >
              <nodeKindIcons.qa size={17} strokeWidth={1.75} aria-hidden />
            </button>
          )}
          {hasNodes && (askInToolbar || askOnSelection) &&
            <SideChatPick key={activeProjectId} canvasRef={canvasRef} showButton={askInToolbar} showSelection={askOnSelection} />}
          {!showLanding && <button type="button" data-create-todo
            onPointerDown={event => paletteDrag(event, point => { createTodo(insertionAt(point)); })}
            onClick={event => { if (event.detail === 0) createTodo(insertionAt(null)); }}
            data-cursor="draggable" aria-label={t('todo.new')} data-tooltip={t('todo.new')} data-tooltip-icon-only
            className="w-9 h-9 rounded-control flex items-center justify-center text-accent hover:bg-accent/10 transition-colors">
            <nodeKindIcons.todo size={17} strokeWidth={1.75} aria-hidden />
          </button>}
          {hasNodes && <button type="button" data-create-mindmap
            onPointerDown={event => paletteDrag(event, spawnMap)}
            onClick={event => { if (event.detail === 0) spawnMap(null); }}
            data-cursor="draggable" aria-label={t('palette.mindmap')} data-tooltip={t('palette.mindmap')}
            className="rounded-control flex items-center justify-center text-accent hover:bg-wash">
            <Network size={17} strokeWidth={1.75} aria-hidden />
          </button>}
          {hasNodes && activeProjectId && <button type="button" data-create-agent-rules
            onPointerDown={event => paletteDrag(event, point => void openCanvasRules(activeProjectId, flowPosAt(point)))}
            onClick={event => { if (event.detail === 0) void openCanvasRules(activeProjectId, flowPosAt(null)); }}
            data-cursor="draggable" aria-label={t('agent.rulesEntry')}
            className="w-9 h-9 rounded-control flex items-center justify-center text-ink-muted hover:bg-wash transition-colors">
            <nodeKindIcons.rules size={17} strokeWidth={1.75} aria-hidden />
          </button>}
          <CanvasCreationMenu category="document" paletteDrag={paletteDrag} insertionAt={insertionAt} />
          <CanvasCreationMenu category="code" paletteDrag={paletteDrag} insertionAt={insertionAt} />
        </div>
      )}

      <div ref={canvasHeaderRef} className="canvas-header" data-canvas-header>
      <CanvasToolbarOverflowContext.Provider value={overflowContext}>
      {/* Session controls and transient status stay with the project on the left. */}
      {!isViewerMode && <ProjectSwitcher onSwitched={afterProjectSwitch} filesAction={activeProjectId && hasCanvasFileHost() && (
        <CanvasToolbarOverflowAction label={t('canvasFiles.title')} icon={<FolderTree size={14} />}>
          <button type="button" data-canvas-files-entry aria-label={t('canvasFiles.title')} data-tooltip={t('canvasFiles.title')}
            data-tooltip-icon-only aria-controls={treeVisible ? 'canvas-files-panel' : undefined} aria-expanded={treeVisible}
            className="canvas-toolbar-button canvas-toolbar-icon" onClick={() => treeVisible ? closeFilePanel() : showFilePanel()}>
            <FolderTree size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="canvas-toolbar-label">{t('canvasFiles.title')}</span>
          </button>
        </CanvasToolbarOverflowAction>
      )}>
        <ModelPicker />
        <TaskMonitor onLocate={locateTask} />
        <div className="canvas-toolbar-group canvas-toolbar-context">
        <WaitingPill />
        {/* Keep transient status separate from the canvas view controls. */}
        {condenseBuilding && !isViewerMode && (
          <CanvasToolbarOverflowAction label={condenseProgressLabel} icon={<Loader2 size={14} className="animate-spin" />}>
          <button
            onClick={() => useUiStore.getState().setCondenseDialogOpen(true)}
            className="bg-card border border-accent/50 rounded-control h-8 px-2 flex items-center justify-center gap-1.5 hover:bg-wash transition-colors text-accent"
            aria-label={condenseProgressLabel} data-tooltip={condenseProgressLabel}
            data-condense-entry
          >
            <Loader2 size={14} strokeWidth={1.75} className="animate-spin" /><span className="text-control font-mono">{condenseRunState.current}/{condenseRunState.total}</span>
          </button>
          </CanvasToolbarOverflowAction>
        )}
        </div>
      </ProjectSwitcher>}

      <div className="canvas-header-actions">
      {/* Viewer: the toolbar collapses to a read-only badge + download + brand
          link — every mutating control lives in the author toolbar below. */}
      {isViewerMode && !isViewerUnavailable && (
        <div
          className="canvas-toolbar relative z-10"
          data-top-toolbar
        >
          <span className="canvas-toolbar-icon bg-card border border-line rounded-control h-8 px-3 flex items-center gap-1.5 text-ink-muted text-control font-medium" data-tooltip={t('viewer.badge')} data-tooltip-icon-only aria-label={t('viewer.badge')} data-viewer-badge>
            <Eye size={14} strokeWidth={1.75} /><span className="canvas-toolbar-label">{t('viewer.badge')}</span>
          </span>
          <button
            onClick={() => setSearchOpen(true)}
            className="bg-card border border-line rounded-control w-8 h-8 flex items-center justify-center hover:bg-wash transition-colors text-ink-muted hover:text-accent"
            data-tooltip={searchHint} aria-label={t('search.entryTitle')} aria-keyshortcuts={canvasShortcuts.search.aria}
            aria-expanded={searchOpen} aria-controls={searchOpen ? 'canvas-search-panel' : undefined}
            data-search-entry
          >
            <Search size={15} strokeWidth={1.75} />
          </button>
          <LangSwitch />
          <button
            onClick={() => exportActiveProjectJson()}
            className="bg-card border border-line rounded-control w-8 h-8 flex items-center justify-center hover:bg-wash transition-colors text-ink-muted hover:text-accent"
            aria-label={t('viewer.downloadJson')}
          >
            <FileDown size={15} strokeWidth={1.75} />
          </button>
          <a
            href="https://github.com/chenxiachan/thoughtdag"
            target="_blank"
            rel="noreferrer"
            data-tooltip={t('viewer.openApp')} data-tooltip-icon-only aria-label={t('viewer.openApp')}
            className="canvas-toolbar-icon bg-ink text-card rounded-control h-8 px-3 flex items-center gap-1.5 hover:bg-ink/85 transition-colors text-control font-medium"
          >
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" /><span className="canvas-toolbar-label">{t('viewer.openApp')}</span>
          </a>
        </div>
      )}

      {/* Canvas tools share the right toolbar and its panel dock. */}
      {!isViewerMode && (
        <div className="canvas-toolbar canvas-toolbar-main relative z-10" data-top-toolbar data-selection-menu>
        {hasNodes && <div className="canvas-toolbar-group" data-canvas-toolbar-group="view">
        {hasNodes && frames.length > 0 && (
          <div ref={frameNavRef} className="contents">
            <button
              onClick={() => setFrameNavOpen((v) => !v)}
              className="canvas-toolbar-button canvas-toolbar-secondary"
              aria-label={t('toolbar.frames')}
              aria-expanded={frameNavOpen} aria-controls={frameNavOpen ? 'canvas-frame-navigation' : undefined}
              data-frame-nav-trigger
            >
              <Frame size={16} strokeWidth={1.75} />
            </button>
            {frameNavOpen && <FrameNavigationMenu frames={frames} panelRef={frameNavPanelRef} style={toolbarPanelPosition}
              onLocate={f => {
                setFrameNavOpen(false);
                rfInstance.current?.fitBounds({ x: f.position.x, y: f.position.y, width: f.width ?? 640, height: f.height ?? 420 },
                  { duration: motionDuration(400), padding: 0.15 });
              }} />}
          </div>
        )}
        {hasNodes && (
          <button
            onClick={() => setChatOpen((v) => !v)}
            className="canvas-toolbar-button canvas-toolbar-secondary"
            aria-pressed={chatOpen} aria-controls={showChatPanel ? 'canvas-question-panel' : undefined}
            aria-label={t('chat.entryTitle')}
            data-chat-entry
          >
            <MessageCircleQuestion size={16} strokeWidth={1.75} />
          </button>
        )}
        {hasNodes && (
          <button
            onClick={() => setSearchOpen(true)}
            className="canvas-toolbar-button"
            aria-expanded={searchOpen} aria-controls={searchOpen ? 'canvas-search-panel' : undefined}
            data-tooltip={searchHint} aria-label={t('search.entryTitle')} aria-keyshortcuts={canvasShortcuts.search.aria}
            data-search-entry
          >
            <Search size={16} strokeWidth={1.75} />
          </button>
        )}
        {hasNodes && (
          <DiagnosticsPanel showTrigger={false} openPing={diagPing} onLocate={(id) => {
            const n = useStore.getState().nodes.find((x) => x.id === id);
            if (n) {
              setSelectedNodeId(id);
              centerNode(n, { zoom: 1 });
            }
          }} />
        )}
        <CanvasDetailControl openPing={detailPing} scope={detailScope} />
        <button
          onClick={() => {
            if (showLayoutPanel) layoutPanelRef.current?.close();
            else useCanvasEditing.getState().setLayoutOpen(true);
          }}
          className="canvas-toolbar-button canvas-toolbar-icon"
          data-tooltip={t('canvasLayout.title')}
          data-tooltip-icon-only
          aria-label={t('canvasLayout.title')}
          aria-expanded={showLayoutPanel} aria-controls={showLayoutPanel ? 'canvas-layout-panel' : undefined}
          data-layout-entry
        >
          <SlidersHorizontal size={16} strokeWidth={1.75} />
          <span className="canvas-toolbar-label">{t('canvasLayout.title')}</span>
        </button>
        </div>}
        <div className="canvas-toolbar-group" data-canvas-toolbar-group="settings">
        {!inVisualFrame() && <button type="button" data-settings-entry aria-haspopup="dialog" className="canvas-toolbar-button canvas-toolbar-icon"
          aria-label={t('settings.title')} data-tooltip={t('settings.title')} data-tooltip-icon-only
          aria-expanded={settingsOpen} aria-controls={settingsOpen ? 'workspace-settings' : undefined}
          onClick={() => {
            const ui = useUiStore.getState();
            ui.setApiKeyModalOpen(!ui.apiKeyModalOpen, ui.apiKeyModalSection);
          }}>
          <Settings size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="canvas-toolbar-label">{t('settings.title')}</span>
        </button>}
        <div ref={moreRef} className="relative" data-selection-menu>
          <button
            onClick={() => setMoreOpen((v) => !v)}
            className="canvas-toolbar-button"
            aria-label={t('toolbar.more')}
            aria-expanded={moreOpen} aria-controls={moreOpen ? 'canvas-more-menu' : undefined}
            data-toolbar-more
          >
            <MoreHorizontal size={16} strokeWidth={1.75} />
          </button>
          {moreOpen && (
            <div id="canvas-more-menu" className="canvas-tool-panel canvas-tool-menu py-1" style={toolbarPanelPosition} data-toolbar-more-panel>
              <div className="canvas-toolbar-overflow">
                {hasNodes && <button type="button" data-menu-detail
                  disabled={detailScope.kind === 'unavailable'}
                  aria-description={detailScope.kind === 'unavailable' ? t('detail.noSelectedNodes') : undefined}
                  data-tooltip={detailScope.kind === 'unavailable' ? t('detail.noSelectedNodes') : undefined}
                  onClick={() => { setMoreOpen(false); setDetailPing(value => value + 1); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash disabled:opacity-30 when-unavailable flex items-center gap-2.5">
                  <ListFilter size={14} className="text-ink-faint shrink-0" />{t(detailScope.kind === 'canvas' ? 'detail.global' : 'settingsCanvas.selectedDetail')}
                </button>}
                {hasNodes && frames.length > 0 && <button type="button" data-menu-frames
                  onClick={() => { setMoreOpen(false); setFrameNavOpen(true); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash flex items-center gap-2.5">
                  <Frame size={14} className="text-ink-faint shrink-0" />{t('toolbar.frames')}
                </button>}
                {hasNodes && <button type="button" data-menu-chat aria-pressed={chatOpen}
                  onClick={() => { setMoreOpen(false); setChatOpen(value => !value); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash flex items-center gap-2.5">
                  <MessageCircleQuestion size={14} className="text-ink-faint shrink-0" />{t('chat.entryTitle')}
                </button>}
              </div>
              {showBackup && <button type="button" data-menu-backup
                onClick={() => { setMoreOpen(false); useUiStore.getState().setBackupDialogOpen(true); }}
                className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash flex items-center gap-2.5">
                <FolderSync size={14} className="text-ink-faint shrink-0" />{t('backup.dialogTitle')}
              </button>}
              <div ref={setOverflowMenu} className="canvas-toolbar-minimal-menu">
                <button type="button" data-menu-undo disabled={!undoable.canUndo && !geometryActive} aria-label={t('canvas.undo')} aria-keyshortcuts={canvasShortcuts.undo.aria}
                  onClick={() => { setMoreOpen(false); undo(); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash disabled:opacity-30 flex items-center gap-2.5">
                  <Undo2 size={14} className="text-ink-faint shrink-0" />{undoHint}
                </button>
                <button type="button" data-menu-redo disabled={!undoable.canRedo} aria-label={t('canvas.redo')} aria-keyshortcuts={canvasShortcuts.redo.aria}
                  onClick={() => { setMoreOpen(false); redo(); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash disabled:opacity-30 flex items-center gap-2.5">
                  <Redo2 size={14} className="text-ink-faint shrink-0" />{redoHint}
                </button>
              </div>
              {highlightCount > 0 && (
                <button
                  onClick={() => { setMoreOpen(false); useUiStore.getState().setHighlightsOverviewOpen(true); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                  data-hlov-entry
                >
                  <Highlighter size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {fmt(t('hlov.entry'), { n: highlightCount })}
                </button>
              )}
              {materialCount > 0 && (
                <button
                  onClick={() => { setMoreOpen(false); useUiStore.getState().setMaterialsOverviewOpen(true); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                  data-matov-entry
                >
                  <Paperclip size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {fmt(t('matov.entry'), { n: materialCount })}
                </button>
              )}
              {hasNodes && <div className={`border-t border-line/60 my-1${hasOverviewActions ? '' : ' canvas-toolbar-overflow'}`} />}
              {hasNodes && !isViewerMode && (
                <button
                  onClick={() => { setMoreOpen(false); useUiStore.getState().setCondenseDialogOpen(true); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"

                >
                  <Minimize2 size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('condense.title')}…
                </button>
              )}
              {hasNodes && (
                <button
                  onClick={() => { setMoreOpen(false); setDiagPing((v) => v + 1); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                  data-menu-diagnose
                >
                  <Stethoscope size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('toolbar.menuDiagnose')}
                </button>
              )}
              {hasNodes && (
                <button
                  onClick={() => { setMoreOpen(false); useUiStore.getState().setShareDialogOpen(true); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                  data-share-canvas
                >
                  <FileDown size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('share.exportCanvas')}
                </button>
              )}
              {hasNodes && (
                <button
                  type="button"
                  disabled={exportingHtml}
                  onClick={() => {
                    setMoreOpen(false);
                    setExportingHtml(true);
                    void exportActiveProjectHtml().finally(() => setExportingHtml(false));
                  }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash disabled:opacity-50 transition-colors flex items-center gap-2.5"
                  data-menu-export-html
                >
                  <Share2 size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('toolbar.shareHtml')}
                </button>
              )}
              {hasNodes && (
                <button
                  onClick={() => { setMoreOpen(false); exportActiveProjectJson(); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                  data-menu-export
                >
                  <FileDown size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('switcher.exportBackup')}
                </button>
              )}
              {hasEvents && (
                <button
                  onClick={() => { setMoreOpen(false); exportEventLogCsv(); }}
                  className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                >
                  <FileDown size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('toolbar.exportEvents')}
                </button>
              )}
              {hasNodes && <div className="border-t border-line/60 my-1" />}
              <button
                onClick={() => { setMoreOpen(false); useUiStore.getState().setMemoryManagerOpen(true); }}
                className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                data-tooltip={t('memory.entryTitle')}
              >
                <Brain size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('memory.managerTitle')}
              </button>
              <button
                onClick={() => { setMoreOpen(false); setTutorialOpen(true); }}
                className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
              >
                <CircleHelp size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('landing.howItWorks')}
              </button>
              {pluginUpdate && (
                <button
                  onClick={() => { setMoreOpen(false); const text = harnessDesktop ? `dsh-thoughtdag@${pluginUpdate.latest}` : pluginUpdateCommand(pluginUpdate.latest); void navigator.clipboard.writeText(text).then(() => toast('success', t(harnessDesktop ? 'plugin.updateCopiedDesktop' : 'plugin.updateCopied'))); }}
                  className="w-full text-left px-3 py-2 text-control text-accent hover:bg-wash transition-colors flex items-center gap-2.5"

                  data-plugin-update
                >
                  <Download size={14} strokeWidth={1.75} className="shrink-0" /> {fmt(t('plugin.updateAvailable'), { v: pluginUpdate.latest })}
                </button>
              )}
              <button
                onClick={() => { setMoreOpen(false); useUiStore.getState().setReleaseNotesOpen(true); }}
                className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                data-open-release-notes
              >
                <HistoryIcon size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" /> {t('releaseNotes.entry')}
              </button>
              {/* the way back to the repository, always there and never a nag; the star count is the social proof */}
              <a
                href={REPO_URL}
                target="_blank"
                rel="noreferrer"
                onClick={() => setMoreOpen(false)}
                className="w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5"
                data-open-github
              >
                <ExternalLink size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" aria-hidden="true" /> {t('menu.github')}
                {githubStars !== null && <span className="ml-auto inline-flex items-center gap-1 text-control text-ink-faint tabular-nums" data-github-stars><Star size={12} strokeWidth={1.75} aria-hidden="true" />{formatStars(githubStars)}</span>}
              </a>
            </div>
          )}
        </div>
        </div>
        <div className="canvas-toolbar-group canvas-toolbar-history" data-selection-menu>
        <button
          onClick={undo}
          disabled={!undoable.canUndo && !geometryActive}
          className="canvas-toolbar-button"
          data-tooltip={undoHint} aria-label={t('canvas.undo')} aria-keyshortcuts={canvasShortcuts.undo.aria}
        >
          <Undo2 size={16} strokeWidth={1.75} />
        </button>
        <button
          onClick={redo}
          disabled={!undoable.canRedo}
          className="canvas-toolbar-button"
          data-tooltip={redoHint} aria-label={t('canvas.redo')} aria-keyshortcuts={canvasShortcuts.redo.aria}
        >
          <Redo2 size={16} strokeWidth={1.75} />
        </button>
        </div>
        </div>
      )}
      </div>

      {/* Search floats below the fixed row and stays open while browsing results. */}
      <SearchBar
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onLocate={(id) => {
          const n = useStore.getState().nodes.find((x) => x.id === id);
          if (n) {
            setSelectedNodeId(id);
            centerNode(n, { zoom: 1 });
          }
        }}
      />

      </CanvasToolbarOverflowContext.Provider>
      </div>

      {/* Ask the canvas: a persistent work panel below the right toolbar. */}
      {!isViewerMode && (
        <CanvasChat
          open={showChatPanel}
          onClose={() => setChatOpen(false)}
          onLocate={(id) => {
            const n = useStore.getState().nodes.find((x) => x.id === id);
            if (n) { setSelectedNodeId(id); centerNode(n, { zoom: 1 }); }
          }}
        />
      )}

      {/* Edge context menu */}
      {nodeMenu && (
        <NodeContextMenu x={nodeMenu.x} y={nodeMenu.y} nodeId={nodeMenu.nodeId} onClose={() => setNodeMenu(null)} />
      )}
      <MaterialsOverviewModal onLocate={(nid) => {
        const n = useStore.getState().nodes.find((x) => x.id === nid);
        if (n) {
          setSelectedNodeId(nid);
          centerNode(n, { zoom: 1 });
        }
      }} />
      <TimelineOverviewModal onLocate={(nid) => {
        const n = useStore.getState().nodes.find((x) => x.id === nid);
        if (n) {
          setSelectedNodeId(nid);
          centerNode(n, { zoom: 1 });
        }
      }} />
      <HighlightsOverviewModal onLocate={(nid) => {
        const n = useStore.getState().nodes.find((x) => x.id === nid);
        if (n) {
          setSelectedNodeId(nid);
          centerNode(n, { zoom: 1 });
        }
      }} />
      {edgeMenu && createPortal(
        <div ref={edgeMenuRef} role="menu" aria-label={t('selection.edges')} data-type-surface="portal"
          data-edge-context-menu data-context-menu="point" data-selection-menu
          className="z-[70] w-max"
          onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
          onContextMenu={event => event.preventDefault()}
          onKeyDown={event => navigateActionMenu(event, () => setEdgeMenu(null))}
        >
          <button type="button" role="menuitem" onClick={() => { openEdgeEditor(edgeMenu.edgeId); setEdgeMenu(null); }}
            className="w-full text-left px-4 py-2 text-control text-ink hover:bg-wash flex items-center gap-tight">
            <Workflow size={14} strokeWidth={1.75} />{t('edgeEditor.title')}
          </button>
          <button type="button" role="menuitem" onClick={() => deleteEdge(edgeMenu.edgeId)}
            className="w-full text-left px-4 py-2 text-control flex items-center gap-tight object-action-danger">
            <Trash2 size={14} strokeWidth={1.75} />{t('canvas.deleteEdge')}
          </button>
        </div>, document.body
      )}
      </div>

      <CondenseDialog onFocusSegment={(ids) => {
        const rf = rfInstance.current;
        const selected = new Set(ids);
        const bounds = canvasLayoutBounds(useStore.getState().nodes.filter(n => selected.has(n.id)));
        if (!rf || !bounds) return;
        const canvas = document.querySelector<HTMLElement>('.react-flow');
        const panel = document.querySelector<HTMLElement>('[data-condense-dialog]');
        if (canvas && panel) {
          const space = canvasToolViewport(canvas, panel);
          const area = canvas.getBoundingClientRect();
          const right = panel.getBoundingClientRect().right - area.left;
          const width = area.width - right;
          const viewport = width > space.width
            ? { ...space, x: right, width } : space;
          if (viewport.width > 0 && viewport.height > 0) {
            void rf.setViewport(layoutViewport(bounds, viewport), { duration: motionDuration(350) });
            return;
          }
        }
        void rf.fitBounds(bounds, { duration: motionDuration(350), padding: 0.15 });
      }} />
      {panelOpen && panelNodeId && (isRunnableKind(readingNode?.data.stepKind)
        ? <RunnableDetails key={`${activeProjectId}:${panelNodeId}`} nodeId={panelNodeId} inactive={attachmentDetailsOpen} />
        : <FocusPanel inactive={attachmentDetailsOpen} key={activeProjectId} nodeId={panelNodeId} onFocusNode={(id) => {
        const node = nodes.find(n => n.id === id);
        if (node) {
          if (hasReadingPanel(node) && id !== panelNodeId) useUiStore.getState().setPanelOpen(true, id);
          else centerNode(node, { duration: 300 });
        }
      }} />)}
      <AttachmentHost navigation={attachmentNavigation} landingFiles={() => landingAttachmentsRef.current} updateLanding={updatePendingAttachment} />
      {showLayoutPanel && rfInstance.current && <CanvasLayoutPanel ref={layoutPanelRef} flow={rfInstance.current} />}
      {!isViewerMode && activeProjectId && <ResearchPanel canvasId={activeProjectId} />}
      {treeVisible && activeProjectId && <CanvasFilesPanel key={activeProjectId} canvasId={activeProjectId} canvasPosition={insertionAt(null)} />}
      {showProperties && !isViewerMode && <CanvasQuickLayoutContext.Provider value={quickLayout}>
        <SelectionInspector selection={canvasSelection} getViewportRect={getViewportRect} withDetails={panelOpen || attachmentDetailsOpen} visible={formatPanelReady}
        onClose={closeProperties}
        onLocateNode={(id) => {
          const node = nodes.find((item) => item.id === id);
          if (!node) return;
          const rf = rfInstance.current;
          const canvas = document.querySelector<HTMLElement>('.react-flow');
          const inspector = document.querySelector<HTMLElement>('[data-selection-properties]');
          const width = node.measured?.width ?? node.width ?? 480;
          if (rf && canvas && inspector) {
            const region = canvasToolViewport(canvas, inspector);
            const height = node.measured?.height ?? node.height ?? 240;
            const zoom = Math.max(screenZoom(0.04), Math.min(screenZoom(1), region.width / width, region.height / height));
            void rf.setViewport({ zoom, x: region.x + region.width / 2 - (node.position.x + width / 2) * zoom,
              y: region.y + region.height / 2 - (node.position.y + height / 2) * zoom }, { duration: motionDuration(300) });
          } else centerNode(node, { zoom: Math.max(0.7, rf ? canvasZoom(rf.getZoom()) : 1) });
        }} /></CanvasQuickLayoutContext.Provider>}

      <MaterialReader detailsOpen={panelOpen || attachmentDetailsOpen} onLocate={(id) => {
        const n = useStore.getState().nodes.find((x) => x.id === id);
        if (n) {
          setSelectedNodeId(id);
          centerNode(n, { zoom: 1 });
        }
      }} />
      </CanvasPdfScheduling.Provider>
    </div>
  );
}

function ContinueLastThread() {
  const tier = useZoomTier();
  const t = useT();
  const rf = useReactFlow();
  const nodes = useStore((s) => s.nodes);

  // Only conversation activity sets the return destination.
  const lastActive = useMemo(() => {
    if (isViewerMode || tier === 'work' || nodes.length < 2) return null;
    let best: (typeof nodes)[number] | null = null;
    let bestAt = '';
    for (const n of nodes) {
      if (n.data.stepKind) continue;
      const at = [n.data.lastGeneratedAt, n.data.askedAt, n.data.createdAt,
        ...(n.data.editedAts ?? [])].filter(Boolean).sort().pop() as string | undefined;
      if (at && at > bestAt) { bestAt = at; best = n; }
    }
    return best;
  }, [nodes, tier]);

  if (!lastActive) return null;

  const flyBack = async () => {
    useUiStore.getState().setBeaconNodeId(null);
    if (!await locateCanvasNode(rf, lastActive.id, { zoom: screenZoom(1), duration: 1100 })) return;
    useStore.getState().setSelectedNodeId(lastActive.id);
    useUiStore.getState().setPanelOpen(true, lastActive.id);
    toast('success', t('continue.arrived'), 12000,
      { label: t('continue.summarize'), run: () => void recapToMarkdown(lastActive.id) });
  };

  return (
    <button
      type="button"
      onClick={flyBack}
      onMouseEnter={() => useUiStore.getState().setBeaconNodeId(lastActive.id)}
      onMouseLeave={() => useUiStore.getState().setBeaconNodeId(null)}
      aria-label={t('continue.button')} data-tooltip={t('continue.buttonTitle')}
      data-continue-pill data-button="primary" data-type-surface="canvas-screen-tools"
      className="absolute bottom-canvas-inset left-1/2 z-10 -translate-x-1/2 h-10 gap-related px-surface-inset whitespace-nowrap"
    >
      <Rewind size={16} strokeWidth={1.75} /> <span>{t('continue.button')}</span>
    </button>
  );
}

// Must live inside <ReactFlow> to reach the flow store.
function ZoomTierTag({ onGeometryFlow }: {
  onGeometryFlow: (flow: CanvasFlowStore | null) => void;
}) {
  const flow = useFlowStoreApi<ThoughtNodeType>();
  useLayoutEffect(() => {
    onGeometryFlow(flow);
    return () => onGeometryFlow(null);
  }, [flow, onGeometryFlow]);
  useCanvasViewportStyles();
  useCanvasSelectionModifiers();
  useCanvasPdfMotion();
  return null;
}
