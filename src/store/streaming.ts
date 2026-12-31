import type { StoreApi } from 'zustand';
import { getContextPath, isConversationStart } from '../lib/graph';
import { upstreamFingerprint, upstreamParts, recordParts, recordsForAgent, recordsWithTools, type MessageSource } from './context-builder';
import { appendHighlightPrompt } from '../lib/highlight-prompt';
import { resolveNodeNumberReferences } from '../lib/node-numbers';
import { attachmentOfficeFormat, hasNativeOfficeSource } from '../lib/office-formats';
import { sha256Hex, canonicalStringify } from '../lib/context-bundle';
import { pruneHighlights, resolvedHighlights } from '../lib/highlight-match';
import { summariesForVersions } from './node-content';
import { llmCallStream, declaresTools, type ContextMessage, type ImageAttachment } from '../lib/api';
import { harnessOutbound, markHarnessTurn, stampHarnessTurn, isHarnessAgentModel } from '../lib/agents/harness-bridge';
import { agentOutbound, adoptAgentTurn, deriveFollowupModel, isAgentModel, runtimeOf } from '../lib/agents/agent-runtime';
import { rulesBody, withCanvasRules } from '../lib/agents/canvas-rule-source';
import { countTokens, activeSummary } from '../utils';
import { toast, useUiStore } from '../lib/ui-store';
import { availableExecutionModels, getCachedModels, getModelsOnce, reconcileModelId, describeModel } from '../lib/use-models';
import { contextLengthFor } from '../lib/runtime-providers';
import { isLocalChat, parseApiConnectionModelId } from '../../runtime/api-model-sources.mjs';
import { displayModelName, modelEffort } from '../lib/model-sources';
import { answerSessions, contextSignal, hasPriorAnswer, usesMemory, usesRecall } from '../lib/context-policy';
import { memoryContextBlock, judgeMemory } from '../lib/memory';
import { fetchRecallItems, recallContextBlock } from '../lib/recall';
import { fillCards } from '../lib/recall-cards';
import { judgeAvailable, decideTakeaway } from '../lib/judge';
import { buildLadder, ladderPreference, inFlight, levelText, type LadderOptions } from '../lib/ladder';
import { backgroundCall, BackgroundCallError } from '../lib/background-model';
import { ladderContextFor } from '../lib/ladder-context';
import type { HighlightPromptSnapshot, Ladder } from '../types';
import { t, fmt } from '../i18n';
import { notifyWaiting } from '../lib/agents/waiting';
import { isViewerMode } from '../lib/viewer';
import type { Reference } from '../types';
import { webReferenceVersions } from '../lib/web-references';
import type { QueuedAsk, StoreState } from './types';
import { useProjects } from './projects';
import { canvasIdFor, getCanvasStore, holdCanvas } from './canvas-sessions';
import { beginTask } from './running-tasks';
import { publishQueueRun } from '../lib/prompt-queue/run-events';
import type { RunObservation } from '../lib/prompt-queue/types';
import { settleAgentActivity, upsertAgentActivity } from '../lib/agent-activity';
import { hasGeneratedImage } from '../lib/activity-media';
import { isInterruptedResponse, nodeExecutionKind, resolveNodeModel, supportedAgentOptions } from '../lib/node-execution';
import { toolAttachmentsFingerprint, type CodexNativeHistory } from '../lib/agents/codex-history';
import type { CodexVisualSnapshot } from '../lib/codex-visuals';
import { captureCodexVisuals } from '../lib/codex-visual-host';
import { codexThreadId, codexVersionThreadIds } from '../lib/codex-thread-link';
import type { AgentActivityEntry, ResponseMedia } from '../types';
import { answerWithFigures, finishResponseMedia, withoutInlineImageData } from '../lib/answer-assets';

// Background summary generation — fire and forget. Display channel ONLY:
// the human reads the summary on the map, the model always reads the full
// text. Short answers fit on the card as-is and skip the call.
// The judge sees the MAP itself as context: the takeaway lines already on
// the ancestor path (with their tags). That keeps terminology aligned
// across plaques and classifications aware of what the thinking already
// ruled out or decided — the lines read as one progression, not islands.
export const SUMMARY_MIN_CHARS = 400;
export function generateSummary(nodeId: string, question: string, response: string, setSummary: (id: string, summary: string, forResponse: string, type?: string, topic?: string, confidence?: number, conclusive?: number) => void, mapLines?: string[], ladder?: { model?: string; set: (id: string, forResponse: string, ladder: Ladder | null) => void } & LadderOptions) {
  // The exact response still identifies the version to update. Background
  // models and their text budgets only need the surrounding prose.
  const prose = withoutInlineImageData(response);
  if (prose.length < SUMMARY_MIN_CHARS || useUiStore.getState().explicitContextOnly) return Promise.resolve();
  const signal = contextSignal('automatic');
  // One rule for who summarises: the model that answered when it is an API
  // model, then the shared background order (lib/background-model.ts), which
  // is all an agent's answer gets and which takes over whenever a model fails.
  const prefer = ladderPreference(ladder?.model);
  // With a judge, the MOVE (rule-out, decision, pivot, open, plain step) is a
  // typed decision with a probability; the model's own tag stands in when
  // no judge answers. The takeaway line is still the model's — a judge
  // does not write.
  const judged: Promise<{ kind: string; p: number; conclusive: number } | null> = judgeAvailable()
    ? decideTakeaway(question, prose, signal).then((d) => ({ kind: d.kind, p: d.p, conclusive: d.conclusive })).catch(() => null)
    : Promise.resolve(null);
  // target the version this summary was computed FOR, not whichever version the user has navigated to since
  const settle = (text: string, topic: string | undefined, modelType: string) => judged.then((j) => {
    if (signal.aborted) return;
    if (j) setSummary(nodeId, text, response, j.kind, topic, j.p, j.conclusive);
    else setSummary(nodeId, text, response, modelType, topic);
  });
  // The plain line on its own: the route from before the ladder, still used when no
  // ladder is wanted, and as the fallback when the ladder call came back unusable.
  const mapBlock = mapLines && mapLines.length > 0
    ? `Takeaway lines already on the map, along this node's ancestor path (oldest first):\n${mapLines.join('\n')}\n\nUse those lines ONLY to align terminology and avoid repeating them. Classify this exchange's epistemic move on its own merits, independent of the lines above.\n\n`
    : '';
  const viaLine = () => backgroundCall([
    { role: 'user', content: question },
    { role: 'assistant', content: prose },
    { role: 'user', content: `${mapBlock}Compress the above exchange for a map plaque. Output exactly ONE line in the format: TAG | topic | takeaway\n\nTAG classifies the epistemic move: INSIGHT (learned or confirmed something), RULEOUT (killed a hypothesis or option), DECISION (chose among options), PIVOT (reframed the question or direction), OPEN (raised a new unresolved question). Most exchanges are INSIGHT.\n\ntopic: the subject as a bare noun phrase. Hard limit: 6 characters for CJK languages, 14 characters otherwise.\n\ntakeaway: the conclusion, stated first and plainly, as one clause. Hard limit: 18 characters for CJK languages, 40 characters otherwise — it must fit whole on a small plaque, never truncated. A reader scanning many such lines should see how the thinking progressed.\n\nBoth in the same language as the question. Never use dash characters (—, –, -) inside topic or takeaway; use commas or colons instead. Output only that one line.` },
  ], { prefer, fast: true, signal }).then(({ text: raw }) => {
    // "TAG | topic | takeaway" — older models or drift may still answer
    // "TAG: text"; unknown/missing tags degrade to the unmarked default
    const line = raw.trim().split('\n')[0].trim();
    const three = line.match(/^(INSIGHT|RULEOUT|DECISION|PIVOT|OPEN)\s*[|｜:：]\s*([^|｜]+?)\s*[|｜]\s*(.+)$/is);
    const two = three ? null : line.match(/^(INSIGHT|RULEOUT|DECISION|PIVOT|OPEN)[:：|｜]\s*(.+)$/is);
    const modelType = (three?.[1] ?? two?.[1])?.toLowerCase() ?? 'insight';
    const topic = three ? three[2].trim() : undefined;
    const text = three ? three[3].trim() : (two ? two[2].trim() : line);
    return settle(text, topic, modelType);
  });
  if (!ladder) return viaLine().catch(err => { if (!signal.aborted) noteSummaryFailure(err); });
  // The zoom ladder (lib/ladder.ts): ONE call writes topic, takeaway and brief with
  // the thread in view and points at the evidence sentences. Its takeaway IS the
  // plaque's line, so no second line is written; when it lands, setLadder also
  // rewrites the plain summary and topic so the plaque and the ladder never
  // disagree. A reply it cannot use falls back to the plain line; when no model
  // answered at all, the line would ask the same models again, so the plaque
  // keeps its local ladder and the person hears once where to retry. No API
  // model at all (agent-only setups): no call, nothing to say.
  inFlight.add(nodeId);
  return (async () => {
    const l = await buildLadder(question, prose, prefer, { signal, context: ladder.context, thread: ladder.thread, parentAnswer: ladder.parentAnswer });
    if (signal.aborted) return;
    ladder.set(nodeId, response, l);
    if (l) await settle(levelText(l, 1), levelText(l, 0), l.move ?? 'insight');
    else await viaLine();
  })().catch(err => { if (!signal.aborted) noteSummaryFailure(err); }).finally(() => inFlight.delete(nodeId));
}

