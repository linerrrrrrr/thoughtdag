import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Focus, Maximize2, Minimize2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useT } from '../../i18n';
import { SideCardIcon, sideChatIconProps } from '../../lib/ui-icons';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import type { ThoughtNode } from '../../types';
import { isImeComposing } from '../../utils';
import { activeAgentActivity, originalQuestionBeforeInstructions } from '../../lib/agent-activity';
import { canSteerAgentNode, steerAgentNode } from '../../lib/agents/agent-runtime';
import { clipboardFilePaste } from '../../lib/clipboard-files';
import { focusComposerBackground } from '../../lib/editor-focus';
import { fitQuestionTextarea } from '../../lib/node-content-height';
import { nodeDraftKey } from '../../lib/node-draft-key';
import { isStoppedPlaceholder } from '../../lib/node-execution';
import { importNodeFiles, nodeFilesPending, useNodeFilesPending } from '../../lib/node-file-import';
import { shownGuidance } from '../../lib/prompt-queue/canvas-data';
import { enqueueSide, ensureSideDraft, isSideDraft, pauseSideQueue, queuedSideTurns, removeQueuedSide, reorderSideQueue,
  resumeSideQueue, sendSide, setSideQueueMode, sideDraftKey, sideQueueRun, useSideQueueRuns, type SideThread } from '../../lib/side-chat';
import { toast, useUiStore } from '../../lib/ui-store';
import { useDraftModelUnavailable } from '../../lib/use-models';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useSessionDraft } from '../../lib/use-session-draft';
import { useStreamFollow } from '../../lib/use-stream-follow';
import { useConversationHighlights } from '../../lib/use-text-highlighter';
import { isViewerMode } from '../../lib/viewer-mode';
import { NodeHighlightMessages } from '../NodeHighlightMessages';
import QuestionAttachments, { SentQuestionAttachments } from '../QuestionAttachments';
import QuestionComposerBar from '../QuestionComposerBar';
import { GuidanceBubbles } from '../prompt-queue/GuidanceBubbles';
import { AnswerWorkSummary, StreamingAnswer } from '../ui/AgentActivityView';
import { ApprovalCard } from '../ui/ApprovalCard';
import { MessageCopyButton, ResponseVersions } from '../ui/ResponseActions';
import { captureCardTurn, prepareQueuedCard, queuedCardId } from './card-actions';
import { SideChatAnswer, SideChatQuestion } from './SideChatMessage';
import { SideChatQueue } from './SideChatQueue';
import type { SideView } from './side-chat-view';
import './SideChatBody.css';

