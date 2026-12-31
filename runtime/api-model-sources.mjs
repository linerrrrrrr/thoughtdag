const MODEL_SOURCE_PREFIX = 'api-connection:';
const PLAN_SOURCE = /^(plan|copilot)_(\d+)_[0-9a-f-]{36}$/;

export function planTool(id) {
  const match = PLAN_SOURCE.exec(planModel(id)?.sourceId ?? id ?? '');
  return match && (match[1] === 'copilot' ? 'copilot' : 'codex');
}

// Reject malformed or mismatched account routes before a runtime can apply
// its own default login. Native provider names remain local to their tool.
export function agentSourceAllowed(runtime, provider) {
  if (typeof provider === 'string' && /^(?:plan|copilot)_/.test(provider)) {
    return PLAN_SOURCE.test(provider) && planTool(provider) === runtime;
  }
  if (typeof provider === 'string' && provider.startsWith(AGENT_API_PREFIX)) {
    return (runtime === 'codex' || runtime === 'pi') && !!agentApiSource(provider);
  }
  return runtime !== 'copilot';
}

const wireLevels = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
export function chatEffort(value) {
  return wireLevels.has(value) ? value : undefined;
}

// An explicit capability list, including an empty one, wins over family hints.
// Avoid enabling controls for arbitrary endpoints based on a marketing name.
export function chatReasoning(model, trustedFamily = false) {
  const levels = model.efforts ?? model.supported_reasoning_levels ?? model.supported_reasoning_efforts ?? model.supportedReasoningEfforts;
  const preferred = model.defaultEffort ?? model.default_reasoning_level ?? model.default_reasoning_effort ?? model.defaultReasoningEffort;
  const id = model.slug || model.id;
  let efforts = [];
  if (Array.isArray(levels)) {
    efforts = [...new Set(levels.map(level => chatEffort(level?.effort ?? level?.reasoningEffort ?? level)).filter(Boolean))];
  } else if (trustedFamily && typeof id === 'string') {
    const name = id.replace(/-\d{4}-\d\d-\d\d$/, '');
    if (/^gpt-5\.[2345](-mini|-nano|-codex)?$/.test(name)) efforts = ['low', 'medium', 'high', 'xhigh'];
    else if (/^(gpt-5(\.1)?(-mini|-nano|-codex)?|o3(-mini)?|o4-mini)$/.test(name)) efforts = ['low', 'medium', 'high'];
  }
  return efforts.length ? { efforts, ...(efforts.includes(preferred) && { defaultEffort: preferred }) } : {};
}

// The model list, manually added models, and both CLI adapters must agree.
export function apiReasoning(model, baseURL) {
  return chatReasoning(model, /^https:\/\/api\.openai\.com\/v1\/?$/i.test(baseURL));
}

// Local chat has its own identity. Never interpret it as an API provider
// slug, a subscription registration, or an executable agent session.
export const LOCAL_CHAT_PREFIX = 'codex-chat/';
export const LOCAL_CHAT_INSTRUCTIONS = 'Answer the user directly using the supplied conversation and images. Do not use tools. Ask any clarifying question in your reply.';
export function isLocalChat(id) {
  return typeof id === 'string' && id.startsWith(LOCAL_CHAT_PREFIX);
}

export function localCodexModelId(id, kind) {
  const native = 'codex/codex/';
  const prefix = isLocalChat(id) ? LOCAL_CHAT_PREFIX : native;
  if (!id?.startsWith(prefix) || id.length === prefix.length) return undefined;
  return (kind === 'api' ? LOCAL_CHAT_PREFIX : native) + id.slice(prefix.length);
}

// Both routes carry the same registration through drafts, queued runs and
// saved answers. Neither a display name nor a process-wide login is a route.
export function planModel(id) {
  if (typeof id !== 'string') return null;
  const agent = /^(?:codex|copilot)\/([^/]+)\/(.+)$/.exec(id);
  if (agent && id.startsWith('copilot/') !== agent[1].startsWith('copilot_')) return null;
  const route = agent ? { sourceId: agent[1], modelId: agent[2] } : parseApiConnectionModelId(id);
  return route && PLAN_SOURCE.test(route.sourceId) ? route : null;
}

export function planModelId(id, kind) {
  const route = planModel(id);
  if (!route) return undefined;
  if (kind === 'api') return apiConnectionModelId(route.sourceId, route.modelId);
  if (planTool(route.sourceId) === kind) return `${kind}/${route.sourceId}/${route.modelId}`;
}

