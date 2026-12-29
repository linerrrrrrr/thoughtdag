import { agentApiSource, isLocalChat, parseApiConnectionModelId, planAccountLabel, planModel, planTool } from '../../runtime/api-model-sources.mjs';
import { fmt, t } from '../i18n';
import type { AgentRuntime } from '../types';
import { agentTarget, AGENT_RUNTIMES, runtimeOf } from './agents/agent-runtime';
import { catalogModel, headerModelParts } from './model-sources';
import { modelExecutionKind } from './node-execution';
import type { AnswerDefaults, AnswerLane } from './ui-store';
import type { ModelData, ModelInfo, PlanChat } from './use-models';

export const laneLabel = (lane: AnswerLane) => lane === 'chat' ? 'Chat' : 'Agent';
export const toolOrder: AgentRuntime[] = ['codex', 'copilot', 'pi', 'claude-code'];
export const toolName = (runtime: AgentRuntime) => AGENT_RUNTIMES[runtime].label;
export const modelLane = (id?: string | null): AnswerLane => modelExecutionKind(id) === 'api' ? 'chat' : 'agent';
export const joinParts = (...parts: (string | false | null | undefined)[]) => [...new Set(parts.filter(Boolean))].join(' · ');

export function maskEmail(value: string) {
  if (value.startsWith('@')) return '@' + value.slice(1, 2) + '•••' + (value.length > 3 ? value.at(-1) : '');
  const [user, domain] = value.split('@');
  if (!user || !domain) return '••••';
  const suffix = domain.includes('.') ? domain.slice(domain.lastIndexOf('.')) : '';
  return user[0] + '•••' + (user.length > 2 ? user.at(-1) : '') + '@' + domain[0] + '•••' + suffix;
}
const accountTitle = (id: string) => fmt(t('connections.accountNumber'), {
  n: (planAccountLabel(id)?.split('#').pop() ?? '').padStart(2, '0'),
});

export interface ModelConnection {
  id: string;
  kind: 'account' | 'api';
  local?: AgentRuntime;
  service: string;
  name: string;
  origin: string;
  email?: string;
  account?: PlanChat['accounts'][number];
  models: ModelInfo[];
}

export function connectionId(id: string, model?: ModelInfo) {
  const target = agentTarget(id);
  if (isLocalChat(id)) return 'local:codex:codex';
  if (target) return planModel(id)?.sourceId ?? agentApiSource(target.provider) ?? `local:${target.runtime}:${target.provider}`;
  return parseApiConnectionModelId(id)?.sourceId ?? model?.sourceId ?? model?.provider ?? id;
}

function subscription(account: NonNullable<ModelConnection['account']>): ModelConnection {
  return { id: account.id, kind: 'account', service: planTool(account.id) === 'copilot' ? 'GitHub Copilot' : 'ChatGPT', name: account.alias || accountTitle(account.id),
    origin: fmt(t('connections.login'), { name: 'ThoughtDAG' }), email: account.email || account.handle, account, models: [] };
}

