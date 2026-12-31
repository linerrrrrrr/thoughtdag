import { API_BASE } from './constants';
import { chatStream } from './chat-stream';
import { withoutInlineImageData } from './answer-assets';
import { isLocalChat, planAccountLabel, planModelId } from '../../runtime/api-model-sources.mjs';
import { planFailure } from './plan-chat';
import { isAgentModel, agentCallStream, localChatStream } from './agents/agent-runtime';
import { toast, useUiStore } from './ui-store';
import { ensureAgentsFresh, getCachedModels, getModelsOnce, reportPlanIssue, setModelsCache } from './use-models';
import { t, fmt } from '../i18n';
import { storedProviders, storedProviderForModel, learnVision, pushProviders } from './runtime-providers';
import { directProvider, directLlmStream, directLlmCall } from './direct-llm';
import { errorText } from './error-text';
import { IN_HARNESS } from './embedded';
import type { AgentTurnOptions, FormAnswer } from '../types';

const API_URL = `${API_BASE}/api/claude`;
// Providers only travel when configured; undefined keeps .env-only setups
// byte-identical to before.
const statelessProviders = () => {
  const p = storedProviders();
  return p.length > 0 ? p : undefined;
};

const STREAM_URL = `${API_BASE}/api/stream`;
const PDF_EXTRACT_URL = `${API_BASE}/api/pdf-extract`;
const APPROVALS_URL = `${API_BASE}/api/approvals`;

async function checkLocalChat(id: string, images?: ImageAttachment[]) {
  await ensureAgentsFresh();
  const data = getCachedModels();
  const entry = data?.models.find(model => model.id === id);
  if (!entry || !data?.runtimes?.codex?.localChat) throw new Error(t('model.localChatUnavailable'));
  if (images?.length && !entry.vision) throw new Error(t('error.textOnlyModelImages'));
}

/** The person's answer to a pending question, back to the runtime that
    asked: a yes/no for a confirm, a value for a pick or a text, or a
    withdrawal. A desktop runtime's run answers through the shell; the
    harness bridge takes only the yes/no. False when nothing was waiting
    under that id any more — the runtime withdrew it, or the turn ended. */
