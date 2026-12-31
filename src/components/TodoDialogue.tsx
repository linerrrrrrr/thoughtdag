import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { ChevronLeft, ChevronRight, ListChecks, MessageCircle, Pencil, RefreshCw, Send, Settings, Square, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { generateId, isImeComposing } from '../utils';
import { useProjects } from '../store/projects';
import type { ThoughtData } from '../types';
import { useUiStore } from '../lib/ui-store';
import { nodeDraftKey } from '../lib/node-draft-key';
import { useSessionDraft } from '../lib/use-session-draft';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { describeModel, type ModelInfo } from '../lib/use-models';
import { canReviseTodo, earlierAnswers, outdatedAnswer, recordAnswer, todoOperation, todoTargetRow, workingTodoGroups,
  type TodoDocument, type TodoTarget, type TodoTurn } from '../lib/todo';
import { changeTodo, TodoPresentation } from '../lib/todo-canvas';
import { isViewerMode } from '../lib/viewer-mode';
import { generateTodoList, sendTodoMessage, type TodoExecution } from '../lib/todo-send';
import { DraftExecutionPicker } from './ui/ModelPicker';
import { MessageCopyButton } from './ui/ResponseActions';
import { AnswerMarkdown } from './Markdown';
import { answerWithFigures, retainedFigures, type StructuredReply } from '../lib/answer-assets';
import AnswerProgress from './ui/AnswerProgress';
import ReasoningDisclosure from './ui/ReasoningDisclosure';
import { renderQuestionBubble } from './QuestionBubble';
import QuestionComposerBar from './QuestionComposerBar';
import { TodoBar, TodoIcon } from './TodoParts';
import TodoSettings from './TodoSettings';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

interface ConversationProps {
  id: string;
  data: ThoughtData;
  doc: TodoDocument;
}
interface EntryProps extends ConversationProps {
  turn: TodoTurn;
  model?: string;
  models: ModelInfo[];
  busy: boolean;
  loading: boolean;
}
type Field = 'question' | 'answer';

function TodoModel({ models, model, select }: { models: ModelInfo[]; model?: string; select: (id: string) => void }) {
  return <div className="todo-model">
    <DraftExecutionPicker kind="api" variant="revision" modelOnly models={models} value={model}
      inheritedModel={model} onPick={select} onAgentOptionsChange={() => {}} />
  </div>;
}

function TurnEditor({ id, turn, busy, models, loading, model, field, draftKey, close }: EntryProps & {
  field: Field; draftKey: string; close: (preview?: boolean) => void;
}) {
  const t = useT();
  const active = turn.versions[turn.index];
  const question = field === 'question';
  const [text, setText] = useSessionDraft(draftKey, active[field]);
  const [pick, setPick] = useSessionDraft(draftKey + '/model', active.model ?? '');
  const selected = pick || model;
  const canSubmit = !busy && text.trim() && (!question || (!loading && models.some(m => m.id === selected)));
  const input = useRef<HTMLTextAreaElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const forget = () => {
    const ui = useUiStore.getState();
    ui.setDraft(draftKey, '');
    ui.setDraft(draftKey + '/model', '');
  };
  const cancel = () => { forget(); close(); };
  const outside = () => {
    if (text === active[field] && (!question || pick === (active.model ?? ''))) forget();
    close();
  };
  const nestedPicker = (target: EventTarget | null) => target instanceof Element &&
    !!target.closest('[data-model-picker-panel],[data-node-model-picker],[data-question-tools-popup]');
  const boundary = useInlineEditDismiss({ ref: host, active: !busy, onOutside: outside, onCancel: cancel, restoreFocus: false,
    ignoreOutside: event => nestedPicker(event.target), ignoreFocusOutside: nestedPicker });
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, [draftKey]);
  const submit = async () => {
    if (!canSubmit) return;
    if (question) {
      if (!selected || !await sendTodoMessage({ id, question: text, turnId: turn.id, scope: active.scope, target: active.command, model: selected, draftKey })) return;
    } else if (text.trim() !== active.answer) {
      changeTodo(id, doc => recordAnswer(doc, { ...active, id: generateId(), answer: text.trim(), edited: true,
        figures: active.figures && retainedFigures(active.figures, text) }, turn.id));
    }
    forget();
    close();
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event) || event.key !== 'Enter' || (question ? event.shiftKey : !(event.ctrlKey || event.metaKey))) return;
    event.preventDefault();
    void submit();
  };
  return <div ref={host} {...boundary} data-chat-editor={field} data-cursor="neutral"
    data-editor-frame="composer" className={'todo-editor' + (question ? ' node-question-composer question-composer' : '')}>
    <textarea data-editor="embedded" ref={input} data-command-edit={question || undefined} data-answer-edit={!question || undefined}
      value={text} onChange={event => setText(event.target.value)} readOnly={busy} onKeyDown={onKey}
      className="nowheel" rows={Math.min(8, Math.max(3, text.split('\n').length + Math.floor(text.length / 25)))}
      aria-label={t(question ? 'todo.question' : 'todo.answer')} />
    {question ? <QuestionComposerBar surface="canvas" canResend nodeId={id} onSubmit={() => void submit()}
      onCancel={busy ? undefined : cancel} disabled={!canSubmit}
      messagePicker={busy ? <span role="status">{t('todo.thinking')}</span>
        : <TodoModel models={models} model={selected} select={setPick} />}
      bubble={<button type="button" data-show-question-bubble aria-label={t('question.showBubble')}
        className="question-presentation-action nodrag nopan" data-tooltip={t('question.showBubble')} data-tooltip-icon-only
        disabled={busy} onMouseDown={event => event.preventDefault()} onClick={() => close(true)}>
        <MessageCircle size={16} strokeWidth={1.75} /></button>} />
      : <div className="editor-actions todo-editor-actions">
        <button type="button" data-editor-action="cancel" data-edit-cancel onClick={cancel}>{t('common.cancel')}</button>
        <button type="button" data-editor-action="save" data-save-text="reply" disabled={!canSubmit} onClick={() => void submit()}>{t('common.save')}</button>
      </div>}
  </div>;
}