// A plan registration has an opaque local id. The ordinal remains readable
// even when the account has signed out or a canvas is opened on another host.
export function planAccountLabel(id) {
  const source = planModel(id)?.sourceId ?? id;
  const match = PLAN_SOURCE.exec(source ?? '');
  return match ? `${match[1] === 'copilot' ? 'GitHub Copilot' : 'ChatGPT'} #${match[2]}` : undefined;
}

export function isApiConnectionId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
}

// A separate provider namespace ensures an unbound agent cannot quietly
// fall back to the local login when an API connection was selected.
export const AGENT_API_PREFIX = 'thoughtdag_api_';
export function agentApiSource(provider) {
  if (typeof provider !== 'string' || !provider.startsWith(AGENT_API_PREFIX)) return undefined;
  const id = provider.slice(AGENT_API_PREFIX.length);
  return isApiConnectionId(id) && !PLAN_SOURCE.test(id) ? id : undefined;
}
export function supportsAgentProtocol(runtime, protocol = 'chat') {
  return runtime === 'codex' ? protocol === 'responses'
    : runtime === 'pi' && (protocol === 'chat' || protocol === 'responses');
}

export function apiConnectionModelId(sourceId, modelId) {
  return `${MODEL_SOURCE_PREFIX}${sourceId}:${encodeURIComponent(modelId)}`;
}

export function parseApiConnectionModelId(id) {
  if (typeof id !== 'string' || !id.startsWith(MODEL_SOURCE_PREFIX)) return null;
  const value = id.slice(MODEL_SOURCE_PREFIX.length);
  const separator = value.indexOf(':');
  const sourceId = value.slice(0, separator);
  if (separator < 0 || !isApiConnectionId(sourceId)) return null;
  try {
    const modelId = decodeURIComponent(value.slice(separator + 1));
    return modelId ? { sourceId, modelId } : null;
  } catch {
    return null;
  }
}

/** Keep qualified catalog rows distinct while preserving the first legacy model route. */
export function apiProviderCatalog(providers, entryFactory, existingSourceNames = []) {
  const entries = Object.create(null);
  const aliases = new Map();
  const names = new Map();
  const ordinals = new Map();
  const sources = new Set();
  const connections = [];
  const countName = (map, name) => {
    const count = (map.get(name) ?? 0) + 1;
    map.set(name, count);
    return count;
  };
  for (const name of existingSourceNames) {
    countName(names, name);
    countName(ordinals, name);
  }
  for (const provider of (Array.isArray(providers) ? providers : []).slice(0, 12)) {
    const baseURL = String(provider?.baseURL ?? '').replace(/\/$/, '');
    if (!baseURL) continue;
    const models = (Array.isArray(provider.models) ? provider.models : [])
      .map(model => typeof model === 'string' ? { id: model } : model)
      .filter(model => typeof model?.id === 'string' && model.id).slice(0, 60);
    if (!models.length) continue;
    const name = String(provider.name || 'Custom').slice(0, 40);
    const sourceId = isApiConnectionId(provider.id) ? provider.id : undefined;
    if (sourceId && (sources.has(sourceId) || PLAN_SOURCE.test(sourceId))) continue;
    if (sourceId) sources.add(sourceId);
    const connectionName = typeof provider.connectionName === 'string' ? provider.connectionName.trim().slice(0, 60) : '';
    countName(names, name);
    connections.push({ provider, baseURL, name, sourceId, connectionName, models });
  }
  for (const { provider, baseURL, name, sourceId, connectionName, models } of connections) {
    const ordinal = countName(ordinals, name);
    const sourceLabel = names.get(name) > 1 ? `${name} (${ordinal})` : name;
    const makeEntry = entryFactory(provider, baseURL, name);
    for (const model of models) {
      let id;
      try { id = sourceId ? apiConnectionModelId(sourceId, model.id) : model.id; }
      catch { continue; }
      if (Object.hasOwn(entries, id)) continue;
      const shortId = model.id.includes('/') ? model.id.slice(model.id.indexOf('/') + 1) : model.id;
      entries[id] = {
        ...makeEntry(model), name: `${shortId} (${name})`, provider: name,
        ...(sourceId ? { modelId: model.id, sourceId, sourceLabel, ...(connectionName ? { connectionName } : {}) } : {}),
      };
      if (!aliases.has(model.id)) aliases.set(model.id, id);
    }
  }
  return { entries, aliases };
}

export function apiCatalogModel(id, entry) {
  const { name, provider, vision, modelId, sourceId, sourceLabel, connectionName } = entry;
  return { id, name, provider, vision, modelId, sourceId, sourceLabel, connectionName, ...chatReasoning(entry) };
}
