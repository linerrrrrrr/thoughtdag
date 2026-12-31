import type { AgentActivityEntry, ActivityImage } from '../../src/types';

import type { MediaBudget } from '../chat-media.mjs';
export { type MediaBudget, mediaBudget, isActivityImageUrl, isActivityAudioUrl } from '../chat-media.mjs';
export function isImageView(name: unknown): boolean;
export function splitToolOutput(output: unknown, budget?: MediaBudget): { output: unknown; images: ActivityImage[]; audio: (string | null)[] };
export function projectCodexTool(item: Record<string, unknown>, budget?: MediaBudget): Partial<AgentActivityEntry> | undefined;