function TodoEntry(props: EntryProps & { number: number; editing?: Field; setEditing: (field?: Field) => void }) {
  const { id, turn, doc, model, editing, setEditing, busy, loading } = props;
  const t = useT();
  const project = useProjects(s => s.activeId);
  const active = turn.versions[turn.index];
  const attribution = [active.model && describeModel(active.model), active.edited && t('todo.edited')].filter(Boolean).join(' · ');
  const key = (field: Field) => nodeDraftKey('todo-' + field, project, id, active.id);
  const draft = useUiStore(state => state.drafts[key('question')]);
  const answerDraft = useUiStore(state => state.drafts[key('answer')]);
  const [preview, setPreview] = useState(false);
  const article = useRef<HTMLElement>(null);
  const present = useContext(TodoPresentation);
  const edit = (field: Field) => { if (!busy && !isViewerMode) { setPreview(false); setEditing(field); } };
  const changeVersion = (index: number) => present(d => ({ ...d,
    turns: d.turns.map(row => row.id === turn.id ? { ...row, index } : row) }));
  const editor = (field: Field) => <TurnEditor key={key(field)} {...props} field={field} draftKey={key(field)}
    close={show => {
      const focused = article.current?.contains(document.activeElement);
      setPreview(!!show); setEditing();
      if (focused) requestAnimationFrame(() => article.current?.querySelector<HTMLButtonElement>(
        field === 'question' ? '[data-edit-question]' : '[data-edit-response]')?.focus({ preventScroll: true }));
    }} />;
  const questionDraft = draft !== undefined && preview ? { text: draft, label: t('todo.draft') } : undefined;
  return <article className="todo-turn" ref={article} data-turn-number={props.number} data-turn-id={turn.id}>
    {editing === 'question' ? editor('question') : <>
      {active.commandLabel && <div className="todo-command-caption text-control text-ink-muted" data-request-label>
        <ListChecks size={14} />{active.commandLabel}
      </div>}
      <div data-command-bubble className="todo-question">
        {renderQuestionBubble({ text: active.question, canvas: true, diagrams: 'render',
          draft: questionDraft, onDoubleClick: () => edit('question') })}
      </div>
      <div className="todo-row todo-wrap todo-message-actions">
        {draft !== undefined && <button type="button" className="todo-action" data-resume-command onClick={() => edit('question')}>{t('todo.resume')}</button>}
        {!isViewerMode && <TodoIcon label={t('todo.question')} data-edit-question disabled={busy} onClick={() => edit('question')}><Pencil size={14} /></TodoIcon>}
        <MessageCopyButton kind="question" text={questionDraft?.text ?? active.question} />
      </div>
    </>}
    {editing === 'answer' ? editor('answer') : <>
      {active.reasoning && <ReasoningDisclosure text={active.reasoning} figures={active.reasoningFigures} />}
      <div data-model-answer className="todo-answer markdown-body">
        <AnswerMarkdown text={active.answer} figures={active.figures} />
      </div>
      <div className="todo-row todo-wrap todo-message-actions" data-answer-actions>
        {attribution && <span className="todo-attribution text-meta text-ink-muted truncate" data-answer-model={active.model}
          data-tooltip={attribution} data-tooltip-overflow>
          {attribution}
        </span>}
        {outdatedAnswer(doc, turn) && <span className="text-meta text-ink-muted" data-context-changed>{t('todo.stale')}</span>}
        {turn.versions.length > 1 && <div className="todo-row text-meta" data-turn-versions>
          <TodoIcon label={t('todo.prev')} data-old-version disabled={busy || turn.index === 0} onClick={() => changeVersion(turn.index - 1)}>
            <ChevronLeft size={14} /></TodoIcon>
          {turn.index + 1}/{turn.versions.length}
          <TodoIcon label={t('todo.next')} data-new-version disabled={busy || turn.index === turn.versions.length - 1} onClick={() => changeVersion(turn.index + 1)}>
            <ChevronRight size={14} /></TodoIcon>
        </div>}
        {!isViewerMode && <TodoIcon label={t('todo.retry')} data-retry-turn disabled={busy || loading || !model} onClick={() => {
          if (model) void sendTodoMessage({ id, model, turnId: turn.id, scope: active.scope, target: active.command, question: active.question });
        }}><RefreshCw size={14} /></TodoIcon>}
        <MessageCopyButton kind="response" text={active.answer} />
        {!isViewerMode && <TodoIcon label={t('todo.answer')} data-edit-response disabled={busy} onClick={() => edit('answer')}><Pencil size={14} /></TodoIcon>}
        {answerDraft !== undefined && <button type="button" className="todo-action" data-resume-answer onClick={() => edit('answer')}>{t('todo.resume')}</button>}
      </div>
    </>}
  </article>;
}

