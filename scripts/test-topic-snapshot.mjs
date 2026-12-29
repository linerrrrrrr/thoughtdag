import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/lib/topic-snapshot.ts'], bundle: true, write: false,
  platform: 'node', format: 'esm',
  plugins: [{ name: 'no-storage', setup(builder) {
    builder.onResolve({ filter: /^\.\/attachment-vault$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      contents: 'export const decodeBytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));',
    }));
  } }],
});
const { sameTopicSnapshot } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

// DOCY v5 uses byte offsets for tables and UTF-16 code unit counts for strings.
const date = '2026-12-25T12:30:00Z';
const later = '2026-12-25T12:31:00Z';
function u32(n) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(n);
  return bytes;
}
const tag = (id, data, length = data.length) => Buffer.concat([Buffer.of(id), u32(length), data]);
const field = (id, text) => tag(id, Buffer.from(text, 'utf16le'), text.length);
const attributes = (...items) => Buffer.concat([Buffer.of(250), ...items, Buffer.of(251)]);
const pack = (bytes, version = 5, length = bytes.length) =>
  Buffer.from(`DOCY;v${version};${length};${bytes.toString('base64')}`);

function fixture({ modified = date, created = date, title = '笔记', body = date, cell = '32' } = {}) {
  const signature = Buffer.of(0, 4, 5, 0, 0, 0);
  const core = tag(2, Buffer.concat([
    attributes(field(0, title), field(3, '1'), field(4, created), field(5, modified)),
    tag(0, attributes(field(8, 'description'))),
  ]));
  const document = Buffer.concat([field(0, body), tag(1, field(0, cell))]);
  const at = 640 + signature.length;
  const directory = Buffer.alloc(640);
  Buffer.concat([Buffer.of(3, 0), u32(640), Buffer.of(16), u32(at), Buffer.of(4), u32(at + core.length)]).copy(directory);
  return Buffer.concat([directory, signature, core, document]);
}

const original = pack(fixture());
test('only the core modification timestamp may differ', () => {
  assert.equal(sameTopicSnapshot(original, pack(fixture())), true);
  assert.equal(sameTopicSnapshot(original, pack(fixture({ modified: later }))), true);
  for (const change of [{ body: later }, { cell: '33' }, { created: later }, { title: '测试' }, { cell: '320' }]) {
    assert.equal(sameTopicSnapshot(original, pack(fixture({ modified: later, ...change }))), false, JSON.stringify(change));
  }
});

test('unknown or corrupt envelopes cannot reuse a projection, even when identical', () => {
  const bytes = fixture();
  for (const invalid of [pack(bytes, 6), pack(bytes, 5, bytes.length + 1), pack(bytes.subarray(0, 639)),
    Buffer.from('DOCY;v5;4;!!!!'), Buffer.of(255)]) {
    assert.equal(sameTopicSnapshot(invalid, invalid), false);
  }
});

test('malformed table boundaries and invalid modification fields fail closed', () => {
  const core = fixture().readUInt32LE(7);
  const timestamp = fixture().indexOf(field(5, date));
  const cases = {
    'oversized directory': b => b[0] = 128,
    'missing core table': b => b[6] = 15,
    'duplicate core table': b => b[11] = 16,
    'offset into directory': b => b.writeUInt32LE(638, 7),
    'offset past end': b => b.writeUInt32LE(b.length, 7),
    'overlap with body': b => b.writeUInt32LE(timestamp + 10, 12),
    'truncated record': b => b.writeUInt32LE(0xffffffff, core + 1),
    'truncated timestamp': b => b.writeUInt32LE(timestamp - core + 39, core + 1),
    'oversized field': b => b.writeUInt32LE(0xffffffff, timestamp + 1),
    'duplicate attribute': b => b[timestamp] = 4,
    'invalid date': b => b.write('99', timestamp + 5 + 10, 'utf16le'),
    'bad delimiter': b => b[timestamp + 45] = 0,
  };
  for (const [name, corrupt] of Object.entries(cases)) {
    const a = fixture(), b = fixture({ modified: later });
    corrupt(a);
    corrupt(b);
    assert.equal(sameTopicSnapshot(pack(a), pack(b)), false, name);
  }
});
