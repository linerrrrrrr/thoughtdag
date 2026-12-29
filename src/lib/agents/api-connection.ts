import { agentApiSource, supportsAgentProtocol } from '../../../runtime/api-model-sources.mjs';
import { API_BASE } from '../constants';
import { storedProviders, type RuntimeModel, type RuntimeProvider } from '../runtime-providers';
import type { AgentRuntime } from '../../types';

export type ApiExecutor = 'codex' | 'pi';
export type AgentApiBinding = Pick<RuntimeProvider, 'id' | 'apiKey' | 'baseURL' | 'protocol'> & { model: RuntimeModel };

function bind(provider: RuntimeProvider, model: RuntimeModel): AgentApiBinding {
  const { id, apiKey, baseURL, protocol = 'chat' } = provider;
  return { id, apiKey, baseURL, protocol, model };
}

export function apiExecutor(runtime: AgentRuntime, provider: RuntimeProvider): runtime is ApiExecutor {
  return supportsAgentProtocol(runtime, provider.protocol);
}

export function agentApiBinding(target: { provider: string; id: string; runtime: AgentRuntime }) {
  const source = agentApiSource(target.provider);
  if (!source) return;
  const provider = storedProviders().find(item => item.id === source);
  const model = provider?.models.find(item => item.id === target.id);
  if (!provider || !model || !apiExecutor(target.runtime, provider)
    || !provider.verifiedModels?.[target.runtime]?.includes(model.id)) return;
  return bind(provider, model);
}

export async function checkAgentModel(provider: RuntimeProvider, runtime: ApiExecutor, model: RuntimeModel, signal: AbortSignal) {
  const response = await fetch(API_BASE + '/api/agent-connection/check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ connection: bind(provider, model), runtime }),
  });
  if (!response.ok) return false;
  const data = await response.json();
  return data.ok === true;
}
