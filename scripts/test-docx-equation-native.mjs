import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { Editor } from 'superdoc-legacy/super-editor';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { OMML_CASES, OMML_NS, WORD_NS, SAME_TEXT_SUP, SAME_TEXT_SUB,
  canonicalXml, createDocxOmmlFixture, snapshotDocxMath, assertMathSnapshotEqual } from './fixtures/docx-omml-fixture.mjs';

globalThis.DOMParser = class extends DOMParser {
  constructor() { super({ errorHandler: { warning(error) { throw new Error(error); }, error(error) { throw new Error(error); }, fatalError(error) { throw new Error(error); } } }); }
};
globalThis.XMLSerializer = XMLSerializer;
const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/docx-equation-native.ts';
  export * from './src/lib/docx-equation-xml.ts';
  export { parseOmml, setOmmlPlacement, serializeOmml } from './src/lib/docx-omml.ts';
` }, bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false });
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { captureDocxEquation, commitDocxEquation, hasSelectedDocxEquation, nativeEquationXml, equationNativeTree,
  extractEquationXml, parseOmml, setOmmlPlacement, serializeOmml } = module.exports;
for (const sample of OMML_CASES) {
  const native = equationNativeTree(sample.xml);
  assert.deepEqual(canonicalXml(nativeEquationXml(native.tree, {})), canonicalXml(sample.xml), sample.id);
}
const opaque = equationNativeTree(OMML_CASES.find(sample => sample.id === 'opaque').xml).tree;
const inherited = opaque.attributes;
delete opaque.attributes;
assert.deepEqual(canonicalXml(nativeEquationXml(opaque, inherited)), canonicalXml(OMML_CASES.find(sample => sample.id === 'opaque').xml));
opaque.attributes = { 'fixture:metadata': ' line1\nline2\tvalue\r ' };
const withAttributeWhitespace = new DOMParser().parseFromString(nativeEquationXml(opaque, inherited), 'application/xml');
assert.equal(withAttributeWhitespace.documentElement.getAttributeNS('urn:thoughtdag:omml:fixture', 'metadata'), opaque.attributes['fixture:metadata'],
  'Unknown attribute whitespace cannot be normalized away by the XML bridge');
assert.deepEqual(canonicalXml(extractEquationXml(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${SAME_TEXT_SUP}</w:p>`, { w: WORD_NS })), canonicalXml(SAME_TEXT_SUP));
assert.throws(() => extractEquationXml(`<w:p>${SAME_TEXT_SUP}<w:r><w:t>adjacent</w:t></w:r></w:p>`, { w: WORD_NS }), /preserved|equation/);
assert.throws(() => extractEquationXml(`<w:ins w:id="1">${SAME_TEXT_SUP}</w:ins>`, { w: WORD_NS }), /revision/);
assert.throws(() => extractEquationXml(`<w:p><w:r><w:rPr><w:color w:val="123456"/></w:rPr>${SAME_TEXT_SUP}</w:r></w:p>`, { w: WORD_NS }), /run formatting/);
assert.throws(() => extractEquationXml(`<w:p><w:r w:rsidR="1234">${SAME_TEXT_SUP}</w:r></w:p>`, { w: WORD_NS }), /run metadata/);
assert.deepEqual(canonicalXml(extractEquationXml(`<w:p><w:r><w:rPr/>${SAME_TEXT_SUP}</w:r></w:p>`, { w: WORD_NS })), canonicalXml(SAME_TEXT_SUP));
assert.throws(() => extractEquationXml(SAME_TEXT_SUP + SAME_TEXT_SUB), /one complete equation/);
assert.throws(() => extractEquationXml(`<!DOCTYPE x>${SAME_TEXT_SUP}`), /Invalid/);
console.log('PASS native OMML codec: unknown structure, inherited namespaces, whole display groups; adjacent text and revision wrappers fail closed');

