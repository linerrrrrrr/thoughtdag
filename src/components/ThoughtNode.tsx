import { useState, useRef, useEffect, useLayoutEffect, useContext, type CSSProperties } from 'react';
import { conclusionOf } from '../lib/turn-insight';
import { codexVisualCaption, isCodexVisualAnswer } from '../lib/codex-visuals';
import { useReactFlow, type NodeProps } from '@xyflow/react';
import { useBatchedNodeInternals } from '../lib/use-batched-node-internals';
import { AlertTriangle, Archive, BookOpen, Brain, Check, ChevronDown, ChevronRight, Ellipsis, Globe, Hourglass, Loader2, Minimize2, RefreshCw, Square, Trash2, UserRound, Pencil } from 'lucide-react';
import 'katex/dist/katex.min.css';

import type { ThoughtNode as ThoughtNodeType } from '../types';
import { useStore } from '../store';
import { confirmNodeDeletion } from '../lib/node-deletion';
import { staleHiddenByJudge, currentStaleVerdict } from '../lib/stale-judge';
import { setNodeDetail, useNodeDetail } from '../lib/node-detail';
import { isImeComposing, activeSummary, formatStamp } from '../utils';
import { questionPresentation } from '../lib/question-presentation';
import { clipboardFilePaste } from '../lib/clipboard-files';
import { importNodeFiles, nodeFilesPending, useNodeFilesPending } from '../lib/node-file-import';
import { isRunLocked } from '../lib/paradigm';
import { canHighlightConversation, conversationHighlightScope, hasConversationHighlightText, useConversationHighlights, useTextHighlighter } from '../lib/use-text-highlighter';
import NodeHighlightsSection from './NodeHighlightsSection';
import { useUiStore, toast } from '../lib/ui-store';
import QuestionComposerBar from './QuestionComposerBar';
import { focusComposerBackground } from '../lib/editor-focus';
import ToolProgressLine from './ui/ToolProgressLine';
import { NodeExecutionBadge } from './ui/NodeExecutionPicker';
import { AnswerMarkdown } from './Markdown';
import { activeWebReferences } from '../lib/web-references';
import NodeOverview from './NodeOverview';
import OverviewRuler from './OverviewRuler';
import NodeDetailsButton from './NodeDetailsButton';
import NodeContextMenu from './NodeContextMenu';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { dockDimensionStyles } from '../lib/canvas-dimensions';
import { nodeHeaderFocusTarget } from '../lib/node-header-focus';
import NodeConnectionHandles from './NodeConnectionHandles';
import NodeResizeControls from './NodeResizeControls';
import { isConversationStart, isStructuralEdge } from '../lib/graph';
import { getNodeDisplayName, getNodeNameSource } from '../lib/node-display-name';
import { displayModelName } from '../lib/model-sources';
import { useDraftModelUnavailable } from '../lib/use-models';
import NodeMetadataEditor from './NodeMetadataEditor';
import NodeTokenUsage from './NodeTokenUsage';
import NodeContextSources from './NodeContextSources';
import NodeInputRegion from './NodeInputRegion';
import QuestionAttachments, { SentQuestionAttachments } from './QuestionAttachments';
import { renderQuestionBubble } from './QuestionBubble';
import { NodeHighlightMessages } from './NodeHighlightMessages';
import { hasHighlightInput } from '../lib/node-input-sources';
import { finishBranchDrafts } from '../lib/question-highlight-drafts';
import { QuestionBubbleButton } from './QuestionBubbleButton';
import { CanvasConnectionLayout } from '../lib/edge-routing-context';
import './ConversationSurface.css';
import './NodeConnectionLayout.css';
import MarkdownViewportAnchor from './MarkdownViewportAnchor';
import ConversationSplit from './ConversationSplit';
import { GuidanceBubbles } from './prompt-queue/GuidanceBubbles';
import { shownGuidance } from '../lib/prompt-queue/canvas-data';
import { animateQueuedNodeOpening, takeQueueOpening } from '../lib/prompt-queue/motion';
import './ConversationNodeSplit.css';
import { ApprovalCard } from './ui/ApprovalCard';
import { AgentTrace } from './ui/AgentTrace';
import { AgentActivityView, AnswerWorkSummary } from './ui/AgentActivityView';
import { activeAgentActivity, originalQuestionBeforeInstructions } from '../lib/agent-activity';
import { displayedAgentContinuation, isStoppedPlaceholder } from '../lib/node-execution';
import { AgentRerunButton } from './ui/AgentRerunButton';
import { MessageCopyButton, ResponseVersions } from './ui/ResponseActions';
import { SquareTerminal } from 'lucide-react';
import { useT, fmt } from '../i18n';
import { isViewerMode } from '../lib/viewer';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useSessionDraft } from '../lib/use-session-draft';
import { useQuestionExecutionDraft } from '../lib/use-question-execution-draft';
import { nodeDraftKey } from '../lib/node-draft-key';
import { useProjects } from '../store/projects';
import { condenseGuard } from '../lib/condense-guard';
import { fitQuestionTextarea, measureConversationContentHeight, measureDraftCardHeight, recordedNodeWidth, registerNodeContentHeightMeasure } from '../lib/node-content-height';
import { useNodeShellSize } from '../lib/use-node-shell-size';
import { ownsResizeMeasurement } from '../lib/canvas-geometry-session';
import { useStableNodeViewHeight } from '../lib/use-stable-node-view-height';
import { useStreamFollow } from '../lib/use-stream-follow';

// Camera and resize controls change presentation, not the active editing task.
const isGeometryControl = (target: EventTarget | null) => target instanceof Element
  && !!target.closest('.react-flow__resize-control, .react-flow__controls, [data-conversation-divider]');
const stopMenuEvent = (event: React.SyntheticEvent) => event.stopPropagation();

// Publish the cards measured in one frame together. A separate store write
// per card would lay out the entire graph again for each new height.
let pendingHeights: Map<string, () => number | undefined> | undefined;
function queueContentHeight(id: string, measure: () => number | undefined) {
  if (!pendingHeights) {
    pendingHeights = new Map();
    requestAnimationFrame(() => {
      const batch = pendingHeights;
      pendingHeights = undefined;
      if (batch?.size) useStore.getState().normalizeNodeContentHeights(batch);
    });
  }
  pendingHeights.set(id, measure);
}

