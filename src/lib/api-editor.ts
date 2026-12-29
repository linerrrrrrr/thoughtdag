import { useState } from 'react';
import { t } from '../i18n';
import { type AgentRuntime } from '../types';
import {
  createRuntimeProviderId, guessVision, probeModels, PROVIDER_PRESETS, sameEndpoint,
  type ProviderPreset, type RuntimeModel, type RuntimeProvider,
} from './runtime-providers';

const serviceOrder = ['deepseek', 'openai', 'google', 'zhipu', 'moonshot', 'minimax', 'openrouter',
  'glm-coding', 'kimi-code', 'ollama', 'custom'];
const regions: Record<string, string> = {
  zhipu: 'zai', 'glm-coding': 'glm-coding-intl', minimax: 'minimax-intl', moonshot: 'moonshot-intl',
};
const searchTerms: Record<string, string> = {
  openrouter: 'open router 聚合 路由 claude sonnet', deepseek: '深度求索 ds',
  zhipu: '智谱 z.ai bigmodel 清言', openai: 'chatgpt gpt codex responses', minimax: '海螺 稀宇',
  moonshot: '月之暗面 moonshot', google: '谷歌 gemini', 'glm-coding': '智谱 z.ai 编程 订阅',
  'kimi-code': '月之暗面 编程 订阅', ollama: '本地 自部署 localhost local', custom: '本地 自定义 兼容 中转 网关 baseurl responses openai',
};

export const serviceKey = (presetId: string) => presetId === 'kimi-code-intl' ? 'kimi-code'
  : Object.keys(regions).find(key => regions[key] === presetId) ?? presetId;
export const hasRegion = (preset: ProviderPreset) => !!regions[serviceKey(preset.id)];
export const serviceName = (preset: ProviderPreset) => {
  const key = serviceKey(preset.id);
  if (key === 'glm-coding') return 'GLM Coding';
  if (key === 'kimi-code') return 'Kimi Code';
  return preset.name || t('connections.apiCustom');
};
export const usesPlanKey = (preset: ProviderPreset) => ['glm-coding', 'kimi-code'].includes(serviceKey(preset.id));
export const apiPreset = (id: string) => PROVIDER_PRESETS.find(preset => preset.id === id) ?? PROVIDER_PRESETS.find(preset => preset.id === 'custom')!;
export const regionalPreset = (key: string, lang: string) => apiPreset(lang === 'en' ? regions[key] ?? key : key);
export const normalizeSearch = (term: string) => term.toLowerCase().replace(/[\s._-]/g, '');
export const canUseResponses = (key: string) => key === 'openai' || key === 'custom';
export const storedAccess = (p: RuntimeProvider) => p.access ?? (p.apiKey || (!apiPreset(p.preset).noKey && p.preset !== 'custom') ? 'key' : 'none');

export function serviceCatalog(query: string, lang: string, providers: RuntimeProvider[], runtime?: AgentRuntime) {
  const search = normalizeSearch(query);
  return serviceOrder.filter(key => runtime !== 'codex' || canUseResponses(key)).flatMap(key => {
    const preset = regionalPreset(key, lang);
    const terms = [key, searchTerms[key], serviceName(preset), ...(preset.recommend ?? []), ...(preset.fixedModels ?? []),
      ...providers.flatMap(p => serviceKey(p.preset) === key ? p.models.map(m => m.id) : [])];
    return !search || terms.some(term => normalizeSearch(term).includes(search)) ? [preset] : [];
  });
}

export interface ApiDraft {
  key: string;
  original?: RuntimeProvider;
  preset: ProviderPreset;
  access: NonNullable<RuntimeProvider['access']>;
  name: string;
  address: string;
  protocol: 'chat' | 'responses';
  apiKey: string;
  catalog: RuntimeModel[];
  picked: Set<string>;
  manual: boolean;
  modelId: string;
  filter: string;
  mode: 'all' | 'selected' | 'vision';
  alphabetical: boolean;
}

const idEntry = (id: string): RuntimeModel => ({ id, vision: guessVision(id) });
const suggested = (preset: ProviderPreset) => (preset.fixedModels ?? preset.recommend ?? []).map(idEntry);
export const mergeEntries = (...lists: RuntimeModel[][]) => [...new Map(lists.flat().map(entry => [entry.id, entry])).values()];

