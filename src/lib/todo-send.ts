import { create, createStore, type StoreApi } from 'zustand';
import { planModelId } from '../../runtime/api-model-sources.mjs';
import { generateId } from '../utils';
import { t } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { llmCallAnswered, llmCallStream, type ContextMessage } from './api';
import { answerWithFigures, updateStructuredReply, type StructuredReply } from './answer-assets';
import type { Attachment } from '../types';
import { toast, useUiStore } from './ui-store';
import { changeTodo } from './todo-canvas';
import { canReviseTodo, earlierAnswers, emptyTodo, listAnswers, recordAnswer, sameSources, saveTodoDraft, todoTargetRow,
  todoOperation, workingTodoGroups, type TodoOperation, type TodoTarget } from './todo';
import { readTodoAnswer, todoMessages, type TodoListRequest, type TodoRequest } from './todo-dialogue';
import { isViewerMode } from './viewer-mode';
import { nodeFilesPending, useNodeFilesPending } from './node-file-import';
import { availableExecutionModels, useModels } from './use-models';

interface Pending {
  mode: TodoRequest['mode'];
  operation?: TodoOperation;
  question: string;
  turnId?: string;
  controller: AbortController;
  progress?: StoreApi<StructuredReply>;
}
export const useTodoRequests = create<Record<string, Pending | undefined>>(() => ({}));
export const todoKey = (project: string | null, nodeId: string) => 'todo/' + JSON.stringify([project, nodeId]);

export function useTodoExecution(id: string, preferred?: string) {
  const project = useProjects(s => s.activeId);
  const catalog = useModels(!isViewerMode);
  const models = availableExecutionModels(catalog, 'api');
  const global = useUiStore(s => s.selectedModel);
  const selected = preferred || models.find(m => m.id === global)?.id
    || models.find(m => m.id === catalog?.default)?.id || models[0]?.id;
  const model = models.find(m => m.id === selected)?.id;
  const loading = useNodeFilesPending(id);
  const waiting = useTodoRequests(state => state[todoKey(project, id)]);
  return { models, selected, model, loading, waiting };
}

export type TodoExecution = ReturnType<typeof useTodoExecution>;

// Keep the last exchange in memory only, without copying private excerpts into the saved graph.
interface Exchange { files: string[]; messages: ContextMessage[]; text: string }
const exchanges = new Map<string, Exchange>();
export function recentExchange(key: string, files: Attachment[]) {
  const entry = exchanges.get(key);
  if (entry?.files.every(id => files.some(file => file.id === id))) return entry;
}

interface Request {
  id: string;
  turnId?: string;
  model: string;
  scope?: string;
  target?: TodoTarget;
  question: string;
  draftKey?: string;
}

export function sendTodoMessage({ id, model, draftKey, ...params }: Request) {
  return executeTodo(id, model, { ...params, mode: 'chat' }, draftKey);
}

export function generateTodoList(id: string, model: string, options: Omit<TodoListRequest, 'mode'> = {}) {
  return executeTodo(id, model, { mode: 'list', ...options });
}

/** Only a turn that will appear in the dialogue needs a live presentation.
 * Keep the structured output outside the document until final validation. */