// Only the current turn competes with the live timeline. Older messages
// can scroll above it. Both measurements use the same pre-zoom units.
function fitSideTimeline(timeline: HTMLDivElement | null) {
  const turn = timeline?.closest<HTMLElement>('[data-side-placement="left"] .side-chat-turn');
  if (!timeline || !turn) return;
  let inset = turn.offsetHeight - timeline.offsetHeight;
  timeline.style.setProperty('--side-turn-inset', inset + 'px');
  let frame: number | undefined;
  const observer = new ResizeObserver(() => {
    const next = turn.offsetHeight - timeline.offsetHeight;
    if (next === inset) return;
    inset = next;
    // Update outside the observer delivery cycle since the cap can resize both boxes.
    if (frame === undefined) frame = requestAnimationFrame(() => {
      frame = undefined;
      timeline.style.setProperty('--side-turn-inset', inset + 'px');
    });
  });
  observer.observe(turn);
  observer.observe(timeline);
  return () => {
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

const SideChatTurn = memo(function SideChatTurn({ node, busy, onUse, threadId, card }: {
  node: ThoughtNode; busy: boolean; onUse: (id: string) => void; threadId: string; card: boolean;
}) {
  const t = useT();
  const { id, data } = node;
  const { highlights, questionHighlights, responseHighlights } = useConversationHighlights(data);
  const activity = activeAgentActivity(data);
  const base = data.agentSession?.cwd ?? data.importSource?.cwd;
  const question = originalQuestionBeforeInstructions(data.question, activity);
  const answered = !!data.response && !isStoppedPlaceholder(data.response);
  const useLabel = t(card ? 'cards.useTurn' : 'discussion.useTurn');
  const rerun = () => {
    try {
      void useStore.getState().rerunNode(id, captureCardTurn(threadId, question))
        .catch(() => toast('error', t('common.generationFailed')));
    } catch {
      toast('info', t('cards.unavailable'));
    }
  };
  return <div className="side-chat-turn" data-turn={id}>
    <SideChatQuestion text={question} highlights={questionHighlights} base={base}>
      <SentQuestionAttachments nodeId={id} files={data.attachments} />
    </SideChatQuestion>
    {!!data.promptGuidance?.length && <GuidanceBubbles nodeId={id} records={shownGuidance(data)}
      highlights={highlights} penActive={false} base={base} />}
    {!data.isLoading && <AnswerWorkSummary key={data.responseIndex} data={data} compact />}
    {data.isLoading && data.pendingApprovals?.map(req => <ApprovalCard key={req.id} nodeId={id} request={req} compact />)}
    <StreamingAnswer data={data} compact timelineRef={fitSideTimeline}>
      {answered && <SideChatAnswer data-side-answer={id} source={{ data, highlights: responseHighlights }} />}
    </StreamingAnswer>
    {!data.isLoading && <div className="conversation-actions flex flex-wrap items-center text-ink-faint">
      {data.generationFailed && <span role="status" className="text-control text-danger">{t('common.generationFailed')}</span>}
      {isStoppedPlaceholder(data.response) && <span className="text-control">{t('node.stoppedPlaceholder')}</span>}
      {!isViewerMode && <button type="button" aria-label={t('common.regenerate')} disabled={busy}
        className="inline-flex size-6 items-center justify-center rounded-control hover:bg-wash hover:text-accent disabled:opacity-30"
        onClick={rerun}><RefreshCw size={14} strokeWidth={1.75} aria-hidden /></button>}
      {answered && <MessageCopyButton kind="response" key={data.responseIndex} text={data.response} />}
      {data.responses.length > 1 && <ResponseVersions nodeId={id} index={data.responseIndex} count={data.responses.length} allowDelete={false} />}
      {!isViewerMode && answered && !data.generationFailed &&
        <button type="button" data-side-use="" disabled={busy} aria-label={useLabel} data-tooltip={useLabel}
          className="inline-flex size-6 items-center justify-center rounded-control hover:bg-wash hover:text-accent"
          onClick={() => onUse(id)}><Focus size={14} aria-hidden />{card && <span>{t('cards.insert')}</span>}</button>}
    </div>}
  </div>;
});

// A new chat can request focus once. Restoring the same view after a change
// of detail must not blur a response editor that is still active.
const focusedViews = new WeakSet<SideView>();

function SideChatComposer({ threadId, node, active, paused, focusRequest, cardTitle }: {
  threadId: string; node: ThoughtNode; active?: ThoughtNode; paused: boolean; focusRequest?: SideView; cardTitle?: string;
}) {
  const t = useT();
  const [draft, setDraft] = useSessionDraft(sideDraftKey(node), node.data.initialDraftText);
  const field = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const sending = useRef<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const SizeIcon = expanded ? Minimize2 : Maximize2;
  const sizeLabel = t(expanded ? 'sideChat.shrinkComposer' : 'sideChat.expandComposer');
  useDismissableLayer({ open: expanded, refs: [composer], dismissOnOutside: false,
    restoreFocusRef: field, onDismiss: () => setExpanded(false) });
  const filesPending = useNodeFilesPending(node.id);
  const modelUnavailable = useDraftModelUnavailable(node.data);
  const disabled = !isSideDraft(node) || !!node.data.sideQueued || filesPending || (!draft.trim() && !node.data.attachments.length)
    || node.data.attachments.some(file => file.isExtracting);
  useLayoutEffect(() => {
    if (!focusRequest || !field.current || focusedViews.has(focusRequest)) return;
    focusedViews.add(focusRequest);
    field.current.focus({ preventScroll: true });
  }, [focusRequest]);
  useLayoutEffect(() => {
    if (field.current) fitQuestionTextarea(field.current);
  }, [draft, expanded]);
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === input.clientWidth) return;
      width = input.clientWidth;
      fitQuestionTextarea(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, []);

  const submit = async () => {
    if (disabled || sending.current === node.id || nodeFilesPending(node.id)) return;
    if (active || paused) {
      if (!enqueueSide(threadId, draft, prepareQueuedCard, queuedCardId(threadId, draft))) {
        toast('info', t('promptQueue.operationFailed'));
      }
      return;
    }
    if (modelUnavailable) return;
    let card;
    try {
      card = captureCardTurn(threadId, draft);
    } catch {
      toast('info', t('cards.unavailable'));
      return;
    }
    sending.current = node.id;
    try {
      await sendSide(threadId, draft, undefined, card);
    } catch {
      toast('error', t('common.generationFailed'));
    } finally {
      if (sending.current === node.id) sending.current = null;
    }
  };
  return <div ref={composer} className="side-chat-compose node-question-composer question-composer nodrag nopan"
    data-side-composer={node.id} data-editor-frame="composer" data-cursor="text" onMouseDown={focusComposerBackground}
    data-expanded={expanded || undefined}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      void importNodeFiles(node.id, Array.from(event.dataTransfer.files));
    }}>
    {cardTitle && <div data-card-target="" data-tooltip={t('cards.scope')} className="text-control">
      <SideCardIcon {...sideChatIconProps} size={14} /><span>{t('cards.current')}</span><span>{cardTitle}</span>
    </div>}
    <div className="side-compose-editor">
      <div className="question-composer-content nowheel" data-cursor="text">
        <QuestionAttachments nodeId={node.id} />
        <textarea ref={field} data-editor="embedded" value={draft} rows={1} aria-label={t('panel.question')}
          placeholder={t(active || paused ? 'sideChat.queueInput'
            : cardTitle ? 'cards.ask' : threadId === node.id ? 'sideChat.placeholder' : 'common.followUp')}
          className="nodrag nopan nowheel resize-none node-ask-textarea question-composer-input"
          onChange={event => setDraft(event.target.value)}
          onPaste={event => {
            const { files, preventText } = clipboardFilePaste(event.clipboardData);
            if (!files.length) return;
            if (preventText) event.preventDefault();
            void importNodeFiles(node.id, files);
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
            event.preventDefault();
            if (!event.repeat) void submit();
          }} />
      </div>
      <button type="button" data-button="quiet" data-icon-only data-side-composer-size="" data-cursor="native"
        aria-label={sizeLabel} data-tooltip={sizeLabel} aria-expanded={expanded}
        onMouseDown={event => event.preventDefault()}
        onClick={() => { setExpanded(!expanded); field.current?.focus({ preventScroll: true }); }}>
        <SizeIcon size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
    <QuestionComposerBar nodeId={node.id} surface="canvas" canResend bubble={null} draftExecution={node.data}
        disabled={disabled || (!active && !paused && modelUnavailable)} onSubmit={submit}
        compactSettings={<button type="button" data-button="quiet" data-icon-only aria-label={t('settings.tools')}
          aria-haspopup="dialog" onClick={() => useUiStore.getState().setApiKeyModalOpen(true, 'tools')}>
          <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden />
        </button>} />
  </div>;
}

