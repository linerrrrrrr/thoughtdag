import type { AgentActivityEntry, Highlight, ThoughtData } from '../types';
import { shownGuidance } from './prompt-queue/canvas-data';

export type QuestionPassage = { text: string; guidanceId?: string };

/** Live (including a recovered interrupted run), otherwise the selected version. */
export function activeAgentActivity(data: Pick<ThoughtData, 'agentActivity' | 'agentActivities' | 'responseIndex'>): AgentActivityEntry[] {
  return data.agentActivity ?? data.agentActivities?.[data.responseIndex] ?? [];
}

export function instructionId(entry: AgentActivityEntry): string {
  return `activity:${entry.id}`;
}

/** Older manual instructions are part of the canonical question. Only an
 * exact, complete suffix can be separated into independent passages. */
export function canonicalQuestionPassages(question: string, entries: readonly AgentActivityEntry[]): QuestionPassage[] {
  const instructions = entries.filter(entry => entry.kind === 'user' && !entry.requestId && entry.status === 'completed' && !!entry.text);
  if (!instructions.length) return [{ text: question }];
  const suffix = `\n\n${instructions.map(entry => entry.text).join('\n\n')}`;
  if (question.length <= suffix.length || !question.endsWith(suffix)) return [{ text: question }];
  return [{ text: question.slice(0, -suffix.length) },
    ...instructions.map(entry => ({ text: entry.text!, guidanceId: instructionId(entry) }))];
}

export function originalQuestionBeforeInstructions(question: string, entries: readonly AgentActivityEntry[]): string {
  return canonicalQuestionPassages(question, entries)[0].text;
}

export function questionPassages(data: ThoughtData): QuestionPassage[] {
  return [...canonicalQuestionPassages(data.question ?? '', activeAgentActivity(data)),
    ...shownGuidance(data).filter(record => record.text).map(record => ({ text: record.text, guidanceId: record.id }))];
}

/** Hidden versions retain their records for navigation and undo, but
 * cannot contribute to the current menu, ruler, export or context. */
export function currentHighlights(data: ThoughtData, marks: Highlight[] = data.highlights ?? []): Highlight[] {
  if (!marks.some(mark => mark.guidanceId)) return marks;
  const ids = new Set(questionPassages(data).map(part => part.guidanceId));
  return marks.filter(mark => !mark.guidanceId || ids.has(mark.guidanceId));
}
