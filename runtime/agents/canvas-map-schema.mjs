import { z } from 'zod';

const number = z.number().int().positive();
const title = z.string().trim().min(1).max(160).regex(/^[^\r\n]+$/);
const content = { title, body: z.string().trim().min(1).max(16384).optional() };
export const read = z.strictObject({ rootNumber: number, format: z.literal('lineage').optional() });
const scope = { rootNumber: number, revision: z.string().min(1).max(100) };
const target = { ...scope, nodeNumber: number };
export const edit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), ...content }),
  z.strictObject({ action: z.literal('import'), ...target, graph: z.string().max(1048576), marks: z.string().max(1048576).optional() }),
  z.strictObject({ action: z.literal('add'), ...target, ...content, label: z.string().trim().min(1).max(60).optional() }),
  z.strictObject({ action: z.literal('rename'), ...target, title }),
  z.strictObject({ action: z.literal('mark'), ...target, mark: z.enum(['focus', 'verify', 'park', 'clear']) }),
  z.strictObject({ action: z.enum(['fold', 'fold_body']), ...target, folded: z.boolean() }),
  z.strictObject({ action: z.literal('arrange'), ...scope, layout: z.enum(['left', 'right', 'both']) }),
  z.strictObject({ action: z.enum(['associate', 'reparent']), ...target, targetNumber: number }),
]);
export const control = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('ask'), ...target, question: z.string().trim().min(1).max(1000) }),
  z.strictObject({ action: z.literal('withdraw'), ...target }),
  z.strictObject({ action: z.literal('wait'), ...target, afterRound: z.number().int().min(0).max(5) }),
  z.strictObject({ action: z.literal('prepare'), ...target, goal: z.string().trim().min(1).max(4000),
    windows: z.number().int().min(2).max(4).optional(), rounds: z.number().int().min(1).max(5).optional(),
    distribute: z.boolean().optional() }),
  z.strictObject({ action: z.enum(['start', 'status', 'pause', 'resume', 'stop', 'locate', 'result']), ...target }),
]);
