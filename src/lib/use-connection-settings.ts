import { useEffect, useMemo, useState } from 'react';
import { AGENT_API_PREFIX } from '../../runtime/api-model-sources.mjs';
import { t, useI18n } from '../i18n';
import type { AgentRuntime } from '../types';
import { apiExecutor, type ApiExecutor } from './agents/api-connection';
import { AGENT_RUNTIMES } from './agents/agent-runtime';
import { connectionModels, modelConnections, resolvedDefaults, type ModelConnection } from './model-connections';
import { pushProviders, saveProviders, storedProviders, type RuntimeProvider } from './runtime-providers';
import { useUiStore, type AnswerDefaults, type AnswerLane } from './ui-store';
import { draftExecutionModels, ensureAgentsFresh, getCachedModels, setModelsCache, useModels } from './use-models';

export type DefaultDraft = Partial<AnswerDefaults> & { runtime?: AgentRuntime };
export interface CheckRequest {
  source: ModelConnection;
  provider: RuntimeProvider;
  runtime: ApiExecutor;
  select?: boolean;
}

export function useConnectionSettings(enabled: boolean) {
  useI18n(state => state.lang);
  const data = useModels(enabled);
  const saved = useUiStore(s => s.answerDefaults);
  const [draft, setDraft] = useState<DefaultDraft>({});
  const [checking, setChecking] = useState<CheckRequest>();
  const providers = useMemo(() => enabled && data ? storedProviders() : [], [enabled, data]);
  if (!enabled && checking) setChecking(undefined);
  useEffect(() => {
    if (!enabled) return;
    void ensureAgentsFresh();
  }, [enabled]);
  const models = draftExecutionModels(data);
  const sources = modelConnections(data, models);
  const defaults = resolvedDefaults(data, saved, models);
  const providerFor = (item: ModelConnection) => !item.local && item.kind === 'api'
    ? providers.find(provider => provider.id === item.id) : undefined;
  function pendingFor(runtime: AgentRuntime, source: ModelConnection): CheckRequest | undefined {
    const provider = providerFor(source);
    if (!data?.runtimes?.[runtime]?.installed || !data.runtimes[runtime]?.apiConnections
        || !provider || !apiExecutor(runtime, provider)) return;
    const verified = provider.verifiedModels?.[runtime];
    if (!provider.models.some(model => !verified?.includes(model.id))) return;
    return { runtime, source, provider };
  }
  function apply(lane: AnswerLane, model: string | null, runtime?: AgentRuntime) {
    setDraft(current => {
      const next = { ...current, [lane]: model };
      if (model && saved[lane] === model) delete next[lane];
      if (lane === 'agent') {
        if (!model && runtime) next.runtime = runtime;
        else delete next.runtime;
      }
      return next;
    });
  }
  function selectAdded(source: ModelConnection, lane: AnswerLane, runtime?: AgentRuntime) {
    const choice = connectionModels(source, lane, runtime)[0];
    if (choice) apply(lane, choice.id);
  }
  function didVerify(request: CheckRequest, ids: string[]) {
    if (request.select && ids.length) {
      apply('agent', AGENT_RUNTIMES[request.runtime].prefix + AGENT_API_PREFIX + request.source.id + '/' + ids[0]);
    }
    setChecking(undefined);
  }
  return { data, models, sources, defaults, draft, setDraft, providers, providerFor, pendingFor,
    apply, selectAdded, checking, setChecking, didVerify };
}
export type ConnectionSettingsState = ReturnType<typeof useConnectionSettings>;

/** Keep credentials and verified model identities in one local commit. */
export async function commitProvider(next: RuntimeProvider | null, previous?: RuntimeProvider) {
  const before = storedProviders();
  const current = previous && before.find(item => item.id === previous.id);
  if (previous && JSON.stringify(previous) !== JSON.stringify(current)) throw new Error(t('connections.stale'));
  if (!previous && before.length >= 12) throw new Error(t('connections.sourceLimit'));
  const providers = previous ? before.flatMap(p => p.id === previous.id ? next ?? [] : p) : next ? [...before, next] : before;
  const data = await pushProviders(providers);
  if (JSON.stringify(storedProviders()) !== JSON.stringify(before)) throw new Error(t('connections.stale'));
  saveProviders(providers);
  setModelsCache(data);
  const cache = getCachedModels();
  return modelConnections(cache, draftExecutionModels(cache)).find(item => item.id === next?.id);
}
