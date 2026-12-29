import type { AgentTurnOptions, ThoughtData } from '../types';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import { codexVersionThreadIds } from './codex-thread-link';
import { isLocalChat, planModelId } from '../../runtime/api-model-sources.mjs';

/** Other agent runtimes, including imported sessions, are identified by the model's runtime prefix. */
export type NodeExecutionKind = 'api' | 'codex' | 'legacy-agent';
type NodeData = Partial<ThoughtData> | undefined;
type ModelChoice = { id: string; efforts?: readonly string[]; supportsFast?: boolean };

export interface QuestionExecutionSelection {
  model: string | undefined;
  agentOptions?: AgentTurnOptions;
}

export function isStoppedPlaceholder(text?: string): boolean {
  return text === en['node.stoppedPlaceholder'] || text === zh['node.stoppedPlaceholder'];
}

export function isInterruptedResponse(data: Partial<ThoughtData>, index = data.responseIndex ?? -1): boolean {
  const recorded = data.interruptedResponses?.[index];
  if (typeof recorded === 'boolean') return recorded;
  // Older versions recorded the empty-stop message or a native turn event.
  // An interrupted tool alone does not determine how the turn ended.
  return isStoppedPlaceholder(data.responses?.[index])
    || !!data.agentActivities?.[index]?.some(entry => entry.sourceType === 'turn' && entry.status === 'interrupted');
}

const runtimePrefix = (model?: string | null): string | undefined => {
  if (!model) return undefined;
  return ['codex/', 'copilot/', 'pi/', 'claude/', 'harness/', 'dsh/'].find(prefix => model.startsWith(prefix));
};

const sourcePrefix = (data: NodeData): string | undefined => {
  const runtime = data?.agentSession?.runtime ?? data?.importSource?.runner;
  return runtime === 'codex' ? 'codex/' : runtime === 'copilot' ? 'copilot/' : runtime === 'pi' ? 'pi/'
    : runtime === 'claude-code' ? 'claude/' : runtime === 'dsh' ? 'dsh/' : undefined;
};

/** Session metadata is captured for the latest agent answer. Older Claude
 * answers and replacements from another model have no matching fork marker. */
export function displayedAgentContinuation(data: ThoughtData): 'forked' | 'same' | undefined {
  if (!data.agentSession?.continued) return undefined;
  if (data.agentSession.runtime === 'claude-code') {
    const model = data.generatedBy?.[data.responseIndex];
    if (data.responseIndex !== data.responses.length - 1 || (model && !model.startsWith('claude/'))) return undefined;
  }
  return data.agentSession.forked ? 'forked' : 'same';
}

export function modelExecutionKind(model?: string | null): NodeExecutionKind {
  const prefix = runtimePrefix(model);
  return prefix === 'codex/' ? 'codex' : prefix ? 'legacy-agent' : 'api';
}

/** Trust only the displayed version. A pin or the latest session can belong to a different turn. */
export function recordedAnswerModel(data: Partial<ThoughtData>) {
  const index = data.responseIndex ?? 0;
  if (data.isLoading || data.insertedAnswers?.[index] || (!data.response && !data.responses?.length)) return;
  const model = data.generatedBy?.[index];
  if (!model) return;
  const effort = data.generatedEfforts?.[index]?.trim();
  return { model, effort };
}

/** Explicit node intent outranks its last run's provenance and the global picker. */
export function nodeExecutionKind(data: NodeData): NodeExecutionKind {
  if (data?.executionKind === 'api' || data?.executionKind === 'codex') return data.executionKind;
  if (data?.model) return modelExecutionKind(data.model);
  const prefix = sourcePrefix(data);
  if (prefix) return prefix === 'codex/' ? 'codex' : 'legacy-agent';
  return modelExecutionKind(data?.generatedBy?.[data.responseIndex ?? 0]);
}

export function modelMatchesExecution(model: string | null | undefined, kind: NodeExecutionKind): boolean {
  return !!model && modelExecutionKind(model) === kind;
}

