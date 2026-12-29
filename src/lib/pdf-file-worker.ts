import type { PdfAnnotation } from '../types';

type PdfWorkerRequest =
  | { kind: 'detach'; bytes: Uint8Array; saved: PdfAnnotation[] }
  | { kind: 'read'; address: { namespace: string; key: string } }
  | { kind: 'extract' | 'marks'; file: Blob; previous?: PdfAnnotation[] };

const channel = globalThis as unknown as {
  onmessage: (event: MessageEvent<PdfWorkerRequest>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

channel.onmessage = ({ data }) => {
  void (async () => {
    if (data.kind === 'detach') {
      const { canvasPdfPages } = await import('./pdf-annotations');
      const inkFree = await canvasPdfPages(data.bytes, data.saved);
      channel.postMessage({ kind: 'bytes', bytes: inkFree.buffer }, [inkFree.buffer]);
      return;
    }
    if (data.kind === 'read') {
      const response = await fetch('/__thoughtdag_storage', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-thoughtdag-storage': '1', 'x-thoughtdag-vault-get': '1' },
        body: JSON.stringify({ protocol: 3, op: 'get', space: 'kv', ...data.address }),
      });
      if (!response.ok) throw new Error(`Document read failed (${response.status})`);
      const bytes = await response.arrayBuffer();
      channel.postMessage({ kind: 'bytes', bytes }, [bytes]);
      return;
    }
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdfjs.getDocument({ data: new Uint8Array(await data.file.arrayBuffer()), verbosity: 0 });
    const doc = await task.promise;
    try {
      const readMarks = async () => {
        const { readSavedCanvasMarks } = await import('./pdf-native-highlights');
        return readSavedCanvasMarks(await doc.getData(), doc, data.previous ?? []);
      };
      if (data.kind === 'marks') {
        channel.postMessage({ kind: 'marks', marks: await readMarks() });
        return;
      }
      let hasHighlights = false;
      const pages: string[] = [];
      let lastReport = 0;
      for (let i = 1; i <= doc.numPages; i++) {
        try {
          const page = await doc.getPage(i);
          if (!hasHighlights) {
            const annotations = await page.getAnnotations().catch(() => []);
            hasHighlights = annotations.some(annotation => annotation.subtype === 'Highlight');
          }
          const content = await page.getTextContent();
          pages.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
          page.cleanup();
        } catch { pages.push(''); }
        if (i === 1 || i === doc.numPages || performance.now() - lastReport >= 150) {
          channel.postMessage({ kind: 'progress', done: i, total: doc.numPages });
          lastReport = performance.now();
        }
      }
      const marks = hasHighlights ? await readMarks().catch(() => undefined) : [];
      channel.postMessage({ kind: 'extracted', text: pages.join('\n\n').trim(), numPages: doc.numPages, marks });
    } finally { await doc.destroy(); }
  })().catch(error => channel.postMessage({ kind: 'error', message: error instanceof Error ? error.message : 'PDF processing failed' }));
};
