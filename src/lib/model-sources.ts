import { AGENT_PROVIDER, agentTarget, runtimeLabelOf } from './agents/agent-runtime';
import type { ModelData, ModelInfo } from './use-models';
import type { AgentTurnOptions } from '../types';
import { parseApiConnectionModelId } from '../../runtime/api-model-sources.mjs';

/** Old canvases can carry an upstream model id from before connections had their own ids. */
export function catalogModel(models: readonly ModelInfo[], id?: string | null) {
  if (!id) return undefined;
  return models.find(model => model.id === id) ?? models.find(model => model.modelId === id);
}

export function defaultModelId(data: ModelData | null, selected: string | null) {
  return catalogModel(data?.models ?? [], selected)?.id ?? data?.default ?? null;
}

export function modelEffort(model: ModelInfo | undefined, options: AgentTurnOptions | undefined, preference: string) {
  const levels = model?.efforts ?? [];
  const defaultEffort = model?.defaultEffort;
  const inherited = levels.includes(preference) ? preference
    : defaultEffort && levels.includes(defaultEffort) ? defaultEffort : undefined;
  const effort = options?.effort && levels.includes(options.effort) ? options.effort : inherited;
  return { levels, inherited, effort };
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
    const label = agent ? runtimeLabelOf(model.id) : model.connectionName ? model.provider : model.sourceLabel || model.provider;
    const key = agent ? `agent/${label}` : `api/${model.sourceId || model.provider}`;
    const group = groups.get(key);
    if (group) group.models.push(model);
    else groups.set(key, { key, label, detail: model.connectionName, agent, models: [model] });
  }
  return Array.from(groups.values());
}

/** Format a UI label while keeping the runtime's routing ID intact. */
export function displayModelName(id: string, name?: string): string {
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
  return displayModelName(model.id, label);
}