const { buffer } = await createDocxOmmlFixture({ cjk: true });
const editor = await Editor.open(buffer, { isHeadless: true, documentMode: 'editing', telemetry: { enabled: false } });
// isEditable additionally requires a mounted DOM view. Only that UI readiness
// predicate is supplied here; state, transactions, schema, history and export
// remain the installed native editor's implementations.
Object.defineProperty(editor, 'isEditable', { configurable: true, get: () => mode === 'editing' });
let mode = 'editing', version = 0;
const versions = new WeakMap();
const instance = { activeEditor: editor, element: null, ui: { document: {
  getSnapshot: () => ({ ready: true, mode, dirty: true }),
  getVersion: () => { if (!versions.has(editor.state.doc)) versions.set(editor.state.doc, `test:${++version}`); return versions.get(editor.state.doc); },
} } };
const equations = () => { const found = []; editor.state.doc.descendants((node, from) => {
  if (['mathInline', 'mathBlock'].includes(node.type.name)) { found.push({ node, from, to: from + node.nodeSize }); return false; }
}); return found; };
const nativeSelection = () => {
  let constructor = editor.state.selection.constructor;
  while (!Object.hasOwn(constructor, 'jsonID')) constructor = Object.getPrototypeOf(constructor);
  return constructor;
};
const select = (from, to = from) => {
  const NativeSelection = nativeSelection();
  editor.dispatch(editor.state.tr.setSelection(NativeSelection.fromJSON(editor.state.doc, { type: 'text', anchor: from, head: to })));
};
const selectEquation = equation => {
  const NativeSelection = nativeSelection();
  editor.dispatch(editor.state.tr.setSelection(NativeSelection.fromJSON(editor.state.doc, { type: 'node', anchor: equation.from })));
};
const firstTree = () => canonicalXml(nativeEquationXml(equations()[0].node.attrs.originalXml, {}));
try {
  const count = equations().length;
  const unchanged = await snapshotDocxMath(await editor.exportDocx());
  const initialText = editor.state.doc.textContent;
  selectEquation(equations()[0]);
  assert.equal(hasSelectedDocxEquation(instance), true);
  const capture = await captureDocxEquation(instance);
  assert.ok(capture && capture.sourceXml);
  assert.equal(new DOMParser().parseFromString(capture.sourceXml, 'application/xml').documentElement.getAttribute('xmlns:wpc'),
    editor.converter.documentAttributes['xmlns:wpc'], 'Exported body captures retain source document namespace declarations');
  assert.equal(typeof capture.instanceToken, 'string');
  assert.equal(JSON.parse(JSON.stringify(capture)).version, capture.version, 'Opaque versions can be retained without parsing');
  let activeStory;
  const storyOwner = { converter: editor.converter, presentationEditor: {
    getActiveEditor: () => editor, getActiveStoryLocator: () => activeStory,
  } };
  const storyHost = { ...instance, activeEditor: storyOwner };
  const bodyBeforeUnsupportedStory = editor.state.doc;
  for (const marker of [
    { 'data-layout-story': 'footnote:1' },
    { 'data-layout-story': 'endnote:2' },
    { 'data-layout-story': 'textbox:3' },
    { 'data-block-id': 'footnote-1-paragraph-0' },
    { 'data-block-id': 'endnote-2-paragraph-0' },
    { 'data-block-id': '__sd_semantic_footnote-1-paragraph-0' },
  ]) {
    // The local note offset deliberately collides with a real body formula.
    // A failed native activation must not turn this click into a body edit.
    const attributes = { ...marker, 'data-pm-start': String(equations()[0].from) };
    const paintedNote = {
      closest: selector => selector.includes('sd-math') || Object.keys(attributes).some(name => selector === `[${name}]`) ? paintedNote : null,
      getAttribute: name => attributes[name] ?? null,
      getBoundingClientRect: () => { throw new Error('Unsupported story must be rejected before geometry or native target reads'); },
    };
    storyHost.element = { contains: target => target === paintedNote };
    await assert.rejects(captureDocxEquation(storyHost, { element: paintedNote }), error => error.code === 'unsupported-story');
  }
  storyHost.element = null;
  for (const story of [
    { kind: 'story', storyType: 'footnote', noteId: '1' },
    { kind: 'story', storyType: 'endnote', noteId: '2' },
    { kind: 'story', storyType: 'textbox', textboxId: '3' },
  ]) {
    activeStory = story;
    await assert.rejects(captureDocxEquation(storyHost, { insertion: true }), error => error.code === 'unsupported-story');
  }
  assert.strictEqual(editor.state.doc, bodyBeforeUnsupportedStory, 'Unsupported stories never capture or mutate the coincident body formula');
  console.log('PASS native legacy story boundary: note/textbox clicks and active-story insertion fail closed before body coordinates are consumed');
  const beforeNoop = editor.state.doc;
  assert.strictEqual(await commitDocxEquation(capture, capture.sourceXml), capture);
  assert.strictEqual(editor.state.doc, beforeNoop, 'Unchanged Apply creates no transaction');
  const appliedTransactions = [];
  const recordTransaction = ({ transaction }) => appliedTransactions.push(transaction.docChanged);
  editor.on('transaction', recordTransaction);
  const changed = await commitDocxEquation(capture, SAME_TEXT_SUB);
  editor.off('transaction', recordTransaction);
  assert.ok(changed);
  assert.equal(changed.instanceToken, capture.instanceToken, 'One live editor instance keeps its draft identity across native edits');
  assert.deepEqual(appliedTransactions, [true, false], 'Apply has one document transaction and one metadata-only history boundary');
  assert.equal(editor.state.selection.constructor.name, 'NodeSelection', 'The selection uses the renderer native class');
  assert.deepEqual(firstTree(), canonicalXml(SAME_TEXT_SUB));
  assert.equal(editor.state.doc.textContent, initialText);
  assert.equal(editor.commands.undo(), true);
  assert.deepEqual(firstTree(), canonicalXml(SAME_TEXT_SUP));
  assert.equal(editor.commands.redo(), true);
  assert.deepEqual(firstTree(), canonicalXml(SAME_TEXT_SUB));
  const saved = await snapshotDocxMath(await editor.exportDocx());
  assertMathSnapshotEqual(saved, unchanged, { except: [{ part: 'word/document.xml', index: 0 }] });
  assert.deepEqual(saved.stories['word/document.xml'][0].tree, canonicalXml(SAME_TEXT_SUB));
  console.log('PASS native legacy update: one history step, native selection, saved OMML and unchanged other equations/stories');

  // An explicit Apply has its own undo unit even when adjacent typing happens
  // in the same history time window before or immediately after it.
  editor.dispatch(editor.state.tr.insertText('before', equations()[0].to));
  const typed = editor.state.doc.textContent;
  selectEquation(equations()[0]);
  const afterTyping = await captureDocxEquation(instance);
  await commitDocxEquation(afterTyping, SAME_TEXT_SUP);
  assert.equal(editor.commands.undo(), true);
  assert.equal(editor.state.doc.textContent, typed, 'Undo equation Apply must retain preceding typing');
  assert.deepEqual(firstTree(), canonicalXml(SAME_TEXT_SUB));
  assert.equal(editor.commands.redo(), true);
  selectEquation(equations()[0]);
  await commitDocxEquation(await captureDocxEquation(instance), SAME_TEXT_SUB);
  editor.dispatch(editor.state.tr.insertText('after', equations()[0].to));
  assert.equal(editor.commands.undo(), true);
  assert.equal(editor.state.doc.textContent, typed, 'Following typing has its own undo unit');
  assert.deepEqual(firstTree(), canonicalXml(SAME_TEXT_SUB), 'Undo following typing must retain the immediately preceding Apply');
  assert.equal(editor.commands.undo(), true);
  assert.deepEqual(firstTree(), canonicalXml(SAME_TEXT_SUP), 'A second Undo removes only that Apply');
  console.log('PASS native legacy history boundaries: preceding and following typing stay independent');

  selectEquation(equations()[0]);
  const beforeDisplay = await captureDocxEquation(instance), surrounding = editor.state.doc.textContent;
  const displayXml = serializeOmml(setOmmlPlacement(parseOmml(beforeDisplay.sourceXml), 'display'));
  const display = await commitDocxEquation(beforeDisplay, displayXml);
  assert.ok(display && display.placement === 'display');
  assert.equal(equations()[0].node.type.name, 'mathBlock');
  assert.equal(editor.state.doc.textContent, surrounding, 'Inline-to-display retains both neighboring text runs');
  const inline = await commitDocxEquation(display, serializeOmml(setOmmlPlacement(parseOmml(display.sourceXml), 'inline')));
  assert.ok(inline && inline.placement === 'inline');
  assert.equal(equations()[0].node.type.name, 'mathInline');
  assert.equal(editor.state.doc.textContent, surrounding, 'Display-to-inline retains neighboring content');
  assert.equal(equations().length, count);
  console.log('PASS native legacy placement changes: one atom retained, neighboring text preserved in both directions');

  let caret;
  editor.state.doc.descendants((node, pos) => { if (caret === undefined && node.isText && node.text.length > 2) caret = pos + 1; return caret === undefined; });
  select(caret);
  assert.equal(hasSelectedDocxEquation(instance), false);
  const insertion = await captureDocxEquation(instance, { insertion: true });
  assert.equal(insertion.sourceXml, '');
  const beforeInsert = editor.state.doc.textContent;
  const inserted = await commitDocxEquation(insertion, `<m:oMath xmlns:m="${OMML_NS}"><m:r><m:t>new</m:t></m:r></m:oMath>`);
  assert.ok(inserted);
  assert.equal(equations().length, count + 1);
  assert.equal(editor.state.doc.textContent, beforeInsert);
  await commitDocxEquation(inserted, null);
  assert.equal(equations().length, count);
  assert.equal(editor.state.doc.textContent, beforeInsert);
  assert.equal(editor.commands.undo(), true);
  assert.equal(equations().length, count + 1, 'Native Undo restores a deleted formula');
  console.log('PASS native legacy insertion/deletion: local atom transaction and reversible deletion');

  selectEquation(equations()[0]);
  const stale = await captureDocxEquation(instance);
  editor.dispatch(editor.state.tr.insertText('external', equations()[0].to));
  const external = editor.state.doc;
  await assert.rejects(commitDocxEquation(stale, SAME_TEXT_SUP), error => error.code === 'stale');
  assert.strictEqual(editor.state.doc, external, 'A stale draft cannot overwrite later native work');
  selectEquation(equations()[0]);
  const readOnly = await captureDocxEquation(instance);
  mode = 'viewing';
  await assert.rejects(commitDocxEquation(readOnly, null), error => error.code === 'not-editable');
  assert.strictEqual(editor.state.doc, external);
  console.log('PASS native legacy guards: stale version and read-only mode preserve the document and draft');

  mode = 'editing';
  selectEquation(equations()[0]);
  const filteredCapture = await captureDocxEquation(instance);
  const filterKey = new PluginKey('docxEquationRejectTest');
  let rejectChanges = true;
  editor.registerPlugin(new Plugin({ key: filterKey, filterTransaction: transaction => !rejectChanges || !transaction.docChanged }));
  const beforeFilter = editor.state.doc;
  const filteredXml = `<m:oMath xmlns:m="${OMML_NS}"><m:r><m:t>filtered</m:t></m:r></m:oMath>`;
  await assert.rejects(commitDocxEquation(filteredCapture, filteredXml), error => error.code === 'native-failed');
  assert.strictEqual(editor.state.doc, beforeFilter, 'A rejected native transaction cannot be reported as a successful Apply');
  rejectChanges = false;
  assert.ok(await commitDocxEquation(filteredCapture, filteredXml), 'A rejected transaction leaves the unchanged capture available for retry');
  console.log('PASS native legacy transaction filters: rejection preserves the draft and permits a later retry');
} finally { editor.destroy(); }

