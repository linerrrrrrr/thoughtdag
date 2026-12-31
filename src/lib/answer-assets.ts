import type { AnswerAssets, ResponseMedia, ThoughtData } from '../types';
import { rasterData } from '../../runtime/chat-media.mjs';
export { rasterData, withoutInlineImageData } from '../../runtime/chat-media.mjs';

// A fragment never names a file or starts a fetch. Its only possible
// resolution is a passive raster stored with this exact answer version.
const figureRef = /^#tdag-figure-([1-9]\d*)$/;
export const figureLabel = (index: number) => '#tdag-figure-' + (index + 1);
export const figureMarkdown = (index: number) => '\n\n![](' + figureLabel(index) + ')\n\n';

/** Structured chats keep the model's text intact for validation. The
 * presentation can interleave images without changing the JSON payload. */
export interface StructuredReply extends ResponseMedia {
  text: string;
  reasoning?: string;
  figureOffsets?: number[];
}

export function updateStructuredReply<T extends StructuredReply>(previous: T, change: Partial<T>): T {
  const next = { ...previous, ...change };
  if (change.figures && change.figures.length > (next.figureOffsets?.length ?? 0)) {
    next.figureOffsets = change.figures.map((_, i) => next.figureOffsets?.[i] ?? next.text.length);
  }
  return next;
}

// Place figures back into plain prose at their original stream offsets.
// A decoded JSON reply has no direct offset mapping. Keep its pictures at
// the end, just like pictures received inside a hidden proposal.
export function answerWithFigures(entry: StructuredReply, prose: string) {
  if (!entry.figures?.length) return prose;
  const raw = entry.text.trimStart();
  const start = entry.text.length - raw.length;
  const offsets = raw.startsWith(prose) ? entry.figureOffsets : undefined;
  let cursor = 0, output = '';
  for (let i = 0; i < entry.figures.length; i++) {
    const offset = offsets?.[i];
    const at = offset === undefined ? prose.length : Math.max(cursor, Math.min(prose.length, offset - start));
    output += prose.slice(cursor, at) + figureMarkdown(i);
    cursor = at;
  }
  return output + prose.slice(cursor);
}

// A partial image is still plain text to a Markdown parser. Hold back only
// the unfinished tail, also when a stop leaves it permanently incomplete.
// A fenced source sample remains verbatim.
export function readableChatText(source: string) {
  if (!/data:image\//i.test(source)) return source;
  const tail = /!\[[^\]\n]*\]\(\s*<?data:image\/[^)\n]*$|<img\b[^<>]*?\bsrc\s*=\s*["']?data:image\/[^<>]*$/i.exec(source);
  if (!tail) return source;
  const before = source.slice(0, tail.index);
  let fence: string | undefined;
  for (const match of before.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)/gm)) {
    if (!fence) fence = match[1];
    else if (match[1].startsWith(fence) && !match[2].trim()) fence = undefined;
  }
  return fence ? source : before;
}

export function answerAssets(data: ThoughtData, index = data.responseIndex, part: 'figures' | 'reasoningFigures' = 'figures'): AnswerAssets | undefined {
  const live = data.isLoading && index === data.responseIndex;
  const inserted = !live && part === 'figures' ? data.insertedAnswers?.[index]?.assets : undefined;
  const figures = (live ? data.liveResponseMedia : data.responseMedia?.[index])?.[part];
  return inserted ?? (figures && { figures });
}

/** Reuse the exact version indices retained when a run ends or is interrupted. */
export function finishResponseMedia(data: ThoughtData, kept: number[]) {
  if (!data.responseMedia && !data.liveResponseMedia) return;
  const versions = [...kept.map(i => data.responseMedia?.[i]), data.liveResponseMedia];
  return versions.some(Boolean) ? versions : undefined;
}

/** undefined means an ordinary image. null means the referenced figure
 * is missing (e.g. a text-only share) and should display its alt text. */
export function answerFigure(src: string | undefined, assets?: AnswerAssets) {
  const match = src && figureRef.exec(src);
  if (!match) return undefined;
  const value = assets?.figures?.[Number(match[1]) - 1];
  return rasterData(value) ? value : null;
}

// Only explicit Markdown exports inline the active answer's referenced
// pictures. Nothing from work history or other versions is resolved here.
export function portableAnswerMarkdown(data: ThoughtData, text = data.response): string {
  if (!text?.includes('#tdag-figure-')) return text;
  const assets = answerAssets(data);
  if (!assets) return text;
  return text.replace(/!\[([^\]\n]*)\]\((#tdag-figure-[1-9]\d*)\)/g, (_, alt, src) => {
    const image = answerFigure(src, assets);
    return image ? `![${alt}](${image})` : alt;
  });
}

export function retainedFigures(figures: AnswerAssets['figures'], text: string) {
  const refs = new Set(text.match(/#tdag-figure-[1-9]\d*/g));
  return figures.map((image, index) => refs.has(figureLabel(index)) ? image : null);
}

export function mediaAfterResponseEdit(data: ThoughtData, text: string) {
  const current = data.responseMedia?.[data.responseIndex];
  if (!current?.figures) return data.responseMedia;
  const figures = retainedFigures(current.figures, text);
  return data.responseMedia?.map((media, i) => i === data.responseIndex ? { ...current, figures } : media);
}

export function insertedAfterResponseEdit(data: ThoughtData, text: string) {
  const current = data.insertedAnswers?.[data.responseIndex];
  const assets = current?.assets;
  if (!current || !assets) return data.insertedAnswers;
  const figures = retainedFigures(assets.figures, text);
  // Converted local links are inline Markdown. Drop the directory when
  // the person removes them, even if they leave the figures intact.
  const linkBase = /\]\((?!#|https?:|mailto:)/i.test(text) ? assets.linkBase : undefined;
  const kept = linkBase || figures.some(Boolean) ? { figures, linkBase } : undefined;
  return data.insertedAnswers?.map((value, index) => index === data.responseIndex ? { ...current, assets: kept } : value);
}

export function insertedOrigins(data: ThoughtData): ThoughtData['insertedAnswers'] {
  return data.insertedAnswers?.map(entry => entry && { origin: entry.origin });
}
