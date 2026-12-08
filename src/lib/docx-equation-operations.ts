import type { SuperDoc } from 'superdoc';

type Operations = { tail: Promise<void>; pending: Set<Promise<unknown>> };
const operations = new WeakMap<SuperDoc, Operations>();

/** An explicit Apply belongs to the native document even if its toolbar is
 * subsequently hidden. Local formula keystrokes never enter this barrier. */
export function runDocxEquationOperation<T>(instance: SuperDoc, action: () => Promise<T>): Promise<T> {
  let state = operations.get(instance);
  if (!state) {
    state = { tail: Promise.resolve(), pending: new Set() };
    operations.set(instance, state);
  }
  const current = state;
  const result = current.tail.then(action);
  const tracked = result.finally(() => { current.pending.delete(tracked); });
  current.pending.add(tracked);
  // A failed Apply retains its draft in the UI and must not block a later
  // retry. A concurrent Save/Freeze still observes that failure below.
  current.tail = tracked.then(() => {}, () => {});
  return tracked;
}

export function hasPendingDocxEquations(instance: SuperDoc): boolean {
  return (operations.get(instance)?.pending.size ?? 0) > 0;
}

export async function flushDocxEquations(instance: SuperDoc): Promise<void> {
  const state = operations.get(instance);
  if (!state) return;
  // A second explicit Apply can arrive while the first is being drained.
  while (state.pending.size) await Promise.all([...state.pending]);
}
