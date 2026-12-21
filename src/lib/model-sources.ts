import { AGENT_PROVIDER, AGENT_RUNTIMES, LIVE_RUNTIMES, agentTarget, runtimeLabelOf } from './agents/agent-runtime';
import { preferredAgentEffort, type AgentEffortDefaults } from './agent-effort';
import type { ModelData, ModelInfo } from './use-models';
import type { AgentTurnOptions } from '../types';
import { isLocalChat, LOCAL_CHAT_PREFIX, parseApiConnectionModelId, planAccountLabel, planModel } from '../../runtime/api-model-sources.mjs';

/** Old canvases can carry an upstream model id from before connections had their own ids. */
export function catalogModel(models: readonly ModelInfo[], id?: string | null) {
  if (!id) return undefined;
  return models.find(model => model.id === id) ?? (isLocalChat(id) ? undefined
    : models.find(model => model.modelId === id && !planAccountLabel(model.id)));
}

export function defaultModelId(data: ModelData | null, selected: string | null) {
  if (isLocalChat(selected) || planAccountLabel(selected)) return selected;
  return catalogModel(data?.models ?? [], selected)?.id ?? data?.default ?? null;
}

/** Merge native scales without moving an intermediate level to the end when a model omits it. */
function addEffortLevels(levels: string[], offered: string[]) {
  let before = levels.length;
  for (let index = offered.length - 1; index >= 0; index--) {
    const level = offered[index];
    if (!level) continue;
    const existing = levels.indexOf(level);
    if (existing === -1) levels.splice(before, 0, level);
    else before = existing;
  }
}

export function agentEffortGroups(data: ModelData | null) {
  if (!data || typeof window === 'undefined' || !window.desktopAgents) return [];
  const connected = LIVE_RUNTIMES.filter(runtime => data.runtimes?.[runtime]?.installed);
  connected.sort((a, b) => Number(b === 'codex') - Number(a === 'codex'));
  return connected.map(runtime => {
    const levels: string[] = [];
    const byProvider = new Map<string, string[]>();
    for (const model of data.models) {
      if (model.provider !== AGENT_PROVIDER) continue;
      const target = agentTarget(model.id);
      if (target?.runtime !== runtime) continue;
      const sourceLevels = byProvider.get(target.provider) ?? [];
      addEffortLevels(sourceLevels, model.efforts ?? []);
      addEffortLevels(levels, model.efforts ?? []);
      byProvider.set(target.provider, sourceLevels);
    }
    const sources = Array.from(byProvider, ([provider, levels]) => ({ provider, levels }));
    return { runtime, label: AGENT_RUNTIMES[runtime].label, levels, sources };
  });
}

export function modelEffort(model: ModelInfo | undefined, options: AgentTurnOptions | undefined, defaults: AgentEffortDefaults) {
  const levels = model?.efforts ?? [];
  const defaultEffort = model?.defaultEffort;
  const target = model && agentTarget(model.id);
  const preference = target && preferredAgentEffort(defaults, target);
  const override = preference && levels.includes(preference) ? preference : undefined;
  const inherited = override ?? (defaultEffort && levels.includes(defaultEffort) ? defaultEffort : undefined);
  const requested = options?.effort && levels.includes(options.effort) ? options.effort : override;
  // Display the model's reported default, but let the runtime resolve it at dispatch.
  return { levels, inherited, effort: requested ?? inherited, requested };
}

export function modelFast(model: ModelInfo | undefined, options?: AgentTurnOptions): boolean {
  return !!model?.supportsFast && (options?.fast ?? model.defaultFast) === true;
}

interface ModelSource {
  key: string;
  label: string;
  detail?: string;
  agent: boolean;
  models: ModelInfo[];
}

export function groupBySource(models: ModelInfo[]) {
  const groups = new Map<string, ModelSource>();
  for (const model of models) {
    const agent = model.provider === AGENT_PROVIDER;
    const account = agent && planAccountLabel(model.id);
    const localChat = isLocalChat(model.id);
    const label = localChat ? 'Chat · Codex' : agent ? [runtimeLabelOf(model.id), account].filter(Boolean).join(' · ')
      : model.connectionName ? model.provider : model.sourceLabel || model.provider;
    const key = localChat ? 'chat/codex' : agent ? `agent/${account ? model.sourceId : label}` : `api/${model.sourceId || model.provider}`;
    const group = groups.get(key);
    if (group) group.models.push(model);
    else groups.set(key, { key, label, detail: model.connectionName, agent, models: [model] });
  }
  return Array.from(groups.values());
}

/** Format a UI label while keeping the runtime's routing ID intact. */
export function displayModelName(id: string, name?: string): string {
  if (isLocalChat(id)) return ['Codex', name || id.slice(LOCAL_CHAT_PREFIX.length)].join(' · ');
  const account = planAccountLabel(id);
  if (account) return [id.startsWith('codex/') && 'Agent', account, name && name !== id ? name : planModel(id)?.modelId].filter(Boolean).join(' · ');
  const target = agentTarget(id);
  if (target?.runtime !== 'codex') return name ?? parseApiConnectionModelId(id)?.modelId ?? id;
  const label = name ?? target.id;
  return label.replace(/^Codex\s*·\s*/i, '').replace(/^codex-(?=.)/i, '') || target.id;
}

export function modelName(model: ModelInfo, source: Pick<ModelSource, 'label' | 'agent'>, underVendorHeading = false) {
  const suffix = ` (${(underVendorHeading && model.vendor) || model.provider})`;
  const name = model.name.endsWith(suffix) ? model.name.slice(0, -suffix.length) : model.name;
  const prefix = `${source.label} · `;
  const label = source.agent && name.startsWith(prefix) ? name.slice(prefix.length) : name;
  return isLocalChat(model.id) || planAccountLabel(model.id) ? label : displayModelName(model.id, label);
}
