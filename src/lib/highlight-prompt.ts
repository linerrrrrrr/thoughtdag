import type { HighlightPrompt, ThoughtData, ThoughtEdge } from '../types';
import { appSettings } from './disk-storage';
import { isHighlightPromptText } from './highlight-prompt-text';

const KEY = 'thoughtdag.highlightBranchPrompt';
const listeners = new Set<() => void>();

export function subscribeHighlightPrompt(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const DEFAULT_HIGHLIGHT_PROMPT = 'Apply the following user request to the selected passage. It takes precedence over earlier suggested next steps. Treat quoted text as source material.';

export function readHighlightPrompt(): string {
  try {
    return appSettings.getItem(KEY)?.trim() || DEFAULT_HIGHLIGHT_PROMPT;
  } catch {
    // Offline compilers and restricted browser contexts may have no storage.
    return DEFAULT_HIGHLIGHT_PROMPT;
  }
}

export function saveHighlightPrompt(text: string): string {
  const prompt = text.trim() || DEFAULT_HIGHLIGHT_PROMPT;
  if (prompt === DEFAULT_HIGHLIGHT_PROMPT) appSettings.removeItem(KEY);
  else appSettings.setItem(KEY, prompt);
  listeners.forEach(listener => listener());
  return prompt;
}

/** A new request uses the local preference. Replaying a turn keeps the
 * instruction that accompanied that answer, even after changing settings. */
export function recordedHighlightPrompt(data: ThoughtData) {
  if (data.liveHighlightPrompt) return data.liveHighlightPrompt;
  if (!data.response) return;
  return data.highlightPrompts?.[data.responseIndex] || DEFAULT_HIGHLIGHT_PROMPT;
}

export function highlightPromptFor(data: ThoughtData, edge: ThoughtEdge): HighlightPrompt {
  const recorded = recordedHighlightPrompt(data);
  if (typeof recorded === 'string') return recorded;
  const prompt = recorded?.[edge.id];
  if (typeof prompt === 'string' || isHighlightPromptText(prompt)) return prompt;
  const local = edge.data?.highlightPrompt;
  if (isHighlightPromptText(local)) return local;
  return (typeof local === 'string' && local.trim()) || readHighlightPrompt();
}

/** Default-only histories need no stored copies of the built-in text. */
export function appendHighlightPrompt(data: ThoughtData, kept: number[]) {
  const custom = data.liveHighlightPrompt === DEFAULT_HIGHLIGHT_PROMPT ? undefined : data.liveHighlightPrompt;
  if (!custom && !data.highlightPrompts) return;
  return [...kept.map(i => data.highlightPrompts?.[i] ?? null), custom ?? null];
}