export type QuestionAnswer = { confirmed: boolean; /** 'session': allow this for the rest of the conversation, not once */ scope?: 'session' } | { value: string } | { answers: FormAnswer[] } | { cancelled: true };
export async function answerApproval(request: { id: string; channel?: { runId: string } }, answer: QuestionAnswer | 'allowed-once' | 'allowed-session' | 'rejected'): Promise<boolean> {
  const id = request.id;
  const a: QuestionAnswer = typeof answer === 'string' ? { confirmed: answer !== 'rejected', ...(answer === 'allowed-session' ? { scope: 'session' as const } : {}) } : answer;
  if (request.channel?.runId && window.desktopAgents) {
    try { return await window.desktopAgents.answer(request.channel.runId, id, a); } catch { return false; }
  }
  // the harness bridge: a decision by name, or a form's answers (a skip is an empty batch)
  const body = 'answers' in a ? { answers: a.answers }
    : 'cancelled' in a ? { outcome: 'cancelled' }
    : { outcome: 'confirmed' in a && a.confirmed ? (a.scope === 'session' ? 'allowed-session' : 'allowed-once') : 'rejected' };
  try {
    const r = await fetch(`${APPROVALS_URL}/${encodeURIComponent(id)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export interface ContextMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** Internal canvas provenance; removed before ordinary API dispatch. */
  canvasSource?: import('../store/context-builder').MessageSource;
}

function apiMessage({ role, content }: ContextMessage): ContextMessage {
  return { role, content: role === 'assistant' ? withoutInlineImageData(content) : content };
}

export interface ImageAttachment {
  data: string; // base64
  mimeType: string;
  /** The image's companion text (its index) is already in the messages. */
  hasCompanion?: boolean;
  canvasSource?: { nodeId: string; attachmentId: string };
}

export interface PdfExtractResult {
  text: string;
  numPages: number;
  images?: string[]; // base64 PNG per page (absent if poppler unavailable)
  imagesUnavailable?: boolean;
}

// Import needs only the text layer. The reader renders original pages on demand.
export async function extractPdf(base64: string): Promise<PdfExtractResult> {
  const res = await fetch(PDF_EXTRACT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64, renderImages: false }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error(errorText(err, `HTTP ${res.status}`));
  }
  return res.json();
}

export interface LinkSnapshot { title: string; text: string; fetchedAt: string; html?: string }

// Server-side URL fetch for link nodes (browsers can't: CORS). Returns a
// stamped text snapshot — see /api/fetch-url in server.mjs.
export async function fetchUrlSnapshot(url: string): Promise<LinkSnapshot> {
  try {
    const res = await fetch(`${API_BASE}/api/fetch-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    if (!res.ok) {
      // Our endpoint always answers JSON; a non-JSON 404 is Express itself
      // saying the route doesn't exist — i.e. a proxy started before the
      // endpoint was added. Tell the user the actual fix.
      const err = await res.json().catch(() => ({
        error: res.status === 404
          ? 'Proxy has no /api/fetch-url — restart it (npm run server)'
          : `HTTP ${res.status}`,
      }));
      throw new Error(errorText(err, `HTTP ${res.status}`));
    }
    return res.json();
  } catch (err: unknown) {
    throw wrapError(err); // network failures get the "is the proxy running?" hint
  }
}

// Wrap transport failures with an actionable hint. Errors always THROW —
// callers decide how to surface them (toast, placeholder, silent).
function wrapError(err: unknown): Error {
  if (err instanceof DOMException && err.name === 'AbortError') return err as unknown as Error;
  const message = err instanceof Error ? err.message : 'Unknown error';
  return new Error(
    /fetch|network|Failed to fetch/i.test(message)
      ? `${message} — is the proxy running? (npm run server)`
      : message
  );
}


// The user's model choice outranks the vision stand-in: when the chosen
// model cannot see images but every image already has its companion text
// in the messages, drop the pixels and keep the model. The reroute (with
// its announcement + rescue) remains the fallback for UNindexed images.
async function imagesForModel(modelId: string | undefined, images?: ImageAttachment[]): Promise<ImageAttachment[] | undefined> {
  if (!images?.length) return images;
  const data = await getModelsOnce();
  // no explicit choice = the catalog default answers (mirror of the proxy)
  const effective = modelId ?? data?.default ?? undefined;
  const info = effective ? data?.models.find((m) => m.id === effective) : undefined;
  // explicit false only: unknown vision keeps the pixels so the first real
  // request can serve as the capability probe
  if (info && info.vision === false && images.every((i) => i.hasCompanion)) return undefined;
  return images;
}

// Direct connections bypass the proxy's vision reroute entirely: a text-only
// model reached browser-direct would receive raw image_url blocks and answer
// with a deserializer error in provider dialect. Refuse BEFORE the wire, in
// user language — the proxy path keeps its reroute + rescue instead.
async function guardDirectVision(modelId: string | undefined, images?: ImageAttachment[]): Promise<void> {
  if (!images?.length) return;
  const data = await getModelsOnce();
  const effective = modelId ?? data?.default ?? undefined;
  const info = effective ? data?.models.find((m) => m.id === effective) : undefined;
  if (info && info.vision === false) throw new Error(t('error.textOnlyModelImages'));
}

// Non-streaming call (used for background summaries)
export type LlmCallOptions = {
  /** a selection or classification call: ask the model not to think out loud (the proxy turns reasoning off where the provider allows) */
  fast?: boolean;
  /** give up after this long (background calls; a question the person asked waits as long as it takes) */
  timeoutMs?: number;
  /** An explicit editor action may be cancelled without waiting for its deadline. */
  signal?: AbortSignal;
};

export async function llmCall(contextMessages: ContextMessage[], images?: ImageAttachment[], modelOverride?: string, opts?: LlmCallOptions): Promise<string> {
  return (await llmCallAnswered(contextMessages, images, modelOverride, opts)).text;
}

/** llmCall that also says which model answered: the proxy names it, and it is not always the one asked for
 *  (an id the proxy does not know falls back to its default, an image reroutes to a vision model). */
export async function llmCallAnswered(contextMessages: ContextMessage[], images?: ImageAttachment[], modelOverride?: string, opts?: LlmCallOptions): Promise<{ text: string; model: string | undefined }> {
  opts?.signal?.throwIfAborted();
  const selected = modelOverride || useUiStore.getState().selectedModel || undefined;
  const modelId = planModelId(selected, 'api') ?? selected;
  contextMessages = contextMessages.map(apiMessage);
  images = await imagesForModel(modelId, images?.map(({ data, mimeType, hasCompanion }) => ({ data, mimeType, hasCompanion })));
  opts?.signal?.throwIfAborted();
  // The deadline cancels the request itself, on the proxy lane and the direct one alike (the proxy then stops the
  // upstream call, server.mjs), and its message names the wait
  const timeoutMs = opts?.timeoutMs;
  const deadline = timeoutMs ? new AbortController() : null;
  const timer = deadline ? setTimeout(() => deadline.abort(new Error(`no answer within ${Math.round(timeoutMs! / 1000)} s`)), timeoutMs) : undefined;
  const signal = opts?.signal && deadline ? AbortSignal.any([opts.signal, deadline.signal]) : opts?.signal ?? deadline?.signal;
  const timedOut = (err: unknown): unknown => (signal?.aborted ? signal.reason : err);
  if (modelId && isLocalChat(modelId)) {
    try {
      await checkLocalChat(modelId, images);
      return { text: await localChatStream(modelId, contextMessages, images, () => {}, signal), model: modelId };
    } catch (err) {
      throw timedOut(err);
    } finally { clearTimeout(timer); }
  }
  const direct = directProvider(modelId);
  if (direct && modelId) {
    try {
      await guardDirectVision(modelId, images);
      return { text: await directLlmCall(direct, modelId, contextMessages, images, signal), model: modelId };
    } catch (err: unknown) {
      throw timedOut(err);
    } finally { clearTimeout(timer); }
  }
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: contextMessages,
        images: images?.length ? images : undefined,
        model: modelId,
        ...(opts?.fast ? { fast: true } : {}),
        // browser-configured providers ride along on EVERY request — the
        // proxy builds a per-request registry and forgets it (stateless)
        providers: planAccountLabel(modelId) ? undefined : statelessProviders(),
      }),
      ...(signal ? { signal } : {}),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Unknown error' }));
      if (err.planError) throw planFailure(err.planError, modelId);
      throw new Error(errorText(err, `HTTP ${res.status}`));
    }

    const data = await res.json();
    if (planAccountLabel(modelId)) reportPlanIssue(modelId);
    return { text: data.text, model: typeof data.model === 'string' ? data.model : modelId };
  } catch (err: unknown) {
    throw wrapError(timedOut(err));
  } finally { clearTimeout(timer); }
}

