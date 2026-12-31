import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, FileCode2, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { isImeComposing } from '../../utils';
import { focusComposerBackground } from '../../lib/editor-focus';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useStreamFollow } from '../../lib/use-stream-follow';
import { describeModel, useModels } from '../../lib/use-models';
import { toast, type StructureTarget } from '../../lib/ui-store';
import type { Chapter, ChapterTree } from '../../lib/structure/allocation';
import { chapterDiscussion, resolveTargets, type LabelPlan } from '../../lib/structure/chapter-chat';
import { isLocalChat, LOCAL_CHAT_INSTRUCTIONS } from '../../../runtime/api-model-sources.mjs';
import { RecognitionLog } from '../../lib/structure/recognition-log';
import { BatchState, ChapterRequests, ChapterStream, LiveChatAnswer, RequestState } from './ChapterRequests';
import { rulerLabel } from '../../lib/structure/model';
import { recognitionLabel, rememberRecognitionModel } from '../../lib/structure/recognition-model';
import { useChapterChat } from '../../lib/structure/use-chapter-chat';
import type { StructureSession } from '../../lib/structure/use-structure';
import { ConfirmPanel, Panel } from '../StructurePanels';
import { SideChatAnswer, SideChatQuestion } from '../side-chat/SideChatMessage';
import { RecognitionPickers } from './RecognitionPickers';
import { useRecognitionChoice } from '../../lib/structure/use-recognition-choice';
import '../side-chat/SideChat.css';
import '../side-chat/SideChatBody.css';
import '../side-chat/CardWorkspace.css';
import '../side-chat/SideDiscussionEditor.css';
import './ChapterChat.css';

interface Props {
  target: StructureTarget; tree: ChapterTree; session: StructureSession; selected?: Chapter;
  disabled: boolean; close: () => void;
  selectScope: (id: string) => void; proposal?: ReactNode;
}

function LabelPreview({ plan, tree, session, close, disabled }: Pick<Props, 'tree' | 'session' | 'close' | 'disabled'> & { plan: LabelPlan }) {
  const t = useT();
  const [values, edit] = useState(() => plan.labels.map(row => row.label));
  const resolve = useMemo(() => resolveTargets(tree), [tree]);
  const labels = new Map<string, string>();
  const rows = plan.labels.map((change, i) => {
    const row = resolve(change), label = rulerLabel(values[i]);
    if (row && label) labels.set(row.id, label);
    return { change, row, label };
  });
  const unavailable = rows.filter(item => !item.row).length + plan.skipped;
  const invalid = rows.some(item => item.row && !item.label);
  const changed = rows.some(item => item.row && item.row.rulerLabel !== item.label);
  function adopt() {
    if (disabled || !changed || invalid || !labels.size) return;
    const sections = tree.index.sections.map(row => labels.has(row.id) ? { ...row, rulerLabel: labels.get(row.id) } : row);
    session.commit({ ...tree.index, sections });
    close();
    toast('success', t('chapterChat.drafted'));
  }
  return <Panel title={t('chapterChat.preview')} close={close}>
    <div className="st-label-review">
      <p className={invalid ? 'editor-error' : undefined}>{t('chapterChat.labelRule')}</p>
      {unavailable > 0 && <p className="editor-error" role="status">{fmt(t('chapterChat.skipped'), { n: unavailable })}</p>}
      <div className="st-labels">
        {rows.map(({ change, row, label }, i) => <label key={change.id}>
          <span>{change.title}</span>
          {row ? <input type="text" data-editor="field" data-proposed-label={row.id} value={values[i]}
            spellCheck={false} autoComplete="off" aria-invalid={!label} onChange={e => {
              const copy = values.slice();
              copy[i] = e.target.value;
              edit(copy);
            }} /> : <small>{t('chapterChat.unmatched')}</small>}
        </label>)}
      </div>
    </div>
    <footer data-action-group="form">
      <button type="button" data-button="quiet" data-initial-focus onClick={close}>{t('common.cancel')}</button>
      <button type="button" data-button="primary" data-adopt-labels onClick={adopt}
        disabled={disabled || invalid || !changed || !labels.size}>{t('structure.addDraft')}</button>
    </footer>
  </Panel>;
}