// The rest of the list and its editors do not subscribe to token updates.
export function TodoReplyProgress({ progress }: { progress: StoreApi<StructuredReply> }) {
  const live = useStore(progress);
  const body = answerWithFigures(live, live.text.trim());
  return <>
    {live.reasoning && <AnswerProgress compact data={{ reasoning: live.reasoning, liveResponseMedia: live }} />}
    {body && <div className="todo-answer markdown-body" data-todo-stream>
      <AnswerMarkdown text={body} figures={live.figures} streaming />
    </div>}
  </>;
}

export default function TodoDialogue({ id, doc, data, exitMode, execution, target }: ConversationProps & {
  execution: TodoExecution;
  target?: TodoTarget;
  exitMode: () => void;
}) {
  const t = useT();
  const project = useProjects(s => s.activeId);
  const operation = todoOperation(target);
  const targetKey = target && (target.kind === 'list' ? operation ?? 'list' : target.kind + '/' + target.id);
  const key = targetKey ? nodeDraftKey('todo-instruction', project, id, targetKey) : nodeDraftKey('todo-compose', project, id);
  const [draft, setDraft] = useSessionDraft(key);
  const [edit, setEdit] = useState<{ id: string; field: Field }>();
  const [focused, setFocused] = useState(false);
  const [settings, setSettings] = useState<{ target?: TodoTarget }>();
  const leaveCommand = () => { setSettings(undefined); exitMode(); };
  const section = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), composer = useRef<HTMLDivElement>(null);
  const boundary = useInlineEditDismiss({ active: focused && !edit, ref: composer, restoreFocus: false,
    onOutside: () => setFocused(false), onCancel: () => { setFocused(false); input.current?.blur(); if (target) leaveCommand(); } });
  const { model, models, selected, loading, waiting } = execution;
  const missingBody = !!draft && data.attachments.some(file =>
    !file.transcript?.length && !(file.editedText ?? file.extractedText)?.trim());
  const closed = doc.folded?.includes('talk');
  const inspecting = !!settings && settings.target === target && !closed;
  const groups = workingTodoGroups(doc, data.attachments.map(file => file.id));
  const row = todoTargetRow(groups, target);
  const canTarget = !target || canReviseTodo(groups, target);
  const revising = operation ? operation === 'modify' : !!groups.length;
  const emptyRevision = target?.kind === 'list' && revising && !canTarget;
  const targetName = !canTarget && !emptyRevision ? t('todo.targetMissing') : target?.kind === 'item'
    ? fmt(t('todo.itemScope'), { title: row?.title ?? '' }) : target?.kind === 'group'
      ? fmt(t('todo.groupScope'), { title: row?.title || t('todo.ungrouped') })
      : t(!revising ? 'todo.createList' : groups === doc.draft?.groups ? 'todo.reviseDraft' : 'todo.reviseList');
  useDismissableLayer({ open: inspecting, refs: [section], onDismiss: () => setSettings(undefined),
    dismissOnOutside: false, restoreFocus: false });
  const count = doc.turns.length;
  const last = useRef(count);
  const atEnd = useRef(true);
  const sending = waiting?.mode === 'chat' && !waiting.turnId;
  const updateEdge = (el: HTMLDivElement) => {
    if (!el.clientHeight) return;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
    if (atEnd.current) delete el.dataset.moreBelow;
    else el.dataset.moreBelow = 'true';
  };
  const scrollToEnd = () => { if (log.current) log.current.scrollTop = log.current.scrollHeight; };
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || closed || inspecting) return;
    if (edit) el.querySelector('[data-chat-editor]')?.scrollIntoView({ block: 'nearest' });
    else if (count > last.current || sending) atEnd.current = true;
    last.current = count;
    const sync = () => {
      if (atEnd.current && !edit) scrollToEnd();
      updateEdge(el);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [count, edit, sending, closed, inspecting]);
  useLayoutEffect(() => {
    if (target && !closed && !inspecting && !edit) {
      if (atEnd.current) scrollToEnd();
      input.current?.focus({ preventScroll: true });
      composer.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [target, closed, inspecting, edit]);
  const canSend = !!draft.trim() && !loading && !waiting && !!model;
  const hasContext = !!draft.trim() || !!data.attachments.length || !!groups.length || !!earlierAnswers(doc, []).length;
  const canRequest = canTarget && hasContext && !loading && !waiting && !!model;
  const generate = async () => {
    if (!model || !canRequest) return;
    const instruction = draft.trim();
    const saved = await generateTodoList(id, model, { instruction, target });
    if (!saved) return;
    if (instruction && useUiStore.getState().drafts[key] === draft) setDraft('');
    if (target) leaveCommand();
  };
  const submit = async () => {
    if (target) return generate();
    if (canSend && model) await sendTodoMessage({ id, model, question: draft, draftKey: key });
  };
  return <section ref={section} className={'todo-chat' + (closed ? ' is-closed' : '')} aria-label={t('todo.talk')}>
    <TodoBar doc={doc} pane="talk">
      <TodoIcon label={t('todo.settings')} aria-pressed={inspecting} data-todo-settings onClick={() => {
        if (closed) changeTodo(id, d => ({ ...d, folded: d.folded?.filter(k => k !== 'talk') }));
        setSettings(inspecting ? undefined : { target });
      }}><Settings size={16} strokeWidth={1.75} /></TodoIcon>
    </TodoBar>
    {inspecting && <TodoSettings id={id} data={data} doc={doc}
      instruction={target ? draft : undefined} target={target} close={() => setSettings(undefined)} />}
    {!closed && <div className="todo-chat-content" hidden={inspecting}>
      {(!!count || sending) && <div className="todo-scroll todo-history" data-chat-log ref={log} tabIndex={0} data-cursor="neutral"
        onScroll={({ currentTarget }) => updateEdge(currentTarget)}>
        <div>
          {doc.turns.map((turn, i) => <TodoEntry key={turn.id} id={id} data={data} turn={turn} doc={doc} number={i + 1}
            model={model} models={models} loading={loading} busy={!!waiting} editing={edit?.id === turn.id ? edit.field : undefined}
            setEditing={field => setEdit(field ? { id: turn.id, field } : undefined)} />)}
          {sending && <div className="todo-question">{renderQuestionBubble({ text: waiting.question, canvas: true, diagrams: 'render' })}</div>}
          {waiting?.progress && <TodoReplyProgress progress={waiting.progress} />}
        </div>
      </div>}
      {waiting?.mode === 'chat' && <div className="todo-row todo-note" role="status">{t('todo.thinking')}
        <TodoIcon label={t('actions.stop')} data-stop-message onClick={() => waiting.controller.abort()}><Square size={13} /></TodoIcon></div>}
      {!edit && !isViewerMode && <div className="todo-composer" ref={composer} {...boundary} data-cursor="neutral">
        <div data-editor-frame="composer" className="todo-input" data-todo-instruction={target?.kind} data-list-mode={operation}>
          {target && <div className="todo-instruction-label text-control">
            <ListChecks size={16} />
            <span className="truncate" data-tooltip={targetName} data-tooltip-overflow>{targetName}</span>
            <TodoIcon label={t('todo.returnToTalk')} data-cancel-instruction disabled={!!waiting} onClick={leaveCommand}>
              <X size={15} />
            </TodoIcon>
          </div>}
          <textarea data-editor="embedded" ref={input} rows={target || !count ? 2 : 1} data-message aria-label={target ? targetName : t('todo.talk')} className="nowheel"
            placeholder={t(target ? revising ? 'todo.editInstruction' : 'todo.createInstruction'
              : count ? 'todo.talkOrRevise' : 'todo.ask')}
            value={sending ? '' : draft}
            readOnly={waiting?.mode === 'chat' || (!!target && !!waiting)} onChange={event => setDraft(event.target.value)} onFocus={() => setFocused(true)}
            onKeyDown={event => {
              if (isImeComposing(event) || event.key !== 'Enter' || event.shiftKey || (target && !event.metaKey && !event.ctrlKey)) return;
              event.preventDefault(); void submit();
            }} />
          <div className="todo-row">
            <TodoModel model={selected} models={models} select={value => changeTodo(id, d => ({ ...d, model: value }))} />
            {target ? <button type="button" data-submit-instruction data-button="primary" disabled={!canRequest}
              onClick={() => void submit()}>{t(revising ? 'todo.previewChanges' : 'todo.generateDraft')}</button> :
              <button data-button="primary" data-icon-only className="shape-circle" type="button" aria-label={t('common.send')} data-send-message disabled={!canSend}
                data-tooltip={t('common.send')} data-tooltip-icon-only onClick={() => void submit()}><Send size={16} /></button>}
          </div>
        </div>
        {target && !waiting && (emptyRevision || !model || !hasContext || missingBody) && <p className="todo-note" role="status">
          {t(emptyRevision ? 'todo.emptyRevision' : !model ? 'todo.missingModel' : missingBody ? 'todo.dataMissing' : 'todo.needContext')}</p>}
        {!target && draft && !waiting && <p className="todo-note">{!model ? t('todo.missingModel')
          : t(missingBody ? 'todo.dataMissing' : data.attachments.length ? 'todo.sources' : 'todo.noSources')}</p>}
      </div>}
    </div>}
  </section>;
}