// A summary that no model wrote is said once per session, with what the
// models answered and where to try again; after that the plaques quietly keep
// their local ladders (the cause is the same until the setup changes).
let summaryFailureNoted = false;
function noteSummaryFailure(e: unknown): void {
  // anything else is a fault in the pipeline itself: not for a toast, but not to vanish either
  if (!(e instanceof BackgroundCallError)) { console.warn('[summary] not written:', e); return; }
  if (!e.tried.length || summaryFailureNoted) return;
  summaryFailureNoted = true;
  const first = e.tried[0];
  toast('info', fmt(t('ladder.bgFailed'), { models: e.tried.map((x) => describeModel(x.model)).join(t('ladder.bgFailedJoin')), error: first.error, action: t('ctx.reselectLadder') }), 12000);
}

/** The map lines a fresh takeaway should align with: the ancestor path's
    tagged takeaways (nearest 8), prefixed by the map's opening question. */
export function collectMapLines(nodeId: string, nodes: StoreState['nodes'], edges: StoreState['edges']): string[] {
  // an archived step is out of the context, so out of the map the summariser aligns with (as in ladderContextFor)
  const ordered = getContextPath(nodeId, nodes, edges, { wholeNodesOnly: true }).filter((n) => !n.data.archived);
  const TAG: Record<string, string> = { ruleout: 'RULEOUT', decision: 'DECISION', pivot: 'PIVOT', open: 'OPEN' };
  const lines = ordered
    .filter((n) => n.id !== nodeId)
    .map((n) => {
      const s = activeSummary(n.data);
      if (!s) return null;
      const type = n.data.summaryTypes?.[n.data.responseIndex];
      return `- ${type && TAG[type] ? `${TAG[type]}: ` : ''}${s}`;
    })
    .filter((l): l is string => !!l)
    .slice(-8);
  const root = ordered.find((n) => n.id !== nodeId
    && !['markdown', 'file', 'link', 'frame', 'todo'].includes(n.data.stepKind ?? '')
    && isConversationStart(n.id, edges));
  if (root?.data.question) lines.unshift(`Opening question of the map: ${root.data.question.slice(0, 200)}`);
  return lines;
}

type Set = StoreApi<StoreState>['setState'];
type Get = StoreApi<StoreState>['getState'];

/**
 * The one streaming pipeline for filling a node's response:
 * register an AbortController (Stop button) → stream chunks into
 * `data.response` → on completion write response/versions/tokenCount and
 * collapse → settleNode → kick off the background summary.
 * On abort or error, whatever streamed so far is kept.
 */
