import { isLocalChat, LOCAL_CHAT_INSTRUCTIONS, planModel } from '../../../runtime/api-model-sources.mjs';
import { llmCallStream, type ContextMessage } from '../api';
import { BACKGROUND_TIMEOUT_MS, isApiModel, tryApiModels } from '../background-model';
import type { RecognitionAttempt, RecognitionLog } from './recognition-log';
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

// Track dispatch separately from the first response. A started local run
// gives no evidence about what the upstream model has seen.
export async function requestRecognition(messages: ContextMessage[], model: string, signal: AbortSignal,
  log: RecognitionLog, batch?: RecognitionAttempt['batch']) {
  let received = false;
  async function attempt(id: string) {
    signal.throwIfAborted();
    const update = log.begin({ messages, requested: id, batch, state: 'preparing', startedAt: Date.now(),
      text: '', updates: 0, baseInstructions: isLocalChat(id) ? LOCAL_CHAT_INSTRUCTIONS : undefined });
    const deadline = AbortSignal.timeout(BACKGROUND_TIMEOUT_MS);
    const active = AbortSignal.any([signal, deadline]);
    let resolved = id, complete = false, updates = 0, hasImages = false;
    try {
      if (model && !recognitionModels(await getModelsOnce()).some(item => item.id === id)) throw new Error('Unavailable model');
      active.throwIfAborted();
      const text = await llmCallStream(messages, (_chunk, full) => {
        if (active.aborted) return;
        if (full.length) received = true;
        update({ text: full, updates: ++updates, state: full ? 'receiving' : 'waiting' });
      }, active, undefined, {
        onDispatch: payload => update({ messages: payload.messages, dispatchedAt: Date.now(), state: 'waiting' }),
        // Keep labels and proposed ranges parseable, including mixed JSON
        // and prose. Only the presentation combines text and pictures.
        separateFigures: true,
        onMedia: media => {
          if (active.aborted) return;
          hasImages = !!media.figures?.length;
          received = true;
          update({ ...media, state: 'receiving' });
        },
        onReasoning: (_, reasoning) => {
          if (active.aborted) return;
          received = true;
          update({ reasoning, state: 'receiving' });
        },
        onModelResolved: name => { resolved = name; update({ model: name }); },
        onRunCompleted: () => { complete = true; },
      }, { explicitContextOnly: true, web: false, scholar: false, mcp: false }, id);
      active.throwIfAborted();
      if (model && resolved !== model) throw new Error('Unexpected model');
      if (!complete || (!text.trim() && (!hasImages || batch))) throw new Error('Incomplete recognition response');
      update({ state: 'complete', endedAt: Date.now(), text });
      return { text, model: resolved, hasImages };
    } catch (error) {
      update({ endedAt: Date.now(), state: signal.aborted ? 'stopped' : deadline.aborted ? 'timeout'
        : model && resolved !== model ? 'mismatch' : received ? 'incomplete' : 'failed' });
      throw error;
    }
  }
  try {
    // Never combine two models' replies or retry after any partial output.
    return model ? await attempt(model) : await tryApiModels(attempt, { signal, canRetry: () => !received });
  } catch (error) {
    signal.throwIfAborted();
    throw new RecognitionConnectionError('Recognition request failed', { cause: error });
  }
}
