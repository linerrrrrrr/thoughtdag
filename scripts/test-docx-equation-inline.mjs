import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// Exercise document-space placement independently of either painter. The
// browser regression additionally checks real OMML, focus and keyboard input.
const bundle = await build({ entryPoints: ['src/lib/docx-equation-inline.ts'], bundle: true, format: 'esm', write: false,
  plugins: [{ name: 'inline-equation-context', setup(builder) {
    builder.onResolve({ filter: /^\.\/docx-equation-native$/ }, () => ({ path: 'context', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents:
      'export const docxEquationInlineContext = () => globalThis.__inlineContext;', loader: 'js' }));
  } }] });
const { attachInlineEquation, docxEquationInlineHost } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

class Style {
  values = new Map();
  setProperty(name, value, priority = '') { this.values.set(name, { value, priority }); }
  removeProperty(name) { this.values.delete(name); }
  getPropertyValue(name) { return this.values.get(name)?.value ?? ''; }
  getPropertyPriority(name) { return this.values.get(name)?.priority ?? ''; }
}
class ElementHost extends EventTarget {
  attrs = new Map();
  style = new Style();
  isConnected = true;
  scrollLeft = 0;
  scrollTop = 0;
  clientLeft = 0;
  clientTop = 0;
  parentElement = null;
  constructor(rect, computed) { super(); this.rect = rect; this.computed = computed; }
  contains(element) { for (let node = element; node; node = node.parentElement) if (node === this) return true; return false; }
  getBoundingClientRect() { return { ...this.rect, right: this.rect.left + this.rect.width, bottom: this.rect.top + this.rect.height }; }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  setAttribute(name, value) { this.attrs.set(name, value); }
  removeAttribute(name) { this.attrs.delete(name); }
}
class Observer { observe() {} unobserve() {} disconnect() {} }
globalThis.HTMLElement = ElementHost;
globalThis.MutationObserver = Observer;
const sizedElements = new Set();
let notifySize;
globalThis.ResizeObserver = class extends Observer {
  constructor(callback) { super(); notifySize = callback; }
  observe(element) { sizedElements.add(element); }
  unobserve(element) { sizedElements.delete(element); }
  disconnect() { sizedElements.clear(); }
};
const frames = new Map();
let nextFrame = 0;
const view = new EventTarget();
Object.assign(view, {
  innerWidth: 350,
  requestAnimationFrame(fn) { const id = ++nextFrame; frames.set(id, fn); return id; },
  cancelAnimationFrame(id) { frames.delete(id); },
  getComputedStyle(element) { return element.computed; },
});
const flushFrame = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()); };
const host = new ElementHost({ left: 100, top: 80, width: 400, height: 300 }, { width: '800px', height: '600px' });
const first = new ElementHost({ left: 200, top: 160, width: 80, height: 20 }, { width: '80px', height: '20px', fontSize: '16px', fontFamily: 'math' });
const inline = new ElementHost({ left: 0, top: 0, width: 80, height: 20 }, {});
first.parentElement = inline.parentElement = host;
inline.ownerDocument = { defaultView: view };
inline.setAttribute('style', 'color: red;');
first.style.setProperty('visibility', 'collapse', 'important');
let geometry = { rect: first.getBoundingClientRect(), equation: first, fontElement: first };
const listeners = new Set();
const observe = callback => { listeners.add(callback); return () => listeners.delete(callback); };
globalThis.__inlineContext = { host, geometry: () => geometry, instance: {
  getZoomState: () => ({ value: 100 }), ui: { viewport: { observe }, document: { observe, onChange: observe } },
} };
assert.equal(docxEquationInlineHost({}), host);
let unavailable = 0;
const dispose = attachInlineEquation({}, inline, () => unavailable++);
assert.equal(inline.style.left, '200px', 'Compensate the host transform before placing document ink');
assert.equal(inline.style.top, '160px');
assert.equal(inline.style.minWidth, '80px');
assert.equal(inline.style.fontSize, '16px', 'Preserve the authored font and absolute math sizes');
assert.equal(inline.style.transform, 'scale(2, 2)', 'Scale the entire math box to compensate the host transform');
assert.equal(inline.style.maxWidth, '146px', 'A wide canvas node cannot make the equation field extend beyond the visible viewport');
assert.equal(first.style.getPropertyValue('visibility'), 'hidden');
assert.equal(inline.getAttribute('data-docx-equation-inline'), '');
assert.ok(sizedElements.has(first), 'The owned formula can resize without a document or viewport change');

