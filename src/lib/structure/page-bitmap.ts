import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

export const thumbnailWidth = 172;

// Keys use the PDF.js loading task, never the filename or the page number alone.
// Detached bitmaps may be reused on a quick reopen without retaining PDF workers.
export function pageBitmapKey(pdf: PDFDocumentProxy, number: number, projected: boolean) {
  return pdf.loadingTask.docId + (projected ? '/office/' : '/pdf/') + number;
}

const cache = new Map<string, HTMLCanvasElement>();
const pixelBudget = 5_000_000;
let pixels = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;

export function cachedBitmap(key: string) {
  const bitmap = cache.get(key);
  if (bitmap) {
    cache.delete(key);
    cache.set(key, bitmap);
  }
  return bitmap;
}

function remember(key: string, buffer: HTMLCanvasElement) {
  const area = buffer.width * buffer.height;
  if (area > pixelBudget) return;
  const previous = cache.get(key);
  if (previous) {
    pixels -= previous.width * previous.height;
    cache.delete(key);
    previous.width = 0;
  }
  pixels += area;
  for (const [id, page] of cache) {
    if (pixels <= pixelBudget) break;
    cache.delete(id);
    pixels -= page.width * page.height;
    page.width = 0;
  }
  cache.set(key, buffer);
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    for (const page of cache.values()) page.width = 0;
    cache.clear();
    pixels = 0;
  }, 30_000);
}

interface Request {
  key: string;
  pdf: PDFDocumentProxy;
  number: number;
  projected: boolean;
  size: number;
  thumbnail: boolean;
  peek: boolean;
  paint: (canvas: HTMLCanvasElement) => void;
  fail: () => void;
}

// Collect sibling effects before choosing the raster size. The reading pane
// and its thumbnail often request the exact same page in one React commit.
const waiting = new Set<Request>();
const active = new Map<string, () => void>();
let scheduled = false;
function priority(request: Request) {
  return request.thumbnail ? 2 : request.peek ? 1 : 0;
}

function schedule() {
  if (scheduled || !waiting.size) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    while (active.size < 2) {
      let next: Request | undefined;
      for (const request of waiting) {
        if (active.has(request.key)) continue;
        if (!next || priority(request) < priority(next)) next = request;
      }
      // Leave one slot available to a new reader page during overview work.
      if (!next || (next.thumbnail && active.size)) break;
      void rasterize(next);
    }
  });
}

async function rasterize(requested: Request) {
  const { key, pdf, number, projected, thumbnail } = requested;
  const size = thumbnail ? thumbnailWidth : requested.size;
  let task: RenderTask | undefined, cancelled = false;
  // An obsolete getPage can outlive its slot, even across a quick remount.
  const cancel = () => {
    cancelled = true;
    task?.cancel();
    active.delete(key);
    schedule();
  };
  active.set(key, cancel);
  try {
    const handle = await pdf.getPage(number);
    if (cancelled) return;
    const viewport = handle.getViewport({ scale: size / handle.getViewport({ scale: 1 }).width });
    const buffer = document.createElement('canvas');
    buffer.width = Math.ceil(viewport.width);
    buffer.height = Math.ceil(viewport.height);
    task = handle.render({ canvasContext: buffer.getContext('2d', { alpha: false })!, viewport,
      background: 'white', annotationMode: projected ? 1 : 0 });
    await task.promise;
    if (cancelled) return;
    remember(key, buffer);
    for (const request of waiting) {
      if (request.key !== key) continue;
      // A reader can arrive during a thumbnail render. Offer it a first
      // frame and keep the high-resolution request in the queue.
      request.paint(buffer);
      if (buffer.width >= request.size * .93) waiting.delete(request);
    }
  } catch {
    if (!cancelled) for (const request of waiting) {
      if (request.key !== key) continue;
      waiting.delete(request);
      request.fail();
    }
  } finally {
    if (active.get(key) === cancel) active.delete(key);
    schedule();
  }
}

export function requestBitmap(request: Request) {
  waiting.add(request);
  schedule();
  return () => {
    if (!waiting.delete(request)) return;
    for (const other of waiting) if (other.key === request.key) return;
    active.get(request.key)?.();
  };
}
