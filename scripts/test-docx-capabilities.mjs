import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { Editor } from 'superdoc-legacy/super-editor';
import * as Y from 'yjs';

const chunks = path.resolve('node_modules/superdoc-legacy/dist/chunks');
const files = await readdir(chunks);
const found = [];
for (const file of files.filter(file => file.startsWith('src-') && file.endsWith('.es.js'))) {
  const source = await readFile(path.join(chunks, file), 'utf8');
  if (source.includes('function getDocumentApiCapabilities(editor) {')) found.push({ file, source });
}
assert.equal(found.length, 1, 'An updated renderer must explicitly revalidate the capability transform');
const { file, source } = found[0];
const id = path.join(chunks, file);
const compiledPlugin = await build({ entryPoints: ['scripts/vite-docx-capabilities.ts'], bundle: true,
  platform: 'node', format: 'esm', write: false });
const { docxCapabilities } = await import('data:text/javascript;base64,' + Buffer.from(compiledPlugin.outputFiles[0].contents).toString('base64'));
const transform = docxCapabilities().transform;
const context = { error(message) { throw new Error(message); } };
const candidate = transform.call(context, source, id).code;
assert.equal(transform.call(context, source, '/node_modules/superdoc/dist/chunks/src.js'), undefined);
assert.throws(() => transform.call(context, source.replace('return typeof editor.commands?.[command$1] === "function";', 'return false;'), id),
  /pinned DOCX capability reader changed/, 'A changed upstream implementation must fail loudly');

// Execute the real installed capability functions, including their complete
// operation catalog, in two otherwise identical module graphs.
const loadReader = async contents => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `export { testCapabilities, testHasCommand } from ${JSON.stringify(id)};` },
    plugins: [{ name: 'test-native-capabilities', setup(builder) {
      builder.onLoad({ filter: /superdoc-legacy[/\\]dist[/\\]chunks[/\\]src-[^/\\]+\.es\.js$/ }, args => args.path === id
        ? { contents: contents + '\nexport { getDocumentApiCapabilities as testCapabilities, hasCommand as testHasCommand };', loader: 'js' }
        : undefined);
    } }],
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
  });
  const module = { exports: {} };
  const require = createRequire(import.meta.url);
  // The live editor loaded the ESM Yjs graph. Both test bundles must share
  // that graph rather than introducing its separate CommonJS constructors.
  const dependency = name => name === 'yjs' ? Y : require(name);
  new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(dependency, module, module.exports);
  return module.exports;
};
const baseline = await loadReader(source), optimized = await loadReader(candidate);
const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun('Capability regression')] })] }] }));
const editor = await Editor.open(bytes, { isHeadless: true, documentMode: 'editing', telemetry: { enabled: false } });
let prototype = editor, descriptor;
while (prototype && !descriptor) {
  descriptor = Object.getOwnPropertyDescriptor(prototype, 'commands');
  prototype = Object.getPrototypeOf(prototype);
}
let reads = 0, hiddenCommand, failAt;
Object.defineProperty(editor, 'commands', { configurable: true, get() {
  reads++;
  if (reads === failAt) throw new Error('command getter failure');
  const commands = descriptor.get.call(editor);
  if (hiddenCommand) delete commands[hiddenCommand];
  return commands;
} });

try {
  reads = 0;
  const expected = baseline.testCapabilities(editor);
  const before = reads;
  reads = 0;
  const actual = optimized.testCapabilities(editor);
  assert.deepEqual(actual, expected);
  assert.equal(reads, 1, 'One capability traversal constructs the command dictionary once');
  assert.ok(before > 200, 'The fixture must exercise the expensive native capability traversal');

  // Commands may change between reads. Neither available names nor executable
  // transaction closures can escape the capability call that observed them.
  hiddenCommand = 'undo';
  assert.equal(optimized.testHasCommand(editor, 'undo'), false);
  assert.deepEqual(optimized.testCapabilities(editor), baseline.testCapabilities(editor));
  hiddenCommand = undefined;
  assert.equal(optimized.testHasCommand(editor, 'undo'), true);
  const first = editor.commands, second = editor.commands;
  assert.notStrictEqual(first, second, 'Ordinary command reads remain fresh');
  assert.notStrictEqual(first.undo, second.undo, 'Executable closures are never memoized');
  const text = editor.state.doc.textContent;
  editor.dispatch(editor.state.tr.insertText('X', 2));
  assert.equal(editor.state.doc.textContent, 'X' + text);
  assert.deepEqual(optimized.testCapabilities(editor), baseline.testCapabilities(editor));
  assert.equal(editor.commands.undo(), true, 'Commands after a capability read operate on the current transaction');
  assert.equal(editor.state.doc.textContent, text);

  // An exception after entering the capability scope must release it.
  const schema = editor.schema;
  const marks = schema.marks;
  Object.defineProperty(schema, 'marks', { configurable: true, get() { throw new Error('schema failure'); } });
  try { assert.throws(() => optimized.testCapabilities(editor), /schema failure/); }
  finally { Object.defineProperty(schema, 'marks', { configurable: true, writable: true, value: marks }); }
  hiddenCommand = 'undo';
  assert.equal(optimized.testHasCommand(editor, 'undo'), false, 'A thrown read cannot leave old command names active');
  hiddenCommand = undefined;

  // Re-entrant reads restore the outer scope instead of destroying it.
  let nested = false, outerReads = 0;
  const peer = Object.create(editor);
  Object.defineProperty(peer, 'commands', { get() { outerReads++; return descriptor.get.call(editor); } });
  Object.defineProperty(peer, 'schema', { get() {
    if (!nested) {
      nested = true;
      assert.deepEqual(optimized.testCapabilities(editor), expected);
    }
    return schema;
  } });
  assert.deepEqual(optimized.testCapabilities(peer), expected);
  assert.equal(outerReads, 1, 'A nested editor read restores the outer command-name scope');

  reads = 0; failAt = 1;
  assert.throws(() => optimized.testCapabilities(editor), /command getter failure/);
  failAt = undefined;
  assert.deepEqual(optimized.testCapabilities(editor), expected, 'A getter failure does not poison later reads');
  console.log(`PASS native DOCX capabilities: ${Object.keys(actual.operations).length} operations unchanged; command getter ${before} → 1; fresh commands, nested reads and exception cleanup`);
} finally {
  delete editor.commands;
  editor.destroy();
}
