import { createContext, useContext, useLayoutEffect } from 'react';
import { useStoreApi } from '@xyflow/react';
import { PdfPageRenderQueue } from './pdf-page-render-queue';

/** Per viewport. Ready text stays mounted; only new page work joins this queue. */
export class CanvasPdfScheduler {
  readonly frozenPages = new PdfPageRenderQueue(true);
  private dragging = false;
  private settleAt = 0;
  private frame = 0;
  private pending = new Set<() => void>();

  get busy() { return this.dragging || performance.now() < this.settleAt || this.pending.size > 0; }

  viewportChanged(dragging: boolean, released: boolean) {
    this.dragging = dragging;
    // Only queued pages need a wakeup. Ordinary canvas movement has no timers.
    this.settleAt = dragging || released ? 0 : performance.now() + 80;
    this.frozenPages.canvasMotion(dragging, this.settleAt);
    this.schedule();
  }

  private schedule() {
    if (this.dragging || this.frame || !this.pending.size) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      // Give the browser a paint between dense pages returning together.
      if (!this.dragging && performance.now() >= this.settleAt) this.pending.values().next().value?.();
      this.schedule();
    });
  }

  wait(signal: AbortSignal) {
    return new Promise<void>(resolve => {
      const finish = () => {
        this.pending.delete(finish);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      if (signal.aborted || !this.busy) return finish();
      this.pending.add(finish);
      signal.addEventListener('abort', finish, { once: true });
      this.schedule();
    });
  }
}

export const CanvasPdfScheduling = createContext<CanvasPdfScheduler | null>(null);

export function useCanvasPdfMotion() {
  const flow = useStoreApi();
  const scheduler = useContext(CanvasPdfScheduling);
  useLayoutEffect(() => {
    if (!scheduler) return;
    const unsubscribe = flow.subscribe((state, previous) => {
      if (state.transform !== previous.transform || state.paneDragging !== previous.paneDragging) {
        scheduler.viewportChanged(state.paneDragging, previous.paneDragging && !state.paneDragging);
      }
    });
    return () => { unsubscribe(); scheduler.viewportChanged(false, true); };
  }, [flow, scheduler]);
}
