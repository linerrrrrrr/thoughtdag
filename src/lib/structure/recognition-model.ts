import { planModel } from '../../../runtime/api-model-sources.mjs';
import { llmCallAnswered, type ContextMessage } from '../api';
import { backgroundCall, BACKGROUND_TIMEOUT_MS, isApiModel } from '../background-model';
import { appSettings } from '../disk-storage';
import { modelName } from '../model-sources';
import { availableExecutionModels, getModelsOnce, type ModelData, type ModelInfo } from '../use-models';

export type RecognitionScope = 'document' | 'chapter';

// Keep the connection-qualified ID on this device, never in an attachment or a shared canvas.
const key = (scope: RecognitionScope) => 'thoughtdag.recognitionModel.' + scope;

export function recognitionPreference(scope: RecognitionScope) {
  try { return appSettings.getItem(key(scope)) ?? ''; } catch { return ''; }
}

export function rememberRecognitionModel(scope: RecognitionScope, model: string) {
  try {
    if (model) appSettings.setItem(key(scope), model);
    else appSettings.removeItem(key(scope));
  } catch { /* The current run can still use the explicit choice. */ }
}

export function recognitionModels(data: ModelData | null) {
  return availableExecutionModels(data, 'api').filter(model => {
    if (!isApiModel(model.id)) return false;
    const plan = planModel(model.id);
    if (!plan) return true;
    const account = data?.planChat?.accounts.find(item => item.id === plan.sourceId);
    return account?.connected && !account.error;
  });
}

export function recognitionLabel(model: ModelInfo, compact = false) {
  const source = model.sourceLabel || model.provider;
  const name = modelName(model, { label: source, agent: false });
  const parts = compact ? [model.connectionName || source, name] : [source, name, model.connectionName];
  return [...new Set(parts.filter(Boolean))].join(' · ');
}

export function recognitionOptions(data: ModelData | null) {
  const seen = new Set<string>(), repeated = new Set<string>();
  const options = recognitionModels(data).map(item => {
    const caption = recognitionLabel(item, true);
    if (seen.has(caption)) repeated.add(caption);
    seen.add(caption);
    return { item, caption };
  });
  return options.map(({ item, caption }) => ({
    ...item, caption: repeated.has(caption) ? recognitionLabel(item) : caption,
  }));
}

export class RecognitionConnectionError extends Error {}

// A preference in backgroundCall only affects the retry order. An explicit
// choice here must instead constrain every batch to this exact connection.
export async function requestRecognition(messages: ContextMessage[], model: string, signal: AbortSignal) {
  try {
    if (!model) return await backgroundCall(messages, { signal });
    const catalog = await getModelsOnce();
    signal.throwIfAborted();
    if (!recognitionModels(catalog).some(item => item.id === model)) throw new Error('Unavailable model');
    const reply = await llmCallAnswered(messages, undefined, model, { signal, timeoutMs: BACKGROUND_TIMEOUT_MS });
    if (reply.model !== model) throw new Error('Unexpected model');
    return { text: reply.text, model };
  } catch (error) {
    signal.throwIfAborted();
    throw new RecognitionConnectionError('Recognition request failed', { cause: error });
  }
}
