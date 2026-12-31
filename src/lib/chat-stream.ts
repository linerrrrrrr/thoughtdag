import { chatImageReader, visitChatDelta } from '../../runtime/chat-media.mjs';
import type { StreamCallbacks } from './api';
import type { ResponseMedia } from '../types';
import { figureMarkdown } from './answer-assets';
import { imageToolActivity } from './activity-media';

export interface ChatDelta {
  text?: unknown;
  content?: unknown;
  reasoning?: unknown;
  reasoning_content?: unknown;
  image?: unknown;
  images?: unknown;
  reasoningImage?: unknown;
}

// Keep bytes in a version-local sidecar. The Markdown stream contains only
// passive references, so text deltas, excerpts and follow-ups stay small.
export function chatStream(onChunk: (chunk: string, full: string) => void, callbacks?: StreamCallbacks) {
  const image = chatImageReader();
  const readToolImage = chatImageReader();
  let media: ResponseMedia = {};
  let full = '', thought = '';
  const text = (value: string, reasoning: boolean) => {
    if (reasoning) {
      thought += value;
      callbacks?.onReasoning?.(value, thought);
    } else {
      full += value;
      onChunk(value, full);
    }
  };
  const appendImage = (part: unknown, reasoning: boolean) => {
    if (!callbacks?.onMedia) return;
    const url = image(part);
    if (!url) return;
    const key = reasoning ? 'reasoningFigures' : 'figures';
    const figures = media[key] ?? [];
    media = { ...media, [key]: [...figures, url] };
    callbacks.onMedia(media);
    if (reasoning || !callbacks.separateFigures) text(figureMarkdown(figures.length), reasoning);
  };
  return {
    get text() { return full; },
    get answered() { return !!(full || media.figures?.length); },
    toolImages({ id, name, images }: { id?: unknown; name?: unknown; images?: unknown }) {
      if (!callbacks?.onAgentActivity || typeof id !== 'string' || !id || typeof name !== 'string' || !Array.isArray(images)) return;
      const inline = images.flatMap(value => {
        const dataUrl = readToolImage(value);
        return dataUrl ? [{ dataUrl }] : [];
      });
      if (inline.length) callbacks.onAgentActivity(imageToolActivity(id, name, inline));
    },
    push(delta: ChatDelta) {
      visitChatDelta(delta, text, appendImage);
    },
  };
}
