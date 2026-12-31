import type { AgentActivityEntry, ThoughtData } from '../types';
import { summariesForVersions } from '../store/node-content';
import { codexVersionThreadIds } from './codex-thread-link';
import { isInterruptedResponse } from './node-execution';
import { webReferenceVersions } from './web-references';
import { recordedTurnDurationMs } from './answer-duration';
import { appendHighlightPrompt } from './highlight-prompt';
import { finishResponseMedia } from './answer-assets';

export { activeAgentActivity, originalQuestionBeforeInstructions } from './question-passages';

/** Snapshots replace the same item without moving it past interleaved tool calls. */
export function upsertAgentActivity(entries: AgentActivityEntry[], item: AgentActivityEntry): AgentActivityEntry[] {
  const index = entries.findIndex((entry) => entry.id === item.id);
  if (index < 0) return [...entries, item];
  const next = entries.slice();
  next[index] = item;
  return next;
}

/** Missing terminal notifications must never leave a permanent running spinner. */
export function settleAgentActivity(entries: AgentActivityEntry[] | undefined | null, status: Exclude<AgentActivityEntry['status'], 'running'>, now = Date.now()): AgentActivityEntry[] | undefined {
  if (!entries?.length) return undefined;
  return entries.map((entry) => entry.status === 'running' ? { ...entry, status, endedAt: now } : entry);
}

/** A storage/export snapshot of an in-flight run is an interrupted version.
 *  The live objects remain untouched, and an unanswered rerun never borrows
 *  its predecessor's response. Applying this again is idempotent. */
export function recoverInterruptedAgentRun(data: ThoughtData, stoppedText: string, now = Date.now()): ThoughtData {
  // API streams have a version key but no native activity events. A loading
  // flag alone can also be a reservation or a replay waiting to start.
  if (!data.isLoading || (!data.livePromptVersion && !data.liveResponseMedia && !data.agentActivity?.length)) return data;
  const count = data.responses.length;
  const append = <T,>(values: (T | undefined | null)[] | undefined, value: T | undefined) =>
    [...Array.from({ length: count }, (_, index) => values?.[index]), value];
  const response = (!data.restreaming && data.response) || stoppedText;
  const threadIds = codexVersionThreadIds(data);
  const activity = settleAgentActivity(data.agentActivity, 'interrupted', now);
  return {
    ...data,
    ...summariesForVersions(data, [...data.responses.map((_, i) => i), undefined]),
    response,
    responses: [...data.responses, response],
    priorReferences: webReferenceVersions(data),
    references: undefined,
    interruptedResponses: [...data.responses.map((_, i) => isInterruptedResponse(data, i)), true],
    codexThreadIds: threadIds || data.liveCodexThreadId
      ? [...Array.from({ length: count }, (_, i) => threadIds?.[i] ?? null), data.liveCodexThreadId ?? null] : undefined,
    liveCodexThreadId: undefined,
    responseMedia: finishResponseMedia(data, data.responses.map((_, i) => i)),
    liveResponseMedia: undefined,
    livePromptVersion: undefined,
    highlightPrompts: appendHighlightPrompt(data, data.responses.map((_, i) => i)),
    liveHighlightPrompt: undefined,
    promptVersions: data.livePromptVersion ? [...Array.from({ length: count }, (_, i) => data.promptVersions?.[i] ?? null), data.livePromptVersion] : data.promptVersions,
    responseIndex: count,
    questions: [...Array.from({ length: count }, (_, index) => data.questions?.[index] ?? data.question), data.question],
    graphReferenceVersions: data.graphReferenceVersions || data.graphReferenceIds?.length
      ? [...Array.from({ length: count }, (_, i) => data.graphReferenceVersions?.[i] ?? []), data.graphReferenceIds ?? []] : undefined,
    agentActivities: append(data.agentActivities, activity),
    responseDurationsMs: append(data.responseDurationsMs, recordedTurnDurationMs(activity ?? [])),
    agentActivity: undefined,
    reasonings: append(data.reasonings, data.reasoning),
    reasoning: undefined,
    generatedBy: append(data.generatedBy, data.liveGeneration?.model ?? data.model),
    generatedEfforts: append(data.generatedEfforts, data.liveGeneration ? data.liveGeneration.effort : data.agentSession?.effort),
    liveGeneration: undefined,
    generatedAts: [...Array.from({ length: count }, (_, index) => data.generatedAts?.[index]), new Date(now).toISOString()],
    isLoading: false,
    restreaming: undefined,
  };
}

export function isAgentActivity(value: unknown): value is AgentActivityEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<AgentActivityEntry>;
  return typeof entry.id === 'string' && !!entry.id && typeof entry.startedAt === 'number'
    && ['user', 'commentary', 'reasoning', 'message', 'command', 'tool', 'plan', 'file', 'status', 'unknown'].includes(entry.kind ?? '')
    && ['running', 'completed', 'failed', 'interrupted'].includes(entry.status ?? '');
}
