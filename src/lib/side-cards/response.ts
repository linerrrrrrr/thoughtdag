import { z } from 'zod';
import { t } from '../../i18n';

const hex = z.string().regex(/^#[\da-fA-F]{6}$/);
const edit = z.strictObject({
  target: z.string().regex(/^(s[1-9]\d*(?::\d+)?|p:[1-9]\d*)$/),
  before: z.string().min(1).max(8000).optional(),
  after: z.string().max(8000).optional(),
  x: z.number().nonnegative().optional(), y: z.number().nonnegative().optional(),
  width: z.number().positive().optional(), height: z.number().positive().optional(),
  color: hex.optional(), fill: hex.optional(), bold: z.boolean().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  insertHtml: z.string().trim().min(1).max(12000).optional(),
  fontSize: z.number().min(6).max(160).optional(),
}).refine(row => (row.before === undefined) === (row.after === undefined) && Object.keys(row).length > 1)
  .refine(row => /^s\d+$/.test(row.target)
    ? Object.keys(row).every(key => ['target', 'fill', 'insertHtml'].includes(key))
    : !row.insertHtml);
const result = z.strictObject({
  reply: z.string().trim().max(5000),
  title: z.string().trim().min(1).max(120).optional(),
  edits: z.array(edit).max(100).default([]),
  slides: z.array(z.string().trim().min(1).max(50000)).max(16).default([]),
  paragraphs: z.array(z.string().trim().min(1).max(8000)).max(80).default([]),
});
export type CardResponse = z.infer<typeof result>;
export type CardEdit = z.infer<typeof edit>;
export const invalidEdit = () => new Error(t('cards.invalid'));

export function readCardResponse(raw: string): CardResponse {
  if (raw.length > 300000) throw invalidEdit();
  let value: unknown;
  try { value = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '')); }
  catch { throw invalidEdit(); }
  const parsed = result.safeParse(value);
  if (!parsed.success || new Set(parsed.data.edits.map(e => e.target)).size !== parsed.data.edits.length) throw invalidEdit();
  return parsed.data;
}

export function changedText(text: string, edit: CardEdit) {
  const { before, after } = edit;
  if (!before || after === undefined || /\p{Cc}/u.test(after)
    || !text.includes(before) || text.indexOf(before) !== text.lastIndexOf(before)) throw invalidEdit();
  return text.replace(before, () => after);
}
