type Stage = 'bitmap' | 'text';
type PageWork = { sheet: HTMLElement; stage: Stage };
type WaitingPage = PageWork & { start: () => void };

/** One queue per document view. Cached bitmaps bypass it. */
export class PdfPageRenderQueue {
  private pending = new Set<WaitingPage>();
  private active = new Set<PageWork>();
  private scheduled = false;
  private settleAt = 0;
  private timer?: ReturnType<typeof setTimeout>;

  private readonly viewport: () => Element | null;

  constructor(viewport: () => Element | null) {
    this.viewport = viewport;
  }

  readonly scrolled = () => {
    this.settleAt = performance.now() + 100;
    this.schedule();
  };

  acquire(sheet: HTMLElement, stage: Stage, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const job: WaitingPage = { sheet, stage, start: () => {
        this.pending.delete(job);
        signal.removeEventListener('abort', cancel);
        this.active.add(job);
        // A page can unmount while getPage is still waiting for the worker.
        // The abandoned request must not reserve a slot for the next scroll.
        const release = () => {
          signal.removeEventListener('abort', release);
          if (this.active.delete(job)) this.schedule();
        };
        signal.addEventListener('abort', release, { once: true });
        resolve(release);
      } };
      const cancel = () => {
        this.pending.delete(job);
        reject(signal.reason);
      };
      this.pending.add(job);
      signal.addEventListener('abort', cancel, { once: true });
      this.schedule();
    });
  }

  private schedule() {
    if (this.scheduled || !this.pending.size) return;
    this.scheduled = true;
    // Collect sibling effects before choosing which page gets the first turn.
    queueMicrotask(() => {
      this.scheduled = false;
      this.dispatch();
    });
  }

  private dispatch() {
    clearTimeout(this.timer);
    if (!this.pending.size || this.active.size >= 2) return;
    const viewport = this.viewport()?.getBoundingClientRect();
    const top = viewport?.top ?? 0, bottom = viewport?.bottom ?? window.innerHeight;
    const rank = ({ sheet, stage }: PageWork) => {
      const rect = sheet.getBoundingClientRect();
      const overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
      // Visible bitmap, visible text, neighbouring bitmap, neighbouring text.
      const priority = (overlap > 0 ? 0 : 2) + (stage === 'bitmap' ? 0 : 1);
      return { priority, overlap };
    };
    const [next] = Array.from(this.pending, job => ({ job, ...rank(job) }))
      .sort((a, b) => a.priority - b.priority || b.overlap - a.overlap);
    const delay = this.settleAt - performance.now();
    if (next.priority >= 2 && delay > 0) {
      this.timer = setTimeout(() => this.schedule(), delay);
      return;
    }
    // Let one visible page overtake a prefetch already in PDF.js. Keep
    // ordinary rendering serial, including both pages of a spread.
    for (const active of this.active) {
      if (next.priority >= 2 || rank(active).priority <= next.priority) return;
    }
    next.job.start();
  }
}