export default function ThoughtNode({ id, data, selected, width, height }: NodeProps<ThoughtNodeType>) {
  // Actions are stable references: selecting them one by one (instead of a
  // bare useStore() destructure) means this card no longer re-renders on
  // EVERY store change — with N cards mounted that multiplied every
  // streamed chunk into N markdown re-renders.
  const toggleCollapse = useStore((s) => s.toggleCollapse);
  const setEditing = useStore((s) => s.setEditing);
  const editQuestion = useStore((s) => s.editQuestion);
  const submitHumanTurn = useStore((s) => s.submitHumanTurn);
  const stopGeneration = useStore((s) => s.stopGeneration);
  const setEditingResponse = useStore((s) => s.setEditingResponse);
  const editResponse = useStore((s) => s.editResponse);
  const setSelectedNodeId = useStore((s) => s.setSelectedNodeId);
  const isSelected = useStore(s => s.selectedNodeId === id) || selected;
  const filesPending = useNodeFilesPending(id);
  const rerunNode = useStore((s) => s.rerunNode);
  const t = useT();
  const continuation = displayedAgentContinuation(data);
  const activity = activeAgentActivity(data);
  const displayedQuestion = originalQuestionBeforeInstructions(data.question, activity);
  const [isDropTarget, setIsDropTarget] = useState(false);
  // An ask node's first question lives in shared drafts until sent:
  // undoing the node and redoing it brings the words back.
  const projectId = useProjects(state => state.activeId);
  const questionEditKey = nodeDraftKey('question-edit', projectId, id);
  const responseEditKey = nodeDraftKey('response-edit', projectId, id);
  const streamRef = useStreamFollow(data.isLoading, responseEditKey);
  const [editValue, setEditValue] = useSessionDraft(questionEditKey, data.initialDraftText ?? data.question);
  const [editResponseValue, setEditResponseValue] = useSessionDraft(responseEditKey, data.response);
  const [metadataEditing, setMetadataEditing] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null);
  const headerMenuButton = useRef<HTMLButtonElement>(null);
  const { width: configuredWidth, height: configuredHeight } = useNodeShellSize(id);
  const nodeRef = useRef<HTMLDivElement>(null);
  const questionTaRef = useRef<HTMLTextAreaElement>(null);
  const [draftCardHeight, setDraftCardHeight] = useState(0);
  const questionEditorRef = useRef<HTMLDivElement>(null);
  const branchEditorRef = useRef<HTMLDivElement>(null);
  const questionEditButtonRef = useRef<HTMLButtonElement>(null);
  const responseEditorRef = useRef<HTMLDivElement>(null);
  const responseEditButtonRef = useRef<HTMLButtonElement>(null);
  const [responseReadingHeight, setResponseReadingHeight] = useState(0);
  const responseActionsRef = useRef<HTMLDivElement>(null);
  const hasQuestionDraft = useUiStore(s => s.drafts[questionEditKey] !== undefined && s.drafts[questionEditKey] !== data.question);
  const hasResponseDraft = useUiStore(s => s.drafts[responseEditKey] !== undefined && s.drafts[responseEditKey] !== data.response);
  const rf = useReactFlow();
  useLayoutEffect(() => {
    const from = takeQueueOpening(id);
    if (!from) return;
    const shell = nodeRef.current?.querySelector<HTMLElement>('.conversation-node-content');
    if (!shell) return;
    const motion = animateQueuedNodeOpening(shell, from, rf.getZoom(), shell.querySelector<HTMLElement>('[data-conversation-split-answer]') ?? undefined);
    return () => motion.cancel();
  }, [id, rf]);
  const { tier: zoomTier, fixed: fixedDetail } = useNodeDetail(data.detailLevel);
  const fullDetail = fixedDetail === 'full';
  const mapMode = zoomTier !== 'work';

  // ── Paradigm run semantics (instantiated human/prompt steps) ──
  const isHuman = data.stepKind === 'human';
  const { awaiting, editing: questionEditActive, showEditor: editingQuestionHere, draftBubble, bubbleText } =
    questionPresentation(data, 'canvas', editValue, displayedQuestion);
  const isAwaitingHuman = awaiting === 'human';
  // A prompt step that hasn't started yet — the cascade runs it once all its
  // structural parents complete (triggerParadigmCascade in store/streaming).
  const isWaitingUpstream = data.stepKind === 'prompt' && !data.response && !data.isLoading && !data.generationFailed;
  const isParadigmNode = isHuman || data.stepKind === 'prompt';
  const canvasConnectionLayout = useContext(CanvasConnectionLayout);
  const connectionLayout = isParadigmNode ? undefined : canvasConnectionLayout;
  const isAwaitingAsk = awaiting === 'ask';
  const executionDraft = useQuestionExecutionDraft(id, data, !isHuman && !awaiting);
  const checkedModel = executionDraft.pending ? executionDraft.effective : (isAwaitingAsk || awaiting === 'stopped' ? data : undefined);
  const modelUnavailable = useDraftModelUnavailable(editingQuestionHere ? checkedModel : undefined);
  const canResend = awaiting === 'failed' || awaiting === 'stopped';
  const isQuestionComposer = isAwaitingAsk || canResend;
  const editingResponseHere = data.isEditingResponse && data.responseEditor !== 'panel';
  // While any paradigm step is incomplete the run is in progress: structure
  // is fixed (no follow-ups, no deletion) until the performance finishes.
  const runLocked = useStore((s) => isParadigmNode && isRunLocked(s.nodes));
  // Detail and selection never own an editing session. Only active editors
  // pin the working card; an idle draft (including an unsent first question)
  // follows the shared zoom tier. Live workflow/approval cards stay visible.
  const hasOpenQuestion = !!data.isLoading && (data.pendingApprovals ?? []).some((p) => !p.answered);
  const protectWorkingCard = questionEditActive || editingResponseHere || metadataEditing || modelMenuOpen
    || hasOpenQuestion || (isParadigmNode && runLocked);
  const isCollapsed = data.isCollapsed && !fullDetail && !protectWorkingCard;
  const zoomedOut = mapMode && !protectWorkingCard;
  const overview = zoomedOut || isCollapsed;
  const fitContentHeight = data.fitContentHeight === true && configuredHeight == null;
  const viewHeight = useStableNodeViewHeight(nodeRef, !overview && configuredHeight == null,
    [id, data.question, editingQuestionHere ? editValue : bubbleText, !editingQuestionHere && draftBubble, data.response, data.responseIndex, data.isLoading, overview, connectionLayout, fitContentHeight,
      data.attachments?.length], configuredWidth,
    !!(metadataEditing || questionEditActive || editingResponseHere), fitContentHeight);
  // Glyph tier: the node collapses to one seal — the thinking's skeleton
  const glyphTier = zoomTier === 'glyph' && zoomedOut;
  // Handles move to hug the seal at glyph tier — tell React Flow to re-measure
  const updateNodeInternals = useBatchedNodeInternals();
  useEffect(() => {
    if (!ownsResizeMeasurement(nodeRef.current, id)) updateNodeInternals(id);
  }, [glyphTier, zoomedOut, isCollapsed, metadataEditing, configuredWidth, configuredHeight, connectionLayout, id, updateNodeInternals]);
  const contentCeiling = useRef<{ question: string; response: string; responseIndex: number; width: number | undefined; height: number } | undefined>(undefined);
  useLayoutEffect(() => {
    // Live tails and textareas intentionally bound their own content. Resume
    // the complete-reading limit when the turn or editing session settles.
    const canLimit = !data.isLoading && !awaiting && !isWaitingUpstream && !draftBubble && !editingQuestionHere && !editingResponseHere && !metadataEditing;
    const unregister = registerNodeContentHeightMeasure(id, width => canLimit
      ? measureConversationContentHeight(nodeRef.current, width) : undefined);
    const root = nodeRef.current;
    // A connection layout is a viewing preference. Reflowing its source region
    // must never normalize saved card dimensions or rewrite the undo baseline.
    if (!root || !canLimit || zoomedOut || isCollapsed || connectionLayout) return unregister;
    const previous = contentCeiling.current;
    if (!previous || previous.question !== data.question || previous.response !== data.response
      || previous.responseIndex !== data.responseIndex || previous.width !== configuredWidth) {
      contentCeiling.current = { question: data.question, response: data.response, responseIndex: data.responseIndex, width: configuredWidth, height: 0 };
    }
    const measure = () => {
      if (ownsResizeMeasurement(root, id)) {
        // The visible width may still belong to the preview. A background
        // content update must cap saved geometry against its committed width.
        const committed = useStore.getState().nodes.find(node => node.id === id);
        const width = committed && recordedNodeWidth(committed);
        return width === undefined ? undefined : measureConversationContentHeight(root, width);
      }
      const measured = measureConversationContentHeight(root);
      if (measured === undefined) return;
      // A closed disclosure is a view state, not shorter saved prose. Keep
      // the largest limit observed for this content and width so collapsing
      // highlights, reasoning or activity cannot permanently shrink the card.
      const ceiling = contentCeiling.current!;
      ceiling.height = Math.max(ceiling.height, 240, measured);
      return ceiling.height;
    };
    let frame: number | undefined;
    const cancelNormalization = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (pendingHeights?.get(id) === measure) pendingHeights.delete(id);
    };
    const scheduleNormalization = () => {
      cancelNormalization();
      // Let the split and its footer finish reflowing before retaining a height ceiling.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        queueContentHeight(id, measure);
      });
    };
    const observer = new ResizeObserver(scheduleNormalization);
    observer.observe(root);
    for (const element of root.querySelectorAll<HTMLElement>('.conversation-node-content > *, [data-conversation-split="node"], .conversation-split-content, [data-node-response-footer]')) observer.observe(element);
    scheduleNormalization();
    return () => {
      observer.disconnect();
      cancelNormalization();
      unregister();
    };
  }, [id, data.question, data.response, data.responseIndex, data.isLoading, awaiting, isWaitingUpstream, draftBubble, editingQuestionHere, editingResponseHere, metadataEditing, zoomedOut, isCollapsed, configuredWidth, configuredHeight, connectionLayout]);
  // Upstream changed since this answer was written (see recomputeStaleness)
  const isStale = useStore((s) => s.staleIds.includes(id) && !staleHiddenByJudge(s, id));
  const staleVerdict = useStore((s) => currentStaleVerdict(s, id));
  const staleTitle = staleVerdict ? fmt(t('node.staleJudged'), { p: staleVerdict.p.toFixed(2) }) : t('node.staleTitle');
  // Lit while its condense-dialog segment row is hovered — the list points,
  // the canvas answers.
  const condenseLit = useUiStore((s) => s.condenseHighlightIds.includes(id));
  // Page-anchored questions wear a p.N chip that reopens the reader right
  // there — the material node this question grew from is the reader target
  const anchorMaterialId = useStore((s) => {
    if (!data.anchor) return null;
    const attachmentSource = data.anchor.attId && s.nodes.find((n) =>
      n.data.attachments?.some((attachment) => attachment.id === data.anchor?.attId));
    if (attachmentSource) return attachmentSource.id;
    const e = s.edges.find((e) =>
      e.target === id && isStructuralEdge(e) &&
      s.nodes.some((n) => n.id === e.source && (n.data.stepKind === 'file' || n.data.stepKind === 'link' || n.data.stepKind === 'markdown')));
    return e?.source ?? null;
  });
  const openReaderAtAnchor = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!data.anchor || !anchorMaterialId) return;
    useUiStore.getState().setReaderNodeId(anchorMaterialId, { page: data.anchor.page, attachmentId: data.anchor.attId, threadId: id, officeTarget: data.anchor.officeTarget });
  };

  // React Flow mounts new nodes visibility:hidden until measured, so the
  // textarea's autoFocus fires against a hidden element and is dropped.
  // Re-focus an explicitly opened first question after measurement. Idle
  // empty nodes must not claim focus when zoom restores the full card.
  useEffect(() => {
    if ((!isAwaitingAsk && !isAwaitingHuman) || !questionEditActive) return;
    const focusAtActivation = document.activeElement;
    // Activating the composer through one of its controls must leave focus
    // on that control rather than closing its menu on the next frame.
    if (focusAtActivation && (questionEditorRef.current?.contains(focusAtActivation)
      || branchEditorRef.current?.contains(focusAtActivation))) return;
    let frame: number;
    const focusWhenVisible = () => {
      const input = questionTaRef.current;
      if (!input || getComputedStyle(input).visibility === 'hidden' || !input.getClientRects().length) {
        frame = requestAnimationFrame(focusWhenVisible);
        return;
      }
      if (document.activeElement !== focusAtActivation && document.activeElement !== document.body) return;
      input.focus({ preventScroll: true });
    };
    frame = requestAnimationFrame(focusWhenVisible);
    return () => cancelAnimationFrame(frame);
  }, [isAwaitingAsk, isAwaitingHuman, questionEditActive]);

  const highlighter = useTextHighlighter({
    nodeId: id,
    scopeKey: conversationHighlightScope(id, data),
    enabled: canHighlightConversation(data) && !zoomedOut && !isCollapsed,
    surfaceRef: nodeRef,
  });

  const handleDoubleClickQuestion = (e: React.MouseEvent) => {
    e.stopPropagation(); // inline edit, not the panel
    if (isViewerMode) return;
    // Editing mid-generation is ambiguous by design: stop first, then edit.
    if (data.isLoading) { toast('info', t('question.lockedWhileGenerating')); return; }
    setEditValue(useUiStore.getState().drafts[questionEditKey] ?? data.initialDraftText ?? data.question);
    setEditing(id, true);
  };

  // The footer opens the editor. Double-click stays available for selecting a word in the answer.
  const startEditResponse = () => {
    if (isViewerMode) return;
    setResponseReadingHeight(nodeRef.current?.querySelector('[data-conversation-split-answer]')?.clientHeight ?? 0);
    const draft = useUiStore.getState().drafts[responseEditKey] ?? data.response;
    setEditResponseValue(draft);
    setEditingResponse(id, true);
  };
  const cancelQuestionEdit = () => {
    useUiStore.getState().setDraft(questionEditKey, '');
    executionDraft.clear();
    setEditing(id, false);
  };
  const cancelResponseEdit = () => {
    useUiStore.getState().setDraft(responseEditKey, '');
    setEditingResponse(id, false);
  };
  const questionDismiss = useInlineEditDismiss({
    active: !!questionEditActive,
    ref: questionEditorRef,
    actionsRef: branchEditorRef,
    onOutside: () => setEditing(id, false),
    onCancel: () => {
      if (!awaiting) { cancelQuestionEdit(); return; }
      // A persistent generation input loses focus, never its unsent draft.
      setEditing(id, false);
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && (questionEditorRef.current?.contains(focused) || branchEditorRef.current?.contains(focused))) focused.blur();
    },
    restoreFocus: awaiting ? false : undefined,
    restoreFocusRef: questionEditButtonRef,
    independentOutside: !!awaiting,
    ignoreOutside: event => isGeometryControl(event.target),
    ignoreFocusOutside: isGeometryControl,
  });
  const responseDismiss = useInlineEditDismiss({
    active: !!editingResponseHere,
    ref: responseEditorRef,
    actionsRef: responseActionsRef,
    onOutside: () => setEditingResponse(id, false),
    onCancel: cancelResponseEdit,
    restoreFocusRef: responseEditButtonRef,
    ignoreOutside: event => isGeometryControl(event.target),
    ignoreFocusOutside: isGeometryControl,
  });
  const handleEditSubmit = () => {
    if (!editValue.trim() || modelUnavailable || nodeFilesPending(id) || condenseGuard()) return;
    const branches = finishBranchDrafts(id, 'submit');
    if (!branches.ok) { toast('error', t('edgeEditor.error.saveFailed')); return; }
    useUiStore.getState().setDraft(questionEditKey, '');
    if (isHuman) {
      if (!branches.changed && editValue.trim() === data.question) { setEditing(id, false); return; }
      // Human turn: record the question only — no generation on this node;
      // downstream prompt steps answer (and the cascade advances).
      submitHumanTurn(id, editValue.trim());
    } else {
      editQuestion(id, editValue.trim(), executionDraft.pending);
      executionDraft.clear();
    }
  };

  const handleResponseEditSubmit = () => {
    editResponse(id, editResponseValue);
    useUiStore.getState().setDraft(responseEditKey, '');
  };

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || isImeComposing(e)) return;
    e.preventDefault();
    handleEditSubmit();
  };

  const handleResponseEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
      e.preventDefault();
      handleResponseEditSubmit();
    }
  };

  const isStart = useStore(s => isConversationStart(id, s.edges));
  const hasBranches = useStore(s => hasHighlightInput(s.edges, id));
  const hasMultipleVersions = data.responses.length > 1;

  const { highlights, questionHighlights, responseHighlights: highlightedTexts } = useConversationHighlights(data);
  const handleCitationClick = (event: React.MouseEvent) => {
    if (highlighter.active || window.getSelection()?.toString()) return;
    const target = (event.target as HTMLElement).closest?.('[data-node-cite]')?.getAttribute('data-node-cite');
    const cited = target ? rf.getNode(target) : undefined;
    if (!target || !cited) return;
    event.stopPropagation();
    setSelectedNodeId(target);
    rf.setCenter(cited.position.x + 260, cited.position.y + 110, { zoom: rf.getZoom(), duration: 300 });
  };
  // The canvas overview leads with a name; summaries are quiet close-range previews.
  const generatedSummary = activeSummary(data);
  const hasVisual = data.response.includes('\uE200visualize\uE202') && isCodexVisualAnswer(data);
  // Old imports sometimes saved a truncated file reference as their plaque.
  const versionSummary = data.displaySummary ?? (hasVisual && generatedSummary?.includes('\uE200visualize\uE202') ? undefined : generatedSummary);
  const previewText = versionSummary === undefined && hasVisual
    ? codexVisualCaption(data.response) || t('md.interactivePreview') : data.response;
  const namingData = isAwaitingAsk ? { ...data, question: editValue } : data;
  const nameFallback = t(isAwaitingAsk ? 'node.unsentQuestion' : 'panel.question');
  const nodeName = getNodeDisplayName(namingData, nameFallback);
  const nodeNameSource = getNodeNameSource(namingData, nameFallback);
  // Version navigation changes the displayed author. A pin describes the next generation.
  const generatedModel = !data.isLoading ? data.generatedBy?.[data.responseIndex] : undefined;
  const references = activeWebReferences(data);
  const headerModel = data.isLoading || (!data.response && !data.responses.length) ? data.model : generatedModel;
  const authorLabel = headerModel && displayModelName(headerModel);
  const shortAuthorLabel = headerModel && displayModelName(headerModel, headerModel.split('/').pop());
  const modelHint = generatedModel && data.model && generatedModel !== data.model
    ? `${authorLabel}\n${fmt(t('node.pinnedModel'), { m: displayModelName(data.model) })}` : authorLabel;
  const takeawayType = data.summaryTypes?.[data.responseIndex] ?? undefined;
  const takeawayConfidence = data.summaryTypeConfidences?.[data.responseIndex] ?? undefined;
  const conclusive = data.summaryConclusiveness?.[data.responseIndex] ?? undefined;
  const conclusiveNote = conclusive !== undefined ? fmt(t('takeaway.conclusive'), { l: t(`takeaway.level${conclusive}` as Parameters<typeof t>[0]) }) : undefined;
  // Only the rare, high-signal moves wear a badge — a map where every node
  // has one is a map where none do. insight = the unmarked default.
  const TYPE_BADGE: Record<string, { glyph: string; cls: string; solid: string; key: string; nudge?: string }> = {
    ruleout: { glyph: '✕', cls: 'text-red-500 bg-red-50', solid: 'bg-red-500 text-white', key: 'takeaway.ruleout' },
    // ⚖'s ink sits low in its em box (tall ascent, glyph rides the baseline),
    // so a centered line box leaves it optically LOW — nudge up to visual
    // center (pixel-measured on macOS system fonts; em unit tracks font size)
    decision: { glyph: '⚖', cls: 'text-accent bg-accent/10', solid: 'bg-action text-white', key: 'takeaway.decision', nudge: 'block -translate-y-[0.08em]' },
    pivot: { glyph: '↩', cls: 'text-warm bg-warm/10', solid: 'bg-warm text-white', key: 'takeaway.pivot' },
    open: { glyph: '?', cls: 'text-amber-600 bg-amber-500/10', solid: 'bg-amber-500 text-white', key: 'takeaway.open' },
    // glyph tier only: steps WITH a takeaway spark; plain steps stay dots
    insight: { glyph: '✦', cls: 'text-sky-600 bg-sky-500/10', solid: 'bg-sky-500 text-white', key: 'takeaway.insight' },
  };
  const badge = takeawayType && takeawayType !== 'insight' && TYPE_BADGE[takeawayType] ? TYPE_BADGE[takeawayType] : null;
  const badgeTitle = badge ? [takeawayConfidence !== undefined ? `${t(badge.key as Parameters<typeof t>[0])} · ${fmt(t('takeaway.judged'), { p: takeawayConfidence.toFixed(2) })}` : t(badge.key as Parameters<typeof t>[0]), conclusiveNote].filter(Boolean).join(' · ') : undefined;
  // The glyph seal: typed moves keep their seal; insight sparks.
  // Everything else is a neutral waypoint dot.
  const glyphSeal = takeawayType && TYPE_BADGE[takeawayType]
    ? TYPE_BADGE[takeawayType]
    : (versionSummary ? TYPE_BADGE.insight : null);
  // "Continue last thread" hover: this node is the flight destination
  const isBeacon = useUiStore((s) => s.beaconNodeId === id);
  const splitEnabled = !isHuman && !isAwaitingAsk && !!(data.response || data.isLoading || editingResponseHere || data.generationFailed || activity.length);
  const sizedQuestion = !splitEnabled && !isWaitingUpstream && !awaiting && !draftBubble && !editingQuestionHere && configuredHeight != null;
  useLayoutEffect(() => {
    const input = questionTaRef.current;
    const card = nodeRef.current;
    if (!input || !card) return;
    const fit = () => {
      const multiline = fitQuestionTextarea(input);
      setDraftCardHeight(multiline && hasQuestionDraft && configuredHeight != null
        ? measureDraftCardHeight(card) : 0);
    };
    fit();
    // Zoom and manual width changes can rewrap the same draft without an input event.
    const column = input.closest<HTMLElement>('.conversation-node-content');
    if (!column) return;
    let width = column.clientWidth;
    const observer = new ResizeObserver(() => {
      if (column.clientWidth === width) return;
      width = column.clientWidth;
      fit();
    });
    observer.observe(column);
    return () => observer.disconnect();
  }, [editValue, editingQuestionHere, overview, splitEnabled, hasQuestionDraft, configuredHeight, configuredWidth,
    connectionLayout, data.attachments?.length]);
  const writingQuestion = editingQuestionHere && hasQuestionDraft;
  const extendedHeight = writingQuestion && configuredHeight != null && draftCardHeight > configuredHeight
    ? draftCardHeight : undefined;
  const heldHeight = writingQuestion && !metadataEditing ? undefined : viewHeight.height;
  const fixedHeight = overview ? data.overviewResizeHeight : extendedHeight ?? configuredHeight ?? heldHeight;
  const bubbleButton = editingQuestionHere && <QuestionBubbleButton nodeId={id} editButton={questionEditButtonRef}
    label={t('question.showBubble')} revealFullCard={mapMode || (data.isCollapsed && !fullDetail)} />;
  const questionInput = editingQuestionHere && (
    <div className="question-composer-content nodrag nopan nowheel" data-editor-frame={isHuman ? 'composer' : undefined}
      data-cursor="text" onMouseDown={isHuman ? focusComposerBackground : undefined}>
      <QuestionAttachments nodeId={id} />
      <textarea
        value={editValue}
        onChange={(e) => setEditValue(e.target.value)}
        onPaste={(event) => {
          const { files, preventText } = clipboardFilePaste(event.clipboardData);
          if (!files.length) return;
          if (preventText) event.preventDefault();
          void importNodeFiles(id, files);
        }}
        onKeyDown={handleEditKeyDown}
        ref={questionTaRef}
        placeholder={data.instruction || (isQuestionComposer ? t('node.askPlaceholder') : undefined)}
        aria-label={t('panel.question')}
        data-canvas-question-editor
        data-editor={isHuman ? 'embedded' : undefined}
        className={`nodrag nopan nowheel resize-none ${isHuman ? '' : 'node-ask-textarea question-composer-input'}`}
        rows={1}
        autoFocus={!!questionEditActive}
      />
    </div>
  );
  const toggleBody = () => zoomedOut ? setNodeDetail(id, 'full') : fullDetail ? setNodeDetail(id, 'summary') : toggleCollapse(id);
  const canDelete = !(isParadigmNode && runLocked) && !isViewerMode;
  const responseActions = !!data.response && !data.isLoading && !editingResponseHere && !isHuman && !isAwaitingAsk && !data.generationFailed;
  const responseFailure = !!data.generationFailed && !data.isLoading;
  const responseFooter = editingResponseHere || responseActions || responseFailure;
  const toggleHeaderMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setHeaderMenu(current => current ? null : { x: rect.left, y: rect.bottom });
  };

  return (
    <div
      ref={nodeRef}
      data-cursor="inherit" data-type-surface="canvas-geometry"
      style={{ ...nodeShellMetrics(width, height), width: configuredWidth ?? 520, height: fixedHeight }}
      data-thought-natural-height={overview || extendedHeight != null || undefined}
      data-connection-layout={connectionLayout}
      data-node-detail-level={overview ? (glyphTier ? 'compact' : 'summary') : 'full'}
      data-node-overview-surface={overview ? (glyphTier ? 'compact' : 'summary') : undefined}
      data-overview-sized={overview && data.overviewResizeHeight !== undefined || undefined}
      data-node-overview-kind={overview ? (isHuman ? 'human' : isStart ? 'start' : 'thought') : undefined}
      data-node-stale={isStale || undefined}
      data-node-detail-locked={data.detailLevel || undefined}
      data-thought-resized={fixedHeight != null || undefined}
      data-fit-content-height={fitContentHeight || undefined}
      data-awaiting-ask={isAwaitingAsk || undefined}
      onPointerDownCapture={event => {
        // Keep conversation buttons under the pointer until click capture freezes the height.
        if (event.target instanceof Element && event.target.closest('[data-thought-body] button')) return;
        viewHeight.capture();
      }}
      onKeyDownCapture={event => { if (event.key === 'Enter' || event.key === ' ') viewHeight.capture(); }}
      onClickCapture={viewHeight.capture}
      onDoubleClickCapture={viewHeight.capture}
      onBlurCapture={event => {
        // CSS hides the old trigger before focusout. Leave ordinary tabbing and
        // pointer dismissal alone; only a displaced header action needs recovery.
        const target = event.target;
        if (event.relatedTarget || !(target instanceof HTMLButtonElement) || target.getClientRects().length
          || !target.closest('[data-node-details-header]')) return;
        queueMicrotask(() => {
          if (document.activeElement === document.body) nodeHeaderFocusTarget(nodeRef.current)?.focus({ preventScroll: true });
        });
      }}
      className={glyphTier
        ? `animate-fade-in ${isBeacon ? 'beacon-node ' : ''}${data.archived ? 'opacity-35 saturate-50 ' : ''}${isSelected ? 'glyph-selected ' : ''}`
        : `thought-node conversation-node relative flex flex-col rounded-node animate-fade-in ${isBeacon ? 'beacon-node ' : ''}${zoomedOut ? 'map-node ' : ''}${condenseLit ? 'condense-lit ' : ''}${data.archived ? 'opacity-35 saturate-50 ' : ''}${isWaitingUpstream ? 'opacity-60 ' : ''}${
        isHuman ? 'human-node' : isStart ? 'root-node' : 'conversation-step-node'
      } ${data.isLoading ? 'loading-border' : ''} ${isSelected ? 'node-selected' : ''} ${isDropTarget ? 'node-drop-target' : ''}`}
      onClick={(event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setSelectedNodeId(id); }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDropTarget(false);
        void importNodeFiles(id, Array.from(e.dataTransfer.files));
        setSelectedNodeId(id);
      }}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setIsDropTarget(true); }}
      onDragLeave={() => setIsDropTarget(false)}
    >
      {!isViewerMode && <NodeResizeControls id={id} selected={isSelected} overview={overview} />}
      {data.focusRole === 'down' && !glyphTier && (
        // Context Focus: floating corner tag — the card may have no meta
        // row yet (unanswered follow-up), so it cannot live there
        <span className="absolute -top-2.5 right-4 z-10 text-control text-accent/80 bg-card border border-line rounded-tag px-2 py-px whitespace-nowrap" data-focus-down data-type-surface="node-badge">
          {t('focus.downstream')}
        </span>
      )}
      <NodeConnectionHandles id={id} large={overview} queueEntry={data.isLoading && !data.stepKind && !data.digestOf} />
      {headerMenu && <NodeContextMenu {...headerMenu} nodeId={id} onClose={() => setHeaderMenu(null)}
        header={{ trigger: headerMenuButton, card: nodeRef, collapsed: !!(zoomedOut || isCollapsed), toggleBody, canDelete }} />}
      <OverviewRuler id={id} data={data} textSurface={overview ? undefined : 'conversation'} />
      {connectionLayout && <NodeInputRegion nodeId={id} compact={overview} />}

      {/* Keep one cue when the overview has no replay button. */}
      {isStale && overview && (glyphTier || data.isLoading) && (
        <span className="pointer-events-none absolute top-0 right-3 -translate-y-1/2 size-2 rounded-full bg-amber-500 z-10" role="img" aria-label={t('node.staleBadge')} data-stale-dot data-type-surface="node-badge" />
      )}
      {glyphTier ? (
        <div
          className="drag-handle w-full"
          data-glyph-node
          style={connectionLayout === 'dock' ? dockDimensionStyles as CSSProperties : undefined}
          data-node-details-header
          data-node-stale={isStale || undefined}
        >
          <NodeOverview
            name={nodeName}
            action={<NodeDetailsButton nodeId={id} />}
            source={nodeNameSource}
            compact
            variant={isStart ? 'start' : 'thought'}
            icon={data.generationFailed ? <AlertTriangle className="text-red-600" /> : data.isLoading ? <Loader2 className="animate-spin" /> : data.digestOf ? <BookOpen /> : glyphSeal ? <span role="img" aria-label={badgeTitle} className={glyphSeal.cls}>{glyphSeal.glyph}</span> : undefined}
          />
        </div>
      ) : (
      <div className="conversation-node-content" data-type-surface="conversation"
        style={connectionLayout === 'dock' ? dockDimensionStyles as CSSProperties : undefined}>
      {/* Header */}
      <div data-node-details-header data-type-surface="overview" className="thought-node-header shrink-0 border-b border-line drag-handle">
        <div className="node-header-main">
          <div className="node-header-identity">
            <button data-node-header-fold onClick={toggleBody}
              aria-label={t(zoomedOut || isCollapsed ? 'node.expandCard' : 'node.collapseCard')} className={`nodrag nopan rounded-control w-7 h-7 flex items-center justify-center transition-colors text-body font-bold ${
                isHuman ? 'text-warm bg-warm/10 hover:bg-warm/15'
                  : isStart || isCollapsed ? 'text-accent bg-accent/10 hover:bg-accent/15'
                    : 'text-ink-faint hover:bg-wash'
              }`}>
              {zoomedOut || isCollapsed ? <ChevronRight size={18} strokeWidth={1.75} /> : <ChevronDown size={18} strokeWidth={1.75} />}
            </button>
          </div>
          <div className="node-header-author">
            {!isHuman && <NodeExecutionBadge data={data} />}
            {!isHuman && headerModel && <span className="text-meta text-ink-faint" aria-hidden="true">/</span>}
            {headerModel && <span className="text-meta font-mono text-ink truncate" data-tooltip={modelHint}
              data-tooltip-overflow={modelHint === shortAuthorLabel || undefined}>
              {shortAuthorLabel}
            </span>}
          </div>
          <NodeTokenUsage data={data} />
          <div className="node-header-actions nodrag nopan">
            <button ref={headerMenuButton} type="button" data-node-header-menu data-export-omit="node-menu"
              aria-label={t('toolbar.more')} aria-expanded={!!headerMenu}
              onPointerDown={stopMenuEvent} onMouseDown={stopMenuEvent} onFocus={stopMenuEvent}
              onDoubleClick={stopMenuEvent} onKeyDown={stopMenuEvent} onKeyUp={stopMenuEvent} onClick={toggleHeaderMenu}
              className="rounded-control w-7 h-7 items-center justify-center text-ink-muted hover:bg-wash">
              <Ellipsis size={16} strokeWidth={1.75} />
            </button>
            <NodeDetailsButton nodeId={id} />
            {data.isLoading && (
              <button
                data-node-header-stop data-export-omit="run" onClick={(e) => { e.stopPropagation(); stopGeneration(id); }}
                aria-label={t('actions.stop')}
                className="text-white bg-red-500 hover:bg-red-600 rounded-control w-7 h-7 flex items-center justify-center transition-colors"
              >
                <Square size={10} strokeWidth={1.75} fill="currentColor" />
              </button>
            )}
            {canDelete && (
              <button type="button" data-node-header-delete onPointerDown={stopMenuEvent} onMouseDown={stopMenuEvent} onFocus={stopMenuEvent}
                onClick={event => { event.stopPropagation(); void confirmNodeDeletion({ nodeIds: [id] }); }}
                className="rounded-control w-7 h-7 flex items-center justify-center transition-colors object-action-danger" data-icon-only aria-label={t('actions.deleteNode')}>
                <Trash2 size={16} strokeWidth={1.75} />
              </button>
            )}
          </div>
        </div>
        <div className="node-header-status">
          {!connectionLayout && <NodeContextSources nodeId={id} />}
          {data.condensedFrom && data.condensedFrom.length > 0 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                // provenance travels by chip, context by wires: highlight the
                // original run and glide the viewport onto it
                const src = useStore.getState().nodes.filter((n) => data.condensedFrom!.includes(n.id));
                if (src.length === 0) return;
                useUiStore.getState().setCondenseHighlightIds(data.condensedFrom!);
                const xs = src.map((n) => n.position.x), ys = src.map((n) => n.position.y);
                rf.fitBounds({ x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) + 520 - Math.min(...xs), height: Math.max(...ys) + 240 - Math.min(...ys) }, { duration: 350, padding: 0.2 });
                window.setTimeout(() => useUiStore.getState().setCondenseHighlightIds([]), 2600);
              }}

              data-condensed-from
              className="nodrag nopan text-control bg-accent/10 text-accent hover:bg-accent/20 px-1.5 py-0.5 rounded-tag flex items-center gap-1 font-medium transition-colors"
            >
              <Minimize2 size={11} strokeWidth={1.75} /> {fmt(t('node.condensedFrom'), { n: String(data.condensedFrom.length) })}
            </button>
          )}
          {isStale && !data.isLoading && (
            <button
              onClick={(e) => { e.stopPropagation(); if (!isViewerMode) void rerunNode(id); }}

              data-stale-badge
              aria-description={isViewerMode ? undefined : staleTitle}
              className="nodrag nopan text-control text-ink-muted hover:bg-amber-500/10 focus-visible:bg-amber-500/10 px-1.5 py-0.5 rounded-tag flex items-center gap-1 transition-colors"
            >
              <RefreshCw className="text-amber-600" size={11} strokeWidth={1.75} /> {t('node.staleBadge')}
            </button>
          )}
          {data.archived && (
            <span className="text-control bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded-tag flex items-center gap-1 font-medium" data-tooltip={t('archive.badgeTitle')}>
              <Archive size={11} strokeWidth={1.75} /> {t('archive.badge')}
            </span>
          )}
          {isHuman && (
            <span className="text-control bg-warm/10 text-warm px-1.5 py-0.5 rounded-tag flex items-center gap-1 font-medium">
              <UserRound size={11} strokeWidth={1.75} /> {isAwaitingHuman ? t('paradigm.yourTurn') : t('paradigm.kind.human')}
            </span>
          )}
          {isWaitingUpstream && (
            <span className="text-control bg-wash text-ink-faint px-1.5 py-0.5 rounded-tag flex items-center gap-1 font-medium">
              <Hourglass size={11} strokeWidth={1.75} /> {t('paradigm.waitingUpstream')}
            </span>
          )}
        </div>
      </div>

      <NodeMetadataEditor id={id} data={data} name={nodeNameSource}
        preview={versionSummary ?? (data.importSource ? conclusionOf(previewText) : previewText)}
        overview={zoomedOut || isCollapsed} open={metadataEditing} onOpenChange={setMetadataEditing} />

      {!isCollapsed && !zoomedOut && (hasConversationHighlightText(data) || highlights.length > 0) && (
        <NodeHighlightsSection nodeId={id} highlights={highlights} highlightMode={data.highlightMode}
          highlighter={highlighter} canHighlight={canHighlightConversation(data)} />
      )}

      {!isCollapsed && !zoomedOut && (
        <div className={`p-surface-inset min-h-0 ${splitEnabled ? 'conversation-node-split-body' : 'conversation-question-body'} nodrag nopan`} data-thought-body data-conversation-split-body={splitEnabled || undefined}
          data-sized-question={sizedQuestion || undefined}
          data-has-response-footer={responseFooter || undefined}
          data-cursor="neutral" onMouseUp={highlighter.markSelection}>
          {data.anchor && anchorMaterialId && (
            <button onClick={openReaderAtAnchor} data-open-export-reader={anchorMaterialId} data-export-page={data.anchor.page}
              data-tooltip={data.anchor.officeTarget?.sheet ?? fmt(t('node.openAtPage'), { n: data.anchor.page })}
              className="self-start shrink-0 mb-2 text-control font-mono text-accent bg-accent/10 hover:bg-accent/20 rounded-tag px-1.5 py-0.5 transition-colors">
              {data.anchor.officeTarget?.range ?? `p.${data.anchor.page}`}
            </button>
          )}
          <MarkdownViewportAnchor root={nodeRef} reading="[data-conversation-user-message]" editor="[data-canvas-question-editor]"
            editing={!!editingQuestionHere} focusOnEdit={!!questionEditActive} source={editingQuestionHere || draftBubble ? editValue : displayedQuestion} />
          <MarkdownViewportAnchor root={nodeRef} reading="[data-conversation-answer]" editor="[data-canvas-response-editor]"
            editing={!!editingResponseHere} streaming={data.isLoading} source={editingResponseHere ? editResponseValue : data.response} />
          <ConversationSplit nodeId={id} surface="node" enabled={splitEnabled} questionEditing={editingQuestionHere && !isHuman}
            hasBranches={hasBranches}
            answerEditor={editingResponseHere ? { ref: responseEditorRef, onBlur: responseDismiss.onBlur,
              readingHeight: fixedHeight != null ? responseReadingHeight : undefined } : undefined} question={<>
          {hasBranches && <NodeHighlightMessages nodeId={id} canvas editorRef={branchEditorRef} />}
          {/* Question */}
          {editingQuestionHere ? (
            <div ref={questionEditorRef} onBlur={questionDismiss.onBlur}
              data-cursor={isHuman ? 'neutral' : 'text'} onMouseDown={isHuman ? undefined : focusComposerBackground}
              onFocusCapture={event => {
                if (awaiting && !questionEditActive && !event.target.closest('[data-node-execution-picker], [data-node-model-picker]')) setEditing(id, true);
              }}
              className={isHuman ? 'conversation-question-editor' : 'node-question-composer question-composer'}>
              {splitEnabled ? <div className="question-composer-viewport nowheel">{questionInput}</div> : questionInput}
              {!isHuman && (
                <QuestionComposerBar nodeId={id} surface="canvas" canResend={canResend}
                  bubble={bubbleButton}
                  draftExecution={executionDraft.pending ? executionDraft.effective : undefined}
                  onModelOpenChange={setModelMenuOpen} onSubmit={handleEditSubmit}
                  onCancel={isQuestionComposer ? undefined : cancelQuestionEdit}
                  disabled={!editValue.trim() || filesPending || modelUnavailable} />
              )}
              {isHuman && (
                <div className="question-editor-actions flex items-center justify-end gap-2 mt-1.5">
                  {bubbleButton}
                  <button
                    onClick={handleEditSubmit}
                    disabled={!editValue.trim() || filesPending}
                    className="text-control bg-warm hover:opacity-85 disabled:opacity-30 when-unavailable text-white px-4 py-1.5 rounded-control transition-all flex items-center gap-1.5"
                  >
                    <Check size={12} strokeWidth={2.25} /> {t('paradigm.start')}
                  </button>
                </div>
              )}
            </div>
          ) : (
            // Keep the default preview compact until the user sizes the card.
            <div className="conversation-question" data-conversation-question>
              <SentQuestionAttachments nodeId={id} files={data.attachments} />
              {renderQuestionBubble({
                text: displayedQuestion, draft: draftBubble ? { text: editValue, label: t('question.unsentDraft') } : undefined,
                canvas: true, highlights: questionHighlights, penActive: highlighter.active,
                base: data.agentSession?.cwd ?? data.importSource?.cwd, onDoubleClick: handleDoubleClickQuestion,
                className: splitEnabled || (fitContentHeight && fixedHeight == null) ? undefined
                  : sizedQuestion ? 'overflow-y-auto' : 'max-h-[180px] overflow-y-auto',
              })}
            </div>
          )}
          {!!data.promptGuidance?.length && <GuidanceBubbles nodeId={id} records={shownGuidance(data)}
            highlights={highlights} penActive={highlighter.active} base={data.agentSession?.cwd ?? data.importSource?.cwd} />}

          </>} questionActions={!editingQuestionHere && (
            <div className="conversation-question-actions flex shrink-0 flex-wrap items-center justify-end gap-0.5 text-ink-muted">
              {!isViewerMode && <button ref={questionEditButtonRef} type="button" onClick={handleDoubleClickQuestion}
                aria-label={t(hasQuestionDraft || executionDraft.pending ? 'edit.resumeDraft' : 'actions.editQuestion')}
                disabled={data.isLoading} data-edit-question data-export-omit="edit"
                className="inline-flex size-7 items-center justify-center rounded-control hover:bg-wash hover:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-30">
                <Pencil size={14} strokeWidth={1.75} aria-hidden />
              </button>}
              {bubbleText && <MessageCopyButton kind="question" text={bubbleText} />}
            </div>
          )} answer={<>
          {!data.isLoading && splitEnabled && <AnswerWorkSummary key={`${id}:${data.responseIndex}`} data={data} compact editing={editingResponseHere}
            penActive={highlighter.active} />}
          {data.isLoading && !!data.pendingApprovals?.length && (
            <div className="flex flex-col gap-1.5">
              {data.pendingApprovals.map((req) => <ApprovalCard key={req.id} nodeId={id} request={req} compact />)}
            </div>
          )}
          {/* Response — a human turn / pending ask has none by design; a
              waiting prompt step shows its pending state instead of an empty box */}
          {isHuman || isAwaitingAsk ? null : isWaitingUpstream ? (
            <div className="border-2 border-dashed border-line rounded-content py-3 px-3 text-control text-ink-faint flex items-center gap-2">
              <Hourglass size={13} strokeWidth={1.75} /> {t('paradigm.waitingUpstream')}
            </div>
          ) : data.isLoading ? (
            activity.length > 0 ? (
              <AgentActivityView entries={activity} running compact base={data.agentSession?.cwd ?? data.importSource?.cwd} answerData={data} />
            ) : data.agentTrace && data.agentTrace.length > 0 && (!data.response || data.restreaming) ? (
              // An agent's steps and, between them, the model's thinking: the
              // trace alone reads as a tool log; the thinking says what it is
              // for. Live tail only — the whole text opens on the finished node.
              <div className="flex flex-col gap-1.5">
                <AgentTrace entries={data.agentTrace} compact />
                {data.reasoning && (
                  <div className="px-3 py-2 bg-wash/70 rounded-content max-h-[96px] overflow-hidden flex flex-col justify-end" data-node-reasoning-live>
                    <div className="flex items-center gap-1 text-control text-ink-faint mb-0.5"><Brain size={13} strokeWidth={1.75} aria-hidden />{t('node.reasoningLive')}</div>
                    <div className="text-body text-ink-muted italic whitespace-pre-wrap break-words">
                      {data.reasoning.length > 200 ? '…' + data.reasoning.slice(-200) : data.reasoning}
                    </div>
                  </div>
                )}
              </div>
            ) : data.response && !data.restreaming ? (
              // The shared pane bounds the view; Markdown needs the full source.
              <div ref={streamRef} data-conversation-answer aria-busy="true" onClick={handleCitationClick}
                data-cursor="text" className="conversation-answer markdown-body text-body text-ink nopan nodrag nowheel">
                <AnswerMarkdown data={data} diagrams="placeholder" />
                <span aria-hidden="true" className="inline-block w-2 h-4 bg-accent animate-pulse rounded-none ml-0.5 align-text-bottom" />
              </div>
            ) : data.toolProgress || data.reasoning ? (
              <div className="flex flex-col gap-1.5">
                {data.toolProgress && <ToolProgressLine progress={data.toolProgress} />}
                {data.reasoning && <div className="px-3 py-2.5 bg-wash/70 rounded-content max-h-[140px] overflow-hidden flex flex-col justify-end" data-node-reasoning-live>
                  <div className="flex items-center gap-1 text-control text-ink-faint mb-1"><Brain size={13} strokeWidth={1.75} aria-hidden />{t('node.reasoningLive')}</div>
                  <div className="text-body text-ink-muted italic whitespace-pre-wrap break-words">
                    {data.reasoning.length > 300 ? '…' + data.reasoning.slice(-300) : data.reasoning}
                  </div>
                </div>}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-body text-ink-muted">
                <Loader2 size={14} className="animate-spin text-accent" aria-hidden /> {t('common.thinking')}
              </div>
            )
          ) : editingResponseHere ? (
            <textarea
              value={editResponseValue}
              onChange={e => setEditResponseValue(e.target.value)}
              onKeyDown={handleResponseEditKeyDown}
              aria-label={t('panel.response')}
              data-canvas-response-editor data-editor="prose" data-editor-border="none"
              rows={1}
            />
          ) : (
            <>
            <div
              data-highlight-turn="response"
              onClick={handleCitationClick}
              data-conversation-answer
              data-highlighter-active={highlighter.active || undefined}
              data-cursor="text" className={`conversation-answer markdown-body text-body text-ink ${!splitEnabled && fixedHeight == null ? 'max-h-[400px] overflow-y-auto' : ''} nopan nodrag nowheel`}
            >
              <AnswerMarkdown data={data} highlights={highlightedTexts} diagrams="placeholder" />
            </div>
            </>
          )}

          {/* Web references consulted for this response (compact) */}
          {!!references?.length && !data.isEditingResponse && (
            <div className="mt-2 px-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-control text-ink-faint">
              <Globe size={11} strokeWidth={1.75} className="shrink-0" />
              {references.slice(0, 3).map((r, i) =>
                r.url ? (
                  <a key={i} href={r.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="text-accent/80 hover:text-accent hover:underline nopan">
                    [{i + 1}] {r.title.length > 44 ? r.title.slice(0, 44) + '…' : r.title}
                  </a>
                ) : (
                  <span key={i}>[{i + 1}] {r.title.slice(0, 44)}</span>
                )
              )}
              {references.length > 3 && <span>+{references.length - 3}</span>}
            </div>
          )}

          </>} />

          {editingResponseHere && (
            <div ref={responseActionsRef} data-node-response-footer data-export-omit="edit" onBlur={responseDismiss.onBlur} className="editor-actions nowheel mt-2">
              <span className="editor-hint">Markdown</span>
              <button onClick={cancelResponseEdit} data-editor-action="cancel">{t('common.cancel')}</button>
              <button onClick={handleResponseEditSubmit} data-editor-action="save">{t('common.save')}</button>
            </div>
          )}

          {/* Keep actions for the displayed version below both scrolling panes. */}
          {responseActions && (
            <div className="conversation-actions nowheel flex flex-wrap items-center gap-0.5 text-ink-faint" data-node-response-footer>
              {awaiting === 'stopped' && !isStoppedPlaceholder(data.response) && (
                <span className="text-meta text-ink-muted mr-1">{t('node.generationStopped')}</span>
              )}
              {!isViewerMode && (
                <button
                  data-export-omit="run" onClick={(e) => { e.stopPropagation(); void rerunNode(id); }}
                  className="rounded-control w-6 h-6 flex items-center justify-center transition-colors hover:text-accent hover:bg-wash"
                  aria-label={t('common.regenerate')}
                >
                  <RefreshCw size={14} strokeWidth={1.75} />
                </button>
              )}
              <MessageCopyButton kind="response" key={data.responseIndex} text={data.response} />
              {!isViewerMode && (
                <button
                  ref={responseEditButtonRef}
                  onClick={(e) => { e.stopPropagation(); startEditResponse(); }}
                  className="rounded-control w-6 h-6 flex items-center justify-center hover:text-accent hover:bg-wash transition-colors"
                  aria-label={t(hasResponseDraft ? 'edit.resumeDraft' : 'actions.editResponse')}
                  data-edit-response
                >
                  <Pencil size={13} strokeWidth={1.75} />
                </button>
              )}
              <AgentRerunButton nodeId={id} data={data} />
              {data.focusRole === 'ctx' && (
                <span className="w-[7px] h-[7px] rounded-full bg-accent inline-block ml-1 shrink-0" role="img" aria-label={t('focus.inContext')} data-tooltip={t('focus.inContext')} data-focus-dot />
              )}
              {continuation && (
                <span className="text-meta text-ink-faint ml-1 shrink-0" data-agent-continued={continuation}
                  data-tooltip={t(continuation === 'forked' ? 'agent.forkedTitle' : 'agent.continuedTitle')}>
                  {continuation === 'forked' ? `↳ ${t('agent.forked')}` : `↩ ${t('agent.continued')}`}
                </span>
              )}
              {data.importSource?.runner === 'pi' && window.desktopSessions && (
                <button
                  onClick={(e) => { e.stopPropagation(); void window.desktopSessions!.openInCli('pi', data.importSource!.cwd ?? '', data.importSource!.sessionId, 'terminal'); }}
                  className="rounded-control w-6 h-6 flex items-center justify-center hover:text-accent hover:bg-wash transition-colors"
                  aria-label={t('agent.openInTerminal')}
                  data-open-in-terminal
                >
                  <SquareTerminal size={13} strokeWidth={1.75} />
                </button>
              )}
              {data.gatewaySearches?.[data.responseIndex] && (
                <span className="inline-flex items-center gap-1 text-meta text-ink-faint ml-1 shrink-0" data-gateway-searched>
                  <Globe size={12} strokeWidth={1.75} aria-hidden />{t('node.gatewaySearched')}
                </span>
              )}
              {data.generatedAts?.[data.responseIndex] && (
                <span className="text-meta text-ink-faint font-mono ml-1 shrink-0"  data-generated-at>
                  {formatStamp(data.generatedAts[data.responseIndex]!)}
                </span>
              )}
              {hasMultipleVersions && <ResponseVersions nodeId={id} index={data.responseIndex} count={data.responses.length} />}
            </div>
          )}

          {/* Failure status; the question composer owns sending again. */}
          {responseFailure && (
            <div className="nowheel mt-2 flex flex-wrap items-center gap-2 text-control text-red-600 bg-red-50 border border-red-100 rounded-content px-3 py-2" data-node-response-footer>
              <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0" />
              {t('common.generationFailed')}
              {hasMultipleVersions && <ResponseVersions nodeId={id} index={data.responseIndex} count={data.responses.length} allowDelete={false} />}
            </div>
          )}

        </div>
      )}

      </div>
      )}

    </div>
  );
}
