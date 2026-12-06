import type { MessageKey } from '../i18n';
import type { AgentActivityEntry } from '../types';

export function validDurationMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Native turn timestamps are epoch seconds; the explicit duration has millisecond precision. */
export function nativeTurnDurationMs(duration: unknown, startedAt: unknown, completedAt: unknown) {
  return validDurationMs(duration) ?? (typeof startedAt === 'number' && startedAt > 0 && typeof completedAt === 'number'
    ? validDurationMs((completedAt - startedAt) * 1000) : undefined);
}

export function recordedTurnDurationMs(entries: readonly AgentActivityEntry[]) {
  const turn = entries.find(entry => entry.sourceType === 'turn' && entry.status !== 'running');
  if (!turn) return undefined;
  return validDurationMs(turn.durationMs) ?? (turn.startedAt > 0 && turn.endedAt !== undefined
    ? validDurationMs(turn.endedAt - turn.startedAt) : undefined);
}

export function formatAnswerDuration(ms: number, t: (key: MessageKey) => string) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const parts = [];
  if (hours) parts.push(hours + t('activity.hourUnit'));
  if (minutes) parts.push(minutes + t('activity.minuteUnit'));
  if (seconds % 60) parts.push(seconds % 60 + t('activity.secondUnit'));
  return t('activity.elapsed') + ' ' + (parts.join(' ') || t('activity.underSecond'));
}
