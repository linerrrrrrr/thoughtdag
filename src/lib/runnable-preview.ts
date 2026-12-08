const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_PREVIEW_LINES = 1000;

/** Scan only the displayed prefix, even when an imported source is enormous.
 * The original draft remains intact; this bound applies to resting previews. */
export function runnableCodePreview(source: string): { source: string; lineCount: number; truncated: boolean } {
  let offset = 0;
  let bytes = 0;
  let lineCount = 1;
  for (const character of source) {
    const point = character.codePointAt(0)!;
    const byteCount = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes + byteCount > MAX_PREVIEW_BYTES || (character === '\n' && lineCount >= MAX_PREVIEW_LINES)) break;
    bytes += byteCount;
    offset += character.length;
    if (character === '\n') lineCount++;
  }
  return { source: source.slice(0, offset), lineCount, truncated: offset < source.length };
}
