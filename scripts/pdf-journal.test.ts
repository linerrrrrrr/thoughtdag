import test from 'node:test';
import assert from 'node:assert/strict';
import { readingArchive } from '../src/lib/reading/archive.ts';
import { indexText, markRead, recordKey, type ReadingRecord, type ReadingSource } from '../src/lib/reading/model.ts';
import {
  activityEntries, appendActivity, validateProgress, type PdfActivityEntry,
} from '../src/lib/reading/pdf-journal.ts';
import type { ThoughtNode } from '../src/types.ts';

const source: ReadingSource = { nodeId: 'paper', fileId: 'a', name: 'fixture.pdf', revision: 'r1',
  ...indexText('First page\f\fSecond page. More text!', 3) };
const key = recordKey(source);
const nodes = [{ id: 'paper', data: { attachments: [{ id: 'a', type: 'application/pdf' }] } }] as ThoughtNode[];
const entry = (seq: number, kind: string, fields: Partial<PdfActivityEntry[1]>): PdfActivityEntry =>
  [[key, 1000 + seq, 'session', seq], { kind, surface: 'node', ...fields }];

test('one cross-page gesture, retry, endpoint timing, revisits and protected source bounds', () => {
  const events = [
    entry(3, 'drag', { pass: 'a', spans: [[1, 0, 9], [3, 0, 11]], gestureMs: 123, text: 'never store raw input' }),
    entry(1, 'tip', { spans: [[3, 3, 4]], ms: 550 }),
    entry(4, 'annotate', { pass: 'a' }),
    entry(5, 'revisit', { pass: 'a', spans: [[1, 2, 5]] }),
    entry(6, 'inferred', { ms: 1300, spans: [[3, 11, 15]], rate: 5 }),
    entry(7, 'advance', { ms: 100, spans: [[3, 15, 16]], pass: 'b', dir: 1 }),
  ];
  const record = appendActivity(source, {}, events);
  assert.equal(record.gestures, 1);
  assert.deepEqual(record.reads?.map(r => [r.kind, r.text, r.start, r.ms]), [
    ['dwell', 'o', 12, 550], ['drag', 'First page', 0, 62], ['drag', 'Second page.', 9, 61],
  ]);
  assert.equal(appendActivity(source, record, events), record);
  assert.equal(appendActivity({ ...source, revision: 'r2' }, record, events), record);
  const paused = { ...record, paused: true };
  assert.equal(appendActivity(source, paused, [entry(8, 'pen', { spans: [[1, 0, 5]] })]), paused);
  assert.doesNotMatch(JSON.stringify(record.pdfJournal), /First page|never store|Second page/);
  assert.deepEqual(activityEntries(source, record).map(([id]) => id[3]), [1, 3, 4, 5, 6, 7]);
});

test('revised keyboard extent replaces the previous pass even after serialization', () => {
  const first = entry(1, 'select', { pass: 'selection', spans: [[3, 0, 11]], gestureMs: 10 });
  const next = entry(2, 'select', { pass: 'selection', spans: [[3, 0, 6]], gestureMs: 30, update: true });
  const initial = appendActivity(source, {}, [first]);
  const record = appendActivity(source, JSON.parse(JSON.stringify(initial)), [next]);
  assert.equal(record.gestures, 1);
  assert.deepEqual(record.reads?.map(r => [r.text, r.ms]), [['Second', 30]]);
  assert.equal(appendActivity(source, record, [first]), record);
  assert.deepEqual(activityEntries(source, record), [next]);
});

test('legacy last-known drag timestamps survive without creating history for old hover, click or missing locations', () => {
  const hit = { page: 3, start: 9, text: 'Second', ms: 30, kind: 'drag' as const };
  const old = markRead(markRead({}, [hit], 50), [hit], 100);
  const pages = markRead({}, [{ ...hit, page: 1, start: 0, text: 'First' }, hit], 100);
  assert.deepEqual(activityEntries(source, pages).map(([, r]) => r.spans), [[[1, 0, 5], [3, 0, 6]]]);
  const mixed = markRead(old, [{ ...hit, kind: 'dwell' }, { ...hit, kind: 'click' }, { ...hit, start: undefined }], 110);
  assert.deepEqual(activityEntries(source, mixed).map(([id, r]) => [id[1], r.spans]), [[100, [[3, 0, 6]]]]);
  const next = appendActivity(source, mixed, [entry(1, 'pen', { spans: [[3, 0, 6]], pass: 'p' })]);
  assert.equal(next.gestures, 4);
  assert.equal(next.reads?.[0].count, 2);
  assert.equal(activityEntries(source, next).length, 2);
});

test('private archive validates progress and offsets, drops missing owners and clears with the record', () => {
  const record = appendActivity(source, { pdfProgress: { aid: 'wave', bookmark: { page: 3, a: 0 } } },
    [entry(1, 'frame', { spans: [[3, 0, 3]], ms: 700 })]);
  const save = (r: ReadingRecord) => readingArchive({ nodes, readingRecords: { [key]: r } });
  assert.deepEqual(save(record).readingRecords?.[key], record);
  assert.deepEqual(readingArchive({ nodes: [], ...save(record) }), {});
  assert.deepEqual(save({ paused: true }), { readingRecords: { [key]: { paused: true } } });
  assert.deepEqual(save({}), {});
  assert.throws(() => validateProgress({ aid: 'bogus' }));
  assert.throws(() => save({ pdfProgress: { bookmark: { page: 0, a: 2 } } }));
  assert.throws(() => save({ pdfJournal: [[1, 's', 1, { kind: 'drag', surface: 'node', spans: [[1, 2, 0]] }]] }));
});
