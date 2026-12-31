import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createOpenAI } from '@ai-sdk/openai';
import { streamText } from 'ai';
import { imageEvents } from './chat-media.mjs';
import { apiProviderCatalog, apiReasoning } from './api-model-sources.mjs';

export const isOpenRouter = baseURL => /^https:\/\/openrouter\.ai(?:\/|$)/i.test(String(baseURL));

/** Both proxy deployments use the same projection for every pass. */
export function streamChat({ experimental_transform: transform, ...options }) {
  return streamText({ ...options, include: { rawChunks: true },
    experimental_transform: transform ? [imageEvents, transform] : imageEvents });
}

/** Build a per-request registry overlay from browser-supplied providers. */
export function providerEntries(providers, openRouterCaps) {
  return apiProviderCatalog(providers, (provider, baseURL) => {
    const responses = provider.protocol === 'responses';
    const router = !responses && isOpenRouter(baseURL);
    const settings = { apiKey: provider.apiKey || 'none', baseURL };
    const make = responses ? createOpenAI(settings).responses : createOpenAICompatible({ ...settings, name: router ? 'openrouter' : 'compatible' });
    const extra = responses ? { providerOptions: { openai: { store: false } } }
      : router ? { providerOptions: { openrouter: { reasoning: { enabled: true } } } } : {};
    return model => ({
      responses, ...apiReasoning(model, baseURL),
      vision: model.vision ?? (openRouterCaps?.has(model.id) ? openRouterCaps.get(model.id).includes('image') : undefined),
      model: () => make(model.id), ...extra,
      ...(router ? { online: () => make(`${model.id}:online`) } : {}),
    });
  });
}

export function turnOptions(entry, effort) {
  if (!effort || !entry.efforts?.includes(effort)) return entry.providerOptions;
  if (entry.responses) return { openai: { store: false, reasoningEffort: effort, forceReasoning: true } };
  if (entry.providerOptions?.openrouter?.reasoning) return { openrouter: { reasoning: { effort } } };
  return { openaiCompatible: { reasoningEffort: effort } };
}
