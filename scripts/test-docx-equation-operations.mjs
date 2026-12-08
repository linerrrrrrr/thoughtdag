import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/docx-equation-operations.ts';
  export { createOmml, ommlFields, setOmmlField, insertOmmlTemplate, ommlMathML } from './src/lib/docx-omml.ts';
` }, bundle: true, platform: 'node', format: 'esm', write: false });
const { runDocxEquationOperation, hasPendingDocxEquations, flushDocxEquations,
  createOmml, ommlFields, setOmmlField, insertOmmlTemplate, ommlMathML } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const settle = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

{
  const instance = {}, gate = deferred();
  let started = false, flushed = false;
  assert.equal(hasPendingDocxEquations(instance), false);
  const apply = runDocxEquationOperation(instance, async () => {
    started = true;
    await gate.promise;
    return { success: true, revision: 'next' };
  });
  assert.equal(hasPendingDocxEquations(instance), true, 'An explicit Apply is pending before its first asynchronous turn');
  assert.equal(started, false, 'The synchronous pending marker precedes native mutation work');
  const flush = flushDocxEquations(instance).then(() => { flushed = true; });
  await settle();
  assert.equal(started, true);
  assert.equal(flushed, false, 'An immediate Save/Freeze cannot overtake Apply');
  gate.resolve();
  assert.deepEqual(await apply, { success: true, revision: 'next' }, 'The caller retains the real native receipt');
  await flush;
  assert.equal(hasPendingDocxEquations(instance), false);
  console.log('PASS synchronous pending ownership and immediate save/freeze barrier');
}

{
  const instance = {}, first = deferred(), second = deferred(), events = [];
  const one = runDocxEquationOperation(instance, async () => { events.push('first:start'); await first.promise; events.push('first:end'); });
  const two = runDocxEquationOperation(instance, async () => { events.push('second:start'); await second.promise; events.push('second:end'); });
  const three = runDocxEquationOperation(instance, async () => { events.push('third'); });
  let drained = false;
  const drain = flushDocxEquations(instance).then(() => { drained = true; });
  await settle();
  assert.deepEqual(events, ['first:start']);
  first.resolve(); await one; await settle();
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start']);
  assert.equal(drained, false);
  second.resolve();
  await Promise.all([two, three, drain]);
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start', 'second:end', 'third']);
  assert.equal(hasPendingDocxEquations(instance), false);
  console.log('PASS same-document Apply order and complete drain');
}

{
  const waiting = {}, independent = {}, gate = deferred(), events = [];
  const blocked = runDocxEquationOperation(waiting, async () => { await gate.promise; events.push('blocked'); });
  await runDocxEquationOperation(independent, async () => { events.push('independent'); });
  await flushDocxEquations(independent);
  assert.deepEqual(events, ['independent']);
  assert.equal(hasPendingDocxEquations(waiting), true);
  assert.equal(hasPendingDocxEquations(independent), false);
  gate.resolve(); await blocked; await flushDocxEquations(waiting);
  assert.deepEqual(events, ['independent', 'blocked']);
  console.log('PASS independent documents do not block or flush one another');
}

{
  const instance = {}, first = deferred(), late = deferred(), events = [];
  let appended, drained = false;
  const one = runDocxEquationOperation(instance, async () => {
    await first.promise;
    events.push('first');
    appended = runDocxEquationOperation(instance, async () => { events.push('late:start'); await late.promise; events.push('late:end'); });
  });
  const drain = flushDocxEquations(instance).then(() => { drained = true; });
  first.resolve(); await one; await settle();
  assert.deepEqual(events, ['first', 'late:start']);
  assert.equal(drained, false, 'Flush must loop after its original snapshot resolves');
  assert.equal(hasPendingDocxEquations(instance), true);
  late.resolve();
  await Promise.all([appended, drain]);
  assert.deepEqual(events, ['first', 'late:start', 'late:end']);
  assert.equal(hasPendingDocxEquations(instance), false);
  console.log('PASS Save/Freeze includes Apply operations appended during its wait');
}

{
  const instance = {}, gate = deferred(), failure = new Error('native equation commit rejected');
  const failed = runDocxEquationOperation(instance, async () => { await gate.promise; throw failure; });
  const applyRejected = assert.rejects(failed, error => error === failure);
  const saveRejected = assert.rejects(flushDocxEquations(instance), error => error === failure);
  const freezeRejected = assert.rejects(flushDocxEquations(instance), error => error === failure);
  assert.equal(hasPendingDocxEquations(instance), true);
  gate.resolve();
  await Promise.all([applyRejected, saveRejected, freezeRejected]);
  assert.equal(hasPendingDocxEquations(instance), false);
  let retried = 0;
  const retry = runDocxEquationOperation(instance, async () => { retried++; return 'retry-receipt'; });
  const retriedFlush = flushDocxEquations(instance);
  assert.equal(await retry, 'retry-receipt');
  await retriedFlush;
  assert.equal(retried, 1);
  assert.equal(hasPendingDocxEquations(instance), false);
  console.log('PASS concurrent callers observe failure and a later explicit retry still succeeds');
}

{
  const instance = {}, error = new Error('synchronous target validation failure');
  const failure = runDocxEquationOperation(instance, () => { throw error; });
  const rejected = assert.rejects(failure, reason => reason === error);
  const flushed = assert.rejects(flushDocxEquations(instance), reason => reason === error);
  let nextRan = false;
  const next = runDocxEquationOperation(instance, async () => { nextRan = true; });
  await Promise.all([rejected, flushed, next]);
  await flushDocxEquations(instance);
  assert.equal(nextRan, true);
  assert.equal(hasPendingDocxEquations(instance), false);
  console.log('PASS synchronous validation errors do not poison later queued operations');
}

{
  globalThis.DOMParser = DOMParser;
  globalThis.XMLSerializer = XMLSerializer;
  const instance = {}, original = createOmml('inline', 'x');
  let draft = original;
  for (const value of ['x1', 'x12', 'x123']) draft = setOmmlField(draft, ommlFields(draft)[0].id, value);
  draft = insertOmmlTemplate(draft, ommlFields(draft)[0].id, 'fraction').draft;
  assert.match(ommlMathML(draft), /<mfrac>/);
  assert.equal(hasPendingDocxEquations(instance), false, 'Local model typing, templates and preview do not enter the native operation barrier');
  await flushDocxEquations(instance);
  assert.equal(ommlFields(original)[0].value, 'x');
  console.log('PASS local drafts remain outside native mutation ownership');
}

console.log('PASS 7 native equation operation barrier scenarios');
