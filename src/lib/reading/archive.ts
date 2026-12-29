import type { ThoughtNode } from '../../types';
import type { ReadMark, ReadingRecords } from './model';
import { validateJournal, validateProgress } from './pdf-journal.ts';

export type ReadingArchive = { readingRecords?: ReadingRecords };

const amount = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const whole = (n: unknown) => Number.isSafeInteger(n) && amount(n);
const object = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);

function readingMark(mark: ReadMark): ReadMark {
  if (!object(mark) || !['click', 'hold', 'drag', 'pen', 'dwell'].includes(mark.kind)
    || typeof mark.text !== 'string' || !whole(mark.count) || !mark.count || !amount(mark.ms) || !amount(mark.at)
    || (mark.start !== undefined && !whole(mark.start))
    || (mark.page !== undefined && (!whole(mark.page) || !mark.page))
    || (mark.surface !== undefined && mark.surface !== 'node' && mark.surface !== 'detail')) {
    throw Error('Invalid reading mark');
  }
  const { kind, text, count, ms, at, start, page, surface } = mark;
  return { kind, text, count, ms, at, ...(start !== undefined && { start }), ...(page && { page }), ...(surface && { surface }) };
}

/** Old canvases stored several activities together. Keep only material
 * gestures and dwell time, with the same revision and occurrence keys. */
export function readingArchive(graph: ReadingArchive & {
  nodes: Pick<ThoughtNode, 'id' | 'data'>[];
  studyRecords?: unknown;
}): ReadingArchive {
  const legacy = graph.readingRecords === undefined;
  const input = legacy ? graph.studyRecords : graph.readingRecords;
  if (input === undefined) return {};
  if (!object(input)) throw Error('Invalid reading records');
  const owners = new Map(graph.nodes.map(n => [n.id, n.data]));
  const records: ReadingRecords = {};
  for (const [key, record] of Object.entries(input as ReadingRecords)) {
    const parts = JSON.parse(key);
    if (legacy && Array.isArray(parts) && parts.length === 4) continue;
    if (!Array.isArray(parts) || parts.length !== 3 || !parts.every(part => typeof part === 'string') || !parts[2]) {
      throw Error('Invalid reading reference');
    }
    const [id, fileId] = parts;
    const owner = owners.get(id);
    if (!owner || fileId && !owner.attachments?.some(file => file.id === fileId)) continue;
    if (!object(record) || (record.paused !== undefined && typeof record.paused !== 'boolean')
      || (record.gestures !== undefined && !whole(record.gestures))
      || (record.reads !== undefined && !Array.isArray(record.reads))) throw Error('Invalid reading record');
    const reads = (record.reads ?? []).filter(mark => !legacy || (mark?.kind as string) !== 'copy').map(readingMark);
    const { gestures, paused } = record;
    const pdfJournal = !legacy && fileId && record.pdfJournal !== undefined ? validateJournal(record.pdfJournal) : undefined;
    const pdfProgress = !legacy && fileId && record.pdfProgress !== undefined ? validateProgress(record.pdfProgress) : undefined;
    if (reads.length || gestures || paused || pdfJournal?.length || pdfProgress) records[key] = {
      ...(reads.length && { reads }), ...(gestures !== undefined && { gestures }), ...(paused !== undefined && { paused }),
      ...(pdfJournal?.length && { pdfJournal }), ...(pdfProgress && { pdfProgress }),
    };
  }
  return Object.keys(records).length ? { readingRecords: records } : {};
}
