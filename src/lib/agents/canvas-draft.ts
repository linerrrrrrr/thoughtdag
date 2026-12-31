import { isLocalChat, localCodexModelId, planModelId } from '../../../runtime/api-model-sources.mjs';
import type { CanvasStore } from '../../store/canvas-sessions';
import type { ThoughtData, ThoughtNode } from '../../types';
import { generateId } from '../../utils';
import { defaultModelId, groupBySource, modelEffort, modelFast } from '../model-sources';
import { isInterruptedResponse, modelExecutionKind, questionExecutionPatch, resolveNodeModel, supportedAgentOptions } from '../node-execution';
import { buildQuestionDraft } from '../question-draft';
import { useUiStore } from '../ui-store';
import { draftExecutionModels, ensureAgentsFresh, getCachedModels, getModelsOnce, storedSourceModels } from '../use-models';

export async function loadDraftModels(kind: unknown) {
  if (kind === 'api' || kind === 'chat' || kind === undefined) await getModelsOnce();
  if (kind !== 'api') await ensureAgentsFresh();
}

export function dialogueKind(id: string) {
  return modelExecutionKind(id) === 'api' ? 'chat' : 'agent';
}

export function dialogueStatus(data: ThoughtData) {
  if (data.isLoading) return data.pendingApprovals?.some(a => !a.answered) ? 'awaiting_approval' : 'running';
  const current = data.promptLatestRun;
  const status = current && current.versionKey === data.promptVersions?.[data.responseIndex] ? current.status : undefined;
  if (data.generationFailed || status === 'failed') return 'failed';
  if (status === 'stopped' || isInterruptedResponse(data)) return 'interrupted';
  if (data.responseIndex >= 0 && data.responses[data.responseIndex] !== undefined) return 'completed';
  return data.initialDraftText !== undefined ? 'draft' : 'empty';
}

export function finishedDialogue(data: ThoughtData) {
  return !data.stepKind && dialogueStatus(data) === 'completed';
}

/** Share the editor's catalog and preference order without changing its selection. */
export function draftCatalog(kind: unknown) {
  if (kind !== 'chat' && kind !== 'agent' && kind !== 'codex-chat' && kind !== 'codex' && kind !== 'api') {
    throw new Error('Choose draft kind chat or agent.');
  }
  const data = getCachedModels();
  const lane = kind === 'codex' || kind === 'agent' ? 'codex' : 'api';
  const choices = draftExecutionModels(data).filter(model => kind === 'chat' || kind === 'agent'
    ? dialogueKind(model.id) === kind : kind === 'codex-chat'
    ? isLocalChat(model.id)
    : !isLocalChat(model.id) && modelExecutionKind(model.id) === lane);
  const active = defaultModelId(data, useUiStore.getState().selectedModel);
  const paired = localCodexModelId(active, lane) ?? planModelId(active, lane);
  const remembered = storedSourceModels();
  const preferred = choices.find(model => model.id === active)
    ?? choices.find(model => model.id === paired)
    ?? groupBySource(choices).map(source => source.models.find(model => model.id === remembered[source.key])).find(Boolean)
    ?? choices.find(model => model.sourceDefault)
    ?? choices.find(model => model.id === data?.default)
    ?? choices[0];
  return { choices, defaultModel: preferred?.id ?? null };
}

export function draftModels(kind: unknown, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Supply a nonnegative integer offset.');
  const { choices, defaultModel } = draftCatalog(kind);
  const end = offset + 20;
  const items = choices.slice(offset, end);
  return { kind, models: items.map(model => model.id), defaultModel,
    options: items.map(model => ({
      id: model.id, kind: dialogueKind(model.id), runtime: isLocalChat(model.id) ? 'codex-chat'
        : modelExecutionKind(model.id) === 'api' ? 'api' : model.id.split('/')[0],
      efforts: model.efforts ?? [], defaultEffort: modelEffort(model, undefined, useUiStore.getState().agentEffortDefaults).inherited ?? null,
      supportsFast: !!model.supportsFast, defaultFast: modelFast(model), vision: !!model.vision,
    })),
    nextOffset: end < choices.length ? end : null };
}

