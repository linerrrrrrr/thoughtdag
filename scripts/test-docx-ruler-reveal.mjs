import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents:
  `export { revealDocxChapterAddress } from './src/lib/docx-ruler-navigation.ts';` },
bundle: true, platform: 'node', format: 'esm', write: false, define: { 'import.meta.env': '{}' } });
const { revealDocxChapterAddress } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const original = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame,
  setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let serial = 0;
const frames = new Map(), timers = new Map();
globalThis.requestAnimationFrame = callback => { const id = ++serial; frames.set(id, callback); return id; };
globalThis.cancelAnimationFrame = id => frames.delete(id);
globalThis.setTimeout = (callback, milliseconds) => { const id = ++serial; timers.set(id, { callback, milliseconds }); return id; };
globalThis.clearTimeout = id => timers.delete(id);
const microtasks = async () => { await Promise.resolve(); await Promise.resolve(); };
async function frame() {
  const pending = [...frames.values()]; frames.clear();
  for (const callback of pending) callback();
  await microtasks();
}
async function settle() { for (let i = 0; i < 4; i++) await frame(); }

function fixture() {
  const target = { kind: 'text', blockId: 'later-chapter', range: { start: 17, end: 18 } };
  const host = { isConnected: true, getBoundingClientRect: () => ({ top: 100, bottom: 500, height: 400 }) };
  const controller = new AbortController();
  const callbacks = new Set(), calls = [];
  let owner = true, top = 800, result = async () => ({ success: false });
  const instance = { ui: { viewport: {
    getRect: () => ({ rect: { top, bottom: top + 16, height: 16 } }),
    observe: callback => { callbacks.add(callback); return () => callbacks.delete(callback); },
    scrollIntoView: input => { calls.push(input); return result(input); },
  } } };
  return { target, host, controller, calls, callbacks,
    start: () => revealDocxChapterAddress(instance, target, host, controller.signal, () => owner),
    geometry: () => { for (const callback of callbacks) callback(); },
    visible: () => { top = 250; }, outside: () => { top = 800; },
    result: callback => { result = callback; }, loseOwner: () => { owner = false; },
    failObserve: () => { instance.ui.viewport.observe = () => { throw new Error('Disposed observer'); }; },
    failRect: () => { instance.ui.viewport.getRect = () => { throw new Error('Disposed viewport'); }; },
  };
}

function clean() {
  assert.equal(frames.size, 0, 'Navigation leaves no animation frame polling behind');
  assert.equal(timers.size, 0, 'Navigation releases its bounded deadline');
}

try {
  {
    const f = fixture();
    const pending = f.start();
    await microtasks();
    assert.equal(f.calls.length, 1);
    assert.equal(frames.size, 0, 'A failed native scroll waits for geometry instead of polling');
    f.result(async () => { f.visible(); return { success: true }; });
    f.geometry(); await settle();
    assert.equal(await pending, true);
    assert.equal(f.calls.length, 2);
    assert.ok(f.calls.every(call => call.target === f.target && call.block === 'center' && call.behavior === 'instant'),
      'Repagination retries exactly the original verified TextAddress');
    assert.equal(f.callbacks.size, 0); clean();
  }
  {
    const f = fixture();
    let complete;
    f.result(() => new Promise(resolve => { complete = resolve; }));
    const pending = f.start();
    f.geometry(); await frame();
    assert.equal(f.calls.length, 1, 'Geometry during an SDK call cannot issue an overlapping scroll');
    f.result(async () => { f.visible(); return { success: true }; });
    complete({ success: false }); await microtasks(); await settle();
    assert.equal(await pending, true);
    assert.equal(f.calls.length, 2, 'A geometry event observed during the failed call is retained');
    clean();
  }
  {
    const f = fixture();
    f.result(async () => ({ success: true }));
    const pending = f.start(); await microtasks();
    assert.equal(f.calls.length, 1);
    assert.equal(frames.size, 0, 'SDK success without the target inside the viewport is not completion');
    f.result(async () => { f.visible(); return { success: true }; });
    f.geometry(); await settle();
    assert.equal(await pending, true); assert.equal(f.calls.length, 2); clean();
  }
  for (const reason of ['user-gesture', 'new-request', 'unmount', 'lost-owner']) {
    const f = fixture();
    let complete;
    f.result(() => new Promise(resolve => { complete = resolve; }));
    const pending = f.start();
    if (reason === 'unmount') f.host.isConnected = false;
    else if (reason === 'lost-owner') f.loseOwner();
    else f.controller.abort(reason);
    f.geometry(); complete({ success: false }); await microtasks(); await settle();
    assert.equal(await pending, false);
    assert.equal(f.calls.length, 1, `${reason} prevents any retry after the issued native call settles`);
    assert.equal(f.callbacks.size, 0); clean();
  }
  {
    const f = fixture();
    const pending = f.start(); await microtasks();
    for (let i = 0; i < 6; i++) { f.geometry(); await frame(); }
    assert.equal(await pending, false);
    assert.equal(f.calls.length, 4, 'Repeated layout failures have a fixed attempt budget');
    assert.equal(f.callbacks.size, 0); clean();
  }
  {
    const f = fixture();
    const pending = f.start(); await microtasks();
    const [deadline] = timers.values();
    assert.equal(deadline.milliseconds, 3000);
    deadline.callback();
    assert.equal(await pending, false); assert.equal(f.calls.length, 1); clean();
  }
  {
    const f = fixture(); f.controller.abort();
    assert.equal(await f.start(), false);
    assert.equal(f.calls.length, 0); assert.equal(f.callbacks.size, 0); clean();
  }
  for (const failure of ['failObserve', 'failRect']) {
    const f = fixture(); f[failure]();
    assert.equal(await f.start(), false);
    assert.equal(f.calls.length, 0); assert.equal(f.callbacks.size, 0); clean();
  }
  console.log('PASS native chapter reveal: geometry-driven retry, original address, visible completion, in-flight events, cancellation, ownership, unmount, attempt budget, deadline, and cleanup');
} finally { Object.assign(globalThis, original); }
