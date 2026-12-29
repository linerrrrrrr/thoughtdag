import type { ThoughtData } from '../types';

/** The local policy takes precedence over imported nodes and saved per-ask choices. */
interface ContextSettings {
  explicitContextOnly: boolean;
  memoryEnabled: boolean;
  recallEnabled: boolean;
}

export function usesMemory(settings: ContextSettings): boolean {
  return !settings.explicitContextOnly && settings.memoryEnabled;
}

export function usesRecall(settings: ContextSettings, nodeRecall?: boolean): boolean {
  return !settings.explicitContextOnly && settings.recallEnabled && nodeRecall !== false;
}

/** A fresh child can continue its parent. A replacement answer must never
 * resume a thread that may already contain an answer to this same node. */
export function hasPriorAnswer(data?: ThoughtData): boolean {
  return !!(data?.response || data?.responses?.some(Boolean) || data?.agentSession || data?.importSource || data?.previousAgentSessions?.length);
}

/** A recalled excerpt or its condensed card can point back to an answer
 * through the desktop session index, independently of the canvas graph. */
export function answerSessions(data: ThoughtData): Set<string> {
  const ids = new Set(data.previousAgentSessions);
  if (data.importSource?.sessionId) ids.add(data.importSource.sessionId);
  if (data.agentSession?.sessionId) ids.add(data.agentSession.sessionId);
  for (const id of data.codexThreadIds ?? []) if (id) ids.add(id);
  for (const history of data.codexHistories ?? []) if (history?.threadId) ids.add(history.threadId);
  return ids;
}

// A text-only resume bypasses the compiled messages. There is no way to
// prune an existing session or prove it did not receive a profile earlier.
export function canResumeTextTurn(settings: ContextSettings, data: ThoughtData): boolean {
  if (settings.explicitContextOnly || settings.memoryEnabled === false || data.excludedAttachmentIds?.length || data.graphReferenceIds?.length) return false;
  // A resumed session would skip the selected thinking in the compiled answer.
  if (data.reasoningForwarded?.[data.responseIndex] === true) return false;
  if (data.recallItems?.some(item => item.excluded)) return false;
  return !(data.recall || data.recallItems?.length) || usesRecall(settings, data.recall);
}

// A job keeps the signal it started with. Turning a feature back on must
// never let an earlier lookup, write or retry finish under the new setting.
const jobs = {
  memory: new AbortController(),
  recall: new AbortController(),
  automatic: new AbortController(),
};

export const contextSignal = (kind: keyof typeof jobs) => jobs[kind].signal;

export function cancelContextJobs(kind: keyof typeof jobs) {
  const previous = jobs[kind];
  jobs[kind] = new AbortController();
  previous.abort();
}
