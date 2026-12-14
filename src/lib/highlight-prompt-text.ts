import type { HighlightPrompt, HighlightPromptText } from '../types';

export function isHighlightPromptText(value: unknown): value is HighlightPromptText {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && 'before' in value && typeof value.before === 'string'
    && 'after' in value && typeof value.after === 'string';
}

export function promptText(prompt: HighlightPrompt): HighlightPromptText {
  return typeof prompt === 'string' ? { before: '', after: '\n' + prompt.replace(/\r\n?/g, '\n') } : prompt;
}

export function samePrompt(a: HighlightPrompt, b: HighlightPrompt) {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return a.before === b.before && a.after === b.after;
}

/** Project a native textarea edit onto the two writable ranges. The caret
 * identifies the edited occurrence even when adjacent text is identical. */
export function editPromptText(parts: HighlightPromptText, word: string, value: string, caret: number, selectionStart: number) {
  const { before, after } = parts;
  const original = before + word + after;
  const left = before.length;
  const right = left + word.length;
  let end = original.length - (value.length - caret);
  let addedEnd = caret;
  if (end < 0 || original.slice(end) !== value.slice(caret)) {
    // Some browser operations (e.g. undo) restore a selection instead of a collapsed caret.
    end = original.length;
    addedEnd = value.length;
    while (end && addedEnd && original[end - 1] === value[addedEnd - 1]) { end--; addedEnd--; }
  }
  let start = 0;
  const limit = Math.min(end, addedEnd, selectionStart);
  while (start < limit && original[start] === value[start]) start++;
  if (end <= left) return { text: { before: value.slice(0, addedEnd) + before.slice(end), after }, caret };
  if (start >= right) return { text: { before, after: value.slice(right) }, caret };

  const prefix = before.slice(0, start);
  const suffix = after.slice(Math.max(0, end - right));
  const inserted = value.slice(start, addedEnd);
  // A full replacement can include the passage, for example when pasting a complete sentence.
  const match = start <= left && end >= right ? inserted.indexOf(word) : -1;
  if (match >= 0) {
    return { text: { before: prefix + inserted.slice(0, match), after: inserted.slice(match + word.length) + suffix }, caret };
  }
  if (start < left || (end < right && start - left < right - start)) {
    return { text: { before: prefix + inserted, after: suffix }, caret: prefix.length + inserted.length };
  }
  return { text: { before: prefix, after: inserted + suffix }, caret: prefix.length + word.length + inserted.length };
}
