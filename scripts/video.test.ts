import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedCues, parseSubtitles, timeLabel, videoType } from '../src/lib/video.ts';
import { portableJson, readPortableJson } from '../src/lib/portable-json.ts';

test('video time labels and imported subtitles retain cue positions', () => {
  assert.equal(timeLabel(3299.59), '54:59');
  assert.equal(timeLabel(6857.94), '01:54:17');
  assert.equal(videoType({ name: 'lesson.MP4' }), 'video/mp4');
  assert.equal(videoType({ name: 'notes.pdf' }), undefined);
  const srt = '1\r\n00:00:01,200 --> 00:00:02,500\r\nFirst\r\n\r\n2\r\n00:00:03,100 --> 00:00:05,100\r\n<i>Second</i>';
  const cues = parseSubtitles(srt, 5);
  assert.deepEqual(cues, [{ start: 1.2, end: 2.5, text: 'First' }, { start: 3.1, end: 5, text: 'Second' }]);
  assert.equal(parseSubtitles('WEBVTT\n\n00:00.000 --> 00:02.000\nHello')[0].text, 'Hello');
  for (const invalid of ['', '00:95 --> 02:16\nx', '00:05 --> 00:04\nx', '00:00 --> 00:02\n  ']) assert.throws(() => parseSubtitles(invalid));
  assert.throws(() => checkedCues([{ start: 3, end: 4, text: 'a' }, { start: 2, end: 5, text: 'b' }]));
  assert.throws(() => checkedCues([{ start: 2, end: 3, text: 'unreachable' }], 2));
});

test('large videos remain ordinary JSON and can be imported from a byte stream', async () => {
  const base64 = 'YWJj'.repeat(1024 * 1024);
  const sample = { label: '第三讲 📖', file: { videoParts: [base64, 'YQ==', base64] },
    text: '前言\n"句子"\r\n' + '注'.repeat(4 * 1024 * 1024), end: null };
  const out = portableJson(sample);
  assert.ok(out instanceof Blob);
  assert.deepEqual(JSON.parse(await out.text()), sample);
  assert.deepEqual(await readPortableJson(out), sample);
  assert.equal(portableJson({ nodes: [] }), '{"nodes":[]}');
  assert.deepEqual(await readPortableJson(new Blob(['\uFEFF{"nodes":[]}'])), { nodes: [] });
  await assert.rejects(readPortableJson(new Blob([out.slice(0, -1)])));
});