export interface StreamCallbacks {
  queueRun?: import('./prompt-queue/types').RunIdentity;
  onRunStarted?: () => void;
  onRunCompleted?: () => void;
  onGuidanceReady?: (files: boolean) => void;
  /** The model selected by the proxy, including its default for an unknown selection. */
  onModelResolved?: (model: string) => void;
  onEffortResolved?: (effort: string) => void;
  /** An authoritative public runtime item snapshot, including progress and command output. */
  onAgentActivity?: (item: import('../types').AgentActivityEntry) => void;
  /** The model started a tool call (web_search / arxiv_search / semantic_scholar). */
  onToolCall?: (name: string, query: string) => void;
  /** The gateway's built-in web search is active for this generation. */
  onGatewaySearch?: () => void;
  /** All sources consulted during generation (sent once, at the end). */
  onSources?: (sources: import('../types').Reference[]) => void;
  /** Live thinking stays out of context. Only saved versions can be shared. */
  onReasoning?: (chunk: string, fullSoFar: string) => void;
  /** Opt in to bounded, passive images, independent of input attachments. */
  onMedia?: (media: import('../types').ResponseMedia) => void;
  /** Machine-readable responses must keep their original text intact. */
  separateFigures?: boolean;
  /** An agent runtime's tool call starting or ending, for the node's live trace. */
  onAgentTool?: (call: { id: string; name: string; query: string; phase: 'start' | 'end'; isError?: boolean }) => void;
  /** An agent runtime in the desktop app: what changed on disk during the turn. */
  onAgentChanges?: (changes: { changed: string[]; added: string[]; removed: string[]; truncated?: boolean }) => void;
  /** An agent runtime in the desktop app: which session this turn ran in. */
  onAgentSession?: (session: NonNullable<import('../types').ThoughtData['agentSession']>) => void;
  /** Inside DeepSeek Harness: the harness session this generation ran in
      (a fresh one, or the session it continued). */
  onHarnessSession?: (session: string, continued: boolean) => void;
  /** Inside DeepSeek Harness: the dsh turn a harness-agent question created —
      the canvas node retains the turn's identity. */
  onHarnessTurn?: (turn: { session: string; turn: number | null; userMessageId: string | null; seq: number | null }) => void;
  /** An agent runtime asks whether one action may proceed; the turn waits. */
  onApproval?: (request: Omit<import('../types').ApprovalRequest, 'askedAt'>) => void;
  /** The runtime learned the decision (the person's, or a cancellation). */
  onApprovalDecided?: (decision: { id: string; outcome: import('../types').ApprovalOutcome; value?: string | null; /** decided by a standing rule, nobody asked: the record is made from these */ auto?: boolean; name?: string; query?: string; rule?: string | null }) => void;
  /** The chosen model cannot see images: a vision model answers instead. */
  onRerouted?: (from: string, to: string) => void;
  /** The request is leaving — exactly this payload, after every image
      substitution or drop, on this lane. Fires again on a retry. */
  onDispatch?: (payload: { messages: ContextMessage[]; images: ImageAttachment[]; model: string; toolPrefs: ToolPrefs; lane: 'direct' | 'proxy' }) => void;
  /** The vision stand-in failed; the original model answers from the
      images' companion text. */
  onImageFallback?: (model: string) => void;
}

