import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, MessagesSquare, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { isImeComposing } from '../../utils';
import { focusComposerBackground } from '../../lib/editor-focus';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { describeModel, useModels } from '../../lib/use-models';
import { toast, type StructureTarget } from '../../lib/ui-store';
import type { Chapter, ChapterTree } from '../../lib/structure/allocation';
import { resolveTargets, type LabelPlan } from '../../lib/structure/chapter-chat';
import { rulerLabel } from '../../lib/structure/model';
import { recognitionLabel, rememberRecognitionModel } from '../../lib/structure/recognition-model';
import { useChapterChat } from '../../lib/structure/use-chapter-chat';
import type { StructureSession } from '../../lib/structure/use-structure';
import { ConfirmPanel, Panel } from '../StructurePanels';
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
  recognize: (instructions: string, scope?: Chapter) => void;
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

export default function ChapterChat({ target, tree, session, selected, disabled, close, recognize }: Props) {
  const t = useT();
  const panel = useRef<HTMLElement>(null), log = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null);
  const [plan, preview] = useState<LabelPlan>();
  const [confirming, confirm] = useState(false);
  const data = useModels();
  const chat = useChapterChat(target, tree);
  const choice = useRecognitionChoice(selected);
  const scope = choice.range === 'chapter' ? selected : undefined;
  const busy = !!chat.pending || chat.state !== 'ready';
  const canSend = !busy && !disabled && choice.ready && !!chat.draft.trim();
  const resolve = useMemo(() => resolveTargets(tree), [tree]);
  useDismissableLayer({ open: true, refs: [panel], priority: 2, dismissOnOutside: false, onDismiss: close });
  useLayoutEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [chat.turns, chat.pending, chat.failure]);
  function send() {
    if (!canSend) return;
    rememberRecognitionModel(choice.range, choice.model);
    void chat.send(choice.model, scope);
  }
  function prompt(value: string) {
    chat.edit(value);
    field.current?.focus();
  }
  const hint = !choice.ready ? choice.hint : choice.model ? 'chapterChat.context' : 'chapterChat.autoContext';
  return <>
    <aside ref={panel} className="card-chat side-chat-window st-chat" data-type-surface="conversation"
      data-structure-chat aria-label={t('chapterChat.title')}>
      <header className="card-heading card-chat-heading branch-chat-heading">
        <MessagesSquare size={16} aria-hidden />{t('cards.sideChat')}
        <span className="card-turn-count">{fmt(t('discussion.turns'), { n: chat.turns.length })}</span>
        <button type="button" data-button="quiet" data-icon-only data-chat-clear disabled={busy || !chat.turns.length}
          aria-label={t('chapterChat.clear')} data-tooltip={t('chapterChat.clear')} onClick={() => confirm(true)}><Trash2 size={16} /></button>
        <button type="button" data-button="quiet" data-icon-only data-chat-close aria-label={t('common.close')}
          data-tooltip={t('chapterChat.close')} onClick={close}><X size={17} aria-hidden /></button>
      </header>
      <div className="side-chat-body">
        <div ref={log} className="branch-log st-chat-log" data-type-surface="node-prose" role="log" aria-label={t('chapterChat.title')}>
          {!chat.turns.length && !chat.pending && chat.state === 'ready' && <div className="st-chat-start">
            <h4>{t('chapterChat.start')}</h4>
            <p>{t('chapterChat.example')}</p>
            {(['chapterChat.askLabels', 'chapterChat.askChapters'] as const).map(key =>
              <button type="button" key={key} data-chat-prompt onClick={() => prompt(t(key))}>
                <span>{t(key)}</span><ArrowUpRight size={15} aria-hidden /></button>)}
          </div>}
          {chat.turns.map((turn, i) => {
            const entry = data?.models.find(item => item.id === turn.model);
            const original = turn.scope && resolve(turn.scope);
            const stale = tree.index.revision !== turn.revision || (!!turn.scope && !original);
            return <article className="side-chat-turn st-chat-turn" key={i}>
              <p className="st-chat-question">{turn.question}</p>
              <small>{turn.scope?.title ?? t('structure.file')} · {entry ? recognitionLabel(entry, true) : describeModel(turn.model)}</small>
              {turn.answer && <p>{turn.answer}</p>}
              {turn.plans.map((option, index) => <div key={index}>
                {!!option.labels.length && <button className="st-plan" type="button" data-chat-plan disabled={disabled || stale}
                  onClick={() => preview(option)}>
                  <span><b>{option.name || t('chapterChat.preview')}</b><span className="st-plan-sample">
                    {option.labels.slice(0, 6).map(item => <span key={item.id} data-chat-label>{item.label}</span>)}
                    {option.labels.length > 6 && '…'}
                  </span></span><ChevronRight size={16} aria-hidden />
                </button>}
                {!!option.skipped && <small>{fmt(t('chapterChat.skipped'), { n: option.skipped })}</small>}
              </div>)}
              {turn.instructions && <button type="button" data-chat-recognize className="st-btn"
                disabled={disabled || stale || (!!original && original.depth >= 9)}
                onClick={() => recognize(turn.instructions!, original)}><Sparkles size={15} />{t('chapterChat.recognize')}</button>}
              {stale && (!!turn.plans.length || turn.instructions) && <small>{t('chapterChat.stale')}</small>}
            </article>;
          })}
          {chat.pending && <div className="side-chat-turn st-chat-turn"><p className="st-chat-question">{chat.pending}</p>
            <small role="status">{t('chapterChat.wait')}</small></div>}
          {(chat.failure || chat.state === 'unavailable') && <p role="alert" className="editor-error">
            {t(chat.failure === 'request' ? 'structure.connectionError' : 'chapterChat.storageError')}</p>}
        </div>
        <div className="side-chat-compose question-composer st-compose" data-editor-frame="composer" data-cursor="text" onMouseDown={focusComposerBackground}>
          <textarea className="question-composer-input" ref={field} data-editor="embedded" data-chat-input rows={2}
            aria-label={t('chapterChat.input')} placeholder={t('chapterChat.input')} readOnly={!!chat.pending}
            value={chat.pending ? '' : chat.draft} onChange={e => chat.edit(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.shiftKey || isImeComposing(e)) return;
              e.preventDefault();
              send();
            }} />
          <div className="question-composer-bar" data-cursor="native">
            <RecognitionPickers choice={choice} chat disabled={busy} />
            {chat.pending ? <button type="button" className="question-composer-primary" data-chat-stop
              aria-label={t('structure.stop')} onClick={chat.stop}><Square size={14} aria-hidden /></button>
              : <button type="button" className="question-composer-primary" data-chat-send disabled={!canSend}
                aria-label={t('chapterChat.send')} data-tooltip={t('chapterChat.send')} onClick={send}>
                <Send size={16} strokeWidth={1.75} aria-hidden /></button>}
          </div>
        </div>
        <small id="st-chat-hint" className="editor-hint" role="status">{t(hint)}</small>
      </div>
    </aside>
    {plan && <LabelPreview {...{ plan, tree, session, disabled }} close={() => preview(undefined)} />}
    {confirming && <ConfirmPanel title={t('chapterChat.confirm')} action={t('chapterChat.clear')}
      close={() => confirm(false)} confirm={() => { confirm(false); void chat.clear(); }}>
      <p>{t('chapterChat.clearNote')}</p>
    </ConfirmPanel>}
  </>;
}
