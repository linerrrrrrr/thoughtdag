import type { AgentActivityEntry, ActivityImage } from '../../src/types';

export interface MediaBudget { remaining: number }
export function mediaBudget(limit?: number): MediaBudget;
export function isActivityImageUrl(value: unknown): value is string;
export function isActivityAudioUrl(value: unknown): value is string;
export function isImageView(name: unknown): boolean;
export function splitToolOutput(output: unknown, budget?: MediaBudget): { output: unknown; images: ActivityImage[]; audio: (string | null)[] };
export function projectCodexTool(item: Record<string, unknown>, budget?: MediaBudget): Partial<AgentActivityEntry> | undefined;
