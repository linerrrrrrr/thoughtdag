import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { BookMarked, Focus, RefreshCw, SlidersHorizontal, Square } from 'lucide-react';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import type { ThoughtNode } from '../../types';
import { isImeComposing } from '../../utils';
import { activeAgentActivity, originalQuestionBeforeInstructions } from '../../lib/agent-activity';
import { clipboardFilePaste } from '../../lib/clipboard-files';
import { focusComposerBackground } from '../../lib/editor-focus';
import { fitQuestionTextarea } from '../../lib/node-content-height';
import { nodeDraftKey } from '../../lib/node-draft-key';
import { isStoppedPlaceholder } from '../../lib/node-execution';
import { importNodeFiles, nodeFilesPending, useNodeFilesPending } from '../../lib/node-file-import';
import { shownGuidance } from '../../lib/prompt-queue/canvas-data';
import { ensureSideDraft, isSideDraft, sendSide, sideDraftKey, type SideThread } from '../../lib/side-chat';
import { toast, useUiStore } from '../../lib/ui-store';
import { useDraftModelUnavailable } from '../../lib/use-models';
import { useSessionDraft } from '../../lib/use-session-draft';
import { useStreamFollow } from '../../lib/use-stream-follow';
import { useConversationHighlights } from '../../lib/use-text-highlighter';
import { isViewerMode } from '../../lib/viewer-mode';
import { AnswerMarkdown } from '../Markdown';
import { NodeHighlightMessages } from '../NodeHighlightMessages';
import QuestionAttachments, { SentQuestionAttachments } from '../QuestionAttachments';
import { renderQuestionBubble } from '../QuestionBubble';
import QuestionComposerBar from '../QuestionComposerBar';
import { GuidanceBubbles } from '../prompt-queue/GuidanceBubbles';
import { AgentActivityView, AnswerWorkSummary } from '../ui/AgentActivityView';
import AnswerProgress from '../ui/AnswerProgress';
import { ApprovalCard } from '../ui/ApprovalCard';
import { MessageCopyButton, ResponseVersions } from '../ui/ResponseActions';
import { captureCardTurn } from './card-actions';
import type { SideView } from './side-chat-view';
import './SideChatBody.css';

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
    <div className="conversation-question">
      <SentQuestionAttachments nodeId={id} files={data.attachments} />
      {question && renderQuestionBubble({ text: question, highlights: questionHighlights, canvas: true, penActive: false, base })}
    </div>
    {!!data.promptGuidance?.length && <GuidanceBubbles nodeId={id} records={shownGuidance(data)}
      highlights={highlights} penActive={false} base={base} />}
    {!data.isLoading && <AnswerWorkSummary key={data.responseIndex} data={data} compact />}
    {data.isLoading && data.pendingApprovals?.map(req => <ApprovalCard key={req.id} nodeId={id} request={req} compact />)}
    {data.isLoading && activity.length ? (
      <AgentActivityView entries={activity} running compact base={base} answerData={data} />
    ) : data.isLoading && (!data.response || data.restreaming) ? (
      <AnswerProgress data={data} compact />
    ) : answered ? (
      <div data-side-answer={id} data-cursor="text" aria-busy={data.isLoading || undefined}
        className="conversation-answer markdown-body text-body text-ink nopan nodrag">
        <AnswerMarkdown data={data} highlights={responseHighlights} diagrams="placeholder" />
      </div>
    ) : null}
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

