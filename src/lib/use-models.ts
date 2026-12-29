import { appSettings } from './disk-storage';
import { useSyncExternalStore } from 'react';
import { API_BASE } from './constants';
import { storedProviders, pushProviders, refreshStoredProviders } from './runtime-providers';
import { agentCatalog, AGENT_PROVIDER, AGENT_RUNTIMES, agentTarget, isAgentModel, runtimeOf, type RuntimeStatus } from './agents/agent-runtime';
import { catalogModel, displayModelName, groupBySource } from './model-sources';
import { AGENT_API_PREFIX, agentApiSource, isLocalChat, localCodexModelId, parseApiConnectionModelId, planAccountLabel, planModel, planModelId } from '../../runtime/api-model-sources.mjs';
import { apiExecutor } from './agents/api-connection';
import { modelMatchesExecution, nodeExecutionKind, resolveNodeModel, type NodeExecutionKind } from './node-execution';
import type { AgentRuntime, ThoughtData } from '../types';
import { t, fmt } from '../i18n';
import { canRetryAgentHost, ensureAgentHost } from './agents/host';

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  /** Provider within a runtime that exposes more than one provider. */
  vendor?: string;
  sourceId?: string;
  sourceLabel?: string;
  connectionName?: string;
  authKind?: 'account' | 'api';
  modelId?: string;
  sourceDefault?: boolean;
  vision: boolean;
  /** Reasoning levels supported by this connection and model. */
  efforts?: string[];
  /** the runtime's own default among them, when it says */
  defaultEffort?: string | null;
  supportsFast?: boolean;
  defaultFast?: boolean;
}

export interface Capabilities {
  webSearch: boolean;
  searchEngine: string;
  /** AnySearch engine reachable (always true locally; hosted = key present). */
  anysearch?: boolean;
  /** DeepSeek's Search API can serve as the engine (a DeepSeek key is configured). */
  deepseekSearch?: boolean;
  scholarSearch: boolean;
  vision: boolean;
}

export interface PlanChat {
  copilot?: boolean;
  accounts: { id: string; email?: string; handle?: string; alias?: string; connected: boolean; error?: string }[];
  error?: string;
}

export type ModelData = { models: ModelInfo[]; default: string | null; capabilities?: Capabilities; planChat?: PlanChat; /** the agent runtimes are being asked right now */ agentsPending?: boolean; /** what each agent runtime answered the last time it was asked (absent until asked) */ runtimes?: Partial<Record<AgentRuntime, RuntimeStatus>> };

// Model list is fetched once per session and shared by every picker
let cache: ModelData | null = null;
let serverModelsLoaded = false;
let inflight: Promise<ModelData | null> | null = null;
const listeners = new Set<() => void>();

function publishModels(data: ModelData) {
  cache = withPairedModels(data);
  for (const notify of listeners) notify();
}

