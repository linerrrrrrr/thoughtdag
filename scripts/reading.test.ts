import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compact, findPassage, indexText, lastPassage, markRead, passageCount, readingProgress, rebaseTextReads,
  recordKey, sourceRef, union, wordEvidence, type Quote, type ReadingSource,
} from '../src/lib/reading/model.ts';
import { pageSpans } from '../src/lib/reading/pdf-journal.ts';
import { readingArchive } from '../src/lib/reading/archive.ts';
import type { ThoughtNode } from '../src/types.ts';

const line = '阈值外的值用边界值替代';
const pdf: ReadingSource = { nodeId: 'report', fileId: 'paper', name: 'paper.pdf', revision: 'a',
  ...indexText('原文。重复的句子。\n\n\n\n' + line + '。重复的句子。', 3) };
const quote: Quote = { ...sourceRef(pdf), page: 3, start: findPassage(pdf, line, 3), text: line };
const mark = { kind: 'drag' as const, text: line, start: quote.start, ms: 100, page: 3 };
const now = new Date(2026, 11, 26, 8, 5).getTime();

test('old archives retain reading marks, dwell time and pause state only for existing material owners', () => {
  const nodes = [{ id: pdf.nodeId, data: { attachments: [{ id: pdf.fileId }] } }] as ThoughtNode[];
  const key = recordKey(pdf);
  const readings = markRead(markRead({}, [mark], now), [{ ...mark, kind: 'dwell', ms: 2300 }], now + 1);
  const record = { ...readings, paused: true };
  const legacy = {
    nodes,
    studyRecords: {
      [key]: { ...record, reads: [...record.reads!, { ...mark, kind: 'copy', at: now, count: 1 }],
        played: [[1, 3]], duration: 12, position: 3, review: { grade: 'good' } },
      [JSON.stringify([pdf.nodeId, pdf.fileId, pdf.revision, 'card'])]: record,
      [recordKey({ ...pdf, nodeId: 'removed' })]: record,
      [recordKey({ ...pdf, fileId: 'removed' })]: record,
    },
    studyNotebooks: { old: { text: 'private', updated: now } },
  };
  const expected = { readingRecords: { [key]: record } };
  assert.deepEqual(readingArchive(legacy), expected);
  assert.deepEqual(readingArchive({ nodes, ...expected }), expected);
  assert.equal(legacy.studyRecords[key].reads.length, 3);
  assert.deepEqual(readingArchive({ nodes }), {});
  assert.throws(() => readingArchive({ nodes, readingRecords: { bad: {} } }));
  assert.throws(() => readingArchive({ nodes, readingRecords: { [key]: { gestures: -1 } } }));
  assert.throws(() => readingArchive({ nodes, readingRecords: { [key]: {
    reads: [{ ...mark, kind: 'dwell', at: now, count: 1, ms: -1 }],
  } } }));
});

test('UTF-16 offsets, repeated occurrences, empty pages, punctuation and OCR markers', () => {
  assert.deepEqual(pdf.parts.map(p => p.page), [1, 1, 3, 3]);
  assert.equal(findPassage(pdf, '重复的句子'), undefined);
  assert.equal(findPassage(pdf, '重复的句子', 2), undefined);
  assert.equal(findPassage(pdf, '重复的句子', 3), pdf.parts[3].start);
  assert.equal(findPassage(pdf, '重复的句子', undefined, line + '。'), pdf.parts[3].start);
  assert.equal(findPassage(pdf, '阈 值外的值\n用边界值替代'), quote.start);
  assert.equal(compact('x \n 😺').length, 3);
  assert.deepEqual(indexText('<!-- tdag-page:6 -->收益 1.3%。<!-- tdag-page:9 -->样本', 9).parts.map(p => p.page), [6, 9]);
  assert.equal(indexText('x'.repeat(419) + '😺。').parts.at(-1)?.text, '😺。');
  assert.notEqual(recordKey(quote), recordKey({ ...quote, revision: 'b' }));
});

test('subtitle passages retain the time range of each occurrence', () => {
  const cues = [{ start: 1.2, end: 2.5, text: 'First' }, { start: 3.1, end: 5, text: 'First' }];
  assert.deepEqual(indexText('', undefined, cues).parts.map(p => p.time), [[1.2, 2.5], [3.1, 5]]);
});

test('a multi-page gesture counts once and dwell time never moves the bookmark or increases coverage', () => {
  let r = markRead({}, [mark], now);
  const part = readingProgress(pdf, r);
  assert.equal(part.exposure, line.length);
  r = markRead(r, [mark], now + 1);
  r = markRead(r, [{ ...mark, kind: 'dwell', ms: 7000 }], now + 2);
  r = markRead(r, [{ ...mark, kind: 'dwell', ms: 1500 }], now + 3);
  assert.equal(r.gestures, 2);
  assert.equal(passageCount(r, { text: '边界值', start: quote.start! + 6 }), 2);
  assert.equal(passageCount(r, { text: '边界值', start: 0 }), 0);
  assert.deepEqual(readingProgress(pdf, r), part);
  assert.deepEqual(wordEvidence(r, '边 界值').map(w => [w.count, w.dwell]), [[2, 8500]]);
  assert.equal(lastPassage(r)?.kind, 'drag');
  assert.equal(readingProgress(pdf, markRead({}, [{ ...mark, kind: 'dwell' }], now)).exposure, 0);
  assert.equal(markRead({}, [mark, { ...mark, page: 1, start: 1 }], now).gestures, 1);
  const paused = { ...r, paused: true };
  assert.equal(markRead(paused, [mark], now + 4), paused);
  assert.equal(markRead(paused, [{ ...mark, kind: 'dwell' }], now + 5), paused);
  assert.deepEqual(union([[1, 3], [2, 7], [7, 10], [11, 12], [0, 0], [0, Infinity]]), [[1, 10], [11, 12]]);
});

test('an edit preserves anchored text without assigning deleted or ambiguous passages', () => {
  const doc = (text: string): ReadingSource => ({ nodeId: 'n', name: 'Notes', revision: text, ...indexText(text) });
  const a = doc('start unique here. Keep. Discard.');
  const b = doc('New text. start unique here. Keep. Keep.');
  const record = markRead({}, [{ kind: 'drag', text: 'unique', start: 5, ms: 90 }], now);
  const extra = markRead(record, [{ kind: 'drag', text: 'Discard', start: 20, ms: 10 }], now);
  const ambiguous = markRead(extra, [{ kind: 'drag', text: 'Keep', ms: 0 }], now);
  const mapped = rebaseTextReads({ ...ambiguous, paused: true }, a, b);
  assert.equal(mapped.paused, true);
  assert.equal(mapped.gestures, 1);
  assert.equal(mapped.reads?.[0].start, b.text.indexOf('unique'));
  assert.equal(ambiguous.gestures, 3);
});

test('the extracted PDF text selection uses page-local spans and skips empty pages', () => {
  assert.deepEqual(pageSpans(pdf, quote.start!, quote.start! + line.length), [[3, 0, line.length]]);
  assert.deepEqual(pageSpans(pdf, quote.start! - 2, quote.start! + 1),
    [[1, quote.start! - 2, quote.start!], [3, 0, 1]]);
});
