import type { RunOutput } from '../types';

export type RunnableOutputPreview =
  | { kind: 'text' | 'error'; text: string }
  | { kind: 'html'; html: string }
  | { kind: 'image'; mime: 'image/png' | 'image/jpeg'; data: string }
  | { kind: 'unsupported' };
const TEXT_LIMIT = 128 * 1024;

function outputText(value: unknown, limit: number, separator = ''): string {
  if (typeof value === 'string') return value.slice(0, limit);
  if (!Array.isArray(value)) return '';
  let text = '';
  for (const part of value) {
    if (typeof part !== 'string') continue;
    text += (text ? separator : '') + part.slice(0, Math.max(0, limit - text.length));
    if (text.length >= limit) break;
  }
  return text.slice(0, limit);
}

/** Imported records can bypass host quotas. Bound preview work without
 * altering the saved result; HTML still requires sanitization by the view. */
export function runnableOutputPreview(output: RunOutput[] | undefined, fallback: string): { items: RunnableOutputPreview[]; truncated: boolean } {
  if (!Array.isArray(output) || !output.length) return {
    items: [{ kind: 'text', text: outputText(fallback, TEXT_LIMIT) }], truncated: fallback.length > TEXT_LIMIT,
  };
  let budget = 2 * 1024 * 1024;
  let truncated = output.length > 200;
  const items: RunnableOutputPreview[] = [];
  const take = (value: unknown, separator = '') => {
    const limit = Math.min(TEXT_LIMIT, budget);
    const text = outputText(value, limit + 1, separator);
    if (text.length > limit) truncated = true;
    const result = text.slice(0, limit);
    budget -= result.length;
    return result;
  };
  for (const item of output.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    if (item.output_type === 'stream') {
      items.push({ kind: item.name === 'stderr' ? 'error' : 'text', text: take(item.text) });
      continue;
    }
    if (item.output_type === 'error') {
      items.push({ kind: 'error', text: take(item.traceback, '\n') || take([item.ename, item.evalue], ': ') });
      continue;
    }
    const data = item.data ?? {};
    const mime = typeof data['image/png'] === 'string' ? 'image/png' : typeof data['image/jpeg'] === 'string' ? 'image/jpeg' : undefined;
    if (mime) {
      const encoded = outputText(data[mime], budget + 1);
      if (encoded.length > budget) { truncated = true; continue; }
      budget -= encoded.length;
      if (/^[A-Za-z0-9+/=\s]+$/.test(encoded)) { items.push({ kind: 'image', mime, data: encoded }); continue; }
    }
    if (data['text/html']) items.push({ kind: 'html', html: take(data['text/html']) });
    else {
      const text = take(data['text/plain']);
      items.push(text ? { kind: 'text', text } : { kind: 'unsupported' });
    }
  }
  return { items, truncated };
}