for (const storyPart of [
  { kind: 'header', path: 'word/header1.xml', target: 'header1.xml', prefix: '' },
  { kind: 'footer', path: 'word/footer1.xml', target: 'footer1.xml', prefix: '' },
  { kind: 'header', path: 'word/header1.xml', target: 'header1.xml', prefix: 'pkg', unsupported: true },
  { kind: 'footer', path: 'custom/footers/math part.xml', target: '../custom/footers/math%20part.xml', prefix: '', unsupported: true },
  { kind: 'header', path: 'word/banner.xml', target: 'banner.xml', prefix: '', unsupported: true },
  { kind: 'header', path: 'word/header1.xml', target: 'header%31.xml', prefix: '', unsupported: true },
  { kind: 'header', path: 'word/footer1.xml', target: 'footer1.xml', prefix: '', unsupported: true },
]) {
  const nativeStory = await Editor.open(buffer, { isHeadless: true, documentMode: 'editing', telemetry: { enabled: false } });
  Object.defineProperty(nativeStory, 'isEditable', { configurable: true, get: () => true });
  try {
    const delayedPageStyle = storyPart.kind === 'footer' && !storyPart.unsupported;
    if (delayedPageStyle) {
      const pageNumber = nativeStory.schema.nodes['page-number'].create();
      const paragraph = nativeStory.schema.nodes.paragraph.create(null, pageNumber);
      nativeStory.dispatch(nativeStory.state.tr.insert(0, paragraph).setMeta('addToHistory', false));
    }
    let from;
    nativeStory.state.doc.descendants((node, position) => {
      if (from === undefined && node.type.name === 'mathInline') from = position;
      return from === undefined;
    });
    const sourceTree = equationNativeTree(OMML_CASES.find(sample => sample.id === 'opaque').xml).tree;
    const sourceNamespaces = sourceTree.attributes;
    sourceTree.attributes = {};
    let selection = nativeStory.state.selection.constructor;
    while (!Object.hasOwn(selection, 'jsonID')) selection = Object.getPrototypeOf(selection);
    const transaction = nativeStory.state.tr.setNodeMarkup(from, undefined,
      { ...nativeStory.state.doc.nodeAt(from).attrs, originalXml: sourceTree });
    transaction.setSelection(selection.fromJSON(transaction.doc, { type: 'node', anchor: from }));
    nativeStory.dispatch(transaction);

    // Match the mounted renderer: the active story owns native state and
    // transactions, while only the host's main editor owns package parts.
    const story = { kind: 'story', storyType: 'headerFooterPart', refId: 'rIdStory' };
    const active = {
      get state() { return nativeStory.state; },
      get doc() { return nativeStory.doc; },
      get isEditable() { return nativeStory.isEditable; },
      get isDestroyed() { return nativeStory.isDestroyed; },
      options: { isHeaderOrFooter: true, headerFooterRefId: story.refId },
      converter: { convertedXml: {} }, dispatch: nativeStory.dispatch.bind(nativeStory),
    };
    const qualified = name => storyPart.prefix ? `${storyPart.prefix}:${name}` : name;
    const parts = {
      'word/_rels/document.xml.rels': { elements: [{ type: 'element', name: qualified('Relationships'),
        attributes: { [storyPart.prefix ? `xmlns:${storyPart.prefix}` : 'xmlns']: 'http://schemas.openxmlformats.org/package/2006/relationships' },
        elements: [{ type: 'element', name: qualified('Relationship'), attributes: {
          Id: story.refId, Type: `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${storyPart.kind}`, Target: storyPart.target,
        } }],
      }] },
      [storyPart.path]: { elements: [{ type: 'element', name: storyPart.kind === 'header' ? 'w:hdr' : 'w:ftr', attributes: sourceNamespaces }] },
    };
    const packageBefore = JSON.stringify(parts);
    const owner = { converter: { convertedXml: parts }, presentationEditor: {
      getActiveEditor: () => active, getActiveStoryLocator: () => story,
    } };
    const versions = new WeakMap(); let serial = 0;
    const host = { activeEditor: owner, element: null, ui: { document: {
      getSnapshot: () => ({ ready: true, mode: 'editing' }),
      getVersion: () => {
        if (!versions.has(nativeStory.state.doc)) versions.set(nativeStory.state.doc, `story:${++serial}`);
        return versions.get(nativeStory.state.doc);
      },
    } } };
    if (storyPart.unsupported) {
      const original = nativeStory.state.doc;
      await assert.rejects(captureDocxEquation(host), error => error.code === 'unsupported-story');
      nativeStory.dispatch(nativeStory.state.tr.setSelection(selection.fromJSON(nativeStory.state.doc,
        { type: 'text', anchor: from, head: from })));
      await assert.rejects(captureDocxEquation(host, { insertion: true }), error => error.code === 'unsupported-story');
      assert.strictEqual(nativeStory.state.doc, original, 'Unsupported package representations never start a native mutation');
      assert.equal(JSON.stringify(parts), packageBefore, 'Rejected capture preserves every original package resource');
      continue;
    }
    let normalized = false;
    const beforeInitialization = nativeStory.state.doc;
    const beforeInitializationVersion = host.ui.document.getVersion();
    if (delayedPageStyle) {
      // Match the native page-number NodeView's queued, history-free style
      // normalization that follows synchronous header/footer activation.
      setTimeout(() => {
        const pageNumber = nativeStory.state.doc.nodeAt(1);
        assert.equal(pageNumber.type.name, 'page-number');
        nativeStory.dispatch(nativeStory.state.tr.setNodeMarkup(1, undefined, {
          ...pageNumber.attrs, marksAsAttrs: [{ type: 'bold', attrs: { value: true } }],
        }).setMeta('skipTrackChanges', true).setMeta('addToHistory', false));
        normalized = true;
      }, 0);
    }
    const capture = await captureDocxEquation(host);
    assert.ok(capture);
    if (delayedPageStyle) {
      assert.equal(normalized, true, 'Capture waits for queued native page-number initialization');
      assert.notStrictEqual(nativeStory.state.doc, beforeInitialization);
      assert.notEqual(capture.version, beforeInitializationVersion);
      assert.equal(capture.version, host.ui.document.getVersion(), 'Capture holds the normalized immutable document and version');
    }
    assert.match(capture.key, /^headerFooter:rIdStory:/);
    const originalXml = nativeEquationXml(sourceTree, sourceNamespaces);
    assert.deepEqual(canonicalXml(capture.sourceXml), canonicalXml(originalXml), 'Unknown inherited namespaces come from the owning package part');
    const nextXml = capture.sourceXml.replace('<m:t>opaque</m:t>', '<m:t>edited</m:t>');
    assert.notEqual(nextXml, capture.sourceXml);
    assert.ok(await commitDocxEquation(capture, nextXml));
    assert.deepEqual(canonicalXml(nativeEquationXml(nativeStory.state.doc.nodeAt(from).attrs.originalXml, sourceNamespaces)), canonicalXml(nextXml));
    assert.equal(nativeStory.commands.undo(), true, 'The active story owns the native history step');
    assert.deepEqual(canonicalXml(nativeEquationXml(nativeStory.state.doc.nodeAt(from).attrs.originalXml, sourceNamespaces)), canonicalXml(originalXml));
    if (delayedPageStyle) {
      const afterInitializationCapture = await captureDocxEquation(host);
      nativeStory.dispatch(nativeStory.state.tr.insertText('Typed ', 1));
      const afterTyping = nativeStory.state.doc;
      await assert.rejects(commitDocxEquation(afterInitializationCapture, nextXml), error => error.code === 'stale');
      assert.strictEqual(nativeStory.state.doc, afterTyping, 'Real edits after capture still reject Apply without rebasing');
      const controller = new AbortController();
      const cancelled = captureDocxEquation(host, { signal: controller.signal });
      controller.abort();
      await assert.rejects(cancelled, error => error.name === 'AbortError');
      assert.strictEqual(nativeStory.state.doc, afterTyping, 'Cancelling story readiness performs no native mutation');
    }
    assert.deepEqual(active.converter.convertedXml, {}, 'No package resources are copied into the story editor');
    assert.equal(JSON.stringify(parts), packageBefore, 'Capture and Apply do not mutate the package namespace source');
  } finally { nativeStory.destroy(); }
}
console.log('PASS native legacy stories: standard header/footer state uses host namespaces; custom paths, aliased relationships and mismatched part kinds fail before editing or insertion');
console.log('PASS native legacy story readiness: queued page-number normalization precedes capture; Apply succeeds, later real edits stay stale and capture can be cancelled');

