import assert from 'node:assert/strict';
import test from 'node:test';
import { runnableCodePreview } from '../src/lib/runnable-preview.ts';

test('resting previews bound large imports without changing ordinary sources', () => {
  for (const source of ['', 'print(1)', 'print(1)\n', '# 中文\nprint("🙂")']) {
    assert.deepEqual(runnableCodePreview(source), { source, lineCount: source.split('\n').length, truncated: false });
  }
  const source = '# line\n'.repeat(1_000_000);
  const preview = runnableCodePreview(source);
  assert.equal(preview.lineCount, 1000);
  assert.equal(preview.source.split('\n').length, 1000);
  assert.equal(preview.truncated, true);
  assert.ok(source.startsWith(preview.source));
});

test('byte cap preserves complete Unicode code points and exact boundaries', () => {
  const exact = 'a'.repeat(64 * 1024);
  assert.equal(runnableCodePreview(exact).truncated, false);
  assert.equal(runnableCodePreview(exact + 'a').source, exact);
  for (const source of ['中'.repeat(30_000), '🙂'.repeat(20_000), 'a'.repeat(65_535) + '🙂']) {
    const preview = runnableCodePreview(source);
    assert.ok(Buffer.byteLength(preview.source, 'utf8') <= 64 * 1024);
    assert.equal(preview.truncated, true);
    assert.equal(preview.source.isWellFormed(), true);
    assert.ok(source.startsWith(preview.source));
  }
});
