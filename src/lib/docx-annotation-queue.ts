import type { SuperDoc } from 'superdoc';

type Queue = { tail: Promise<void>; pending: number; generation: number };
const queues = new WeakMap<SuperDoc, Queue>();

/** Completed pointer gestures belong to the document session, not to the
 * toolbar effect that may disappear on a color change, Escape, or Save. */
export function enqueueDocxAnnotation(instance: SuperDoc, operation: (current: () => boolean) => Promise<void>) {
  let queue = queues.get(instance);
  if (!queue) {
    queue = { tail: Promise.resolve(), pending: 0, generation: 0 };
    queues.set(instance, queue);
  }
  const state = queue;
  const generation = state.generation;
  const current = () => state.generation === generation;
  state.pending++;
  const result = state.tail.then(async () => { if (current()) await operation(current); });
  // Keep a failed operation from blocking later strokes. The caller handles
  // its error; the session's drain still waits for every operation to settle.
  state.tail = result.catch(() => {}).finally(() => { state.pending--; });
  return result;
}

export function hasPendingDocxAnnotations(instance: SuperDoc) {
  return (queues.get(instance)?.pending ?? 0) > 0;
}

export async function flushDocxAnnotations(instance: SuperDoc) {
  const queue = queues.get(instance);
  if (!queue) return;
  let tail;
  do {
    tail = queue.tail;
    await tail;
  } while (tail !== queue.tail);
}

/** A native text edit invalidates captured character offsets. Replacement or
 * destruction also invalidates work that has not reached the native engine. */
export function cancelDocxAnnotations(instance: SuperDoc) {
  const queue = queues.get(instance);
  if (queue) queue.generation++;
}