first.rect.top = 120;
geometry = { ...geometry, rect: first.getBoundingClientRect() };
host.dispatchEvent(new Event('scroll'));
host.dispatchEvent(new Event('scroll'));
assert.equal(frames.size, 1, 'Scroll events coalesce into one layout read');
flushFrame();
assert.equal(inline.style.top, '80px', 'The inline equation follows document scrolling');

first.rect.width = 60;
first.rect.height = 15;
geometry = { ...geometry, rect: first.getBoundingClientRect() };
notifySize();
flushFrame();
assert.equal(inline.style.fontSize, '16px', 'Native zoom does not change authored font or script-level sizes');
assert.equal(inline.style.minWidth, '80px');
assert.equal(inline.style.transform, 'scale(1.5, 1.5)', 'Native 75% zoom scales input, MathML scripts and absolute dimensions together');

const second = new ElementHost({ left: 210, top: 120, width: 90, height: 20 }, first.computed);
second.parentElement = host;
geometry = { rect: second.getBoundingClientRect(), equation: second, fontElement: second };
for (const notify of listeners) notify();
flushFrame();
assert.equal(first.style.getPropertyValue('visibility'), 'collapse', 'A native repaint releases the old atom');
assert.equal(first.style.getPropertyPriority('visibility'), 'important');
assert.equal(second.style.getPropertyValue('visibility'), 'hidden');
assert.ok(sizedElements.has(second) && !sizedElements.has(first), 'A repaint observes only the replacement formula');

geometry = null;
for (const notify of listeners) notify();
flushFrame();
await Promise.resolve();
assert.equal(unavailable, 1, 'Stale, read-only or removed targets dismiss once and retain their draft');
assert.equal(second.style.getPropertyValue('visibility'), '');
assert.equal(inline.style.visibility, 'hidden', 'Never leave a stale editor floating over the document');
dispose();
assert.equal(inline.getAttribute('style'), 'color: red;');
assert.equal(inline.getAttribute('data-docx-equation-inline'), null);
assert.equal(listeners.size, 0);
assert.equal(frames.size, 0);
assert.equal(sizedElements.size, 0);

globalThis.__inlineContext = null;
assert.equal(docxEquationInlineHost({}), null);
const cancel = attachInlineEquation({}, inline, () => unavailable++);
cancel();
await Promise.resolve();
assert.equal(unavailable, 1, 'Unmount cancels a queued unavailable notification');
console.log('PASS inline equation placement: transform compensation, source font scale, scrolling, repaint, stale target and cleanup');

delete globalThis.HTMLElement;
delete globalThis.MutationObserver;
delete globalThis.ResizeObserver;
delete globalThis.__inlineContext;
const { DOMParser, XMLSerializer } = await import('@xmldom/xmldom');
globalThis.DOMParser = DOMParser;
globalThis.XMLSerializer = XMLSerializer;
const { Editor } = await import('superdoc-legacy/super-editor');
const { createDocxOmmlFixture, SAME_TEXT_SUP, WORD_NS } = await import('./fixtures/docx-omml-fixture.mjs');
const nativeBundle = await build({ entryPoints: ['src/lib/docx-equation-native.ts'], bundle: true,
  packages: 'external', platform: 'node', format: 'cjs', write: false });
