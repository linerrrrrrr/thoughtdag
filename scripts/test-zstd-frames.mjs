// The harness reads complete concatenated zstd frames when resuming a session.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { decompressZstdFrames, scanZstdFrames as scanCliFrames } from '../src/lib/adapters/dsh-zstd.ts';

const { scanZstdFrames, decompressZstdToText } = createRequire(import.meta.url)('../runtime/zstd-frames.cjs');
const first = zstdCompressSync(Buffer.from('first turn\n'));
const second = zstdCompressSync(Buffer.from('第二轮\n'));
const raw = Buffer.concat([first, second]);
assert.equal(scanZstdFrames(raw).frames.length, 2);
assert.equal(decompressZstdToText(raw, zstdDecompressSync), 'first turn\n第二轮\n');
const torn = Buffer.concat([first, second.subarray(0, second.length - 3)]);
assert.equal(scanZstdFrames(torn).frames.length, 1);
assert.equal(decompressZstdToText(torn, zstdDecompressSync), 'first turn\n');
assert.equal(decompressZstdToText(Buffer.from('invalid'), zstdDecompressSync), '');
console.log('PASS: complete zstd frames decode in order and a torn tail is ignored.');

// Both readers can see an in-progress append at any byte, including inside
// the checksum. The partial frame must never be handed to the decoder.
const encode = bytes => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
const next = encode(Buffer.from('third turn\n'));
const log = Buffer.concat([raw, next]);
const complete = [{ start: 0, end: first.length }, { start: first.length, end: raw.length },
  { start: raw.length, end: log.length }];
for (let end = 0; end <= log.length; end++) {
  const input = log.subarray(0, end);
  const frames = complete.filter(frame => frame.end <= end);
  assert.deepEqual(scanZstdFrames(input).frames, frames, 'runtime prefix ' + end);
  assert.deepEqual(scanCliFrames(new Uint8Array(input)), frames, 'CLI prefix ' + end);
}

// Decode UTF-8 after joining bytes. An append boundary can split a character.
const text = 'line 1\n第二轮 📝\n';
const bytes = Buffer.from(text);
const split = Buffer.concat([encode(bytes.subarray(0, 8)), encode(bytes.subarray(8))]);
assert.equal(decompressZstdToText(split, zstdDecompressSync), text);
assert.equal(Buffer.from(decompressZstdFrames(new Uint8Array(split), zstdDecompressSync)).toString('utf8'), text);
console.log('PASS: the harness and CLI agree at every byte boundary and reassemble split UTF-8.');