export function SideChatInput({ thread, focusRequest, cardTitle }: {
  thread: SideThread; focusRequest?: SideView; cardTitle?: string;
}) {
  const t = useT();
  const { id, turns } = thread;
  const last = turns[turns.length - 1].node;
  const draft = isSideDraft(last) && !last.data.sideQueued;
  const active = turns.find(turn => turn.node.data.isLoading)?.node;
  const queued = queuedSideTurns(thread);
  const switching = useProjects(state => state.switching);
  const building = useUiStore(state => state.condenseRun.status === 'building');
  const run = useSideQueueRuns(runs => sideQueueRun(thread, runs));
  const canGuide = active && canSteerAgentNode(active.id);
  useLayoutEffect(() => {
    if (!draft && !switching && !building) ensureSideDraft(id);
  }, [id, last.id, draft, switching, building]);
  const failed = () => toast('info', t('promptQueue.operationFailed'));
  return <>
    {queued.length > 0 && <SideChatQueue paused={!run?.enabled} busy={!!run?.guiding}
      items={queued.map(({ id, data }) => ({
        id, text: data.initialDraftText ?? '', attachments: data.attachments, mode: data.sideQueued === 'guide' ? 'guide' : 'queue',
        unavailable: !canGuide || typeof data.sideQueued === 'object' ? t('sideChat.noGuide')
          : data.attachments.length ? t('sideChat.guideTextOnly') : undefined,
      }))}
      onEnabledChange={enabled => {
        if (enabled) void resumeSideQueue(id, prepareQueuedCard, steerAgentNode).catch(failed);
        else pauseSideQueue(id);
      }}
      onModeChange={(item, mode) => { if (!setSideQueueMode(id, item, mode)) failed(); }}
      onReorder={order => { if (!reorderSideQueue(id, order)) failed(); }}
      onRemove={item => { if (!removeQueuedSide(id, item)) failed(); }} />}
    <SideChatComposer node={last} threadId={id} active={active} paused={!active && !!queued.length}
      focusRequest={focusRequest} cardTitle={cardTitle} />
  </>;
}

