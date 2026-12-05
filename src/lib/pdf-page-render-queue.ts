type Stage = 'bitmap' | 'text';
export type PdfPageView = { viewport: () => Element | null; reader: boolean };
type PageWork = { sheet: HTMLElement; stage: Stage; view: PdfPageView };
type WaitingPage = PageWork & { start: () => void };

/** Editing views use a local queue. Frozen views share one across a canvas. */
export class PdfPageRenderQueue {
  private pending = new Set<WaitingPage>();
  private active = new Set<PageWork>();
  private scheduled = false;
  private settleAt = 0;
  private timer?: ReturnType<typeof setTimeout>;

  private preferred?: PdfPageView;
  private dragging = false;
  private motionEnds = 0;
  private readonly frozen: boolean;

  constructor(frozen = false) {
    this.frozen = frozen;
  }

  prefer(view: PdfPageView) {
    if (!this.frozen) return;
    this.preferred = view;
    this.schedule();
  }

  canvasMotion(dragging: boolean, settleAt: number) {
    this.dragging = dragging;
    this.motionEnds = settleAt;
    if (!dragging) this.schedule();
  }

  scrolled(view: PdfPageView) {
    this.prefer(view);
    this.settleAt = performance.now() + 100;
    this.schedule();
  }

  acquire(view: PdfPageView, sheet: HTMLElement, stage: Stage, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const job: WaitingPage = { view, sheet, stage, start: () => {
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
    if (!this.pending.size || this.active.size >= (this.frozen ? 1 : 2)) return;
    const viewports = new Map<PdfPageView, DOMRect | undefined>();
    const rank = ({ sheet, stage, view }: PageWork) => {
      if (!viewports.has(view)) viewports.set(view, view.viewport()?.getBoundingClientRect());
      const viewport = viewports.get(view);
      const top = viewport?.top ?? 0, bottom = viewport?.bottom ?? window.innerHeight;
      const rect = sheet.getBoundingClientRect();
      let overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
      if (this.frozen) {
        overlap = Math.min(rect.bottom, bottom, window.innerHeight) - Math.max(rect.top, top, 0);
        if (rect.left >= window.innerWidth || rect.right <= 0) overlap = 0;
      }
      // Visible bitmap, visible text, neighbouring bitmap, neighbouring text.
      const priority = (overlap > 0 ? 0 : 2) + (stage === 'bitmap' ? 0 : 1);
      const preference = this.frozen && view === this.preferred ? 2 : Number(this.frozen && view.reader);
      return { priority, overlap, preference };
    };
    const remainingMotion = this.motionEnds - performance.now();
    const pauseCanvas = this.dragging || remainingMotion > 0;
    const jobs = [...this.pending].filter(job => !pauseCanvas || job.view.reader);
    if (!jobs.length) {
      if (!this.dragging) this.timer = setTimeout(() => this.schedule(), remainingMotion);
      return;
    }
    const [next] = jobs.map(job => ({ job, ...rank(job) })).filter(item => !this.frozen || item.overlap > 0)
      .sort((a, b) => b.preference - a.preference || a.priority - b.priority || b.overlap - a.overlap);
    if (!next) return;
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