function SideChatComposer({ threadId, node, focusRequest, cardTitle }: {
  threadId: string; node: ThoughtNode; focusRequest?: SideView; cardTitle?: string;
}) {
  const t = useT();
  const [draft, setDraft] = useSessionDraft(sideDraftKey(node), node.data.initialDraftText);
  const field = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const filesPending = useNodeFilesPending(node.id);
  const modelUnavailable = useDraftModelUnavailable(node.data);
  useLayoutEffect(() => {
    if (!focusRequest || !field.current || focusedViews.has(focusRequest)) return;
    focusedViews.add(focusRequest);
    field.current.focus({ preventScroll: true });
  }, [focusRequest]);
  useLayoutEffect(() => {
    if (field.current) fitQuestionTextarea(field.current);
  }, [draft]);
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
    if (sending.current || !draft.trim() || modelUnavailable || nodeFilesPending(node.id)) return;
    let card;
    try {
      card = captureCardTurn(threadId, draft);
    } catch {
      toast('info', t('cards.unavailable'));
      return;
    }
    sending.current = true;
    try {
      await sendSide(threadId, draft, undefined, card);
    } catch {
      toast('error', t('common.generationFailed'));
    } finally {
      sending.current = false;
    }
  };
  return <div className="side-chat-compose node-question-composer question-composer nodrag nopan"
    data-side-composer={node.id} data-editor-frame="composer" data-cursor="text" onMouseDown={focusComposerBackground}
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
      <BookMarked size={14} aria-hidden /><span>{t('cards.current')}</span><span>{cardTitle}</span>
    </div>}
    <div className="question-composer-content nowheel" data-cursor="text">
      <QuestionAttachments nodeId={node.id} />
      <textarea ref={field} data-editor="embedded" value={draft} rows={1} aria-label={t('panel.question')}
        placeholder={t(cardTitle ? 'cards.ask' : threadId === node.id ? 'sideChat.placeholder' : 'common.followUp')}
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
          void submit();
        }} />
    </div>
    <QuestionComposerBar nodeId={node.id} surface="canvas" canResend bubble={null} draftExecution={node.data}
      disabled={!draft.trim() || filesPending || modelUnavailable} onSubmit={submit}
      compactSettings={<button type="button" data-button="quiet" data-icon-only aria-label={t('settings.tools')}
        aria-haspopup="dialog" onClick={() => useUiStore.getState().setApiKeyModalOpen(true, 'tools')}>
        <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden />
      </button>} />
  </div>;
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
  const last = turns[turns.length - 1].node;
  const draft = isSideDraft(last);
  const running = turns.find(turn => turn.node.data.isLoading)?.node.id;
  const projectId = useProjects(state => state.activeId);
  const switching = useProjects(state => state.switching);
  const building = useUiStore(state => state.condenseRun.status === 'building');
  const position = nodeDraftKey('side-scroll', projectId, id);
  const stream = useStreamFollow(!!running, running ?? id);

  useEffect(() => {
    if (!isViewerMode && !running && !draft && !switching && !building) ensureSideDraft(id);
  }, [id, last.id, running, draft, switching, building]);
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
  // A shorter dock should keep the last reply in view unless the reader
  // has scrolled back. The stream hook owns this while an answer is running.
  useLayoutEffect(() => {
    const view = log.current;
    if (!view || running) return;
    const resize = new ResizeObserver(() => {
      if (followEnd.current) view.scrollTop = view.scrollHeight;
    });
    resize.observe(view);
    return () => resize.disconnect();
  }, [running]);
  // A fast response can arrive before the first animation frame. When the
  // composer returns it also reduces the available height of the log.
  useLayoutEffect(() => {
    const view = log.current;
    if (view && draft && followEnd.current) view.scrollTop = view.scrollHeight;
  }, [draft, last.id]);

  return <section id={'discussion-' + id} className="side-chat-body conversation-node" data-type-surface="conversation">
    <div key={position} className="branch-log nowheel nopan nodrag" ref={log} data-conversation-split-answer data-type-surface="node-prose"
      onScroll={({ currentTarget: el }) => { followEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2; }}>
      <div ref={stream}>
        <NodeHighlightMessages nodeId={id} canvas editorRef={editor} />
        {!thread.edge.data?.sidePlain && !thread.mark &&
          <div className="text-control text-ink-muted" role="status">{thread.edge.data?.sideRevised && thread.edge.data.sideOrigin?.quote
            ? '“' + thread.edge.data.sideOrigin.quote + '”' : t('sideChat.missingQuote')}</div>}
        {turns.map(({ node }) => !isSideDraft(node) && <SideChatTurn key={node.id} onUse={onUse} node={node}
          card={!!cardTitle} threadId={id} busy={!!running} />)}
      </div>
    </div>
    {!isViewerMode && (running ? <button type="button" data-button="quiet" className="side-chat-stop"
      onClick={() => useStore.getState().stopGeneration(running)}>
      <Square size={14} strokeWidth={1.75} aria-hidden />{t('actions.stop')}
    </button> : draft && <SideChatComposer key={last.id} node={last} threadId={id} focusRequest={focusRequest} cardTitle={cardTitle} />)}
  </section>;
}