const module = { exports: {} };
new Function('require', 'module', 'exports', nativeBundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { captureDocxEquation, focusDocxEquationBoundary } = module.exports;
const { buffer } = await createDocxOmmlFixture({ cjk: true });
const editor = await Editor.open(buffer, { isHeadless: true, documentMode: 'editing', telemetry: { enabled: false } });
let mode = 'editing', version = 0, focused = 0;
const versions = new WeakMap();
const instance = { activeEditor: editor, element: null, focus: () => focused++, ui: { document: {
  getSnapshot: () => ({ ready: true, mode }),
  getVersion: () => { if (!versions.has(editor.state.doc)) versions.set(editor.state.doc, `boundary:${++version}`); return versions.get(editor.state.doc); },
} } };
const equations = () => {
  const nodes = [];
  editor.state.doc.descendants((node, from) => {
    if (['mathInline', 'mathBlock'].includes(node.type.name)) { nodes.push({ node, from, to: from + node.nodeSize }); return false; }
  });
  return nodes;
};
let NativeSelection = editor.state.selection.constructor;
while (!Object.hasOwn(NativeSelection, 'jsonID')) NativeSelection = Object.getPrototypeOf(NativeSelection);
const selectEquation = equation => editor.dispatch(editor.state.tr.setSelection(NativeSelection.fromJSON(editor.state.doc,
  { type: 'node', anchor: equation.from })));
try {
  const count = equations().length;
  for (const edge of ['before', 'after']) {
    const equation = equations().find(item => item.node.type.name === 'mathInline');
    selectEquation(equation);
    const capture = await captureDocxEquation(instance);
    assert.equal(focusDocxEquationBoundary(capture, edge), true);
    assert.equal(editor.state.selection.empty, true);
    assert.equal(editor.state.selection.from, edge === 'before' ? equation.from : equation.to);
    editor.dispatch(editor.state.tr.insertText(edge === 'before' ? 'BEFORE' : 'AFTER'));
    assert.equal(equations().length, count, 'Continuing text after leaving a formula must preserve every atomic equation');
    assert.equal(focusDocxEquationBoundary(capture, edge), false, 'A stale address cannot restore an old caret');
  }
  selectEquation(equations().find(item => item.node.type.name === 'mathInline'));
  const capture = await captureDocxEquation(instance);
  mode = 'viewing';
  assert.equal(focusDocxEquationBoundary(capture, 'after'), false);
  assert.equal(focused, 2, 'Read-only and stale captures never steal focus');
  console.log('PASS native equation boundary: collapsed caret before/after, continuing text preserves OMML, stale and read-only focus guards');
} finally { editor.destroy(); }

// Worker selection geometry includes typographic advance, while the visible
// MathML may have much narrower ink. This must not dismiss a captured formula.
globalThis.HTMLElement = ElementHost;
const paintedHost = new ElementHost({ left: 0, top: 0, width: 200, height: 100 }, {});
const page = new ElementHost({ left: 0, top: 0, width: 200, height: 100 }, {});
page.parentElement = paintedHost;
const paintedMath = left => {
  const element = new ElementHost({ left, top: 10, width: 6, height: 18 }, {});
  element.parentElement = page;
  element.closest = selector => selector.includes('sd-math') ? element : selector === '.superdoc-page' ? page : null;
  element.querySelector = () => null;
  return element;
};
const firstMath = paintedMath(10), identicalMath = paintedMath(50);
let paintedMaths = [firstMath, identicalMath], workerVersion = 1, viewportReads = 0;
page.querySelectorAll = () => paintedMaths;
paintedHost.querySelectorAll = () => [page];
const target = { kind: 'selection', start: { kind: 'text', blockId: 'first-paragraph', offset: 1 },
  end: { kind: 'text', blockId: 'first-paragraph', offset: 3 } };
const worker = { element: paintedHost, activeEditor: { doc: { selection: {
  current: async () => ({ selectionTarget: target }),
  extractOoxml: async () => ({ evaluatedRevision: '1', fragment: { xml: `<w:p>${SAME_TEXT_SUP}</w:p>`, namespaces: { w: WORD_NS } },
    source: { partUri: 'word/document.xml' } }),
} } }, ui: { document: { getSnapshot: () => ({ ready: true, mode: 'editing' }), getVersion: () => `worker:${workerVersion}` }, viewport: {
  getRect: () => { viewportReads++; return { found: true, rects: [{ left: 10, top: 8, width: 9, height: 20 }] }; },
  positionAt: async ({ x }) => ({ status: 'resolved', target: { ...target,
    start: { ...target.start, offset: x < 13 ? 1 : 3 }, end: { ...target.start, offset: x < 13 ? 1 : 3 } } }),
} } };
const workerCapture = await captureDocxEquation(worker, { element: firstMath });
assert.ok(workerCapture);
const inlineContext = module.exports.docxEquationInlineContext(workerCapture);
viewportReads = 0;
assert.equal(inlineContext.geometry().equation, firstMath);
assert.equal(viewportReads, 0, 'An owned, unchanged atom keeps its identity without rechecking a wider selection box');
firstMath.isConnected = false;
firstMath.parentElement = null;
const repaintedMath = paintedMath(10);
paintedMaths = [identicalMath, repaintedMath];
assert.equal(inlineContext.geometry().equation, repaintedMath, 'Repaint resolves the original target, not an identical equation elsewhere');
workerVersion++;
assert.equal(inlineContext.geometry(), null, 'Geometry cannot silently rebase a capture after native edits');
delete globalThis.HTMLElement;
console.log('PASS worker inline geometry: typographic advance beyond ink, exact target recovery and stale capture guard');
