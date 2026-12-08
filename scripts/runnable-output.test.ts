import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runnableOutputPreview } from '../src/lib/runnable-output.ts';

test('output previews preserve stream order, tracebacks and MIME preference', () => {
  const result = runnableOutputPreview([
    { output_type: 'stream', text: ['first\n', 'second\n'] },
    { output_type: 'error', traceback: ['Traceback', 'ValueError: example'] },
    { output_type: 'display_data', data: { 'text/html': '<table><tr><td>value</td></tr></table>', 'text/plain': 'value' } },
    { output_type: 'display_data', data: { 'image/png': 'aGVsbG8=', 'text/html': '<p>fallback</p>' } },
  ], '');
  assert.deepEqual(result, { truncated: false, items: [
    { kind: 'text', text: 'first\nsecond\n' },
    { kind: 'error', text: 'Traceback\nValueError: example' },
    { kind: 'html', html: '<table><tr><td>value</td></tr></table>' },
    { kind: 'image', mime: 'image/png', data: 'aGVsbG8=' },
  ] });
});

test('imported output is bounded without changing its saved record', () => {
  const html = '<div>value</div>'.repeat(20000);
  const outputs = Array.from({ length: 250 }, () => ({ output_type: 'display_data' as const, data: { 'text/html': html } }));
  const preview = runnableOutputPreview(outputs, '');
  assert.equal(preview.truncated, true);
  assert.ok(preview.items.length <= 200);
  assert.ok(preview.items.reduce((size, item) => size + (item.kind === 'html' ? item.html.length : 0), 0) <= 2 * 1024 * 1024);
  assert.ok(preview.items.every(item => item.kind !== 'html' || item.html.length <= 128 * 1024));
  assert.equal(outputs.length, 250);
  assert.equal(outputs[0].data['text/html'], html);
  assert.equal(runnableOutputPreview(undefined, 'x'.repeat(200000)).truncated, true);
  const image = runnableOutputPreview([{ output_type: 'display_data', data: { 'image/png': 'a'.repeat(3 * 1024 * 1024) } }], '');
  assert.equal(image.truncated, true);
  assert.equal(image.items.length, 0);
});