async function streamTodoReply(messages: ContextMessage[], selected: string, signal: AbortSignal, progress: StoreApi<StructuredReply>) {
  const id = planModelId(selected, 'api') ?? selected;
  let model = id, complete = false;
  const update = (change: Partial<StructuredReply>) => {
    if (!signal.aborted) progress.setState(value => updateStructuredReply(value, change));
  };
  const text = await llmCallStream(messages, (_, full) => {
    // Never display a partial object or fenced proposal as chat text.
    const visible = /^\s*(?:\{|`{1,3}(?:json\b|\s*(?:\{|$)))/i.test(full) ? '' : full;
    if (visible !== progress.getState().text) update({ text: visible });
  }, signal, undefined, {
    separateFigures: true, onMedia: update,
    onReasoning: (_, reasoning) => update({ reasoning }),
    onModelResolved: name => { model = name; },
    onRunCompleted: () => { complete = true; },
  }, { explicitContextOnly: true, web: false, scholar: false, mcp: false }, id);
  signal.throwIfAborted();
  if (!complete) throw Error('Incomplete conversation');
  return { text, model };
}

/** No model side effects on mount, file selection, preview, undo, or dismissal. */
async function executeTodo(id: string, model: string, request: TodoRequest, draftKey?: string) {
  const { turnId, question, scope } = request.mode === 'chat' ? request : { question: '', turnId: undefined, scope: undefined };
  const project = useProjects.getState().activeId;
  const key = todoKey(project, id);
  if (isViewerMode || useProjects.getState().switching || useTodoRequests.getState()[key] ||
    (request.mode === 'chat' && !question.trim()) || !model || nodeFilesPending(id)) return false;
  const current = () => useStore.getState().nodes.find(node => node.id === id && node.data.stepKind === 'todo');
  const initial = current()?.data;
  if (!initial) return false;
  const doc = initial.todo ?? emptyTodo();
  if (request.mode === 'list') {
    const history = listAnswers(doc, initial.attachments.map(file => file.id), request.throughId);
    if (!initial.attachments.length && !doc.groups.length && !history.length && !request.instruction?.trim()) return false;
    if (request.throughId) {
      const target = doc.turns.find(turn => turn.id === request.throughId);
      if (!target || history.at(-1)?.id !== target.versions[target.index].id) return false;
    }
  }
  const prior = doc.turns.find(turn => turn.id === turnId);
  if (turnId && !prior) return false;
  const files = initial.attachments.map(file => file.id);
  const base = workingTodoGroups(doc, files);
  if (request.target && !canReviseTodo(base, request.target)) {
    toast('info', t('todo.changed'));
    return false;
  }
  const controller = new AbortController();
  const instruction = request.mode === 'list' ? request.instruction?.trim() : question.trim();
  const logTurn = request.mode === 'chat' || (!!request.target && !!instruction);
  const progress = logTurn ? createStore<StructuredReply>(() => ({ text: '' })) : undefined;
  useTodoRequests.setState({ [key]: { mode: request.mode, operation: todoOperation(request.target), question, turnId, controller, progress } });
  const sameProject = () => useProjects.getState().activeId === project && !useProjects.getState().switching;
  const unsubscribe = useProjects.subscribe(() => { if (!sameProject()) controller.abort(); });
  const unwatch = useStore.subscribe(state => {
    if (!state.nodes.some(n => n.id === id && n.data.stepKind === 'todo')) controller.abort();
  });
  try {
    const { messages, parents } = todoMessages(id, initial, doc, request);
    const result = progress
      ? await streamTodoReply(messages, model, controller.signal, progress)
      : await llmCallAnswered(messages, undefined, model, { signal: controller.signal });
    controller.signal.throwIfAborted();
    const data = current()?.data;
    if (!data || !sameProject()) return false;
    const latest = data.todo ?? emptyTodo();
    const history = request.mode === 'list' ? listAnswers(latest, files, request.throughId) : earlierAnswers(latest, files, turnId);
    const previous = latest.turns.find(turn => turn.id === turnId);
    if ((request.mode === 'list' && (latest.revision !== doc.revision || latest.draft !== doc.draft)) ||
      !sameSources(files, data.attachments.map(file => file.id)) || history.length !== parents.length ||
      parents.some((value, i) => history[i].id !== value) ||
      prior?.versions[prior.index]?.id !== previous?.versions[previous.index]?.id) {
      toast('info', t('todo.changed'));
      return false;
    }
    const media = progress?.getState();
    const reply = !result.text.trim() && media?.figures?.length
      ? { answer: '' } : readTodoAnswer(result.text, initial.attachments, doc, request);
    const proposal = reply.proposal;
    if (reply.invalid || (!proposal && !logTurn)) {
      toast('info', t(reply.outOfScope ? 'todo.outOfScope' : reply.invalid ? 'todo.unknown' : 'todo.noPlan'));
      return false;
    }
    if (proposal && (latest.revision !== doc.revision || latest.draft !== doc.draft)) {
      toast('info', t('todo.changed'));
      return false;
    }
    const command = request.target;
    const row = todoTargetRow(base, command);
    const commandLabel = command && (row?.title || t(todoOperation(command) === 'generate' || !base.length
      ? 'todo.createList' : base === doc.draft?.groups ? 'todo.reviseDraft' : 'todo.reviseList'));
    const answerId = generateId();
    const saved = changeTodo(id, value => {
      const next = logTurn ? recordAnswer(value, {
        id: answerId, question: instruction || question.trim(), model: result.model ?? model,
        answer: media ? answerWithFigures({ ...media, text: result.text }, reply.answer).trim() : reply.answer,
        figures: media?.figures, reasoning: media?.reasoning, reasoningFigures: media?.reasoningFigures,
        files, parents, scope, command, commandLabel,
      }, turnId) : value;
      if (!proposal) return next;
      const throughId = request.mode === 'list' ? request.throughId : turnId;
      return saveTodoDraft(next, {
        ...proposal, id: generateId(), files, parents: logTurn ? [...parents, answerId] : parents,
        throughId: throughId !== next.turns.at(-1)?.id ? throughId : undefined,
      });
    });
    if (saved && proposal) {
      exchanges.delete(key);
      if (exchanges.size >= 8) exchanges.delete(exchanges.keys().next().value!);
      exchanges.set(key, { files, messages, text: result.text });
    }
    const ui = useUiStore.getState();
    if (saved && draftKey && ui.drafts[draftKey]?.trim() === question.trim()) ui.setDraft(draftKey, '');
    return saved;
  } catch {
    if (sameProject() && current()) {
      toast(controller.signal.aborted ? 'info' : 'error', t(controller.signal.aborted ? 'todo.stopped' : request.mode === 'list' ? 'todo.noPlan' : 'todo.error'));
    }
    return false;
  } finally {
    unsubscribe();
    unwatch();
    useTodoRequests.setState({ [key]: undefined });
  }
}