// Survive unmounts when a passage window docks or a different thread is shown.
const readingPositions = new Map<string, number | 'end'>();

export default function SideChatBody({ thread, near, focusRequest, onUse, cardTitle }: {
  thread: SideThread; near: boolean; focusRequest?: SideView; onUse: (id: string) => void; cardTitle?: string;
}) {
  const { id, turns } = thread;
  const t = useT();
  const editor = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const lastExtent = useRef(0);
  const last = turns[turns.length - 1].node;
  const draft = isSideDraft(last) && !last.data.sideQueued;
  const active = turns.find(turn => turn.node.data.isLoading)?.node;
  const running = active?.id;
  const liveActivity = !!active && activeAgentActivity(active.data).length > 0;
  const projectId = useProjects(state => state.activeId);
  const position = nodeDraftKey('side-scroll', projectId, id);
  const stream = useStreamFollow(!!running && !liveActivity, running ?? id);

  useLayoutEffect(() => {
    const view = log.current;
    if (!view) return;
    const previous = readingPositions.get(position);
    view.scrollTop = typeof previous === 'number' ? previous : view.scrollHeight;
    followEnd.current = view.scrollHeight - view.scrollTop - view.clientHeight <= 2;
    return () => {
      const atEnd = view.scrollHeight - view.scrollTop - view.clientHeight <= 2;
      readingPositions.delete(position);
      readingPositions.set(position, atEnd ? 'end' : view.scrollTop);
      if (readingPositions.size > 100) readingPositions.delete(readingPositions.keys().next().value!);
    };
  }, [position, near]);
  // The timeline handles its own scroll intent. Only an actual scroll of
  // the outer log should pause that log while the user browses activity.
  useLayoutEffect(() => {
    const view = log.current;
    if (!view || (running && !liveActivity)) return;
    const resize = new ResizeObserver(() => {
      lastExtent.current = view.scrollHeight - view.clientHeight;
      if (followEnd.current) view.scrollTop = lastExtent.current;
    });
    resize.observe(view);
    if (liveActivity && view.firstElementChild) resize.observe(view.firstElementChild);
    return () => resize.disconnect();
  }, [position, running, liveActivity]);
  // Keep the latest turn visible when a fast response beats the first frame.
  useLayoutEffect(() => {
    const view = log.current;
    if (view && draft && followEnd.current) view.scrollTop = view.scrollHeight;
  }, [draft, last.id]);

  return <section id={'discussion-' + id} className="side-chat-body conversation-node" data-type-surface="conversation">
    <div key={position} className="branch-log nowheel nopan nodrag" ref={log} data-conversation-split-answer data-type-surface="node-prose"
      onScroll={({ currentTarget: el }) => {
        const extent = el.scrollHeight - el.clientHeight;
        if (liveActivity && followEnd.current && extent !== lastExtent.current) return;
        // Prose follows the last line, excluding the log's bottom padding.
        const padding = running && !liveActivity ? parseFloat(getComputedStyle(el).paddingBottom) : 0;
        followEnd.current = extent - el.scrollTop <= padding + 2;
      }}>
      <div ref={stream}>
        <NodeHighlightMessages nodeId={id} canvas editorRef={editor} />
        {!thread.edge.data?.sidePlain && !thread.mark &&
          <div className="text-control text-ink-muted" role="status">{thread.edge.data?.sideRevised && thread.edge.data.sideOrigin?.quote
            ? '“' + thread.edge.data.sideOrigin.quote + '”' : t('sideChat.missingQuote')}</div>}
        {turns.map(({ node }) => !isSideDraft(node) && <SideChatTurn key={node.id} onUse={onUse} node={node}
          card={!!cardTitle} threadId={id} busy={!!running} />)}
      </div>
    </div>
    {!isViewerMode && <SideChatInput key={'composer-' + position} thread={thread} focusRequest={focusRequest} cardTitle={cardTitle} />}
  </section>;
}