// Discovery and sign-in complete independently. Derive local chat only from
// live native models, and subscription agents only from registered accounts.
function withPairedModels(data: ModelData): ModelData {
  const accounts = new Set(data.planChat?.accounts.filter(account => account.connected).map(account => account.id));
  const models = data.models.filter(m => {
    const plan = planModel(m.id);
    if (plan && !accounts.has(plan.sourceId)) return false;
    return !isLocalChat(m.id) && !(isRuntimeAgent(m) && (plan || agentApiSource(agentTarget(m.id)?.provider)));
  });
  const runtime = data.runtimes?.codex;
  const paired: ModelInfo[] = [];
  const tools = (['codex', 'pi'] as const).filter(key => data.runtimes?.[key]?.installed && data.runtimes[key]?.apiConnections);
  if (tools.length) for (const provider of storedProviders()) {
    for (const tool of tools) {
      if (!apiExecutor(tool, provider)) continue;
      const verified = provider.verifiedModels?.[tool];
      if (!verified?.length) continue;
      for (const entry of models) {
        if (entry.sourceId !== provider.id || !entry.modelId || !verified.includes(entry.modelId)) continue;
        const id = AGENT_RUNTIMES[tool].prefix + AGENT_API_PREFIX + provider.id + '/' + entry.modelId;
        paired.push({ ...entry, id, name: entry.modelId, provider: AGENT_PROVIDER, authKind: 'api' });
      }
    }
  }
  if (data.runtimes?.copilot?.bundled) for (const entry of models) {
    const id = planModelId(entry.id, 'copilot');
    if (id && entry.modelId) {
      paired.push({ ...entry, id, provider: AGENT_PROVIDER, authKind: 'account' });
    }
  }
  if (!runtime?.installed) return { ...data, models: [...models, ...paired] };
  const native = new Map(models.filter(m => m.id.startsWith('codex/codex/')).map(m => [m.id.slice('codex/codex/'.length), m]));
  const chat: ModelInfo[] = [];
  if (runtime.localChat) for (const entry of native.values()) {
    const id = localCodexModelId(entry.id, 'api');
    if (id) chat.push({ id, name: displayModelName(entry.id, entry.name), provider: 'Codex',
      vision: entry.vision, authKind: entry.authKind, sourceDefault: entry.sourceDefault, efforts: entry.efforts, defaultEffort: entry.defaultEffort });
  }
  const shared = !accounts.size ? [] : models.flatMap(model => {
    const id = planModelId(model.id, 'codex');
    if (!id || !model.modelId) return [];
    const caps = native.get(model.modelId);
    return [{ ...model, id, provider: AGENT_PROVIDER, efforts: caps?.efforts ?? model.efforts, defaultEffort: caps?.defaultEffort ?? model.defaultEffort,
      supportsFast: caps?.supportsFast, defaultFast: caps?.defaultFast, sourceDefault: caps?.sourceDefault }];
  });
  return { ...data, models: [...models, ...chat, ...shared, ...paired] };
}

async function fetchServerModels(): Promise<ModelData> {
  const response = await fetch(`${API_BASE}/api/models`);
  if (!response.ok) throw new Error(`Model list: ${response.status}`);
  const data = await response.json();
  return { models: data.models ?? [], default: data.default ?? null, capabilities: data.capabilities, planChat: data.planChat };
}