export async function runNodeGeneration(
  set: Set,
  get: Get,
  nodeId: string,
  opts: {
    question: string;
    messages: ContextMessage[];
    images?: ImageAttachment[];
    /** append = keep earlier responses as versions. */
    versionMode?: 'replace' | 'append';
    /** Extra work after the final state write, before settleNode (e.g. re-layout). */
    onSuccess?: (response: string) => void;
    /** where each context message came from — the members of this request */
    sources?: MessageSource[];
    highlightPrompt?: HighlightPromptSnapshot;
    queued?: QueuedAsk;
    card?: import('../lib/side-cards/turn').CardTurn;
  },
): Promise<void> {
  // Read-only viewer: no generation whatsoever — belt-and-braces behind the
  // hidden UI (a missed button must still be inert).
  if (isViewerMode) return;
  const { question, images, onSuccess, versionMode = 'replace' } = opts;
  let { messages } = opts;
  const settings = useUiStore.getState();
  const explicitOnly = settings.explicitContextOnly;
  const automaticSignal = contextSignal('automatic');
  const memorySignal = usesMemory(settings) ? contextSignal('memory') : undefined;
  const recallSignal = usesRecall(settings) ? contextSignal('recall') : undefined;
  const ownerId = canvasIdFor(get);
  if (ownerId && getCanvasStore(ownerId)?.getState !== get) return;
  const projectId = ownerId ?? useProjects.getState().activeId;
  const task = beginTask(get, projectId ?? '', nodeId, question);
  const { controller: abortController, isCurrent } = task;
  const identity = projectId && { projectId, nodeId, runId: crypto.randomUUID(), versionKey: crypto.randomUUID() };
  let observed: RunObservation | null = identity ? { ...identity, status: 'running', canSteer: false, canSteerAttachments: false } : null;
  let terminal: RunObservation['status'] = 'failed';
  let transportCompleted = false;
  let admitted = false;
  const startedAt = performance.now();
  let responseDurationMs: number | undefined;

  try {
  // A retry is starting — clear any previous failure flag and reasoning
  // buffer, and mark the old response as awaiting replacement (the canvas
  // shows the live thinking instead of the stale text while it streams).
  set((state) => ({
    nodes: state.nodes.map((n) =>
      n.id === nodeId
        ? { ...n, data: { ...n.data, generationFailed: undefined, reasoning: undefined, toolProgress: undefined, agentActivity: [], pendingApprovals: undefined, liveCodexThreadId: undefined, liveGeneration: undefined, liveResponseMedia: undefined,
            codexThreadIds: codexVersionThreadIds(n.data), livePromptVersion: observed?.versionKey, liveHighlightPrompt: opts.highlightPrompt,
            highlights: resolvedHighlights(n.data),
            restreaming: n.data.response ? true : undefined } }
        : n
    ),
  }));
  if (observed) publishQueueRun(observed, true);

  let references: Reference[] | undefined;
  let capturedForRun: CodexNativeHistory | undefined;
  let visualSnapshots: CodexVisualSnapshot[] | undefined;
  let runThreadId: string | null = null;
  let receivedAgentSession = false;

  // Model provenance: pinned override, else the global pick, else the
  // server default. A pin that isn't reachable here (imported canvas,
  // revoked key) reconciles to the same family locally, or falls back to
  // the global pick — SAID OUT LOUD and recorded as what actually ran,
  // never silently mismatched between execution and provenance.
  const executionData = get().nodes.find((n) => n.id === nodeId)?.data;
  const repeating = hasPriorAnswer(executionData);
  const priorSessions = executionData && repeating ? answerSessions(executionData) : undefined;
  const recallExclusions = { excludeSession: projectId, excludeAgentSessions: priorSessions };
  const selectedModel = useUiStore.getState().selectedModel;
  const pinnedRaw = deriveFollowupModel(executionData, selectedModel);
  let pinnedModel = pinnedRaw;
  // A verified local catalog is enough to start an Agent even if the API list is still loading.
  const cachedModels = getCachedModels();
  const executionKind = nodeExecutionKind(executionData);
  const localAgentReady = (executionKind !== 'api' || isLocalChat(pinnedRaw)) && availableExecutionModels(cachedModels, executionKind)
    .some(model => !pinnedRaw || model.id === pinnedRaw
      || (pinnedRaw.endsWith('/default') && runtimeOf(model.id) === runtimeOf(pinnedRaw)));
  const modelData = localAgentReady ? cachedModels : await getModelsOnce();
  const serverDefaultModel: string | null = modelData?.default ?? null;
  if (pinnedRaw && !isLocalChat(pinnedRaw) && !isAgentModel(pinnedRaw) && !parseApiConnectionModelId(pinnedRaw) && modelData && modelData.models.length > 0) {
    const r = reconcileModelId(pinnedRaw, modelData.models);
    if (r !== pinnedRaw) {
      pinnedModel = r ?? undefined;
      if (!r || displayModelName(r) !== pinnedRaw) {
        toast('info', fmt(t(r ? 'node.pinnedModelRemapped' : 'node.pinnedModelUnavailable'), r ? { m: pinnedRaw, r: displayModelName(r) } : { m: pinnedRaw }), 7000);
      }
    }
  }

  // Vision reroute / image fallback report who actually answered — that is
  // what generatedBy must record (execution and provenance never diverge).
  let actualModel: string | undefined;
  let gatewaySearched = false;
  // Capture the runtime and session that actually answer this node.
  // Resolved ONCE, here: the picker may change while this node runs, and the
  // node must record what it was asked with, not what the picker says later
  const requestedModel = resolveNodeModel(executionData ? { ...executionData, model: pinnedModel } : undefined, selectedModel ?? serverDefaultModel, modelData?.models);
  task.update({ model: requestedModel ?? '' });
  const selectedAgentModel = modelData?.models.find(model => model.id === requestedModel);
  const savedAgentOptions = supportedAgentOptions(executionData?.agentOptions, selectedAgentModel);
  const level = modelEffort(selectedAgentModel, savedAgentOptions, useUiStore.getState().agentEffortDefaults);
  // Snapshot the choice for this model. An empty value leaves its native default in charge.
  const agentOptions = selectedAgentModel && isAgentModel(requestedModel)
    ? { ...savedAgentOptions, effort: level.requested ?? '' }
    : savedAgentOptions;
  // Chat sends the advertised default explicitly so the value shown is the one requested.
  const chatEffort = executionKind === 'api' ? level.effort : undefined;
  const showGeneration = (model?: string, effort?: string) => {
    if (!model || !isCurrent()) return;
    const previous = get().nodes.find(n => n.id === nodeId)?.data.liveGeneration;
    if (previous?.model === model && previous.effort === effort) return;
    set(state => ({ nodes: state.nodes.map(n => n.id === nodeId
      ? { ...n, data: { ...n.data, liveGeneration: { model, effort } } } : n) }));
  };
  const recordModel = (id: string) => {
    if (!isCurrent() || id === (actualModel ?? requestedModel)) return;
    actualModel = id;
    task.update({ model: id });
    showGeneration(id, id === requestedModel ? level.effort : undefined);
  };
  showGeneration(requestedModel, level.effort);
  let harnessSession: string | undefined;
  let harnessTurn: { session: string; turn: number | null; userMessageId: string | null; seq: number | null } | null = null;

  const writeFinal = (response: string, failed = false, activityStatus: Exclude<AgentActivityEntry['status'], 'running'> = failed ? 'failed' : 'completed') => {
    if (!isCurrent()) return; // superseded: a newer generation owns this node
    const tokenCount = countTokens((get().nodes.find((n) => n.id === nodeId)?.data.question ?? question) + response);
    const modelUsed = actualModel ?? requestedModel;
    get().logEvent('generate', nodeId, { chars: response.length, ...(modelUsed ? { model: modelUsed } : {}), ...(failed ? { failed: true } : {}) });
    // Provenance: fingerprint what this answer depended on, AT completion —
    // the staleness pass compares this against the live upstream fingerprint.
    const contextHash = upstreamFingerprint(nodeId, get().nodes, get().edges);
    const contextParts = recordParts(upstreamParts(nodeId, get().nodes, get().edges));
    set((state) => ({
      nodes: state.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        // keep (response, generatedBy, reasoning, generatedAt, editedAt) tuples aligned through the empty-filter.
        // A FAILED replace also keeps them: the failure placeholder must not
        // wipe real earlier versions (the failure banner offers switching
        // back). Stale placeholders from earlier failed rounds are dropped
        // so repeated retries don't stack failure entries.
        const failText = new Set([t('node.failedPlaceholder'), t('node.emptyResponse')]);
        const kept = versionMode === 'append' || failed || activityStatus === 'interrupted'
          ? n.data.responses.map((r, i) => ({ i, r, q: n.data.questions?.[i], by: n.data.generatedBy?.[i], rs: n.data.reasonings?.[i], rt: n.data.reasoningTokens?.[i], at: n.data.generatedAts?.[i], ed: n.data.editedAts?.[i], gw: n.data.gatewaySearches?.[i], ef: n.data.generatedEfforts?.[i], ac: n.data.agentActivities?.[i], ch: n.data.codexHistories?.[i], threadId: n.data.codexThreadIds?.[i] ?? n.data.codexHistories?.[i]?.threadId, visuals: n.data.codexVisuals?.[i] })).filter(({ r, ac }) => r && !(failed && failText.has(r) && !ac?.length))
          : [];
        const now = new Date().toISOString();
        const responses = [...kept.map(({ r }) => r), response];
        const keptIndices = kept.map(({ i }) => i);
        const summaries = summariesForVersions(n.data, [...keptIndices, undefined]);
        const highlightPrompts = appendHighlightPrompt(n.data, keptIndices);
        const insertedAnswers = n.data.insertedAnswers ? [...kept.map(({ i }) => n.data.insertedAnswers?.[i]), undefined] : undefined;
        const oldReferences = webReferenceVersions(n.data);
        const priorReferences = oldReferences && kept.length ? kept.map(({ i }) => oldReferences[i]) : undefined;
        const interruptedResponses = [...kept.map(({ i }) => isInterruptedResponse(n.data, i)), activityStatus === 'interrupted'];
        // the (question, answer) pair rail: editQuestion pinned old wordings
        // already; anything still absent shared the current wording
        const questions = [...kept.map(({ q }) => q ?? n.data.question), n.data.question];
        const graphReferenceVersions = n.data.graphReferenceVersions || n.data.graphReferenceIds?.length
          ? [...keptIndices.map(i => n.data.graphReferenceVersions?.[i] ?? []), n.data.graphReferenceIds ?? []]
          : undefined;
        const generatedBy = [...kept.map(({ by }) => by), modelUsed];
        const gatewaySearches = [...kept.map(({ gw }) => gw), gatewaySearched || undefined];
        // Prefer a runtime report over the requested level captured for this turn.
        const turnEffort = receivedAgentSession && isAgentModel(modelUsed) ? n.data.agentSession?.effort : undefined;
        const generatedEfforts = [...kept.map(({ ef }) => ef), turnEffort ??
          (n.data.liveGeneration?.model === modelUsed ? n.data.liveGeneration?.effort : undefined)];
        const reasonings = [...kept.map(({ rs }) => rs), n.data.reasoning || undefined];
        const reasoningForwarded = n.data.reasoningForwarded
          ? [...keptIndices.map(i => n.data.reasoningForwarded?.[i] === true), false] : undefined;
        // Adoption runs before this append, while responseIndex still selects the old answer.
        const runTokens = receivedAgentSession ? n.data.reasoningTokens?.[n.data.responses.length] : undefined;
        const reasoningTokens = runTokens || kept.some(({ rt }) => rt) ? [...kept.map(({ rt }) => rt), runTokens] : undefined;
        const generatedAts = [...kept.map(({ at }) => at), now];
        const promptVersions = [...kept.map(({ i }) => n.data.promptVersions?.[i] ?? null), observed?.versionKey ?? null];
        const responseDurationsMs = [...kept.map(({ i }) => n.data.responseDurationsMs?.[i]),
          responseDurationMs ?? Math.round(performance.now() - startedAt)];
        const editedAts = [...kept.map(({ ed }) => ed), undefined];
        const agentActivities = [...kept.map(({ ac }) => ac), settleAgentActivity(n.data.agentActivity, activityStatus)];
        const native = !failed && activityStatus === 'completed' && modelUsed?.startsWith('codex/') ? capturedForRun : undefined;
        const codexHistories = [...kept.map(({ ch }) => ch), native];
        const codexThreadIds = runThreadId || n.data.codexThreadIds || kept.some(v => v.threadId)
          ? [...kept.map(v => codexThreadId(v.threadId)), runThreadId] : undefined;
        const codexVisuals = visualSnapshots || kept.some(v => v.visuals?.length)
          ? [...kept.map(v => v.visuals), visualSnapshots] : undefined;
        const highlights = pruneHighlights(n.data.highlights, response, n.data.question, {
          questions, responseIndex: responses.length - 1, agentActivities, promptVersions, promptGuidance: n.data.promptGuidance,
        });
        return { ...n, data: { ...n.data, ...summaries, insertedAnswers, promptVersions, graphReferenceVersions, reasoningForwarded, livePromptVersion: undefined, liveGeneration: undefined,
          responseMedia: finishResponseMedia(n.data, keptIndices), liveResponseMedia: undefined,
          ...(priorSessions?.size && { previousAgentSessions: [...priorSessions] }),
          highlightPrompts, liveHighlightPrompt: undefined, response, responses, interruptedResponses, questions, generatedBy, gatewaySearches, generatedEfforts, reasonings, reasoningTokens, generatedAts, responseDurationsMs, editedAts, agentActivities, codexHistories, codexThreadIds, codexVisuals, liveCodexThreadId: undefined, agentActivity: undefined, reasoning: undefined, toolProgress: undefined, restreaming: undefined, pendingApprovals: undefined, agentTrace: undefined, responseIndex: responses.length - 1, isLoading: false, tokenCount, generationFailed: failed || undefined, references, priorReferences, highlights, lastContextHash: contextHash, lastContextParts: contextParts, lastGeneratedAt: now } };
      }),
    }));
  };

  let flushStream = () => {};
  try {
  if (!isCurrent()) return;
  abortController.signal.throwIfAborted();
  // Text-only session continuations skip compiled history. A selected passage
  // must travel with its question, including when replaying an older branch.
  const resumeNodeId = opts.card || explicitOnly || repeating || messages.some(message => message.canvasSource?.part === 'highlight') ? undefined : nodeId;
  const harnessRoute = await harnessOutbound(resumeNodeId, requestedModel, projectId ?? undefined);
  const agentRoute = harnessRoute ? undefined : await agentOutbound(requestedModel, resumeNodeId, projectId ?? undefined);
  // Check the local policy before reading saved node data, including on replay.
  const currentData = () => get().nodes.find(n => n.id === nodeId)?.data;
  const selfData = currentData();
  const ordinary = !selfData?.stepKind && !selfData?.digestOf;
  const canRecall = () => ordinary && !!recallSignal && !recallSignal.aborted
    && usesRecall(useUiStore.getState(), currentData()?.recall);
  let items = canRecall() ? selfData?.recallItems : undefined;
  if (!items && recallSignal && canRecall() && isCurrent()) {
    const onProgress = (done: number, total: number) => {
      if (canRecall() && !abortController.signal.aborted && isCurrent()) set(state => ({ nodes: state.nodes.map(n => n.id === nodeId
        ? { ...n, data: { ...n.data, recallProgress: { done, total } } } : n) }));
    };
    const out = await fetchRecallItems(question, { ...recallExclusions, model: requestedModel,
      signal: abortController.signal, onProgress, reach: selfData?.recallReach, scale: selfData?.recallScale });
    if (!isCurrent()) return;
    const keep = !abortController.signal.aborted && canRecall();
    set(state => ({ nodes: state.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data,
      ...(keep ? { recallItems: out.items, recallMeta: out.meta } : {}), recallProgress: null } } : n) }));
    if (keep) {
      items = out.items;
      fillCards(nodeId, items, set);
    }
  }
  // Stored recall can predate the session exclusions used by a new lookup.
  const recallBlock = items && canRecall() ? recallContextBlock(items, recallExclusions) : null;
  const owner = useProjects.getState().projects.find(p => p.id === projectId);
  const memorySource = owner ? { id: owner.id, name: owner.name, nodeId } : undefined;
  const memBlock = ordinary && memorySignal && !memorySignal.aborted ? memoryContextBlock(repeating ? memorySource : undefined) : null;
  // Preserve the cacheable prefix and never insert an empty placeholder.
  if (recallBlock || memBlock) {
    let at = messages.length - 1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') { at = i + 1; break; }
    }
    messages = [...messages.slice(0, at), ...(recallBlock ? [recallBlock] : []),
      ...(memBlock ? [memBlock] : []), ...messages.slice(at)];
  }

  // Search permissions live on the node (snapshotted at ask time); legacy
  // nodes without flags follow the current shared defaults
  const toolPrefsNow = () => {
    if (explicitOnly) return { web: false, scholar: false, mcp: false, explicitContextOnly: true };
    const selfData = get().nodes.find((n) => n.id === nodeId)?.data;
    return {
      web: selfData?.webSearch ?? useUiStore.getState().webSearchEnabled,
      scholar: selfData?.scholarSearch ?? useUiStore.getState().scholarSearchEnabled,
      mcp: useUiStore.getState().mcpEnabled,
    };
  };

  // execution records tell a plain model it has no tools; an agent has them,
  // and a request that declares search tools has those
  if (isAgentModel(requestedModel) || isHarnessAgentModel(requestedModel)) messages = recordsForAgent(messages);
  else if (declaresTools(requestedModel, toolPrefsNow())) messages = recordsWithTools(messages);

  if (!agentRoute && !harnessRoute) {
    const referenced = resolveNodeNumberReferences(question, get().nodes, get().edges);
    if (referenced.nodes.length) {
      const numbers = new Map(referenced.nodes.map(node => [node.id, node.data.nodeNumber]));
      messages = messages.map(message => {
        const sourceId = message.canvasSource?.nodeId ?? message.canvasSource?.refSourceId;
        const number = sourceId ? numbers.get(sourceId) : undefined;
        return number ? { ...message, content: `[Canvas #${number}]\n${message.content}` } : message;
      });
    }
  }

    if (!isCurrent()) return;
    abortController.signal.throwIfAborted();
    if (executionData?.executionKind === 'api' && !requestedModel && isAgentModel(selectedModel)) {
      throw new Error('No API chat model is available. Configure an API provider before sending this node.');
    }
    const harnessCanvas = !explicitOnly && isHarnessAgentModel(requestedModel) ? projectId : null;
    const harnessProject = () => harnessCanvas ? useProjects.getState().projects.find(p => p.id === harnessCanvas) : undefined;
    const { agentRulesNodeId, agentRulesAttachmentId } = harnessProject() ?? {};
    let savedRules: string | undefined;
    const checkHarness = () => {
      if (!harnessCanvas) return;
      const latest = harnessProject();
      if (!isCurrent() || latest?.agentRulesNodeId !== agentRulesNodeId || latest?.agentRulesAttachmentId !== agentRulesAttachmentId
        || (agentRulesNodeId && rulesBody(latest, get().nodes) !== savedRules)) {
        throw new DOMException('Canvas settings changed', 'AbortError');
      }
    };
    if (harnessCanvas && agentRulesNodeId) {
      if (!isCurrent()) return;
      const { canvasAgentRules } = await import('../lib/agents/canvas-rules');
      const rules = await canvasAgentRules(harnessCanvas);
      savedRules = rulesBody(harnessProject(), get().nodes);
      checkHarness();
      if (rules) {
        // A resumed or forked session inherits its own context. The host
        // uses the system message only when it has to start a fresh session.
        messages = withCanvasRules(messages, rules, harnessProject());
        if (harnessRoute?.session || harnessRoute?.forkSession) harnessRoute.extraContext = rules;
      }
    }
    const card = opts.card && await (await import('../lib/side-cards/turn')).prepareCardTurn(opts.card,
      () => isCurrent() && !abortController.signal.aborted && !!currentData());
    if (card) {
      // Keep the local snapshot out of the question, graph and subsequent conversation history.
      const last = messages.at(-1)!;
      messages = [...messages.slice(0, -1), { ...last,
        content: '<current-card-data>\n' + card.data + '\n</current-card-data>\n' + last.content }];
      if (messages[0].role === 'system') messages[0] = { ...messages[0], content: messages[0].content + '\n\n' + card.instruction };
      else messages.unshift({ role: 'system', content: card.instruction });
    }
    // Only Codex canvas turns can resolve native Office nodes. Keep the exact source
    // grant for the tool and leave explicit excerpts, card inputs and other models alone.
    if (!card && !explicitOnly && runtimeOf(requestedModel) === 'codex' && window.desktopAgents
      && messages.some(m => m.canvasSource?.part === 'attachment' && m.canvasSource.layer === 'material')) {
      const docs = new Map<string, { id: string; number: number }>();
      for (const { id, data } of get().nodes) {
        if (data.stepKind !== 'file' || !data.nodeNumber) continue;
        const files = data.attachments?.filter(file => !file.op);
        if (files?.length === 1 && hasNativeOfficeSource(files[0]) && attachmentOfficeFormat(files[0]) === 'docx') {
          docs.set(id, { id: files[0].id, number: data.nodeNumber });
        }
      }
      if (docs.size) messages = messages.map(message => {
        const source = message.canvasSource;
        const doc = source?.nodeId && docs.get(source.nodeId);
        if (!doc || message.role !== 'user' || source.layer !== 'material' || source.part !== 'attachment'
          || source.attachmentId !== doc.id || source.attachmentIds) return message;
        return { ...message, content: '[DOCX #' + doc.number + ']' };
      });
    }
    // Context budget: browser-configured models carry their probed window.
    // When the wired context alone clearly exceeds it, fail fast with the
    // reason (and no spend) instead of a guaranteed upstream 400. countTokens
    // errs high on CJK, and an input hugging the window leaves no room for
    // the answer anyway — so a plain >= is the honest cutoff.
    const effectiveModel = requestedModel;
    const windowLimit = effectiveModel ? contextLengthFor(effectiveModel) : undefined;
    if (windowLimit) {
      const est = countTokens(messages.map((m) => m.content).join('\n'));
      if (est >= windowLimit) {
        throw new Error(fmt(t('toast.contextOverWindow'), { est: est.toLocaleString(), model: displayModelName(effectiveModel!), limit: windowLimit.toLocaleString() }));
      }
    }
    // Stream frames arrive at 100+/s on the direct lane (DeepSeek flash
    // thinking most of all). Committing every frame re-renders the whole
    // canvas and locks the tab; buffer the latest text and commit at most
    // every ~100ms (leading + trailing), with a final flush after the await.
    type StreamPatch = { response?: string; reasoning?: string; media?: ResponseMedia; agentActivity?: AgentActivityEntry[] };
    let streamLatest: StreamPatch | null = null;
    let activity: AgentActivityEntry[] = [];
    let streamTimer: number | null = null;
    const commitStream = () => {
      if (!streamLatest || !isCurrent()) { streamLatest = null; return; }
      const patch = streamLatest;
      streamLatest = null;
      set((state) => ({
        nodes: state.nodes.map((n) =>
          n.id === nodeId
            ? { ...n, data: { ...n.data,
                ...(patch.response !== undefined ? { response: patch.response, restreaming: undefined, toolProgress: undefined } : {}),
                ...(patch.reasoning !== undefined ? { reasoning: patch.reasoning } : {}),
                ...(patch.media && { liveResponseMedia: patch.media }),
                ...(patch.agentActivity !== undefined ? { agentActivity: patch.agentActivity } : {}) } }
            : n
        ),
      }));
    };
    const pushStream = (patch: StreamPatch) => {
      streamLatest = { ...(streamLatest ?? {}), ...patch };
      if (streamTimer == null) {
        commitStream();
        streamTimer = window.setTimeout(() => { streamTimer = null; commitStream(); }, 100);
      }
    };
    flushStream = () => {
      if (streamTimer != null) { clearTimeout(streamTimer); streamTimer = null; }
      commitStream();
    };

    // The alignment fact, written by the API layer at the moment the
    // request leaves — exactly what goes out, after any image substitution
    // or drop, on whichever lane: a SHA-256 over the messages (the
    // question is the last one), every image's type and bytes, the model
    // and every tool switch. Fires again on a retry. Light metadata only,
    // like every canvas event — never the text itself.
    const members = [...new Set((opts.sources ?? []).map((s) => s.nodeId ?? s.refSourceId).filter((id): id is string => !!id))];
    const commitDispatch = async (p: { messages: ContextMessage[]; images: ImageAttachment[]; model: string; toolPrefs: { web?: boolean; scholar?: boolean; mcp?: boolean }; lane: string }) => {
      const imageDigests = await Promise.all(p.images.map(async (img) => ({ type: img.mimeType, sha: await sha256Hex(img.data) })));
      const sha = await sha256Hex(canonicalStringify({ messages: p.messages, images: imageDigests, model: p.model, tools: { web: !!p.toolPrefs.web, scholar: !!p.toolPrefs.scholar, mcp: !!p.toolPrefs.mcp } }));
      const shown = members.slice(0, 200);
      if (!isCurrent()) return;
      get().logEvent('commit', nodeId, {
        kind: 'request', sha: `sha256:${sha}`, n: p.messages.length, images: p.images.length, lane: p.lane, ...(p.model ? { model: p.model } : {}),
        ...(shown.length ? { m: shown.join(',') } : {}), ...(members.length > shown.length ? { more: true } : {}),
      });
    };
    const reportToolProgress = (name: string, query?: string) => {
      if (streamLatest?.response) return;
      set(state => ({
        nodes: state.nodes.map(n => n.id === nodeId && n.data.isLoading && (!n.data.response || n.data.restreaming)
          ? { ...n, data: { ...n.data, toolProgress: { name, query } } } : n),
      }));
    };
    let toolsSettled = false;
    // A card write consumes JSON. Display separately streamed figures now
    // and append them only to the human reply after applying the edit.
    let cardFigures = '';
    const streamedText = await llmCallStream(messages, (_chunk, fullSoFar) => {
      if (!isCurrent()) return;
      if (!opts.card?.write) pushStream({ response: fullSoFar });
      if (harnessRoute && !toolsSettled) {
        // the answer has begun: whatever step was still running is over
        toolsSettled = true;
        const now = new Date().toISOString();
        set((state) => ({ nodes: state.nodes.map((n) => (n.id === nodeId && n.data.agentTrace?.some((e) => e.status === 'running')
          ? { ...n, data: { ...n.data, agentTrace: n.data.agentTrace.map((e) => (e.status === 'running' ? { ...e, status: 'ok' as const, endedAt: now } : e)) } }
          : n)) }));
      }
    }, abortController.signal, images, {
      queueRun: identity || undefined,
      onRunStarted: () => {
        if (!isCurrent() || admitted || !observed || opts.queued?.projectId !== projectId) return;
        admitted = true;
        const admission = { requestId: opts.queued.requestId, run: observed };
        set(state => ({ nodes: state.nodes.map(node => node.id === nodeId
          ? { ...node, data: { ...node.data, queuedGeneration: admission } } : node) }));
        opts.queued.onStarted(observed);
      },
      onRunCompleted: () => { transportCompleted = true; },
      onGuidanceReady: (files) => {
        if (!isCurrent() || !observed || observed.canSteer) return;
        observed = { ...observed, canSteer: true, canSteerAttachments: files };
        publishQueueRun(observed);
      },
      onDispatch: (p) => {
        if (opts.card && !opts.card.current()) throw new Error(t('cards.changed'));
        // A policy change during preparation or retry must not leak an old request.
        if (!explicitOnly) automaticSignal.throwIfAborted();
        const resuming = harnessRoute?.session || harnessRoute?.forkSession || agentRoute?.continue;
        if (memBlock || resuming) memorySignal?.throwIfAborted();
        if (resuming) recallSignal?.throwIfAborted();
        if (recallBlock && !canRecall()) throw new DOMException('Recall disabled', 'AbortError');
        checkHarness();
        void commitDispatch(p).catch(() => undefined);
      },
      onToolCall: (name, query) => {
        if (!isCurrent()) return;
        if (harnessRoute) {
          // a harness turn is a run: every tool is a step, listed on the node
          // as it happens (latest last), the thinking between steps beneath.
          // The host reports starts only; a step is done when the next one
          // begins or the answer starts.
          const now = new Date().toISOString();
          set((state) => ({
            nodes: state.nodes.map((n) => {
              if (n.id !== nodeId) return n;
              const trace = (n.data.agentTrace ?? []).map((e) => (e.status === 'running' ? { ...e, status: 'ok' as const, endedAt: now } : e));
              trace.push({ id: `${now}-${trace.length}`, name, query, status: 'running', startedAt: now });
              return { ...n, data: { ...n.data, agentTrace: trace } };
            }),
          }));
          return;
        }
        reportToolProgress(name, query);
      },
      onGatewaySearch: () => {
        if (!isCurrent()) return;
        gatewaySearched = true;
        reportToolProgress('web_search');
      },
      onSources: (sources) => { references = sources; },
      onHarnessSession: (session) => { harnessSession = session; },
      onAgentTool: (call) => {
        if (!isCurrent()) return;
        const now = new Date().toISOString();
        set((state) => ({
          nodes: state.nodes.map((n) => {
            if (n.id !== nodeId) return n;
            const trace = [...(n.data.agentTrace ?? [])];
            if (call.phase === 'start') trace.push({ id: call.id || `${trace.length}`, name: call.name, query: call.query, status: 'running', startedAt: now });
            else { const i = trace.findIndex((e) => e.id === call.id && e.status === 'running'); if (i >= 0) trace[i] = { ...trace[i], status: call.isError ? 'error' : 'ok', endedAt: now }; }
            return { ...n, data: { ...n.data, agentTrace: trace } };
          }),
        }));
      },
      onAgentActivity: (item) => {
        if (!isCurrent() || (opts.card?.write && item.kind === 'message')) return;
        activity = upsertAgentActivity(activity, item);
        pushStream({ agentActivity: activity });
      },
      onAgentSession: (session) => {
        if (!isCurrent()) return;
        const previousEvent = receivedAgentSession;
        receivedAgentSession = true;
        if (session.runtime === 'codex') runThreadId = codexThreadId(session.sessionId) ?? runThreadId;
        if (session.nativeHistory) capturedForRun = session.nativeHistory;
        const continued = session.continued ?? !!agentRoute?.continue;
        // a later session event (the file found, the effort read) adds to the record, never wipes it
        set((state) => ({ nodes: state.nodes.map((n) => n.id === nodeId ? { ...n, data: { ...n.data,
          // Retain the audit but never relabel an old session grant as a new one.
          approvals: (session.runtime === 'codex' || session.runtime === 'claude-code') && n.data.agentSession?.sessionId !== session.sessionId
            ? n.data.approvals?.map((approval) => approval.outcome === 'allowed-session' && approval.rule?.startsWith(session.runtime === 'codex' ? 'codex:' : 'claude:') ? { ...approval, rule: null } : approval)
            : n.data.approvals,
          liveCodexThreadId: runThreadId ?? undefined,
          ...(session.effort && n.data.liveGeneration && { liveGeneration: { ...n.data.liveGeneration, effort: session.effort } }),
          agentSession: { ...(previousEvent && n.data.agentSession), ...session, nativeHistory: session.nativeHistory, continued, forked: session.forked } } } : n) }));
      },
      onAgentChanges: (changes) => {
        if (!isCurrent()) return;
        set((state) => ({ nodes: state.nodes.map((n) => n.id === nodeId && n.data.agentSession ? { ...n, data: { ...n.data, agentSession: { ...n.data.agentSession, changes } } } : n) }));
      },
      onHarnessTurn: (turn) => {
        if (!isCurrent()) return;
        harnessTurn = turn;
        if (harnessRoute) markHarnessTurn(set, nodeId, harnessRoute, turn);
      },
      onApproval: (request) => {
        if (!isCurrent()) return;
        const node = get().nodes.find(n => n.id === nodeId);
        if (!node?.data.isLoading || node.data.pendingApprovals?.some(p => p.id === request.id)) return;
        const pending = { ...request, askedAt: new Date().toISOString() };
        // append, never replace: a second parallel tool call must not evict the
        // first one's card (that stranded the first approval and hung the turn)
        set((state) => ({
          nodes: state.nodes.map((n) => {
            if (n.id !== nodeId) return n;
            const cur = n.data.pendingApprovals ?? [];
            return { ...n, data: { ...n.data, pendingApprovals: [...cur, pending] } };
          }),
        }));
        toast('info', t((request.kind ?? 'confirm') === 'confirm' ? 'approval.toast' : 'approval.toastAsk'), 8000);
        task.update({ awaitingApproval: true });
        notifyWaiting(pending, nodeId, projectId ?? undefined);
      },
      onApprovalDecided: ({ id, outcome, value, auto, name, query, rule }) => {
        if (!isCurrent()) return;
        const decidedAt = new Date().toISOString();
        set((state) => ({
          nodes: state.nodes.map((n) => {
            if (n.id !== nodeId) return n;
            const cur = n.data.pendingApprovals ?? [];
            const pending = cur.find((p) => p.id === id);
            const rest = cur.filter((p) => p.id !== id);
            const nextPending = rest.length ? rest : undefined;
            // a decision made from a standing rule of this conversation: nobody was
            // asked, but the record shows it like any other
            if (!pending && auto) return { ...n, data: { ...n.data, pendingApprovals: nextPending, approvals: [...(n.data.approvals ?? []), { id, kind: 'confirm', toolName: n.data.agentSession?.runtime ?? 'agent', callId: null, reason: null, name: name ?? '', query: query ?? '', arguments: null, askedAt: decidedAt, decidedAt, outcome, auto: true, ...(rule ? { rule } : {}) }] } };
            if (!pending) return { ...n, data: { ...n.data, pendingApprovals: nextPending } };
            const asked = { ...pending };
            delete asked.answered;
            return { ...n, data: { ...n.data, pendingApprovals: nextPending, approvals: [...(n.data.approvals ?? []), { ...asked, outcome, decidedAt, ...(value ? { value } : {}) }] } };
          }),
        }));
        task.update({ awaitingApproval: !!get().nodes.find(n => n.id === nodeId)?.data.pendingApprovals?.some(p => !p.answered) });
      },
      onRerouted: (_from, to) => recordModel(to),
      onImageFallback: recordModel,
      onModelResolved: recordModel,
      onEffortResolved: effort => showGeneration(actualModel ?? requestedModel, effort),
      separateFigures: opts.card?.write,
      onMedia: media => {
        if (opts.card?.write && media.figures?.length) {
          cardFigures = answerWithFigures({ text: '', figures: media.figures }, '');
          pushStream({ media, response: cardFigures });
        } else pushStream({ media });
      },
      onReasoning: (_chunk, fullSoFar) => {
        pushStream({ reasoning: fullSoFar });
      },
    }, toolPrefsNow(), requestedModel, harnessRoute ?? (isAgentModel(requestedModel) ? { ...agentRoute, nodeId, agentOptions } : undefined), chatEffort);
    // Snapshot capture, attachments and summaries run after the answer has arrived.
    responseDurationMs = Math.round(performance.now() - startedAt);
    flushStream();
    if (!isCurrent() || !get().nodes.some(node => node.id === nodeId)) return;
    // The activity gallery already owns the actual file. Give an image-only
    // version a text counterpart for history, exports and follow-up context.
    const rawResponse = !streamedText.trim() && !card && transportCompleted && !abortController.signal.aborted && hasGeneratedImage(activity)
      ? t('node.imageOnlyResponse') : streamedText;
    if (!rawResponse.trim()) {
      // The stream closed cleanly but the model sent nothing (upstream
      // hiccup, tool-only turn) — silent emptiness reads as a hang, so
      // surface it as a retryable failure instead.
      writeFinal(t('node.emptyResponse') + cardFigures, true);
      get().settleNode(nodeId);
      return;
    }
    if (!transportCompleted || abortController.signal.aborted) {
      // Keep a readable partial answer and the previous version. A truncated
      // stream cannot authorize deletion, memory writes or a dependent run.
      writeFinal(opts.card?.write ? t('cards.stopped') + cardFigures : rawResponse, false, 'interrupted');
      get().settleNode(nodeId);
      return;
    }
    const response = card ? (await card.finish(rawResponse)) + cardFigures : rawResponse;
    if (!isCurrent() || !currentData()) return;
    // an agent turn is adopted from its session file BEFORE the node is marked
    // done: footprints and provenance land in the same step as the
    // answer, so a follow-up asked right away already continues the session
    let adopted = true;
    if (agentRoute) {
      const currentNode = get().nodes.find((n) => n.id === nodeId)?.data;
      if (currentNode?.agentSession) adopted = receivedAgentSession
        && await adoptAgentTurn(nodeId, currentNode.agentSession, currentNode.question, isCurrent, projectId ?? undefined).catch(() => false);
    }
    if (capturedForRun) {
      capturedForRun = { ...capturedForRun, toolAttachmentsFingerprint: await toolAttachmentsFingerprint(get().nodes.find((n) => n.id === nodeId)) };
    }
    if (runThreadId) visualSnapshots = await captureCodexVisuals(response, runThreadId, [], abortController.signal);
    if (!isCurrent() || !get().nodes.some(node => node.id === nodeId)) return;
    if (abortController.signal.aborted) {
      writeFinal(response, false, 'interrupted');
      get().settleNode(nodeId);
      return;
    }
    writeFinal(response);
    // Record the completed harness turn on its node.
    if (harnessRoute) {
      stampHarnessTurn(set, nodeId, { question, response }, harnessRoute, harnessSession, harnessTurn);
    }
    // Missing local session provenance does not truncate an answer, but it
    // cannot authorize a destructive merge or advance the prompt queue.
    if (adopted) {
      terminal = 'completed';
      onSuccess?.(response);
    }
    get().settleNode(nodeId);
    // The ladder sees the thread as its own plaques (lib/ladder-context.ts), not the compiled conversation: in the
    // 09-27 comparison the two read alike, and resending the conversation cost several times the plaque lines. Every
    // route (API model, agent, harness) and every later update (right-click, lasso) thus writes from the same view.
    if (!explicitOnly && !automaticSignal.aborted) void generateSummary(nodeId, question, response, get().setSummary, collectMapLines(nodeId, get().nodes, get().edges), { model: harnessRoute || agentRoute ? undefined : requestedModel, set: get().setLadder, ...ladderContextFor(nodeId, get().nodes, get().edges) })
      .finally(holdCanvas(get));
    if (ordinary && memorySignal && !memorySignal.aborted) {
      judgeMemory(question, withoutInlineImageData(response), memorySource);
    }
  } catch (err) {
    flushStream();
    if (!isCurrent()) return; // superseded: the abort was ours to swallow
    const current = get().nodes.find((n) => n.id === nodeId)?.data;
    const partial = current?.restreaming ? '' : current?.response || '';
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    if (isAbort) {
      terminal = 'stopped';
      // User pressed Stop — keep whatever streamed, no error surfacing
      writeFinal(partial || t('node.stoppedPlaceholder'), false, 'interrupted');
    } else {
      // Real failure: toast the details and reopen the question composer.
      const message = err instanceof Error ? err.message : t('toast.unknownError');
      if (/no model configured/i.test(message)) {
        // The one failure with an obvious remedy: summon the key dialog
        // right here, with a localized line instead of the raw server text.
        toast('info', t('toast.noModelYet'));
        if (useProjects.getState().activeId === projectId) useUiStore.getState().setApiKeyModalOpen(true);
      } else if (/429|too many requests|rate.?limit|quota/i.test(message)) {
        // Free tiers meter requests per minute — a pause fixes it, and the
        // raw provider text reads like a failure of the app rather than a
        // property of the free key. Say what it actually is.
        toast('info', t('toast.rateLimited'));
      } else {
        toast('error', fmt(t('toast.generationFailed'), { message }));
      }
      writeFinal(partial || t('node.failedPlaceholder'), true);
    }
    get().settleNode(nodeId);
  } finally {
    flushStream();
  }
  } finally {
    try {
      if (observed) {
        const run = { ...observed, status: abortController.signal.aborted ? 'stopped' as const : terminal,
          canSteer: false, canSteerAttachments: false };
        if (isCurrent()) set(state => ({ nodes: state.nodes.map(node => node.id === nodeId
          ? { ...node, data: { ...node.data, promptLatestRun: run, livePromptVersion: undefined, liveGeneration: undefined, liveHighlightPrompt: undefined,
            ...(opts.queued && node.data.queuedGeneration?.requestId === opts.queued.requestId && {
              queuedGeneration: { requestId: opts.queued.requestId, run },
            }) } } : node) }));
        publishQueueRun(run);
      }
    } finally {
      task.finish();
    }
  }
}
