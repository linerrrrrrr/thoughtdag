import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import * as Y from 'yjs';

const chunks = path.resolve('node_modules/superdoc-legacy/dist/chunks');
const found = [];
for (const file of (await readdir(chunks)).filter(file => file.startsWith('src-') && file.endsWith('.es.js'))) {
  const source = await readFile(path.join(chunks, file), 'utf8');
  if (source.includes('var paragraphBlocksEqual = ')) found.push({ source, id: path.join(chunks, file) });
}
assert.equal(found.length, 1, 'The pinned equation cache implementation must be unambiguous');
const { source, id } = found[0];
const pluginBundle = await build({ entryPoints: ['scripts/vite-docx-equations.ts'], bundle: true,
  platform: 'node', format: 'esm', write: false });
const { docxEquations } = await import('data:text/javascript;base64,' + Buffer.from(pluginBundle.outputFiles[0].contents).toString('base64'));
const transform = docxEquations().transform;
const context = { error(message) { throw new Error(message); } };
const candidate = transform.call(context, source, id).code;
assert.equal(transform.call(context, source, '/node_modules/superdoc/dist/chunks/src.js'), undefined);
assert.throws(() => transform.call(context, source.replace('if (runA.textContent !== runB.textContent) return false;', 'return false;'), id),
  /pinned DOCX equation caches changed/, 'An upstream cache change must be explicitly reviewed');

// Exercise the installed functions, not copies of their intended behavior.
const load = async contents => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `export { equationHash, equationEqual, headerHash, painterVersion } from ${JSON.stringify(id)};` },
    plugins: [{ name: 'test-native-equation-cache', setup(builder) {
      builder.onResolve({ filter: /^\/src\/lib\/docx-equation-layout\.ts$/ }, () => ({ path: path.resolve('src/lib/docx-equation-layout.ts') }));
      builder.onLoad({ filter: /superdoc-legacy[/\\]dist[/\\]chunks[/\\]src-[^/\\]+\.es\.js$/ }, args => args.path === id
        ? { contents: contents + '\nexport { hashRuns as equationHash, paragraphBlocksEqual as equationEqual, computeHeaderFooterContentHash as headerHash, deriveBlockVersion as painterVersion };', loader: 'js' }
        : undefined);
    } }], bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
  });
  const module = { exports: {} }, require = createRequire(import.meta.url);
  new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(name => name === 'yjs' ? Y : require(name), module, module.exports);
  return module.exports;
};
const before = await load(source), after = await load(candidate);
const math = name => ({ kind: 'math', textContent: 'x2', width: 20, height: 36,
  ommlJson: { type: 'element', name: 'm:oMath', elements: [{ type: 'element', name,
    elements: [{ type: 'element', name: 'm:t', elements: [{ type: 'text', text: 'x2' }] }] }] } });
const paragraph = run => ({ kind: 'paragraph', id: 'paragraph', runs: [run] });
const superscript = paragraph(math('m:sSup')), subscript = paragraph(math('m:sSub'));
const table = block => ({ kind: 'table', id: 'table', rows: [{ cells: [{ blocks: [block] }] }] });
assert.equal(before.equationEqual(superscript, subscript), true, 'The fixture reproduces the original same-text stale cache');
assert.equal(before.equationHash(superscript), before.equationHash(subscript));
assert.equal(before.equationHash(table(superscript)), before.equationHash(table(subscript)));
assert.equal(before.headerHash([superscript]), before.headerHash([subscript]));
assert.equal(before.painterVersion(superscript), before.painterVersion(subscript), 'The original DOM painter also ignores math structure');
assert.equal(before.painterVersion(table(superscript)), before.painterVersion(table(subscript)));
assert.equal(before.headerHash([table(superscript)]), before.headerHash([table(subscript)]));
assert.equal(after.equationEqual(superscript, subscript), false);
assert.notEqual(after.equationHash(superscript), after.equationHash(subscript));
assert.notEqual(after.equationHash(table(superscript)), after.equationHash(table(subscript)));
assert.notEqual(after.headerHash([superscript]), after.headerHash([subscript]));
assert.notEqual(after.painterVersion(superscript), after.painterVersion(subscript), 'A same-metrics structure change rebuilds its painted fragment');
assert.notEqual(after.painterVersion(table(superscript)), after.painterVersion(table(subscript)));
assert.notEqual(after.headerHash([table(superscript)]), after.headerHash([table(subscript)]));
assert.equal(after.equationEqual(superscript, structuredClone(superscript)), true, 'Equivalent copied OMML still reuses layout');
const resized = structuredClone(superscript);
resized.runs[0].height++;
assert.equal(after.equationEqual(superscript, resized), false, 'Metric changes also invalidate paragraph reuse');
const extension = structuredClone(superscript);
extension.runs[0].ommlJson.attributes = { 'ext:property': 'preserved' };
assert.notEqual(after.equationHash(superscript), after.equationHash(extension), 'Unknown authored XML participates in identity');

let serializations = 0;
const watched = math('m:sSup');
const tree = watched.ommlJson;
watched.ommlJson = { toJSON() { serializations++; return tree; } };
const watchedParagraph = paragraph(watched);
for (let index = 0; index < 100; index++) {
  after.equationHash(watchedParagraph);
  after.equationHash(table(watchedParagraph));
  after.headerHash([watchedParagraph]);
  after.painterVersion(watchedParagraph);
  after.painterVersion(table(watchedParagraph));
  after.equationEqual(watchedParagraph, superscript);
}
assert.equal(serializations, 1, 'An unchanged immutable formula serializes once across all cache consumers');
const large = paragraph(math('m:sSup'));
large.runs[0].ommlJson.attributes = { 'ext:payload': 'x'.repeat(100_000) };
const largeKey = after.equationHash(large);
assert.ok(largeKey.length < 200, 'Parent hashes never carry the complete equation XML');
assert.equal(after.equationHash(large), largeKey);
for (let index = 0; index < 300; index++) after.equationHash(paragraph(math(`ext:${index}`)));
assert.equal(after.equationHash(large), largeKey, 'An immutable tree retains its short identity after recent-entry eviction');
assert.equal(after.equationEqual(large, structuredClone(large)), true, 'Equality remains exact even when interning evicts older entries');
const otherLarge = structuredClone(large);
otherLarge.runs[0].ommlJson.attributes['ext:payload'] += 'y';
assert.notEqual(after.equationHash(large), after.equationHash(otherLarge), 'Large, nearly identical formulas never share a stale key');
const text = { kind: 'paragraph', id: 'text', runs: [{ kind: 'text', text: 'Unchanged document text', fontFamily: 'Arial', fontSize: 12 }] };
assert.equal(after.equationHash(text), before.equationHash(text));
assert.equal(after.equationHash(table(text)), before.equationHash(table(text)));
assert.equal(after.headerHash([text]), before.headerHash([text]));
assert.equal(after.painterVersion(text), before.painterVersion(text));
assert.equal(after.painterVersion(table(text)), before.painterVersion(table(text)));
assert.equal(after.equationEqual(text, structuredClone(text)), before.equationEqual(text, structuredClone(text)));
console.log('PASS native OMML caches: structure, metrics, extension XML, tables and headers invalidate; unchanged equation serializes once; bounded collision-free keys; text behavior unchanged');