for (const lockMode of ['sdtLocked', 'unlocked', 'contentLocked']) {
  const archive = await JSZip.loadAsync(buffer);
  archive.file('word/document.xml', (await archive.file('word/document.xml').async('string')).replace(SAME_TEXT_SUP,
    `<w:sdt><w:sdtPr><w:id w:val="7713"/><w:lock w:val="${lockMode}"/></w:sdtPr><w:sdtContent>${SAME_TEXT_SUP}</w:sdtContent></w:sdt>`));
  const locked = await Editor.open(await archive.generateAsync({ type: 'nodebuffer' }),
    { isHeadless: true, documentMode: 'editing', telemetry: { enabled: false } });
  Object.defineProperty(locked, 'isEditable', { configurable: true, get: () => true });
  try {
    let mathPosition, heldDoc = locked.state.doc, revision = 0;
    locked.state.doc.descendants((node, pos) => {
      if (mathPosition === undefined && node.type.name === 'mathInline') mathPosition = pos;
      return mathPosition === undefined;
    });
    // The content-control selection plugin may select the wrapper. A painted
    // atom hit must still respect the wrapper's native structural contract.
    const element = { closest: selector => selector.includes('sd-math') ? element : null,
      getAttribute: name => name === 'data-pm-start' ? String(mathPosition) : null,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 }) };
    const host = { activeEditor: locked, element: { contains: target => target === element }, ui: { document: {
      getSnapshot: () => ({ ready: true, mode: 'editing', dirty: true }),
      getVersion: () => { if (heldDoc !== locked.state.doc) { heldDoc = locked.state.doc; revision++; } return `locked:${revision}`; },
    } } };
    const capture = await captureDocxEquation(host, { element });
    assert.ok(capture);
    const original = locked.state.doc;
    await assert.rejects(commitDocxEquation(capture, serializeOmml(setOmmlPlacement(parseOmml(capture.sourceXml), 'display'))),
      error => error.code === (lockMode === 'contentLocked' ? 'not-editable' : 'unsupported'));
    assert.strictEqual(locked.state.doc, original, 'A rejected placement must not split or move the control');
    if (lockMode === 'contentLocked') {
      await assert.rejects(commitDocxEquation(capture, SAME_TEXT_SUB), error => error.code === 'not-editable');
      assert.strictEqual(locked.state.doc, original);
    } else {
      await commitDocxEquation(capture, SAME_TEXT_SUB);
      assert.deepEqual(canonicalXml(nativeEquationXml(locked.state.doc.nodeAt(mathPosition).attrs.originalXml, {})), canonicalXml(SAME_TEXT_SUB),
        'A structure-only lock still allows a same-placement leaf edit');
    }
    const exported = await JSZip.loadAsync(await locked.exportDocx());
    const document = new DOMParser().parseFromString(await exported.file('word/document.xml').async('string'), 'application/xml');
    const controls = Array.from(document.getElementsByTagNameNS(WORD_NS, 'sdt'))
      .filter(control => control.getElementsByTagNameNS(WORD_NS, 'id')[0]?.getAttributeNS(WORD_NS, 'val') === '7713');
    assert.equal(controls.length, 1, 'The control identity remains unique');
    assert.equal(controls[0].getElementsByTagNameNS(OMML_NS, 'oMath').length, 1, 'The formula remains inside its original control');
  } finally { locked.destroy(); }
}
console.log('PASS native legacy controls: inline placement cannot split SDT wrappers; structure-only locks allow leaf edits; content locks reject all edits');

