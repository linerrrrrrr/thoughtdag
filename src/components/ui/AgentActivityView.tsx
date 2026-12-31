import { memo, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Brain, Check, ChevronDown, ChevronRight, CirclePause, FileDiff, Globe, Images, ListTodo, Loader2, MessageSquare, SquareTerminal, Users, Wrench, X } from 'lucide-react';
import type { AgentActivityEntry, Highlight, ThoughtData } from '../../types';
import { fmt, useT } from '../../i18n';
import { AnswerMarkdown, Markdown } from '../Markdown';
import { ConversationLink } from '../ConversationLink';
import { localPathHref } from '../../lib/local-target';
import { activeAgentActivity } from '../../lib/agent-activity';
import { withoutInlineImageData } from '../../lib/answer-assets';
import { activityRows, mediaRole } from '../../lib/activity-media';
import { activitySummary } from '../../lib/activity-summary';
import { NodePulseIcon } from '../../lib/ui-icons';
import { ActivityMedia } from './ActivityMedia';
import { canonicalQuestionPassages, instructionId } from '../../lib/question-passages';
import { conversationHighlights, visibleHighlights } from '../../lib/highlight-match';
import { formatAnswerDuration, recordedTurnDurationMs, validDurationMs } from '../../lib/answer-duration';
import ReasoningDisclosure from './ReasoningDisclosure';
import AnswerProgress from './AnswerProgress';
import { AgentTrace } from './AgentTrace';
import './AgentActivityView.css';

/** The first line of a completed answer belongs to the selected version. */
export function AnswerWorkSummary({ data, compact, editing, penActive, disclosure, entries = activeAgentActivity(data) }: {
  disclosure?: { open: boolean; toggle: () => void };
  data: ThoughtData; compact?: boolean; editing?: boolean; penActive?: boolean; entries?: AgentActivityEntry[];
}) {
  const t = useT();
  const duration = validDurationMs(data.responseDurationsMs?.[data.responseIndex]) ?? recordedTurnDurationMs(entries);
  const durationLabel = duration === undefined ? undefined : formatAnswerDuration(duration, t);
  if (entries.some(entry => entry.kind !== 'message')) {
    return <AgentActivityView entries={entries} compact={compact} durationLabel={durationLabel} failed={data.generationFailed} disclosure={disclosure}
      base={data.agentSession?.cwd ?? data.importSource?.cwd} answerData={data} penActive={penActive} />;
  }
  if (editing) return null;
  const reasoning = data.reasonings?.[data.responseIndex];
  if (reasoning) return <ReasoningDisclosure text={reasoning} figures={data.responseMedia?.[data.responseIndex]?.reasoningFigures}
    durationLabel={durationLabel} disclosure={disclosure} />;
  return durationLabel ? <p className="answer-duration" data-answer-duration>{durationLabel}</p> : null;
}

/** A runtime transcript may already contain the live message. Keep that
 * choice here while each host owns its selection and scrolling elements. */
export function StreamingAnswer({ data, compact, entries = data.agentActivity ?? [], timelineRef, streamRef, children }: {
  data: ThoughtData; compact?: boolean; entries?: AgentActivityEntry[]; timelineRef?: Ref<HTMLDivElement>;
  streamRef?: Ref<HTMLDivElement>; children: ReactNode;
}) {
  if (!data.isLoading) return children;
  if (entries.length) return <AgentActivityView entries={entries} running compact={compact} timelineRef={timelineRef}
    base={data.agentSession?.cwd ?? data.importSource?.cwd} answerData={data} />;
  if (!data.response || data.restreaming) return <AnswerProgress data={data} compact={compact} streamRef={streamRef} />;
  return <>
    {data.reasoning && <ReasoningDisclosure text={data.reasoning} figures={data.liveResponseMedia?.reasoningFigures} />}
    {children}
  </>;
}

