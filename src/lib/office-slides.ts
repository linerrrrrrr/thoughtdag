import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

// Each document session owns the reading position. Scrolling a slide never
// edits the file or publishes updates to unrelated documents on the canvas.
export class SlidePosition {
  current = 1;
  private listeners = new Set<(page: number) => void>();

  select(page: number, origin?: (page: number) => void) {
    if (this.current === page) return;
    this.current = page;
    for (const listener of this.listeners) if (listener !== origin) listener(page);
  }

  subscribe(listener: (page: number) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

// Use the exact same immutable pages as the reader. Keep at most one small
// render in flight per filmstrip, and release pixels outside the visible row.
export function observeSlideThumbnails(list: HTMLElement, doc: PDFDocumentProxy) {
  const pending = new Set<HTMLCanvasElement>();
  const visible = new Set<HTMLCanvasElement>();
  let painting: HTMLCanvasElement | undefined;
  let render: RenderTask | undefined;
  let frame = 0;
  let disposed = false;
  function schedule() {
    if (!disposed && !painting && !frame && pending.size) frame = requestAnimationFrame(paint);
  }
  async function paint() {
    frame = 0;
    const canvas = pending.values().next().value;
    if (!canvas) return;
    pending.delete(canvas);
    painting = canvas;
    try {
      const page = await doc.getPage(Number(canvas.dataset.slideThumbnail));
      if (!visible.has(canvas) || disposed) return;
      const natural = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(224 / natural.width, 128 / natural.height) });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const canvasContext = canvas.getContext('2d', { alpha: false });
      if (!canvasContext) return;
      render = page.render({ canvasContext, viewport });
      await render.promise;
      if (visible.has(canvas) && !disposed) canvas.dataset.painted = '';
    } catch {
      // A cancelled or damaged page retains its numbered navigation button.
    } finally {
      painting = undefined;
      render = undefined;
      schedule();
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const canvas = entry.target as HTMLCanvasElement;
      if (entry.isIntersecting) {
        visible.add(canvas);
        pending.add(canvas);
      }
      else {
        visible.delete(canvas);
        pending.delete(canvas);
        if (canvas === painting) render?.cancel();
        delete canvas.dataset.painted;
        canvas.width = canvas.height = 0;
      }
    }
    schedule();
  });
  const canvases = list.querySelectorAll<HTMLCanvasElement>('canvas[data-slide-thumbnail]');
  for (const canvas of canvases) observer.observe(canvas);
  return () => {
    disposed = true;
    observer.disconnect();
    cancelAnimationFrame(frame);
    render?.cancel();
    pending.clear();
    visible.clear();
    for (const canvas of canvases) {
      delete canvas.dataset.painted;
      canvas.width = canvas.height = 0;
    }
  };
}