export interface ToolPrefs {
  explicitContextOnly?: boolean;
  web?: boolean;
  scholar?: boolean;
  mcp?: boolean;
}

/** Whether a request on this model declares tools (web or scholarly search,
 *  MCP), so the context's execution records can say which tools it has.
 *  Inside the harness only its own models search, through the host (an own
 *  OpenRouter interface searches as `:online`, without tools); browser-direct
 *  lanes carry none; the proxy declares a tool group whenever it is on. */
export function declaresTools(modelId: string | undefined, prefs: ToolPrefs): boolean {
  if (isLocalChat(modelId) || planAccountLabel(modelId)) return false;
  if (IN_HARNESS) return !!prefs.web && !(modelId && storedProviderForModel(modelId));
  if (directProvider(modelId)) return false;
  return !!(prefs.web || prefs.scholar || prefs.mcp);
}

// Streaming call — invokes onChunk with each text delta, returns full text
export async function llmCallStream(
  contextMessages: ContextMessage[],
  onChunk: (chunk: string, fullSoFar: string) => void,
  signal?: AbortSignal,
  images?: ImageAttachment[],
  callbacks?: StreamCallbacks,
  toolPrefs?: ToolPrefs,
  modelOverride?: string,
  /** Agent lanes only: which working directory the turn runs in, which
      session it continues, or which DSH session+turn anchor it forks from.
      The harness fields are ignored by every non-Harness backend. */
  harness?: { cwd?: string; workspaceRevision?: string; session?: string; forkSession?: string; forkAnchor?: string; extraContext?: string; sessionPath?: string; sessionId?: string; forkEntryId?: string; expectedTailEntryId?: string; nodeId?: string; continue?: boolean; permission?: 'auto' | 'allow'; agentOptions?: AgentTurnOptions },
  chatEffort?: string,
): Promise<string> {
  // On the Workers deployment, OpenRouter models stream straight from the
  // browser — the proxy's CPU allowance can't survive big contexts + heavy
  // thinking models, and the key staying local is a feature in itself.
  const modelId = modelOverride || useUiStore.getState().selectedModel || undefined;
  // Codex materializes structured history before its current turn. Legacy
  // agent runtimes keep their own context transport contract.
  if (modelId && isAgentModel(modelId)) {
    if (!window.desktopAgents) throw new Error('The local agent connection is unavailable. Start the local server or desktop app and retry.');
    const run = agentCallStream(contextMessages, onChunk, signal, images, callbacks, modelId, harness?.cwd ? { ...harness, cwd: harness.cwd } : undefined, harness?.nodeId, harness?.agentOptions, toolPrefs);
    if (!planAccountLabel(modelId)) return run;
    try {
      const result = await run;
      reportPlanIssue(modelId);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = message.match(/\bplan:(\w+)/)?.[1];
      if (code) throw planFailure(code, modelId);
      throw error;
    }
  }
  contextMessages = contextMessages.map(apiMessage);
  images = await imagesForModel(modelId, images?.map(({ data, mimeType, hasCompanion }) => ({ data, mimeType, hasCompanion })));

  if (modelId && isLocalChat(modelId)) {
    await checkLocalChat(modelId, images);
    return localChatStream(modelId, contextMessages, images, onChunk, signal, callbacks, toolPrefs?.explicitContextOnly, chatEffort);
  }

  // The proxy substituting a vision stand-in is a verdict on the model's
  // OWN eyes — a run that got rerouted must not teach vision:true below.
  let rerouted = false;
  let emittedImage = false;
  const cbs: StreamCallbacks = {
    ...callbacks,
    onMedia: callbacks?.onMedia && (media => {
      if (media.figures?.length) emittedImage = true;
      callbacks.onMedia?.(media);
    }),
    onRerouted: (from, to) => { rerouted = true; callbacks?.onRerouted?.(from, to); },
  };

  // One pass through whichever lane this deployment uses (browser-direct on
  // Workers, the local proxy everywhere else — including the desktop app).
  const sendOnce = async (imgs: ImageAttachment[] | undefined, chunkCb: typeof onChunk): Promise<string> => {
    const direct = directProvider(modelId);
    if (direct && modelId) {
      await guardDirectVision(modelId, imgs);
      callbacks?.onDispatch?.({ messages: contextMessages, images: imgs ?? [], model: modelId, toolPrefs: toolPrefs ?? {}, lane: 'direct' });
      return directLlmStream(direct, modelId, contextMessages, chunkCb, signal, imgs, cbs, toolPrefs?.web, toolPrefs?.explicitContextOnly, chatEffort);
    }
    callbacks?.onDispatch?.({ messages: contextMessages, images: imgs ?? [], model: modelId ?? '', toolPrefs: toolPrefs ?? {}, lane: 'proxy' });
    return proxyStream(imgs, chunkCb);
  };

  // ── Lazy capability learning ──
  // Providers don't publish vision metadata (only OpenRouter does), so for
  // a browser-configured model nobody has declared, the first real image
  // request IS the probe. Success writes vision:true back; a pre-stream
  // failure gets one pixel-free retry, and only THAT retry succeeding pins
  // the blame on the images (differential diagnosis — a transient error
  // never mislabels). Server-.env and gateway models keep their own paths.
  const storedModel = modelId ? storedProviderForModel(modelId)?.model : undefined;
  const declared = storedModel?.vision;
  if (images?.length && modelId && storedModel && declared !== false) {
    const short = storedModel.id.split('/').pop() ?? storedModel.id;
    const learn = (vision: boolean, toastKey: 'toast.visionLearnedTrue' | 'toast.visionLearnedFalse') => {
      if (!learnVision(modelId, vision)) return;
      void pushProviders(storedProviders()).then(setModelsCache).catch(() => {});
      toast('info', fmt(t(toastKey), { m: short }));
    };
    let emitted = false;
    try {
      const text = await sendOnce(images, (chunk, full) => { emitted = true; onChunk(chunk, full); });
      if (declared === undefined && !rerouted && text.trim()) learn(true, 'toast.visionLearnedTrue');
      return text;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (emitted || emittedImage || rerouted) throw err; // mid-stream failures are not capability verdicts
      if (declared === true) {
        // a hand-declared vision mark failed on images: keep the failure,
        // point at the switch that can fix it
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`${msg} ${t('error.visionDeclaredHint')}`);
      }
      const text = await sendOnce(undefined, onChunk);
      if (text.trim()) learn(false, 'toast.visionLearnedFalse');
      return text;
    }
  }
  return sendOnce(images, onChunk);

  async function proxyStream(imgs: ImageAttachment[] | undefined, chunkCb: typeof onChunk): Promise<string> {
    const plan = planAccountLabel(modelId);
  try {
    const res = await fetch(STREAM_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: contextMessages,
        images: imgs?.length ? imgs : undefined,
        ...(toolPrefs?.explicitContextOnly && { explicitContextOnly: true }),
        webSearch: toolPrefs?.web,
        scholarSearch: toolPrefs?.scholar,
        mcpTools: toolPrefs?.mcp,
        ...(!toolPrefs?.explicitContextOnly && useUiStore.getState().searchEnginePref !== 'server'
          ? { searchEngine: useUiStore.getState().searchEnginePref }
          : {}),
        ...(!plan && !toolPrefs?.explicitContextOnly && useUiStore.getState().anysearchKey ? { anysearchKey: useUiStore.getState().anysearchKey } : {}),
        model: modelId,
        providers: plan ? undefined : statelessProviders(),
        ...(chatEffort && { effort: chatEffort }),
        ...(harness ? { harness } : {}),
      }),
      signal,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Unknown error' }));
      if (err.planError) throw planFailure(err.planError, modelId);
      throw new Error(errorText(err, `HTTP ${res.status}`));
    }

    cbs.onRunStarted?.();
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const stream = chatStream(chunkCb, cbs);
    // Older bridges send only [DONE]. Newer ones also report whether the
    // last pass actually completed or was cut short by a provider limit.
    let finishReason: string | undefined;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trimStart();
        if (data === '[DONE]') {
          if (finishReason === undefined || finishReason === 'stop') cbs.onRunCompleted?.();
          continue;
        }
        try {
          const parsed = JSON.parse(data);
          if (parsed.planError) throw planFailure(parsed.planError, modelId);
          if (parsed.error) throw new Error(errorText(parsed.error, 'Upstream stream error'));
          if (typeof parsed.finishReason === 'string') finishReason = parsed.finishReason;
          if (typeof parsed.model === 'string') cbs.onModelResolved?.(parsed.model);
          if (typeof parsed.effort === 'string') cbs.onEffortResolved?.(parsed.effort);
          stream.push(parsed);
          if (harness && parsed.toolImages) stream.toolImages(parsed.toolImages);
          if (typeof parsed.tool?.name === 'string' || typeof parsed.tool?.query === 'string') {
            const { name, query } = parsed.tool;
            cbs.onToolCall?.(typeof name === 'string' ? name : '', typeof query === 'string' ? query : '');
          }
          if (parsed.gatewaySearch) {
            cbs.onGatewaySearch?.();
          }
          // the harness could not run this turn in the canvas's permission mode: say so once
          if (parsed.permission && parsed.permission.applied === false) {
            const why = parsed.permission.reason === 'custom' ? 'agent.permissionCustom' : 'agent.permissionUnavailable';
            toast('info', fmt(t(why), { mode: t(parsed.permission.mode === 'auto' ? 'agent.permAuto' : 'agent.permAllow') }), 9000);
          }
          // Harness routing frames (only the embedded dsh bridge sends them)
          if (typeof parsed.harnessSession === 'string') {
            cbs.onHarnessSession?.(parsed.harnessSession, !!parsed.continued);
          }
          if (parsed.harnessTurn?.session) {
            cbs.onHarnessTurn?.(parsed.harnessTurn);
          }
          if (parsed.approval?.id) {
            cbs.onApproval?.(parsed.approval);
          }
          if (parsed.approvalDecided?.id) {
            cbs.onApprovalDecided?.(parsed.approvalDecided);
          }
          if (Array.isArray(parsed.sources)) {
            cbs.onSources?.(parsed.sources);
          }
          // model substitution is never silent: say who answers, and why
          if (parsed.rerouted?.to) {
            toast('info', fmt(t('toast.visionRerouted'), { from: parsed.rerouted.from, to: parsed.rerouted.to }), 7000);
            cbs.onRerouted?.(parsed.rerouted.from, parsed.rerouted.to);
          }
          if (parsed.imageFallback?.model) {
            toast('info', fmt(t('toast.imagesAsText'), { model: parsed.imageFallback.model }), 9000);
            cbs.onImageFallback?.(parsed.imageFallback.model);
          }
        } catch (e) {
          if (e instanceof Error && e.message !== data) throw e;
        }
      }
    }

    if (plan && finishReason !== 'stop') throw planFailure('incomplete', modelId);
    if (plan) reportPlanIssue(modelId);
    // An empty stream returns empty — the caller turns it into a retryable
    // failure. (This used to return a literal 'No response' string, which
    // masqueraded as a real answer and bypassed the empty-output handling.)
    return stream.text;
  } catch (err: unknown) {
    // AbortError passes through untouched for stop-generation handling
    throw wrapError(err);
  }
  }
}