// The ordered runtime transcript is a reading surface, separate from the
// answer used as context. Finished runs keep their process behind a disclosure.
export function AgentActivityView({ entries, running = false, compact = false, base, failed: runFailed = false, penActive, answerData, durationLabel, disclosure, timelineRef }: {
  timelineRef?: Ref<HTMLDivElement>;
  disclosure?: { open: boolean; toggle: () => void };
  entries: AgentActivityEntry[]; running?: boolean; compact?: boolean; base?: string; failed?: boolean;
  penActive?: boolean; answerData?: ThoughtData; durationLabel?: string;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [following, setFollowing] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const lastExtent = useRef(0);
  const opening = useRef<HTMLElement | null>(null);
  const open = disclosure?.open ?? expanded ?? running;
  const rows = useMemo(() => activityRows(entries, running), [entries, running]);
  const shown = rows.map(row => row.entry);
  const instructions = shown.filter(entry => entry.kind === 'user');
  const visibleRows = open ? rows : rows.filter(row => row.entry.kind === 'user' || row.group?.role === 'generate');
  const endsWithInstruction = visibleRows.at(-1)?.entry.kind === 'user';
  const questionHighlights = !running && answerData && instructions.length
    && canonicalQuestionPassages(answerData.question, instructions).length > 1 ? visibleHighlights(answerData) : undefined;
  const current = [...entries].reverse().find((entry) => entry.status === 'running');
  const latestNote = [...entries].reverse().find((entry) => (entry.kind === 'commentary' || entry.kind === 'reasoning') && entry.text);
  const hasVisibleMessage = open && shown.some(entry => entry.kind === 'message' && entry.text);
  const reasoning = answerData && !entries.some(entry => entry.kind === 'reasoning')
    ? running ? answerData.reasoning : answerData.reasonings?.[answerData.responseIndex] : undefined;
  const liveAnswer = running && answerData?.response && !answerData.restreaming && !hasVisibleMessage ? (
    <div className="activity-answer markdown-body text-body break-words" data-live-agent-answer>
      <AnswerMarkdown data={answerData} diagrams={compact ? 'placeholder' : undefined} />
    </div>
  ) : null;
  const turn = entries.find((entry) => entry.sourceType === 'turn');
  const hasAnswer = entries.some((entry) => entry.kind === 'message' && entry.status === 'completed' && entry.text);
  // A recovered command failure is not a failed conversation. Older imported
  // transcripts may omit turn lifecycle events but still carry a final answer.
  const failed = runFailed || (turn ? turn.status === 'failed' : !hasAnswer && entries.some((entry) => entry.status === 'failed'));
  const interrupted = turn ? turn.status === 'interrupted' : !hasAnswer && entries.some((entry) => entry.status === 'interrupted');
  const timed = entries.filter((entry) => entry.startedAt > 0);
  const elapsedMs = timed.length ? timed.reduce((end, entry) => Math.max(end, entry.endedAt ?? entry.startedAt), 0) - timed.reduce((start, entry) => Math.min(start, entry.startedAt), Infinity) : 0;
  const label = running
    ? current?.kind === 'command' ? t('activity.executing') : current?.kind === 'reasoning' ? t('activity.thinking') : t('activity.working')
    : failed ? t('activity.failed') : interrupted ? t('activity.interrupted') : t('activity.completed');

  useEffect(() => {
    const el = scrollRef.current;
    if (el && running && open && followRef.current) el.scrollTop = el.scrollHeight;
  }, [entries, running, open]);

  // Resizing a dock or loading an image can move the tail between events.
  const liveTimeline = running && open && shown.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!liveTimeline || !el) return;
    const pinTail = () => {
      lastExtent.current = el.scrollHeight - el.clientHeight;
      const toggle = opening.current;
      opening.current = null;
      // Opening a long transcript should reveal the output without scrolling
      // its command off the top. Compare in local units at any canvas zoom.
      if (toggle?.isConnected && followRef.current && lastExtent.current > 0) {
        const view = el.getBoundingClientRect();
        const top = el.scrollTop + (toggle.getBoundingClientRect().top - view.top) * el.offsetHeight / view.height;
        if (lastExtent.current > top + 1) {
          el.scrollTop = top;
          followRef.current = false;
          setFollowing(false);
        }
      }
      if (lastExtent.current === 0 && !followRef.current) {
        followRef.current = true;
        setFollowing(true);
      }
      if (followRef.current) el.scrollTop = lastExtent.current;
    };
    const resize = new ResizeObserver(pinTail);
    resize.observe(el);
    if (el.firstElementChild) resize.observe(el.firstElementChild);
    return () => resize.disconnect();
  }, [liveTimeline]);

  if (!shown.length) return liveAnswer;
  return (
    <section className="agent-activity nopan nodrag nowheel min-w-0" data-agent-activity data-timed-answer={durationLabel ? true : undefined}
      data-compact-activity={compact || undefined}
      data-running={running || undefined} data-ends-with-instruction={endsWithInstruction || undefined}>
      <button type="button" className={durationLabel ? 'answer-duration' : 'activity-heading'} aria-expanded={open} data-activity-history
        onClick={event => { event.stopPropagation(); if (disclosure) disclosure.toggle(); else setExpanded(value => !(value ?? running)); }}>
        {durationLabel ? <>
          <span data-answer-duration>{durationLabel}</span>
          {(failed || interrupted) && <span className="text-meta">{label}</span>}
        </> : <>
          {running ? <Loader2 size={14} className="activity-spinner text-accent shrink-0" /> : <NodePulseIcon size={14} strokeWidth={1.75} className="shrink-0" />}
          <span>{label}</span>
          {!running && elapsedMs > 0 && <span className="text-meta text-ink-faint font-normal tabular-nums">{(elapsedMs / 1000).toFixed(elapsedMs < 10000 ? 1 : 0)} s</span>}
          <span className="text-meta text-ink-faint font-normal tabular-nums">{fmt(t('activity.events'), { count: shown.length })}</span>
        </>}
        <ChevronRight size={13} aria-hidden data-disclosure-indicator />
      </button>
      {open && reasoning && <ReasoningDisclosure text={reasoning} figures={running
        ? answerData?.liveResponseMedia?.reasoningFigures : answerData?.responseMedia?.[answerData.responseIndex]?.reasoningFigures} />}
      {open && running && !!answerData?.agentTrace?.length && <AgentTrace entries={answerData.agentTrace} compact={compact} />}
      {!open && running && latestNote?.text && <p className="activity-preview">{preview(latestNote.text)}</p>}
      {!open && visibleRows.length > 0 &&
        <ol className="activity-list" role="log" aria-live="off" data-activity-user-summary={instructions.length > 0 || undefined}>
        {visibleRows.map(({ entry, group }) => group
          ? <ActivityMedia key={entry.id} group={group} base={base} />
          : <ActivityRow key={entry.id} entry={entry} compact={compact} base={base}
            questionHighlights={questionHighlights} penActive={penActive} />)}
      </ol>}
      {open && <div ref={timelineRef} className={`activity-timeline ${compact ? 'activity-timeline-compact' : ''}`}>
        <div ref={scrollRef} className="activity-scroll" onClickCapture={event => {
          if (!compact || !running || !(event.target instanceof Element) || event.target.closest('a')) return;
          opening.current = event.target.closest<HTMLElement>('.activity-item-heading[aria-expanded="false"], .activity-files details:not([open]) > summary');
        }} onScroll={event => {
          const el = event.currentTarget;
          const extent = el.scrollHeight - el.clientHeight;
          // An earlier automatic scroll can arrive after a paste resizes the
          // list but before ResizeObserver pins its new tail.
          if (liveTimeline && followRef.current && extent !== lastExtent.current) return;
          const atBottom = extent - el.scrollTop < 48;
          followRef.current = atBottom;
          setFollowing(atBottom);
        }}>
          <ol className="activity-list" role="log" aria-live="off">
            {rows.map(({ entry, group }) => group ? <ActivityMedia key={entry.id} group={group} base={base} /> :
              <ActivityRow key={entry.id} entry={entry} compact={compact} base={base}
              answerData={entry.kind === 'message' ? answerData : undefined}
              questionHighlights={entry.kind === 'user' ? questionHighlights : undefined} penActive={entry.kind === 'user' && penActive} />)}
          </ol>
          {running && !current && <div className="activity-between" role="status"><Loader2 size={12} className="activity-spinner" />{t('activity.thinking')}</div>}
        </div>
        {running && !following && <button type="button" className="activity-follow" onClick={(event) => {
          event.stopPropagation(); followRef.current = true; setFollowing(true);
          const el = scrollRef.current;
          if (el) el.scrollTop = el.scrollHeight;
          // An explicit jump also reveals the tail in a shorter reading pane.
          const pane = event.currentTarget.closest<HTMLElement>('[data-conversation-split-answer], [data-reader-body]');
          if (pane) pane.scrollTop = pane.scrollHeight;
        }}><ChevronDown size={12} />{t('activity.follow')}</button>}
      </div>}
      {liveAnswer}
    </section>
  );
}