/** Imperative access to the same per-session model cache (e.g. picking an extraction model). */
export function getModelsOnce(): Promise<ModelData | null> {
  if (serverModelsLoaded) return Promise.resolve(cache);
  inflight ??= (async () => {
    // browser-stored providers re-register themselves before the first list
    // fetch (the proxy holds them in memory only, so restarts forget them)
    const stored = storedProviders();
    let base: ModelData | null = null;
    if (stored.length > 0) {
      try { base = await pushProviders(stored); } catch { /* proxy down or bad config: fall through to the plain list */ }
    }
    if (!base) {
      base = await fetchServerModels().catch(() => null);
    }
    if (!serverModelsLoaded && base) setModelsCache(base);
    return cache;
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Family-level id for cross-provider comparison: the gateway slug
    'deepseek/deepseek-v4-pro' and the direct id 'deepseek-v4-pro' are the
    same model reached through different doors. */
function modelBasename(id: string): string {
  return (id.split('/').pop() ?? id).toLowerCase();
}

/** Ids a provider retired and now serves through a successor (DeepSeek's
    V4 Flash names since 2026-09-10): a pin on one follows the successor. */
const RETIRED_MODEL_IDS: Record<string, string> = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
};

/** Reconcile a pinned model id against the locally available list: exact id
    → itself; same family under a different provider → the local id; a
    retired id → its successor; otherwise null (not reachable here). */
export function reconcileModelId(pinned: string, models: ModelInfo[]): string | null {
  const exact = catalogModel(models, pinned);
  if (exact) return exact.id;
  if (isLocalChat(pinned) || parseApiConnectionModelId(pinned) || isAgentModel(pinned)) return null;
  const base = modelBasename(pinned);
  const successor = RETIRED_MODEL_IDS[base];
  const ordinary = models.filter(m => !isAgentModel(m.id) && !isLocalChat(m.id) && !planAccountLabel(m.id));
  const match = ordinary.find((m) => modelBasename(m.modelId ?? m.id) === base)
    ?? (successor ? ordinary.find((m) => modelBasename(m.modelId ?? m.id) === successor) : undefined);
  return match ? match.id : null;
}

const AGENT_CACHE_KEY = 'thoughtdag.agentModels';
const AGENT_NAMES_KEY = 'thoughtdag.agentModelNames';
const hasAgentsBridge = () => typeof window !== 'undefined' && !!window.desktopAgents;

/** A remembered model name alone does not establish a connection to its runtime. */
export function availableExecutionModels(data: ModelData | null, kind: NodeExecutionKind): ModelInfo[] {
  return data?.models.filter(model => {
    if (!modelMatchesExecution(model.id, kind)) return false;
    const runtime = isLocalChat(model.id) ? 'codex' : runtimeOf(model.id);
    return !runtime || (hasAgentsBridge() && data.runtimes?.[runtime]?.installed === true);
  }) ?? [];
}

/** Offer API connections and the installed local runtimes that can start a new turn. */
export function draftExecutionModels(data: ModelData | null): ModelInfo[] {
  return data?.models.filter(model => {
    const runtime = isLocalChat(model.id) ? 'codex' : runtimeOf(model.id);
    return runtime ? hasAgentsBridge() && data.runtimes?.[runtime]?.installed === true
      : model.provider !== AGENT_PROVIDER && modelMatchesExecution(model.id, 'api');
  }) ?? [];
}

/** The agent entries the runtimes bridge owns and may replace: the ones it
 *  reported itself (pi/ codex/ claude/ ids). A server can hand out agent
 *  entries of its own under the same group (the harness runs the agent loop
 *  on its models); those belong with the API list and are never replaced. */
const isRuntimeAgent = (m: ModelInfo) => m.provider === AGENT_PROVIDER && isAgentModel(m.id);

/** Picker id → the model name the runtime actually ran under it (an alias
 *  like `opus` resolves inside the CLI; the first turn tells us to what). */
function resolvedNames(): Record<string, string> {
  try { const v = JSON.parse(appSettings.getItem(AGENT_NAMES_KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

/** An alias entry shows the model it resolved to, once a turn has told us —
 *  marked as the LAST run's, since an alias means "the newest" and the CLI may
 *  have moved on since (the next turn reports the new name and the label follows). */
function withResolvedNames(models: ModelInfo[]): ModelInfo[] {
  const names = resolvedNames();
  return models.map((m) => {
    const resolved = m.provider === AGENT_PROVIDER ? names[m.id] : undefined;
    if (!resolved || m.id.endsWith('/' + resolved)) return m;
    const r = displayModelName(m.id, resolved);
    if (displayModelName(m.id, m.name).includes(r)) return m;
    return { ...m, name: `${m.name} · ${fmt(t('models.resolvedLast'), { r })}` };
  });
}

/** Display the recorded model with its resolved alias and the effort used for that version. */
export function describeModel(id: string | null | undefined, effort?: string | null, opts?: { /** omit the resolved alias on compact cards */ compact?: boolean }): string {
  if (!id) return '';
  if (isLocalChat(id) || planAccountLabel(id)) return [displayModelName(id), effort].filter(Boolean).join(' · ');
  const target = agentTarget(id);
  if (!target) {
    const raw = parseApiConnectionModelId(id)?.modelId ?? id;
    return [raw.split('/').pop() ?? raw, effort].filter(Boolean).join(' · ');
  }
  let remembered: ModelInfo[] = [];
  try { remembered = JSON.parse(appSettings.getItem(AGENT_CACHE_KEY) ?? '[]'); } catch { remembered = []; }
  const entry = remembered.find((m) => m && m.id === id);
  const base = displayModelName(id, entry?.name ?? `${AGENT_RUNTIMES[target.runtime].label} · ${target.id}`);
  const resolved = opts?.compact ? undefined : resolvedNames()[id];
  const alias = resolved && displayModelName(id, resolved);
  const withName = alias && !base.includes(alias) ? `${base} · ${alias}` : base;
  return effort ? `${withName} · ${effort}` : withName;
}

/** Last launch's agent models, so the picker is whole without asking anyone. */
function withRemembered(d: ModelData): ModelData {
  if (!hasAgentsBridge()) return d;
  let remembered: ModelInfo[] = [];
  try { remembered = JSON.parse(appSettings.getItem(AGENT_CACHE_KEY) ?? '[]'); } catch { remembered = []; }
  const own = d.models.filter((m) => !isRuntimeAgent(m));
  return { ...d, models: [...own, ...withResolvedNames(remembered.filter((m) => m && isRuntimeAgent(m)))], agentsPending: false };
}

let agentsRefreshing: Promise<void> | null = null;

/** Discover the bridge and its catalog independently of the API provider list. */
export async function ensureAgentsFresh(force = false): Promise<void> {
  if (agentsRefreshing) return agentsRefreshing;
  if (!force && availableExecutionModels(cache, 'codex').length && !cache?.runtimes?.codex?.error) return;
  agentsRefreshing = (async () => {
    const before = cache ?? { models: [], default: null };
    publishModels({ ...before, agentsPending: true });
    if (!await ensureAgentHost(canRetryAgentHost())) {
      publishModels({ ...(cache ?? before), agentsPending: false });
      return;
    }
    const asked = await agentCatalog().catch(() => ({ models: [] as ModelInfo[], runtimes: {} as Partial<Record<AgentRuntime, RuntimeStatus>> }));
    const extra = asked.models;
    try { appSettings.setItem(AGENT_CACHE_KEY, JSON.stringify(extra)); } catch { /* ignore */ }
    const own = (cache ?? before).models.filter((m) => !isRuntimeAgent(m));
    publishModels({ ...(cache ?? before), models: [...own, ...withResolvedNames(extra)], agentsPending: false, runtimes: asked.runtimes });
  })().finally(() => { agentsRefreshing = null; });
  return agentsRefreshing;
}

export function recheckAgents(): Promise<void> {
  return ensureAgentsFresh(true);
}

let catalogRefresh: Promise<void> | null = null;
export function refreshModelCatalog(): Promise<void> {
  catalogRefresh ??= (async () => {
    const refreshServer = async () => {
      const data = await refreshStoredProviders() ?? await fetchServerModels();
      setModelsCache(data);
    };
    const [server, agent] = await Promise.allSettled([refreshServer(), recheckAgents()]);
    if (server.status === 'rejected') throw server.reason;
    if (agent.status === 'rejected') throw agent.reason;
  })().finally(() => { catalogRefresh = null; });
  return catalogRefresh;
}

/** A turn reported which model an agent alias resolved to: remember it
 *  and rename the entry in place, so the picker reads `Opus · claude-opus-5`. */
export function noteAgentModelName(id: string, resolved: string): void {
  if (!id || !resolved) return;
  const names = resolvedNames();
  if (names[id] === resolved) return;
  names[id] = resolved;
  try { appSettings.setItem(AGENT_NAMES_KEY, JSON.stringify(names)); } catch { /* ignore */ }
  if (!cache) return;
  const own = cache.models.filter((m) => !isRuntimeAgent(m));
  const agents = cache.models.filter(isRuntimeAgent).map((m) => ({ ...m, name: m.name.split(' · ').slice(0, 2).join(' · ') }));
  publishModels({ ...cache, models: [...own, ...withResolvedNames(agents)] });
}
if (typeof window !== 'undefined') {
  window.addEventListener('td:agent-model-resolved', (ev) => {
    const d = (ev as CustomEvent<{ id?: string; resolved?: string }>).detail;
    if (d?.id && d?.resolved) noteAgentModelName(d.id, d.resolved);
  });
}

const PLAN_ALIAS = 'thoughtdag.planAlias.';

// Aliases are local display preferences. Account and model routing never
// depend on them, even if two workspaces have the same email and alias.
function withPlanAliases(data: ModelData): ModelData {
  if (!data.planChat?.accounts.length) return data;
  const accounts = data.planChat.accounts.map(account => ({
    ...account, alias: appSettings.getItem(PLAN_ALIAS + account.id) || undefined,
  }));
  const names = new Map(accounts.map(a => [a.id, a.alias || a.email]));
  return {
    ...data, planChat: { ...data.planChat, accounts },
    models: data.models.map(m => m.sourceId && names.has(m.sourceId) ? { ...m, connectionName: names.get(m.sourceId) } : m),
  };
}

export function setPlanAlias(id: string, name: string) {
  if (!cache?.planChat?.accounts.some(a => a.id === id)) return;
  if (name.trim()) appSettings.setItem(PLAN_ALIAS + id, name.trim());
  else appSettings.removeItem(PLAN_ALIAS + id);
  publishModels(withPlanAliases(cache));
}

/** Keep the failed connection visible for recovery, without changing the user's selection. */
export function reportPlanIssue(model: string | undefined, error?: string) {
  const source = planModel(model)?.sourceId;
  if (!source || !cache?.planChat || !cache.planChat.accounts.some(a => a.id === source && a.error !== error)) return;
  if (error && !['reauthorize', 'permission', 'ineligible', 'limit', 'usage'].includes(error)) return;
  const accounts = cache.planChat.accounts.map(a => a.id === source ? { ...a, error } : a);
  publishModels({ ...cache, planChat: { ...cache.planChat, accounts } });
}

/** Replace the shared cache (after a runtime-key change) and notify every subscribed picker. */
export function setModelsCache(d: ModelData): void {
  d = withPlanAliases(d);
  serverModelsLoaded = true;
  if (d.agentsPending !== undefined || d.runtimes) return publishModels(d);
  // Either catalog can arrive first. An API refresh must preserve discovery
  // in progress and the local models already confirmed by the bridge.
  if (cache?.agentsPending || cache?.runtimes) {
    return publishModels({ ...d, agentsPending: cache.agentsPending, runtimes: cache.runtimes,
      models: [...d.models.filter(model => !isRuntimeAgent(model)), ...cache.models.filter(isRuntimeAgent)] });
  }
  publishModels(withRemembered(d));
}

function subscribeModels(notify: () => void) {
  listeners.add(notify);
  if (!serverModelsLoaded) void getModelsOnce();
  return () => { listeners.delete(notify); };
}

const skipSubscription = () => () => {};
export const getCachedModels = () => cache;

const SOURCE_MODEL_KEY = 'thoughtdag.lastDraftModelBySource';

export function storedSourceModels(): Record<string, string> {
  try {
    const saved = JSON.parse(appSettings.getItem(SOURCE_MODEL_KEY) ?? '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
  } catch { /* A fresh catalog still has source defaults. */ }
  return {};
}

export function rememberDraftExecutionModel(picked: ModelInfo | string) {
  const model = typeof picked === 'string' ? catalogModel(getCachedModels()?.models ?? [], picked) : picked;
  if (!model) return;
  const [source] = groupBySource([model]);
  const saved = storedSourceModels();
  if (saved[source.key] === model.id) return;
  try { appSettings.setItem(SOURCE_MODEL_KEY, JSON.stringify({ ...saved, [source.key]: model.id })); }
  catch { /* The explicit model selection still applies to the question. */ }
}
const noModels = () => null;

export function useModels(enabled = true): ModelData | null {
  return useSyncExternalStore(enabled ? subscribeModels : skipSubscription, enabled ? getCachedModels : noModels, noModels);
}

/** Both composers gate a pinned connection against that connection's current catalog. */
export function useDraftModelUnavailable(draft?: Partial<ThoughtData>): boolean {
  const kind = nodeExecutionKind(draft);
  const pinned = draft?.model;
  const checkApi = !!parseApiConnectionModelId(pinned);
  const runtime = kind === 'codex' || isLocalChat(pinned) ? 'codex' : runtimeOf(pinned ?? (draft && resolveNodeModel(draft)));
  const data = useModels(!!draft && (checkApi || !!runtime));
  if (checkApi) return !data?.models.some(model => model.id === pinned);
  if (!runtime) return false;
  const available = availableExecutionModels(data, kind);
  if (pinned && (isLocalChat(pinned) || planModel(pinned) || !pinned.endsWith('/default'))) return !available.some(model => model.id === pinned);
  return !available.some(model => runtimeOf(model.id) === runtime);
}
