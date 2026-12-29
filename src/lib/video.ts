export interface Cue { start: number; end: number; text: string }

const types: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  ogv: 'video/ogg', mkv: 'video/x-matroska',
};
export function videoType(file: { name: string; type?: string }) {
  return file.type?.startsWith('video/') ? file.type : types[file.name.split('.').pop()?.toLowerCase() ?? ''];
}

function timestamp(value: string) {
  const parts = value.replace(',', '.').split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(n => !Number.isFinite(n) || n < 0)
    || parts.at(-1)! >= 60 || parts.at(-2)! >= 60) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

export function checkedCues(input: unknown, duration = Infinity): Cue[] {
  if (!Array.isArray(input) || !input.length) throw new Error('No speech');
  const cues: Cue[] = [];
  for (const c of input) {
    if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.start < 0
      || c.start < (cues.at(-1)?.start ?? 0) || c.end <= c.start || c.start >= duration
      || typeof c.text !== 'string' || !c.text.trim()) throw new Error('Invalid transcript');
    cues.push({ start: c.start, end: Math.min(duration, c.end), text: c.text.trim() });
  }
  return cues;
}

/** SRT and WebVTT share the timing line. Never interpret subtitle text as HTML. */
export function parseSubtitles(input: string, duration?: number) {
  const result: Cue[] = [];
  for (const block of input.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n[ \t]*\n+/)) {
    const lines = block.trim().split('\n');
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0]) || !block.trim()) continue;
    const i = lines.findIndex(line => line.includes('-->'));
    const match = lines[i]?.match(/^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)(?:\s.*)?$/);
    if (!match) throw new Error('Invalid subtitle');
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]*>/g, '').trim();
    if (text) result.push({ start: timestamp(match[1]), end: timestamp(match[2]), text });
  }
  return checkedCues(result, duration);
}

export function timeLabel(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return [n >= 3600 ? Math.floor(n / 3600) : undefined, Math.floor(n / 60) % 60, n % 60]
    .filter(v => v !== undefined).map(v => String(v).padStart(2, '0')).join(':');
}