function preview(value: string): string {
  const line = withoutInlineImageData(value).replace(/^#+\s*/gm, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return line.length > 180 ? `${line.slice(0, 180)}…` : line;
}

function formatDetails(value: unknown): string {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2) ?? ''; } catch { return String(value); }
}

const ActivityRow = memo(function ActivityRow({ entry, compact, base, questionHighlights, penActive, answerData }: {
  entry: AgentActivityEntry; compact: boolean; base?: string; questionHighlights?: Highlight[]; penActive?: boolean; answerData?: ThoughtData;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const isRunning = entry.status === 'running';
  const role = mediaRole(entry);
  const summary = useMemo(() => activitySummary(entry), [entry]);
  const isInstruction = entry.kind === 'user' && entry.status === 'completed' && !!questionHighlights;
  const guidanceId = isInstruction ? instructionId(entry) : undefined;
  const isText = entry.kind === 'commentary' || entry.kind === 'message' || entry.kind === 'user';
  const open = expanded ?? (isRunning && entry.kind !== 'reasoning');
  const Icon = role ? Images : entry.sourceType === 'webSearch' ? Globe : entry.kind === 'command' ? SquareTerminal
    : summary ? Users : entry.kind === 'reasoning' ? Brain : entry.kind === 'plan' ? ListTodo : entry.kind === 'file' ? FileDiff
    : entry.kind === 'commentary' || entry.kind === 'message' ? MessageSquare : entry.kind === 'tool' ? Wrench : NodePulseIcon;
  const title = entry.title || (entry.sourceType === 'turn' ? t('activity.turn') : entry.sourceType === 'thread/tokenUsage/updated' ? t('activity.usage') : entry.sourceType === 'thread/status/changed' ? t('activity.session') : entry.sourceType === 'contextCompaction' ? t('activity.compaction') : entry.sourceType === 'autoApprovalReview' ? t('activity.review') : entry.kind === 'reasoning' ? t('activity.reasoning') : entry.kind === 'command' ? t('activity.command') : entry.kind === 'file' ? t('activity.file') : entry.kind === 'plan' ? t('activity.plan') : entry.kind === 'tool' ? t('activity.tool') : t('activity.event'));
  const status = isRunning ? t('activity.running') : entry.status === 'failed' ? t('activity.failed') : entry.status === 'interrupted' ? t('activity.interrupted') : t('activity.done');
  const hasDetails = entry.details != null && entry.details !== '';
  const hasBody = !!(entry.text || entry.output || entry.command || hasDetails);
  const ran = entry.kind === 'command' && entry.status === 'completed' && !open && !summary && !!entry.command;
  const label = role === 'view' ? t('activity.viewImage') : role === 'generate' ? t('activity.generateImage')
    : summary ? t(summary.title) : ran ? t('activity.ranCommand') : title;
  const note = summary?.subject || entry.text;

  return (
    <li className={`activity-row activity-${entry.kind}`} data-activity-id={entry.id} data-activity-kind={entry.kind} data-activity-status={entry.status}>
      <div className="activity-marker"><Icon size={14} strokeWidth={1.75} /></div>
      <div className="min-w-0 flex-1">
        {isText ? <div className={`markdown-body ${entry.kind === 'user' ? 'activity-user-message question-md' : entry.kind === 'message' ? 'activity-answer' : 'activity-commentary'}`}
          data-highlight-turn={isInstruction ? 'question' : undefined} data-prompt-guidance-turn={guidanceId}
          data-highlighter-active={(isInstruction && penActive) || undefined}>
          {answerData && entry.text ? <AnswerMarkdown data={answerData} text={entry.text} diagrams={compact ? 'placeholder' : undefined} /> :
          <Markdown chat base={entry.cwd ?? base} preserveQuestionLayout={entry.kind === 'user'} diagrams={isRunning ? 'deferred' : compact ? 'placeholder' : undefined}
            highlights={isInstruction ? conversationHighlights(questionHighlights, 'question', guidanceId) : undefined}>
            {entry.text || (isRunning ? t('activity.working') : '')}
          </Markdown>}
        </div> : <>
          <button type="button" className="activity-item-heading" aria-expanded={open} disabled={!hasBody}
            onClick={(event) => { event.stopPropagation(); setExpanded(value => !(value ?? (isRunning && entry.kind !== 'reasoning'))); }}>
            <span className="activity-item-title">
              {label}
              {compact && <span className={entry.status === 'failed' ? 'text-danger' : entry.status === 'interrupted' ? 'text-ink-faint' : 'sr-only'}> · {status}</span>}
            </span>
            {ran && entry.command ? <code className="activity-command-preview">{entry.command.length > 512 ? entry.command.slice(0, 512) + '…' : entry.command}</code> :
            !compact && <span className={`activity-status ${entry.status === 'failed' ? 'text-danger' : 'text-ink-faint'}`}>
              {isRunning ? <Loader2 size={12} className="activity-spinner" /> : entry.status === 'completed' ? <Check size={12} /> : entry.status === 'interrupted' ? <CirclePause size={12} /> : <X size={12} />}
              <span>{status}</span>
            </span>}
            {hasBody && <ChevronRight size={12} aria-hidden data-disclosure-indicator />}
          </button>
          {!open && note && <p className="activity-preview">{preview(note)}</p>}
          {!open && !ran && !summary?.subject && entry.command && <code className="activity-command-preview">{entry.command.length > 512 ? entry.command.slice(0, 512) + '…' : entry.command}</code>}
          {open && <div className="activity-body">
            {entry.text && !(entry.sourceType === 'webSearch' && summary?.facts?.length) && <div className="activity-text markdown-body">
              <Markdown chat embeddedOnly={entry.kind === 'reasoning'} base={entry.cwd ?? base}
                diagrams={isRunning ? 'deferred' : compact ? 'placeholder' : undefined}>{entry.text}</Markdown>
            </div>}
            {!!summary?.facts?.length && <ul className="activity-facts">
              {summary.facts.map((fact, index) => <li key={index}>
                {fact.label && <span className="text-ink-muted">{t(fact.label)} · </span>}
                {fact.href ? <ConversationLink href={fact.href} base={entry.cwd ?? base} title={fact.href}>{fact.value}</ConversationLink> : fact.value}
                {fact.message && <p>{fact.message}</p>}
              </li>)}
            </ul>}
            {entry.command && <pre className="activity-command-text"><code>{entry.command}</code></pre>}
            {entry.cwd && <div className="activity-meta"><span>{t('activity.cwd')}</span><code>{entry.cwd}</code></div>}
            {entry.output !== undefined && <TerminalOutput output={entry.output} running={isRunning} />}
            {(entry.exitCode != null || entry.durationMs != null) && <div className="activity-meta tabular-nums">
              {entry.exitCode != null && <span>{t('activity.exitCode')} {entry.exitCode}</span>}
              {entry.durationMs != null && <span>{(entry.durationMs / 1000).toFixed(1)} s</span>}
            </div>}
            <StructuredDetails entry={entry} base={base} compact={compact} />
            {hasDetails && <details className="activity-details"><summary>{t('activity.details')}</summary><pre tabIndex={0}>{formatDetails(entry.details)}</pre></details>}
          </div>}
        </>}
        {entry.truncated && <p className="activity-truncated">{t('activity.truncated')}</p>}
      </div>
    </li>
  );
});

function StructuredDetails({ entry, base, compact }: { entry: AgentActivityEntry; base?: string; compact: boolean }) {
  const t = useT();
  if (!entry.details || typeof entry.details !== 'object') return null;
  const detail = entry.details as { plan?: { step?: string; status?: string }[]; changes?: { path?: string; diff?: string; kind?: { type?: string } | string }[] };
  if (entry.kind === 'plan' && Array.isArray(detail.plan)) return <ol className="activity-plan">
    {detail.plan.map((step, index) => <li key={index}>
      {step.status === 'completed' ? <Check size={13} /> : step.status === 'inProgress' || step.status === 'in_progress' ? <Loader2 size={13} className="activity-spinner" /> : <span className="activity-plan-pending" />}
      <span className="text-body">{step.step}</span>
      <span className={compact ? 'sr-only' : 'text-ink-faint text-meta'}>{step.status === 'completed' ? t('activity.done') : step.status === 'inProgress' || step.status === 'in_progress' ? t('activity.running') : t('activity.pending')}</span>
    </li>)}
  </ol>;
  if (entry.kind === 'file' && Array.isArray(detail.changes)) return <div className="activity-files">
    {detail.changes.map((change, index) => <details key={`${change.path}:${index}`}>
      <summary><span className="activity-file-path markdown-body"><ConversationLink href={change.path ? localPathHref(change.path) : undefined} base={base}>{change.path}</ConversationLink></span></summary>
      {typeof change.diff === 'string' && <pre className="activity-diff" tabIndex={0}>{change.diff.split('\n').map((line, lineIndex) => <span key={lineIndex} className={line.startsWith('+') ? 'activity-diff-add' : line.startsWith('-') ? 'activity-diff-remove' : undefined}>{line}{'\n'}</span>)}</pre>}
    </details>)}
  </div>;
  return null;
}

function TerminalOutput({ output, running }: { output: string; running: boolean }) {
  const t = useT();
  const ref = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (ref.current && following.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [output]);
  return <pre ref={ref} className="activity-output" data-activity-output tabIndex={0} aria-label={t('activity.output')} onScroll={() => {
    const el = ref.current;
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
  }}><code>{output || (running ? t('activity.waitingOutput') : t('activity.noOutput'))}</code></pre>;
}