// Public worker contract regression: the installed browser projects x² as
// portable offsets 23..25, even though its private PM math atom has size 1.
// The host must use the exact public range and may not retain painted DOM
// across an awaited selection read.
let workerXml = SAME_TEXT_SUP, revision = 17, uiRevision = 1, painted = true, rectReads = 0;
let workerTarget = { kind: 'selection', start: { kind: 'text', blockId: 'paragraph', offset: 23 },
  end: { kind: 'text', blockId: 'paragraph', offset: 25 } };
const calls = { extract: [], query: [], mutations: [] };
const range = () => ({ ...workerTarget, start: { ...workerTarget.start }, end: { ...workerTarget.start, offset: workerTarget.start.offset + 2 } });
const write = async (input, options) => {
  calls.mutations.push({ input, options });
  if (options.expectedRevision !== String(revision)) return { success: false, failure: { code: 'REVISION_MISMATCH', message: 'The engine revision changed' } };
  workerXml = input.value; revision++; uiRevision++;
  return { success: true, effects: { insertedText: [{ kind: 'insertedText', selectionTarget: range() }] } };
};
const worker = { activeEditor: { doc: {
  selection: {
    current: async () => { painted = false; return { empty: workerTarget.start.offset === workerTarget.end.offset, selectionTarget: workerTarget }; },
    extractOoxml: async ({ at }) => { calls.extract.push(at); return { formatVersion: 1, at, evaluatedRevision: String(revision),
      fragment: { placement: 'inline', xml: `<w:p>${workerXml}</w:p>`, namespaces: { w: WORD_NS } },
      source: { story: null, partUri: 'word/document.xml', paragraphStyleId: null }, context: { xml: [] },
      dependencies: [{ kind: 'part', partUri: 'word/styles.xml', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml' }], diagnostics: [] }; },
  },
  query: { match: async input => { calls.query.push(input); return { evaluatedRevision: String(revision) }; } },
  replace: write, insert: write,
} }, ui: { document: { getSnapshot: () => ({ ready: true, mode: 'editing' }), getVersion: () => `opaque-ui:${uiRevision}` },
  viewport: { getRect: () => ({ found: true, rects: [{ left: 10, top: 8, width: 16.1875, height: 18.4 }] }),
    positionAt: () => { throw new Error('Exact selected geometry does not need a second hit-test'); } } } };
const paintedMath = { closest: selector => selector === '.superdoc-page' ? null : paintedMath, getBoundingClientRect: () => {
  assert.equal(painted, true, 'The old math element was replaced during the native read');
  rectReads++;
  return { left: 10, top: 10, right: 21.7344, bottom: 20.3438, width: 11.7344, height: 10.3438 };
}, querySelector: () => ({ getBoundingClientRect: () => {
  assert.equal(painted, true); rectReads++;
  return { left: 10, top: 10, right: 25.65625, bottom: 23.7969, width: 15.65625, height: 13.7969 };
} }) };
worker.element = { contains: element => element === paintedMath };
const workerCapture = await captureDocxEquation(worker, { element: paintedMath });
assert.ok(workerCapture);
assert.notEqual(workerCapture.instanceToken, (await captureDocxEquation({ ...worker }, { insertion: true })).instanceToken,
  'A different live host cannot silently inherit the previous instance draft identity');
assert.equal(rectReads, 2, 'Wrapper and actual MathML geometry are captured once before the first awaited read');
assert.deepEqual(calls.extract[0], workerTarget, 'The public two-unit range is retained exactly');
const workerChanged = await commitDocxEquation(workerCapture, SAME_TEXT_SUB);
assert.ok(workerChanged);
assert.equal(calls.mutations.length, 1);
assert.equal(calls.mutations[0].options.expectedRevision, '17', 'The engine revision comes from extraction, never the opaque UI version');
assert.equal(calls.mutations[0].options.changeMode, 'direct');
assert.deepEqual(calls.mutations[0].input.target, workerTarget);
assert.equal(calls.mutations[0].input.sourcePartUri, 'word/document.xml');
assert.equal(Object.hasOwn(calls.mutations[0].input, 'dependencies'), false,
  'Same-document equation edits reuse original package resources instead of importing extraction dependencies');
assert.deepEqual(canonicalXml(calls.mutations[0].input.value), canonicalXml(SAME_TEXT_SUB));
assert.deepEqual(calls.extract.at(-1), range(), 'The follow-up capture uses the native created-content span');
assert.equal(calls.query.length, 0, 'Existing equations require no document query');
revision++; // The worker changed before the UI version notification arrived.
await assert.rejects(commitDocxEquation(workerChanged, SAME_TEXT_SUP), error => error.code === 'stale');
assert.deepEqual(canonicalXml(workerXml), canonicalXml(SAME_TEXT_SUB), 'An engine revision mismatch cannot overwrite native changes');
workerTarget = { ...workerTarget, end: { ...workerTarget.start } };
const workerInsertion = await captureDocxEquation(worker, { insertion: true });
assert.equal(workerInsertion.sourceXml, '');
assert.equal(calls.query.length, 1);
assert.deepEqual(calls.query[0].within, { kind: 'block', nodeType: 'paragraph', nodeId: 'paragraph' });
assert.equal(calls.query[0].limit, 1, 'New insertion gets a revision from one scoped read');
await commitDocxEquation(workerInsertion, SAME_TEXT_SUP);
let hitGeneration = 0, hitReads = 0;
worker.ui.viewport.positionAt = async ({ x }) => {
  const generation = ++hitGeneration; hitReads++;
  await Promise.resolve();
  if (generation !== hitGeneration) return { status: 'stale' };
  const point = { ...workerTarget.start, offset: x < 18 ? 23 : 25 };
  return { status: 'resolved', target: { kind: 'selection', start: point, end: point } };
};
painted = true;
const hitCapture = await captureDocxEquation(worker, { element: paintedMath });
assert.ok(hitCapture);
assert.equal(hitReads, 2, 'Latest-wins public hit testing is resolved sequentially, so neither edge is cancelled');
assert.deepEqual(calls.extract.at(-1), range());
const abort = new AbortController(); abort.abort();
const readsBeforeAbort = calls.extract.length + calls.query.length;
await assert.rejects(captureDocxEquation(worker, { insertion: true, signal: abort.signal }), error => error.name === 'AbortError');
assert.equal(calls.extract.length + calls.query.length, readsBeforeAbort);
workerTarget = { ...workerTarget, story: { kind: 'story', storyType: 'headerFooterPart', refId: 'rIdHeader' } };
const readsBeforeStory = calls.extract.length + calls.query.length, writesBeforeStory = calls.mutations.length;
await assert.rejects(captureDocxEquation(worker, { insertion: true }), error => error.code === 'unsupported-story');
assert.equal(calls.extract.length + calls.query.length, readsBeforeStory, 'Unsupported stories fail before reading a formula or creating a draft');
assert.equal(calls.mutations.length, writesBeforeStory, 'An unsupported story does not start a native write');
console.log('PASS worker API contract: portable multi-unit range, repaint-safe geometry, scoped insertion revision, native receipts, revision rejection and cancellation');