function newDraft(key: string, preset: ProviderPreset, providers: RuntimeProvider[], original?: RuntimeProvider): ApiDraft {
  const base = serviceName(preset);
  const names = new Set(providers.map(p => p.connectionName || p.name));
  let name = base;
  for (let index = 2; names.has(name); index++) name = base + ' ' + index;
  const catalog = mergeEntries(suggested(preset), original?.models ?? []);
  const selected = original ? original.models.map(m => m.id) : (preset.recommend ?? []).slice(0, preset.id === 'openrouter' ? 3 : 2);
  return {
    key, original, preset, access: original ? storedAccess(original) : preset.noKey ? 'none' : 'key',
    name: original?.connectionName || original?.name || name, address: original?.baseURL ?? preset.baseURL,
    protocol: original ? original.protocol ?? 'chat' : canUseResponses(preset.id) ? 'responses' : 'chat',
    apiKey: original?.apiKey ?? '', catalog, picked: new Set(selected),
    manual: preset.id === 'custom' && !original, modelId: '', filter: '', mode: 'all', alphabetical: false,
  };
}

export function validAddress(address: string) {
  try {
    const url = new URL(address.trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.hash && !url.search;
  } catch { return false; }
}

export function formError(form: ApiDraft) {
  if (!validAddress(form.address)) return t('connections.addressError');
  if (form.access !== 'none' && !form.apiKey.trim()) return t('provider.keyMissing');
  return '';
}

export function changeRegion(form: ApiDraft, lang: string): Partial<ApiDraft> {
  const preset = regionalPreset(serviceKey(form.preset.id), lang);
  if (preset === form.preset) return {};
  const name = form.name === serviceName(form.preset) ? serviceName(preset) : form.name;
  return { preset, address: preset.baseURL, name, apiKey: '', catalog: suggested(preset), picked: new Set(preset.recommend?.slice(0, 2)),
    filter: '', mode: 'all' };
}

export async function fetchEntries(form: ApiDraft): Promise<Partial<ApiDraft>> {
  const fresh = await probeModels(form.address.trim(), form.access === 'none' ? '' : form.apiKey.trim());
  if (!fresh.length) throw new Error(t('provider.probeEmpty'));
  fresh.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  const keep = form.catalog.filter(m => form.picked.has(m.id));
  const catalog = mergeEntries(fresh, keep.map(m => ({ ...fresh.find(f => f.id === m.id), ...m })));
  const picked = new Set(form.picked);
  if (!picked.size && !form.original && !form.catalog.length) {
    for (const model of fresh.slice(0, fresh.length <= 12 ? 12 : 8)) picked.add(model.id);
  }
  return { catalog, picked, mode: 'all', filter: '' };
}

export function addManualEntries(form: ApiDraft): Partial<ApiDraft> {
  const ids = form.modelId.trim().split(/[,，\s]+/).filter(Boolean);
  const picked = new Set([...form.picked, ...ids]);
  if (picked.size > 60) throw new Error(t('connections.modelLimit'));
  if (!ids.length || ids.some(id => id.length > 256 || /\p{Cc}/u.test(id))) throw new Error(t('connections.manualModel'));
  return { picked, catalog: mergeEntries(ids.map(idEntry), form.catalog), modelId: '', filter: '', mode: 'all' };
}

export function providerFromDraft(form: ApiDraft): RuntimeProvider {
  const prior = form.original;
  const byId = new Map(form.catalog.map(m => [m.id, m]));
  const models = [...form.picked].flatMap(id => byId.get(id) ?? []);
  const name = form.name.trim() || serviceName(form.preset);
  const provider: RuntimeProvider = {
    id: prior?.id ?? createRuntimeProviderId(), preset: form.preset.id,
    name: form.preset.id === 'custom' ? name : form.preset.name, connectionName: name,
    protocol: form.protocol, baseURL: form.address.trim().replace(/\/$/, ''), access: form.access,
    apiKey: form.access === 'none' ? '' : form.apiKey.trim(), models,
  };
  if (prior?.verifiedModels && sameEndpoint(provider, prior)) {
    provider.verifiedModels = Object.fromEntries(Object.entries(prior.verifiedModels).map(([tool, ids]) =>
      [tool, ids.filter(id => form.picked.has(id))]));
  }
  return provider;
}

/** Credential drafts never leave this mounted settings session until an explicit save. */
export function useApiDrafts() {
  const [drafts, update] = useState<Record<string, ApiDraft>>({});
  function open(preset: ProviderPreset, providers: RuntimeProvider[], original?: RuntimeProvider, runtime?: AgentRuntime, oauthKey?: string) {
    const key = original?.id ?? ['new', serviceKey(preset.id), runtime ?? 'chat'].join(':');
    update(current => {
      const draft = current[key] ?? newDraft(key, preset, providers, original);
      return { ...current, [key]: oauthKey ? { ...draft, apiKey: oauthKey, access: 'oauth' } : draft };
    });
    return key;
  }
  function change(key: string, patch: Partial<ApiDraft>) {
    update(current => current[key] ? { ...current, [key]: { ...current[key], ...patch } } : current);
  }
  function clear(key: string) {
    update(current => { const next = { ...current }; delete next[key]; return next; });
  }
  return { drafts, open, change, clear };
}
export type ApiDrafts = ReturnType<typeof useApiDrafts>;
