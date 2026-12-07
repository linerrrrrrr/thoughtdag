import type { PageMetricsHandle, PageMetricsSnapshot } from 'superdoc/ui';

const filledPage = '.superdoc-page[data-v2-page-content="filled"]';

/** Hold the pages already painted in the document viewport while the native
 * renderer changes screen coordinates. The copy has no editor or input. */
function holdPages(engine: HTMLElement, view: HTMLElement) {
  const frame = engine.ownerDocument.createElement('div');
  frame.className = 'docx-zoom-frame';
  frame.inert = true;
  frame.setAttribute('aria-hidden', 'true');

  const copies = new Map<HTMLElement, HTMLElement>();
  function copyShell(source: HTMLElement): HTMLElement {
    const existing = copies.get(source);
    if (existing) return existing;
    const copy = source.cloneNode(false) as HTMLElement;
    copy.removeAttribute('id');
    copies.set(source, copy);
    if (source === engine) {
      copy.removeAttribute('data-superdoc-scroll');
      frame.append(copy);
    } else copyShell(source.parentElement!).append(copy);
    return copy;
  }

  const heldView = copyShell(view);
  const box = view.getBoundingClientRect();
  for (const page of view.querySelectorAll<HTMLElement>(filledPage)) {
    const rect = page.getBoundingClientRect();
    if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) continue;
    copyShell(page.parentElement!).append(page.cloneNode(true));
  }
  engine.after(frame);
  heldView.scrollTop = view.scrollTop;
  heldView.scrollLeft = view.scrollLeft;
  return frame;
}

function viewportPainted(view: HTMLElement, geometry: PageMetricsSnapshot) {
  const top = view.scrollTop, bottom = top + view.clientHeight;
  return geometry.pages.every(({ pageIndex, viewport }) =>
    viewport.yPx >= bottom || viewport.yPx + viewport.heightPx <= top ||
    !!view.querySelector(`${filledPage}[data-page-index="${pageIndex}"]`));
}

/** Project the old scroll origin in document coordinates as soon as the new
 * stage is sized, then wait for the native page window at that position. */
export function prepareDocxCanvasZoom(engine: HTMLElement, view: HTMLElement, metrics: PageMetricsHandle,
  targetZoom: number, complete: () => void) {
  const previous = metrics.getSnapshot();
  if (!previous.pages.length) return;
  const top = view.scrollTop, left = view.scrollLeft;
  const frame = holdPages(engine, view);
  const wasInert = engine.inert;
  engine.inert = true;
  let painted: PageMetricsSnapshot | undefined;
  let request = 0;
  const apply = (geometry: PageMetricsSnapshot) => {
    if (!geometry.pages.length || Math.abs(geometry.zoom.percent - targetZoom) > .01) return;
    if (!painted) {
      const ratio = geometry.zoom.scale / previous.zoom.scale;
      view.scrollTop = top * ratio;
      view.scrollLeft = left * ratio;
    }
    painted = geometry;
    scheduleCheck();
  };
  const dispose = () => {
    unsubscribe();
    observer.disconnect();
    cancelAnimationFrame(request);
    frame.remove();
    engine.inert = wasInert;
  };
  const finish = () => { dispose(); complete(); };
  const scheduleCheck = () => {
    if (request) return;
    request = requestAnimationFrame(() => {
      request = 0;
      if (painted && viewportPainted(view, painted)) finish();
    });
  };
  // The scale is published before a far page can be materialized. The old
  // surface stays in place until the new window is painted, even on a slow file.
  const observer = new MutationObserver(() => {
    if (painted) scheduleCheck();
    else apply(metrics.getSnapshot());
  });
  observer.observe(view, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-v2-page-content'] });
  const unsubscribe = metrics.subscribe(apply);
  return dispose;
}
