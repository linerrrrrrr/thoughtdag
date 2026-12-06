// Models freely emit \( \) and \[ \] math delimiters; remark-math only
// parses $-style. Normalize outside code fences/spans so formulas render
// everywhere (cards, panel, rail, reader) instead of leaking raw.
import { replaceOutsideCode, type RecordChanges } from './markdown-source-map';

export function normalizeMath(src: string, record?: RecordChanges): string {
  if (!src || (!src.includes('\\(') && !src.includes('\\['))) return src;
  const code = /(```[\s\S]*?```|`[^`\n]*`)/g;
  const display = replaceOutsideCode(src, code, /\\\[([\s\S]+?)\\\]/g, m => '\n$$\n' + m[1].trim() + '\n$$\n', record);
  return replaceOutsideCode(display, code, /\\\((.+?)\\\)/g, m => '$' + m[1].trim() + '$', record);
}