/** One row per independent authorization. Never deduplicate by email or display name. */
export function modelConnections(data: ModelData | null, models = data?.models ?? []): ModelConnection[] {
  const result = new Map<string, ModelConnection>();
  for (const account of data?.planChat?.accounts ?? []) result.set(account.id, subscription(account));
  for (const model of models) {
    const id = connectionId(model.id, model);
    const known = result.get(id);
    if (known) { known.models.push(model); continue; }
    const target = agentTarget(model.id);
    const local = isLocalChat(model.id) ? 'codex' : id.startsWith('local:') ? target?.runtime : undefined;
    let item: ModelConnection;
    if (local) {
      const status = data?.runtimes?.[local]?.connection;
      const account = status?.kind === 'account' || model.authKind === 'account';
      const api = status?.kind === 'api' || model.authKind === 'api' || (local === 'pi' && !account);
      const tool = toolName(local);
      const native = local === 'pi' ? target?.provider : undefined;
      const service = status?.service || (native && ({
        openai: 'OpenAI', 'openai-codex': 'ChatGPT', 'github-copilot': 'GitHub Copilot',
        anthropic: 'Anthropic', 'google-gemini-cli': 'Gemini', deepseek: 'DeepSeek',
      } as Record<string, string>)[native]) || native || tool;
      const plan = status?.plan && status.plan !== 'unknown' ? status.plan[0].toUpperCase() + status.plan.slice(1) : '';
      item = { id, local, kind: api ? 'api' : 'account', email: status?.email,
        name: status?.email ? maskEmail(status.email) : service,
        service: [service, plan].filter(Boolean).join(' '),
        origin: fmt(t(account ? 'connections.login' : 'connections.configured'), { name: tool }), models: [] };
    } else if (planModel(model.id)) {
      item = subscription({ id, connected: true });
    } else {
      const api = data?.models.find(m => m.sourceId === id && modelLane(m.id) === 'chat') ?? model;
      item = { id, kind: 'api', name: api.connectionName || api.sourceLabel || api.provider,
        service: api.provider, origin: fmt(t('connections.configured'), { name: 'ThoughtDAG' }), models: [] };
    }
    item.models.push(model);
    result.set(id, item);
  }
  // Only disambiguate collisions within the same origin. Keep the saved alias intact.
  const names = new Map<string, ModelConnection[]>();
  for (const source of result.values()) {
    const key = JSON.stringify([source.kind, source.origin, source.service, source.name]);
    if (!names.has(key)) names.set(key, []);
    names.get(key)!.push(source);
  }
  for (const group of names.values()) {
    if (group.length > 1) group.forEach((source, i) => {
      source.name = joinParts(source.name, source.account ? accountTitle(source.id) : '#' + (i + 1));
    });
  }
  return Array.from(result.values());
}

export function connectionModels(source: ModelConnection | undefined, lane: AnswerLane, runtime?: AgentRuntime | null) {
  return source?.models.filter(model => modelLane(model.id) === lane && (!runtime || runtimeOf(model.id) === runtime)) ?? [];
}

export function resolvedDefaults(data: ModelData | null, saved: AnswerDefaults, choices: ModelInfo[]): AnswerDefaults {
  const chat = saved.chat ?? data?.default;
  const preferredAgent = choices.filter(model => modelLane(model.id) === 'agent')
    .sort((a, b) => Number(runtimeOf(b.id) === 'codex') - Number(runtimeOf(a.id) === 'codex'));
  return { mode: saved.mode,
    chat: (chat && modelLane(chat) === 'chat' ? catalogModel(choices, chat)?.id ?? chat : undefined)
      ?? choices.find(model => modelLane(model.id) === 'chat')?.id ?? null,
    agent: saved.agent ?? preferredAgent.find(m => m.sourceDefault)?.id ?? preferredAgent[0]?.id ?? null,
  };
}

export function connectionFor(sources: ModelConnection[], id?: string | null) {
  return id ? sources.find(source => source.models.some(m => m.id === id) || source.id === connectionId(id)) : undefined;
}

export function connectionLabel(source: ModelConnection, runtime?: AgentRuntime | null) {
  const name = source.name;
  const title = joinParts(runtime ? toolName(runtime) : source.kind === 'account' ? source.service : undefined, name);
  const detail = joinParts((runtime || source.kind === 'api') && source.service !== name && source.service,
    !source.local && source.kind === 'api' && !runtime ? t('connections.api') : source.origin);
  return { title, detail };
}

export function compactModel(id: string) {
  return headerModelParts(id).shortName;
}

export function connectionHint(id: string, data: ModelData | null) {
  const target = agentTarget(id);
  const account = planModel(id);
  if (account) {
    const alias = data?.planChat?.accounts.find(a => a.id === account.sourceId)?.alias;
    return joinParts(planAccountLabel(id), alias, fmt(t('connections.login'), { name: 'ThoughtDAG' }));
  }
  const api = parseApiConnectionModelId(id)?.sourceId ?? agentApiSource(target?.provider);
  if (api) {
    const model = data?.models.find(item => item.sourceId === api && modelLane(item.id) === 'chat');
    return joinParts(model?.connectionName, model?.sourceLabel ?? model?.provider, t('connections.api'));
  }
  const local = isLocalChat(id) ? 'codex' : target?.runtime;
  if (local) {
    const auth = data?.runtimes?.[local]?.connection;
    return joinParts(auth?.service ?? (local === 'pi' ? target?.provider : undefined),
      fmt(t(auth?.kind === 'account' ? 'connections.login' : 'connections.configured'), { name: toolName(local) }));
  }
  return undefined;
}
