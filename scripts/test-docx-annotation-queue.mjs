import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Keep the real queue and gesture controller together. Document mutations are
// observable stand-ins; browser tests cover native selection and painted ink.
const stubs = {
  i18n: 'export const t = key => key;',
  'ui-store': 'export const errors = []; export const toast = (...args) => errors.push(args);',
  'docx-session': `export const recordDocxHighlightStroke = (instance, info, recordIdentity, beforeVersion) => {
    instance.recorded.push({ info, recordIdentity, beforeVersion });
  };`,
  'docx-highlight-reader': 'export const readNativeDocxSelectionHasInk = instance => instance.nativeInk;',
};
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/lib/docx-annotation-queue.ts';
    export { attachDocxHighlighter } from './src/lib/docx-highlighter.ts';
    export { errors } from './src/lib/ui-store';
  ` },
  bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{ name: 'annotation-runtime-boundaries', setup(builder) {
    builder.onResolve({ filter: /\/(i18n|ui-store|docx-session|docx-highlight-reader)$/ }, args => ({
      path: args.path.split('/').at(-1), namespace: 'annotation-stub',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'annotation-stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  } }],
});
const { enqueueDocxAnnotation, flushDocxAnnotations, cancelDocxAnnotations, hasPendingDocxAnnotations,
  attachDocxHighlighter, errors } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

{
  const instance = {}, first = deferred(), second = deferred(), events = [];
  const one = enqueueDocxAnnotation(instance, async () => { events.push('first:start'); await first.promise; events.push('first:end'); });
  const two = enqueueDocxAnnotation(instance, async () => { events.push('second:start'); await second.promise; events.push('second:end'); });
  assert.equal(hasPendingDocxAnnotations(instance), true);
  let drained = false;
  const drain = flushDocxAnnotations(instance).then(() => { drained = true; });
  await settle();
  assert.deepEqual(events, ['first:start'], 'Later strokes cannot overtake a native mutation');
  assert.equal(drained, false);
  first.resolve();
  await one;
  await settle();
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start']);
  assert.equal(drained, false, 'Saving/exporting must wait for every queued stroke');
  const three = enqueueDocxAnnotation(instance, async () => { events.push('third'); });
  second.resolve();
  await Promise.all([two, three, drain]);
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start', 'second:end', 'third']);
  assert.equal(hasPendingDocxAnnotations(instance), false, 'Drain also includes work added while it was waiting');
}

{
  const blocked = {}, other = {}, gate = deferred(), events = [];
  const slow = enqueueDocxAnnotation(blocked, async () => { await gate.promise; events.push('slow'); });
  await enqueueDocxAnnotation(other, async () => { events.push('other'); });
  await flushDocxAnnotations(other);
  assert.deepEqual(events, ['other'], 'One document cannot block an independent document');
  gate.resolve();
  await slow;
  await flushDocxAnnotations(blocked);
}

{
  const instance = {}, gate = deferred(), events = [];
  const running = enqueueDocxAnnotation(instance, async current => {
    events.push('waiting-for-selection');
    await gate.promise;
    if (current()) events.push('stale-mutation');
  });
  const queued = enqueueDocxAnnotation(instance, async () => { events.push('stale-queued-mutation'); });
  await settle();
  cancelDocxAnnotations(instance);
  const fresh = enqueueDocxAnnotation(instance, async current => { if (current()) events.push('new-selection'); });
  gate.resolve();
  await Promise.all([running, queued, fresh, flushDocxAnnotations(instance)]);
  assert.deepEqual(events, ['waiting-for-selection', 'new-selection'], 'Text edits invalidate old offsets while allowing later selections');
  assert.equal(hasPendingDocxAnnotations(instance), false);
}

{
  const instance = {}, events = [];
  const failed = enqueueDocxAnnotation(instance, async () => { throw new Error('native mutation rejected'); });
  const rejected = assert.rejects(failed, /native mutation rejected/);
  const next = enqueueDocxAnnotation(instance, async () => { events.push('next'); });
  await Promise.all([rejected, next, flushDocxAnnotations(instance)]);
  assert.deepEqual(events, ['next'], 'A failed stroke is reported to its caller without poisoning the queue');
  assert.equal(hasPendingDocxAnnotations(instance), false);
}

class EventHost {
  listeners = new Map();
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  emit(type, event = {}) { for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, ...event }); }
}

class ElementHost extends EventHost {
  attributes = new Map();
  constructor(ownerDocument, parent = null, selector = '') {
    super();
    this.ownerDocument = ownerDocument;
    this.parent = parent;
    this.selector = selector;
  }
  contains(target) {
    for (let node = target; node; node = node.parent) if (node === this) return true;
    return false;
  }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.selector === selector) return node;
    return null;
  }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
}

const selectionInfo = (blockId, text = 'selected text') => ({
  empty: false, text, activeMarks: [], activeCommentIds: [], activeChangeIds: [],
  selectionTarget: {
    start: { kind: 'text', blockId, offset: 0 }, end: { kind: 'text', blockId, offset: text.length },
  },
  target: { kind: 'text', segments: [{ blockId, range: { start: 0, end: text.length } }] },
});

function documentFixture() {
  const owner = new EventHost();
  const root = new ElementHost(owner);
  const paper = new ElementHost(owner, root, '.superdoc-page');
  const glyph = new ElementHost(owner, paper);
  owner.elementFromPoint = () => glyph;
  let selection = selectionInfo('initial');
  const writes = [], collapsed = [], recorded = [];
  const instance = {
    element: root, nativeInk: true, recorded,
    activeEditor: { doc: {
      selection: { current: () => selection },
      format: { apply: async mutation => { writes.push(mutation); return { success: true }; } },
    } },
    ui: { document: { getVersion: () => 'version-' + writes.length }, selection: {
      getSnapshot: () => ({ ...selection, quotedText: selection.text }),
      apply: target => { collapsed.push(target); return { ok: true }; },
    } },
  };
  const down = (pointerId = 1) => {
    const event = { target: glyph, pointerId, isPrimary: true, button: 0, clientX: 10, clientY: 10 };
    owner.emit('pointerdown', event);
    root.emit('pointerdown', event);
  };
  const up = (pointerId = 1) => owner.emit('pointerup', { target: glyph, pointerId, clientX: 50, clientY: 10 });
  return { instance, owner, root, writes, collapsed, recorded, down, up,
    select: next => { selection = next; },
    stroke: next => { down(); selection = next; up(); },
  };
}

const originalElement = globalThis.Element, originalHTMLElement = globalThis.HTMLElement, originalNode = globalThis.Node;
globalThis.Node = globalThis.Element = globalThis.HTMLElement = ElementHost;
try {
  {
    const fixture = documentFixture(), captured = deferred(), mutation = deferred();
    const { instance, writes, collapsed, recorded } = fixture;
    const doc = instance.activeEditor.doc;
    let captures = 0;
    const read = doc.selection.current;
    doc.selection.current = () => captures++ === 0 ? captured.promise : read();
    doc.format.apply = async request => {
      writes.push(request);
      if (writes.length === 1) await mutation.promise;
      return { success: true };
    };
    const first = selectionInfo('yellow'), second = selectionInfo('cyan'), third = selectionInfo('erased');
    const yellow = attachDocxHighlighter(instance, '#ffff00', () => {});
    fixture.stroke(first);
    yellow(); // Switching color tears down the React effect after pointerup.
    const cyan = attachDocxHighlighter(instance, '#00ffff', () => {});
    fixture.stroke(second);
    cyan();
    const erase = attachDocxHighlighter(instance, null, () => {});
    fixture.stroke(third);
    erase(); // Escape/hiding the toolbar must retain completed gestures too.
    const drain = flushDocxAnnotations(instance);
    captured.resolve(first);
    await settle();
    assert.equal(writes.length, 1);
    mutation.resolve();
    await drain;
    assert.deepEqual(writes.map(({ target, inline }) => [target.start.blockId, inline.shading.fill]),
      [['yellow', 'ffff00'], ['cyan', '00ffff'], ['erased', 'auto']],
      'Color switches, eraser switches and Escape preserve each completed target and its ink');
    assert.deepEqual(recorded.map(item => item.recordIdentity), [true, true, false]);
    assert.deepEqual(recorded.map(item => item.beforeVersion), ['version-0', 'version-1', 'version-2'],
      'Each stroke identifies the document version immediately before its native mutation');
    assert.deepEqual(collapsed, [], 'An old toolbar effect cannot collapse the new tool selection');
    assert.equal(fixture.root.attributes.has('data-docx-annotation-tool'), false);
  }

  {
    const fixture = documentFixture(), mutation = deferred();
    const { instance, writes, collapsed } = fixture;
    instance.activeEditor.doc.format.apply = async request => {
      writes.push(request);
      if (writes.length === 1) await mutation.promise;
      return { success: true };
    };
    const detach = attachDocxHighlighter(instance, '#ffff00', () => {});
    fixture.stroke(selectionInfo('first'));
    await settle();
    fixture.stroke(selectionInfo('second'));
    mutation.resolve();
    await flushDocxAnnotations(instance);
    assert.deepEqual(writes.map(item => item.target.start.blockId), ['first', 'second']);
    assert.deepEqual(collapsed.map(target => target.start.blockId), ['second'], 'Finishing a slow stroke must not replace a newer pointer selection');
    detach();
  }

  {
    const fixture = documentFixture(), captured = deferred();
    let ended = 0;
    fixture.instance.activeEditor.doc.selection.current = () => captured.promise;
    const detach = attachDocxHighlighter(fixture.instance, '#ffff00', () => { ended++; });
    fixture.stroke(selectionInfo('stale'));
    fixture.owner.emit('beforeinput', { target: fixture.root });
    captured.resolve(selectionInfo('stale'));
    await flushDocxAnnotations(fixture.instance);
    assert.equal(ended, 1);
    assert.deepEqual(fixture.writes, [], 'Typing cancels captured offsets before they reach the native document');
    detach();
  }

  {
    const fixture = documentFixture(), mutation = deferred();
    fixture.instance.activeEditor.doc.format.apply = async request => {
      fixture.writes.push(request);
      await mutation.promise;
      return { success: true };
    };
    const detach = attachDocxHighlighter(fixture.instance, '#ffff00', () => {});
    fixture.stroke(selectionInfo('before-keyboard-selection'));
    await settle();
    fixture.owner.emit('keydown', { target: fixture.root, key: 'ArrowRight', shiftKey: true });
    fixture.select(selectionInfo('new-keyboard-selection'));
    mutation.resolve();
    await flushDocxAnnotations(fixture.instance);
    assert.equal(fixture.writes.length, 1, 'Keyboard navigation does not discard a completed annotation');
    assert.deepEqual(fixture.collapsed, [], 'A late receipt cannot collapse a new keyboard selection');
    detach();
  }

  {
    const fixture = documentFixture(), mutation = deferred();
    fixture.instance.activeEditor.doc.format.apply = async request => {
      fixture.writes.push(request);
      await mutation.promise;
      return { success: true };
    };
    const detach = attachDocxHighlighter(fixture.instance, '#ffff00', () => {});
    fixture.stroke(selectionInfo('before-typing'));
    await settle();
    fixture.owner.emit('beforeinput', { target: fixture.root });
    mutation.resolve();
    await flushDocxAnnotations(fixture.instance);
    assert.equal(fixture.writes.length, 1, 'A mutation already sent to the native engine is allowed to settle');
    assert.deepEqual(fixture.recorded, [], 'After typing, a late receipt cannot assign stroke identities using obsolete character offsets');
    assert.deepEqual(fixture.collapsed, []);
    detach();
  }

  for (const story of ['body', 'header']) {
    const fixture = documentFixture(), captured = deferred();
    const bodyInput = new ElementHost(fixture.owner, null, '.ProseMirror');
    const storyInput = new ElementHost(fixture.owner, null, '.ProseMirror');
    const otherDocumentInput = new ElementHost(fixture.owner, null, '.ProseMirror');
    fixture.instance.activeEditor.view = { dom: bodyInput };
    fixture.instance.activeEditor.presentationEditor = { getActiveEditor: () => ({ view: { dom: storyInput } }) };
    fixture.instance.activeEditor.doc.selection.current = () => captured.promise;
    let ended = 0;
    const detach = attachDocxHighlighter(fixture.instance, '#ffff00', () => { ended++; });
    fixture.stroke(selectionInfo('before-portal-input'));
    fixture.owner.emit('beforeinput', { target: otherDocumentInput });
    assert.equal(ended, 0, 'Another document portal cannot change this highlighter mode');
    assert.equal(hasPendingDocxAnnotations(fixture.instance), true);
    fixture.owner.emit('beforeinput', { target: story === 'body' ? bodyInput : storyInput, isComposing: true });
    captured.resolve(selectionInfo('before-portal-input'));
    await flushDocxAnnotations(fixture.instance);
    assert.equal(ended, 1, 'Typing, including IME input, in the owned body/story portal exits annotation mode');
    assert.deepEqual(fixture.writes, [], 'Portal input invalidates queued offsets before native mutation');
    detach();
  }

  {
    const fixture = documentFixture(), mutation = deferred();
    const otherDocumentInput = new ElementHost(fixture.owner, null, '.ProseMirror');
    fixture.instance.activeEditor.doc.format.apply = async request => {
      fixture.writes.push(request);
      await mutation.promise;
      return { success: true };
    };
    const detach = attachDocxHighlighter(fixture.instance, '#ffff00', () => {});
    fixture.stroke(selectionInfo('owned-selection'));
    await settle();
    fixture.owner.emit('keydown', { target: otherDocumentInput, key: 'ArrowRight' });
    mutation.resolve();
    await flushDocxAnnotations(fixture.instance);
    assert.equal(fixture.collapsed.length, 1, 'Unrelated document keyboard events do not change this gesture state');
    detach();
  }

  {
    const fixture = documentFixture();
    const current = fixture.instance.activeEditor.doc.selection.current;
    fixture.instance.activeEditor.doc.selection.current = () => {
      const { selectionTarget: _portableTarget, ...legacy } = current();
      return legacy;
    };
    const detach = attachDocxHighlighter(fixture.instance, '#ffff00', () => {});
    fixture.stroke(selectionInfo('legacy-ui-target', '中文选区'));
    await flushDocxAnnotations(fixture.instance);
    assert.equal(fixture.writes[0]?.target.start.blockId, 'legacy-ui-target', 'The CJK UI snapshot supplies the portable selection target');
    assert.equal(fixture.recorded[0]?.info.text, '中文选区');
    detach();
  }

  {
    const fixture = documentFixture();
    const detach = attachDocxHighlighter(fixture.instance, null, () => {});
    fixture.down();
    fixture.owner.emit('pointercancel', { pointerId: 1 });
    fixture.up();
    fixture.instance.nativeInk = false;
    fixture.stroke(selectionInfo('unmarked'));
    await flushDocxAnnotations(fixture.instance);
    assert.deepEqual(fixture.writes, [], 'Pointer cancellation and erasing unmarked text never mutate the document');
    detach();
  }
  assert.deepEqual(errors, []);
} finally {
  if (originalNode === undefined) delete globalThis.Node;
  else globalThis.Node = originalNode;
  if (originalElement === undefined) delete globalThis.Element;
  else globalThis.Element = originalElement;
  if (originalHTMLElement === undefined) delete globalThis.HTMLElement;
  else globalThis.HTMLElement = originalHTMLElement;
}

console.log('PASS DOCX annotation ordering, queue drain, tool switches, cancellation, independent sessions, failure recovery and selection ownership');
