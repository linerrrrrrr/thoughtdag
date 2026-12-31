import { chatImageReader, isChatImagePart, toolResultImages, type MediaBudget } from '../../../runtime/chat-media.mjs';
import { imageToolActivity } from '../activity-media';
import { figureLabel, figureMarkdown } from '../answer-assets';
import type { RunnerTurn } from './shared';

export type TurnMedia = Pick<RunnerTurn, 'activity' | 'figures'>;

/** One bounded reader per imported session. Index-only collectors skip all
 *  media. Tool pictures belong to work history, never to the answer. */
export function sessionMedia(capture: boolean, budget?: MediaBudget) {
  const read = capture ? chatImageReader(budget) : undefined;
  return {
    answer<T extends { type?: string }>(turn: TurnMedia, parts: T[] | string | undefined) {
      if (!read || !Array.isArray(parts) || !parts.some(isChatImagePart)) return parts;
      return parts.map(part => {
        if (!isChatImagePart(part)) return part;
        const url = read(part);
        if (!url) return part;
        const index = (turn.figures ??= []).push(url) - 1;
        return { type: 'text', text: figureMarkdown(index) };
      });
    },
    tool(turn: TurnMedia, id: string, name: string, parts: unknown, at = 0) {
      if (!read) return;
      const images = toolResultImages(parts, read).map(dataUrl => ({ dataUrl }));
      if (images.length) (turn.activity ??= []).push(imageToolActivity(id, name, images, undefined, at, at));
    },
  };
}

/** A runner can divide one answer into native segments. When folding a
 *  segment, its answer and the matching work entries share the new indices. */
export function appendTurnFigures(previous: TurnMedia, segment: TurnMedia & { response: string }) {
  const { figures } = segment;
  if (!figures?.length) return;
  const offset = previous.figures?.length ?? 0;
  (previous.figures ??= []).push(...figures);
  if (!offset) return;
  const shift = (text: string) => text.replace(/!\[\]\(#tdag-figure-([1-9]\d*)\)/g,
    (ref, n) => Number(n) <= figures.length ? '![](' + figureLabel(offset + Number(n) - 1) + ')' : ref);
  segment.response = shift(segment.response);
  for (const item of segment.activity ?? []) {
    if (item.kind === 'message' && item.text) item.text = shift(item.text);
  }
}
