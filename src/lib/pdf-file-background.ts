import type { PdfAnnotation } from '../types';

type WorkerReply =
  | { kind: 'marks'; marks: PdfAnnotation[] }
  | { kind: 'bytes'; bytes: ArrayBuffer }
  | { kind: 'progress'; done: number; total: number }
  | { kind: 'extracted'; text: string; numPages: number; marks?: PdfAnnotation[] }
  | { kind: 'error'; message: string };

function runPdfWorker<T>(request: unknown, complete: (message: WorkerReply) => T | undefined,
  progress?: (done: number, total: number) => void, signal?: AbortSignal, transfer: Transferable[] = []): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('PDF processing was interrupted', 'AbortError')); return; }
    let worker: Worker;
    try { worker = new Worker(new URL('./pdf-file-worker.ts', import.meta.url), { type: 'module' }); }
    catch (error) { reject(error); return; }
    const stop = () => { signal?.removeEventListener('abort', abort); worker.terminate(); };
    const abort = () => { stop(); reject(new DOMException('PDF processing was interrupted', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = event => { stop(); reject(new Error(event.message || 'PDF worker failed')); };
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const message = event.data;
      if (message.kind === 'progress') { progress?.(message.done, message.total); return; }
      if (message.kind === 'error') { stop(); reject(new Error(message.message)); return; }
      const result = complete(message);
      if (result !== undefined) { stop(); resolve(result); }
    };
    worker.postMessage(request, transfer);
  });
}

export function readPdfVaultBytes(address: { namespace: string; key: string }): Promise<Uint8Array> {
  return runPdfWorker({ kind: 'read', address }, message =>
    message.kind === 'bytes' ? new Uint8Array(message.bytes) : undefined);
}

export function detachPdfInk(bytes: Uint8Array, saved: PdfAnnotation[]): Promise<Uint8Array> {
  return runPdfWorker({ kind: 'detach', bytes, saved }, message =>
    message.kind === 'bytes' ? new Uint8Array(message.bytes) : undefined, undefined, undefined, [bytes.buffer]);
}

export function indexPdfHighlights(file: Blob, signal?: AbortSignal, previous?: PdfAnnotation[]): Promise<PdfAnnotation[]> {
  return runPdfWorker({ kind: 'marks', file, previous }, message =>
    message.kind === 'marks' ? message.marks : undefined, undefined, signal);
}

export function extractPdfInBackground(file: File, progress?: (done: number, total: number) => void, signal?: AbortSignal):
  Promise<{ text: string; numPages: number; marks?: PdfAnnotation[] }> {
  return runPdfWorker({ kind: 'extract', file }, message => message.kind === 'extracted'
    ? { text: message.text, numPages: message.numPages, marks: message.marks } : undefined, progress, signal);
}
