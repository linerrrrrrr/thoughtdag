// Large document work shares one queue so simultaneous imports and previews
// do not multiply their peak memory. Small documents keep the usual path.
export const LARGE_PDF_BYTES = 64 * 1024 * 1024;

let tail: Promise<unknown> = Promise.resolve();

export function queueLargePdf<T>(job: () => Promise<T>): Promise<T> {
  const next = tail.catch(() => undefined).then(job);
  tail = next.then(() => undefined, () => undefined);
  return next;
}
