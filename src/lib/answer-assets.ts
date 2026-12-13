import type { AnswerAssets, ThoughtData } from '../types';

// A fragment never names a file or starts a fetch. Its only possible
// resolution is a passive raster stored with this exact answer version.
const figureRef = /^#tdag-figure-([1-9]\d*)$/;
export const figureLabel = (index: number) => '#tdag-figure-' + (index + 1);
/** Match the file host's raster signatures for inline images too. Decode
 * just the header, even when a report contains several large figures. */
export function rasterData(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const prefix = /^data:image\/(png|jpe?g|gif|webp);base64,/i.exec(value);
  if (!prefix) return false;
  const bytes = value.slice(prefix[0].length);
  if (bytes.length < 16 || !/^[a-z\d+/]+={0,2}$/i.test(bytes)) return false;
  const header = atob(bytes.slice(0, 16));
  switch (prefix[1].toLowerCase()) {
    case 'png': return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'jpg':
    case 'jpeg': return header.startsWith('\xff\xd8\xff');
    case 'gif': return /^GIF8[79]a/.test(header);
    case 'webp': return header.startsWith('RIFF') && header.slice(8) === 'WEBP';
    default: return false;
  }
}

/** undefined means an ordinary image. null means the referenced figure
 * is missing (e.g. a text-only share) and should display its alt text. */
export function answerFigure(src: string | undefined, assets?: AnswerAssets) {
  const match = src && figureRef.exec(src);
  if (!match) return undefined;
  const value = assets?.figures?.[Number(match[1]) - 1];
  return rasterData(value) ? value : null;
}

export function insertedAfterResponseEdit(data: ThoughtData, text: string) {
  const current = data.insertedAnswers?.[data.responseIndex];
  const assets = current?.assets;
  if (!current || !assets) return data.insertedAnswers;
  const refs = new Set(text.match(/#tdag-figure-[1-9]\d*/g));
  const figures = assets.figures.map((image, index) => refs.has(figureLabel(index)) ? image : null);
  // Converted local links are inline Markdown. Drop the directory when
  // the person removes them, even if they leave the figures intact.
  const linkBase = /\]\((?!#|https?:|mailto:)/i.test(text) ? assets.linkBase : undefined;
  const kept = linkBase || figures.some(Boolean) ? { figures, linkBase } : undefined;
  return data.insertedAnswers?.map((value, index) => index === data.responseIndex ? { ...current, assets: kept } : value);
}

export function insertedOrigins(data: ThoughtData): ThoughtData['insertedAnswers'] {
  return data.insertedAnswers?.map(entry => entry && { origin: entry.origin });
}