/** Resolve only within the chosen execution lane. An API node never inherits an agent model. */
export function resolveNodeModel(data: NodeData, globalModel?: string | null, models: readonly ModelChoice[] = []): string | undefined {
  const kind = nodeExecutionKind(data);
  if (modelMatchesExecution(data?.model, kind)) return data!.model;
  if (kind === 'legacy-agent') {
    const prefix = sourcePrefix(data) ?? runtimePrefix(data?.generatedBy?.[data.responseIndex ?? 0]);
    const previous = data?.generatedBy?.[data.responseIndex ?? 0];
    if (previous && (!prefix || previous.startsWith(prefix))) return previous;
    if (globalModel && runtimePrefix(globalModel) && (!prefix || globalModel.startsWith(prefix))) return globalModel;
    return prefix ? `${prefix}${prefix === 'claude/' ? 'claude-code/' : prefix}default` : undefined;
  }
  if (modelMatchesExecution(globalModel, kind)) return globalModel ?? undefined;
  return planModelId(globalModel, kind) ?? models.find(model => modelMatchesExecution(model.id, kind) && !isLocalChat(model.id) && !planModelId(model.id, kind))?.id
    ?? (kind === 'codex' ? 'codex/codex/default' : undefined);
}

export function supportedAgentOptions(
  options: AgentTurnOptions | undefined,
  model: { efforts?: readonly string[]; supportsFast?: boolean } | undefined,
): AgentTurnOptions | undefined {
  if (!options || !model) return options;
  const effort = options.effort === '' || (options.effort && model.efforts?.includes(options.effort)) ? options.effort : undefined;
  const fast = model.supportsFast ? options.fast : undefined;
  return effort !== undefined || fast !== undefined ? { effort, fast } : undefined;
}

/** Resolve a question's proposed execution settings without changing the node. */
export function questionExecutionPatch(
  data: Partial<ThoughtData>, selection: QuestionExecutionSelection, globalModel?: string | null,
  models: readonly ModelChoice[] = [],
): Pick<ThoughtData, 'model' | 'executionKind' | 'agentOptions' | 'agentSession'> {
  const { model, agentOptions } = selection;
  const previousKind = nodeExecutionKind(data);
  const kind = model ? modelExecutionKind(model) : previousKind;
  const effectiveModel = kind === 'legacy-agent' ? model : resolveNodeModel({ ...data, model, executionKind: kind }, globalModel, models);
  const prefix = runtimePrefix(effectiveModel);
  const localAgent = kind === 'codex' || prefix === 'copilot/' || prefix === 'pi/' || prefix === 'claude/';
  const choice = models.find(item => item.id === effectiveModel);
  const sameRuntime = !model || !data.agentSession || runtimePrefix(model) === sourcePrefix({ agentSession: data.agentSession });
  return {
    model,
    executionKind: kind === 'legacy-agent' ? undefined : kind,
    agentOptions: localAgent || choice?.efforts?.length ? supportedAgentOptions(agentOptions, choice) : undefined,
    agentSession: kind === previousKind && sameRuntime ? data.agentSession : undefined,
  };
}

/** Freeze legacy node-wide provenance against the old wording before a new run can replace it. */
export function withQuestionExecution(
  data: ThoughtData, selection: QuestionExecutionSelection, globalModel?: string | null, models?: readonly ModelChoice[],
): ThoughtData {
  const threadIds = codexVersionThreadIds(data);
  const native = !data.codexHistories && data.agentSession?.nativeHistory;
  // A legacy session describes a specific turn. A later identical wording can have a different answer.
  const nativeIndex = native ? data.responses.reduce((found, answer, i) =>
    native.response === answer && native.question === (data.questions?.[i] ?? data.question) ? i : found, -1) : -1;
  const patch = questionExecutionPatch(data, selection, globalModel, models);
  const droppedSession = !patch.agentSession && data.agentSession?.sessionId;
  return {
    ...data, ...patch,
    ...(droppedSession && { previousAgentSessions: [...new Set([...(data.previousAgentSessions ?? []), droppedSession])] }),
    ...(threadIds ? { codexThreadIds: threadIds } : {}),
    ...(native && nativeIndex >= 0 ? { codexHistories: data.responses.map((_, i) => i === nativeIndex ? native : null) } : {}),
  };
}

/** New roots snapshot the global execution type; children preserve their parent's type. */
export function inheritedNodeExecution(data: NodeData, globalModel?: string | null): Pick<ThoughtData, 'executionKind' | 'model'> {
  const kind = data ? nodeExecutionKind(data) : modelExecutionKind(globalModel);
  const executionKind = kind === 'legacy-agent' ? undefined : kind;
  const source = data ?? { model: globalModel ?? undefined, executionKind };
  return { executionKind, model: resolveNodeModel(source, globalModel) };
}