export default function ChapterChat({ target, tree, session, selected, disabled, close, selectScope, proposal }: Props) {
  const t = useT();
  const panel = useRef<HTMLElement>(null), log = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null);
  const [plan, preview] = useState<LabelPlan>();
  const [confirming, confirm] = useState(false);
  const [requests, inspect] = useState<RecognitionLog>();
  const [showPrompt, togglePrompt] = useState(false);
  const follow = useRef(true);
  const data = useModels();
  const chat = useChapterChat(target, tree);
  const scope = selected && !selected.disabled ? selected : undefined;
  const choice = useRecognitionChoice(scope);
  const recognizing = session.pending?.job === 'ai';
  const streaming = !!chat.pending || recognizing;
  const stream = useStreamFollow(streaming, target.id);
  const busy = streaming || chat.state !== 'ready';
  const canSend = !busy && !disabled && choice.ready && !!chat.draft.trim();
  const lang = useI18n(state => state.lang);
  const prepared = showPrompt ? chapterDiscussion(tree, scope, chat.turns, chat.draft.trim(), lang).messages : [];
  const local = isLocalChat(choice.model || choice.automatic?.id);
  function dismiss() {
    if (proposal) { session.settle(false); return; }
    if (recognizing) { session.stop(); return; }
    close();
  }
  const resolve = useMemo(() => resolveTargets(tree), [tree]);
  useDismissableLayer({ open: true, refs: [panel], priority: 2, dismissOnOutside: false, onDismiss: dismiss });
  useLayoutEffect(() => { field.current?.focus({ preventScroll: true }); }, [proposal]);
  useLayoutEffect(() => {
    if (streaming) return;
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat.turns, streaming, chat.failure, proposal]);
  function send() {
    if (!canSend) return;
    rememberRecognitionModel(choice.range, choice.model);
    void chat.send(choice.model, scope);
  }
  const hintId = choice.hint ? 'st-chat-hint' : undefined;
  const lastBatch = session.recognition?.snapshot().at(-1);
  const latestTurn = chat.turns.at(-1)?.requests?.at(-1);
  const batchLog = recognizing || (lastBatch?.batch && !chat.pending && lastBatch.startedAt >= (latestTurn?.startedAt ?? 0))
    ? session.recognition : undefined;
  return <>
    <aside ref={panel} className="card-chat side-chat-window st-chat" data-type-surface="conversation"
      data-structure-chat aria-label={t('structure.ai')}>
      <header className="card-heading card-chat-heading branch-chat-heading">
        <Sparkles size={16} aria-hidden />{t('structure.ai')}
        <button type="button" data-button="quiet" data-icon-only data-chat-preview disabled={busy || !!proposal}
          aria-label={t('chapterRequest.preview')} data-tooltip={t('chapterRequest.preview')} onClick={() => togglePrompt(true)}>
          <FileCode2 size={16} aria-hidden />
        </button>
        <button type="button" data-button="quiet" data-icon-only data-chat-clear disabled={busy || !!proposal || (!chat.turns.length && !chat.draft)}
          aria-label={t('chapterChat.clear')} data-tooltip={t('chapterChat.clear')} onClick={() => confirm(true)}><Trash2 size={16} /></button>
        <button type="button" data-button="quiet" data-icon-only data-chat-close aria-label={t('common.close')}
          data-tooltip={t('chapterChat.close')} onClick={() => {
            if (recognizing) session.stop();
            if (proposal) session.settle(false);
            close();
          }}><X size={17} aria-hidden /></button>
      </header>
      {proposal ?? <div className="side-chat-body conversation-node">
        <div ref={log} className="branch-log st-chat-log" data-type-surface="node-prose" data-conversation-split-answer
          role="log" aria-label={t('structure.ai')}
          onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
          {chat.turns.map((turn, i) => {
            const entry = data?.models.find(item => item.id === turn.model);
            const original = turn.scope && resolve(turn.scope);
            const stale = tree.index.revision !== turn.revision || (!!turn.scope && !original);
            const last = turn.requests?.at(-1);
            return <article className="side-chat-turn st-chat-turn" key={i}>
              <SideChatQuestion text={turn.question} />
              <small>{turn.scope && turn.scope.title + ' · '}{entry ? recognitionLabel(entry, true) : describeModel(turn.model)}</small>
              {turn.interrupted && last && <small role="status"><RequestState entry={last} /></small>}
              {last ? <ChapterStream entry={last} partial={turn.interrupted} answer={turn.interrupted ? undefined : turn.answer} />
                : turn.answer && <SideChatAnswer data-chat-answer source={{ text: turn.answer }} />}
              {!turn.answer && !!turn.sections?.length && <p className="st-chat-values" data-chat-answer>{turn.sections.map(row =>
                [row.title, row.rulerLabel].filter(Boolean).join(' · ')).join('\n')}</p>}
              {turn.plans.map((option, index) => <div key={index}>
                {!!option.labels.length && <button className="st-plan" type="button" data-chat-plan disabled={disabled || busy || stale}
                  onClick={() => preview(option)}>
                  <span><b>{option.name || t('chapterChat.preview')}</b><span className="st-plan-sample">
                    {option.labels.slice(0, 6).map(item => <span key={item.id} data-chat-label>{item.label}</span>)}
                    {option.labels.length > 6 && '…'}
                  </span></span><ChevronRight size={16} aria-hidden />
                </button>}
                {!!option.skipped && <small>{fmt(t('chapterChat.skipped'), { n: option.skipped })}</small>}
              </div>)}
              {!!turn.sections?.length && <button type="button" className="st-btn" data-chat-sections
                disabled={disabled || busy || stale}
                onClick={() => session.reviewSections(turn.sections!, turn.model, new RecognitionLog(turn.requests))}>
                {t('structure.aiPreview')}<ChevronRight size={15} aria-hidden /></button>}
              {turn.invalidSections && <small role="alert" className="editor-error">{t('structure.aiError')}</small>}
              {turn.instructions && <button type="button" data-chat-recognize className="st-btn"
                data-tooltip={turn.instructions} disabled={disabled || busy || stale || !choice.ready || original?.id !== scope?.id || (scope?.depth ?? 0) >= 9}
                onClick={() => {
                  rememberRecognitionModel(choice.range, choice.model);
                  void session.load({ model: choice.model, instructions: turn.instructions!, scope });
                }}>{turn.batches ? fmt(t('chapterChat.readSource'), { n: turn.batches }) : t('chapterChat.recognize')}</button>}
              {stale && (!!turn.plans.length || turn.instructions || turn.sections) && <small>{t('chapterChat.stale')}</small>}
              {last && <button type="button" className="st-request-link" data-chat-request
                onClick={() => inspect(new RecognitionLog(turn.requests))}>{t('chapterRequest.title')}</button>}
            </article>;
          })}
          {chat.pending && <div ref={stream} className="side-chat-turn st-chat-turn">
            <SideChatQuestion text={chat.pending.question} />
            <LiveChatAnswer log={chat.pending.log} />
            <button type="button" className="st-request-link" data-chat-request
              onClick={() => inspect(chat.pending!.log)}>{t('chapterRequest.title')}</button></div>}
          {(chat.failure || chat.state === 'unavailable') && <p role="alert" className="editor-error">
            {t(chat.failure === 'request' ? 'structure.connectionError' : 'chapterChat.storageError')}</p>}
          {batchLog && <div ref={stream} className="st-chat-turn st-batch-log">
            {recognizing && !!session.pending?.total && <small>{t('chapterRequest.progress')} {session.pending.done} / {session.pending.total}</small>}
            <BatchState log={batchLog} />
            <button type="button" className="st-request-link" data-structure-request
              onClick={() => inspect(batchLog)}>{t('chapterRequest.title')}</button>
          </div>}
        </div>
        <div className="side-chat-compose question-composer st-compose" data-editor-frame="composer" data-cursor="text" onMouseDown={focusComposerBackground}>
          {scope && <div className="st-chat-source" data-chat-source>
            <span data-tooltip={scope.title}>{scope.title}</span>
            <button type="button" data-button="quiet" data-icon-only data-chat-unselect disabled={busy}
              aria-label={t('chapterChat.unselect')} data-tooltip={t('chapterChat.unselect')}
              onClick={() => { selectScope(''); field.current?.focus(); }}><X size={14} aria-hidden /></button>
          </div>}
          <textarea className="question-composer-input" ref={field} data-editor="embedded" data-chat-input
            rows={2} aria-label={t('chapterChat.input')} placeholder={t('chapterChat.input')}
            readOnly={!!chat.pending || recognizing} value={chat.pending ? '' : chat.draft}
            onChange={e => chat.edit(e.target.value)} onKeyDown={e => {
              if (e.key !== 'Enter' || e.shiftKey || isImeComposing(e)) return;
              e.preventDefault();
              send();
            }} />
          <div className="question-composer-bar" data-cursor="native">
            <RecognitionPickers choice={choice} disabled={busy} hintId={hintId} />
            {chat.pending || recognizing ? <button type="button" className="question-composer-primary"
              data-chat-stop aria-label={t('structure.stop')} onClick={recognizing ? session.stop : chat.stop}>
              <Square size={14} aria-hidden /></button>
              : <button type="button" className="question-composer-primary" data-chat-send disabled={!canSend}
                aria-label={t('chapterChat.send')} data-tooltip={t('chapterChat.send')} onClick={send}>
                <Send size={16} strokeWidth={1.75} aria-hidden /></button>}
          </div>
        </div>
        {choice.hint && <small id={hintId} className="editor-hint" role="status">{t(choice.hint)}</small>}
      </div>}
    </aside>
    {showPrompt && <Panel title={t('chapterRequest.preview')} close={() => togglePrompt(false)}>
      <div className="st-requests" data-chat-prepared>
        {local && <><strong>{t('chapterRequest.runtime')}</strong><pre tabIndex={0}>{LOCAL_CHAT_INSTRUCTIONS}</pre></>}
        {prepared.map(({ role, content }, i) => <div key={i}><strong>{role}</strong>
          <pre tabIndex={0} data-prepared-role={role}>{content}</pre></div>)}
      </div>
    </Panel>}
    {requests && <ChapterRequests log={requests} close={() => inspect(undefined)} />}
    {plan && <LabelPreview {...{ plan, tree, session, disabled }} close={() => preview(undefined)} />}
    {confirming && <ConfirmPanel title={t('chapterChat.confirm')} action={t('chapterChat.clear')}
      close={() => confirm(false)} confirm={() => { confirm(false); session.clearRecognition(); void chat.clear(); }}>
      <p>{t('chapterChat.clearNote')}</p>
    </ConfirmPanel>}
  </>;
}
