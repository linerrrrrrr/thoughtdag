import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PaperLine } from './model';
import { documentRows, type PdfRow } from './pdf-layout';

export interface DocxLayout { lines: PaperLine[]; pageRatios: number[] }
const layouts = new WeakMap<PDFDocumentProxy, { body: string; layout: DocxLayout }>();

export function peekDocxLayout(doc: PDFDocumentProxy, body: string) {
  const cached = layouts.get(doc);
  return cached?.body === body ? cached.layout : undefined;
}

async function align(body: string, rows: PdfRow[], signal: AbortSignal) {
  const worker = new Worker(new URL('./docx-worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  try {
    return await new Promise<PaperLine[]>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error('Could not decode DOCX page coordinates'));
      worker.onmessage = ({ data }: MessageEvent<PaperLine[] | Error>) =>
        data instanceof Error ? reject(data) : resolve(data);
      worker.postMessage({ body, rows });
    });
  } finally {
    signal.removeEventListener('abort', abort!);
    worker.terminate();
  }
}

export async function docxLayout(doc: PDFDocumentProxy, body: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const cached = peekDocxLayout(doc, body);
  if (cached) return cached;
  const rows: PdfRow[] = [], pageRatios: number[] = [];
  for await (const { batch } of documentRows(doc, signal)) {
    for (const page of batch) {
      pageRatios.push(page.ratio);
      rows.push(...page.lines);
    }
  }
  signal.throwIfAborted();
  const lines = await align(body, rows, signal);
  signal.throwIfAborted();
  if (!lines.length) throw new Error('No document text could be located on the reading pages');
  const layout = { lines, pageRatios };
  layouts.set(doc, { body, layout });
  return layout;
}
