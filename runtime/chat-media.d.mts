export interface MediaBudget { remaining: number }
export function withoutInlineImageData(text: string): string;
export function mediaBudget(limit?: number): MediaBudget;
export function isActivityImageUrl(value: unknown): value is string;
export function isActivityAudioUrl(value: unknown): value is string;
export function captureToolImage(part: unknown, budget: MediaBudget): string | undefined;
export function captureToolAudio(value: unknown, budget: MediaBudget, mime?: string): string | undefined;
export function rasterData(value: unknown): value is string;
export function chatImageReader(budget?: MediaBudget): (part: unknown) => string | undefined;
export function isChatImagePart(part: unknown): boolean;
export function toolResultImages(parts: unknown, read: ReturnType<typeof chatImageReader>): string[];
export function visitChatDelta(delta: unknown, text: (value: string, reasoning: boolean) => void,
  image: (value: unknown, reasoning: boolean) => void): void;