type Options = { kind?: unknown; model?: unknown; effort?: unknown; fast?: unknown };

/** Do not silently change a requested model, effort or speed. Changing only
 * one setting keeps the others on the same model, including explicit false. */
export function draftSelection({ kind, model, effort, fast }: Options, previous?: ThoughtData) {
  if (model !== undefined && (typeof model !== 'string' || !model.trim())) throw new Error('Supply an exact model ID.');
  if (effort !== undefined && typeof effort !== 'string' || fast !== undefined && typeof fast !== 'boolean') throw new Error('Invalid execution options.');
  const old = previous && resolveNodeModel(previous, useUiStore.getState().selectedModel, getCachedModels()?.models);
  const requested = kind ?? (model ? dialogueKind(model) : old && dialogueKind(old));
  const { choices, defaultModel } = draftCatalog(requested);
  const id = model ?? (old && (!kind || kind === dialogueKind(old) || choices.some(m => m.id === old)) ? old : defaultModel);
  const choice = choices.find(m => m.id === id);
  if (!choice) throw new Error('Model unavailable for this kind. Choose an exact ID from canvas_models.');
  const saved = old === choice.id ? previous?.agentOptions : undefined;
  const options = { effort: effort ?? saved?.effort, fast: fast ?? saved?.fast };
  const agentOptions = supportedAgentOptions(options, choice);
  if (options.effort !== agentOptions?.effort || options.fast !== agentOptions?.fast) {
    throw new Error('Unsupported reasoning effort or speed. Check canvas_models for this exact ID.');
  }
  return { choices, selection: { model: choice.id, agentOptions } };
}

export function executionDetails(data: ThoughtData) {
  const models = getCachedModels()?.models;
  const model = resolveNodeModel(data, useUiStore.getState().selectedModel, models);
  const choice = models?.find(item => item.id === model);
  return { model, kind: model && dialogueKind(model),
    effort: modelEffort(choice, data.agentOptions, useUiStore.getState().agentEffortDefaults).effort ?? null,
    fast: modelFast(choice, data.agentOptions) };
}

/** Insert an unsent draft into the run's own store. Only an explicit inheritance
 * request creates a continuation edge. Position alone never changes context. */
export function insertCanvasDraft(args: Record<string, unknown>, store: CanvasStore, anchor: ThoughtNode,
  position: { x: number; y: number; width: number; height: number }): ThoughtNode {
  const { question = '', displayName = '', inherit = false } = args;
  if (typeof question !== 'string' || question.length > 16384) throw new Error('Supply draft text up to 16384 characters.');
  if (typeof displayName !== 'string' || displayName.length > 256) throw new Error('Supply displayName up to 256 characters.');
  if (typeof inherit !== 'boolean') throw new Error('inherit must be a boolean.');
  const { choices, selection } = draftSelection(args, inherit && !anchor.data.stepKind ? anchor.data : undefined);

  const state = store.getState();
  const { x, y, width } = position;
  const draft = buildQuestionDraft(state, { parentId: inherit ? anchor.id : undefined, position: { x, y } }, generateId());
  if (!draft) throw new Error('The requested context parent is unavailable.');
  const name = displayName.replace(/\s+/g, ' ').trim();
  const node: ThoughtNode = {
    ...draft.node, selected: false, width,
    data: {
      ...draft.node.data, ...questionExecutionPatch(draft.node.data, selection, undefined, choices),
      isEditing: false, questionEditor: undefined, initialDraftText: question,
      ...(name && { displayName: name }),
    },
  };
  state.pushHistory();
  store.setState({ nodes: [...state.nodes, node], ...(draft.edge && { edges: [...state.edges, draft.edge] }) });
  state.logEvent('insert-draft', node.id, { inherit, chars: question.length });
  state.pushHistory();
  return store.getState().nodes.find(item => item.id === node.id)!;
}
