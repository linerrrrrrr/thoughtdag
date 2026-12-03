type PdfWorkerRequest =
  | { kind: 'read'; address: { namespace: string; key: string } }
  | { kind: 'extract'; file: File };

const channel = globalThis as unknown as {
  onmessage: (event: MessageEvent<PdfWorkerRequest>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

channel.onmessage = ({ data }) => {
  void (async () => {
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
      const pages: string[] = [];
      let lastReport = 0;
      for (let i = 1; i <= doc.numPages; i++) {
        try {
          const page = await doc.getPage(i);
          const content = await page.getTextContent();
          pages.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
          page.cleanup();
        } catch { pages.push(''); }
        if (i === 1 || i === doc.numPages || performance.now() - lastReport >= 150) {
          channel.postMessage({ kind: 'progress', done: i, total: doc.numPages });
          lastReport = performance.now();
        }
      }
      channel.postMessage({ kind: 'extracted', text: pages.join('\n\n').trim(), numPages: doc.numPages });
    } finally { await doc.destroy(); }
  })().catch(error => channel.postMessage({ kind: 'error', message: error instanceof Error ? error.message : 'PDF processing failed' }));
};
