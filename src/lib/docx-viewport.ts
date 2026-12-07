import type { SuperDoc } from 'superdoc';
import { captureDocxReading, resolveDocxReading, withDocxPassage, type DocxReadingAnchor } from './docx-reading-anchor';
import { alignViewportAnchor } from './viewport-anchor';
import { DOCX_FIT_GUTTER } from './docx-paper';
import { prepareDocxCanvasZoom } from './docx-canvas-zoom';

export interface DocxZoomSnapshot {
  mode: 'fit-width' | 'manual';
  value: number;
}

export interface DocxViewport {
  attach(host: HTMLElement | null): void;
  refresh(): void;
  beginNavigation(): AbortSignal;
  readingProgress(): number | undefined;
  readingAnchor(): Promise<DocxReadingAnchor | undefined>;
  cachedReadingAnchor(): DocxReadingAnchor | undefined;
  restoreReadingAnchor(anchor: DocxReadingAnchor): void;
  initialZoom(paperWidth?: number): number;
  engineReady(): void;
  engineZoomChanged(change: { zoom: number; mode: 'manual' | 'fit-width' }): void;
  getSnapshot(): DocxZoomSnapshot;
  subscribe(listener: () => void): () => void;
  setZoom(value: number | 'fit-width'): void;
  dispose(): void;
}

const MAX_FIT_ZOOM = 100;
const fitWidth = (viewWidth: number, paperWidth: number) =>
  Math.min(MAX_FIT_ZOOM, (viewWidth - Math.min(DOCX_FIT_GUTTER, viewWidth / 2)) / paperWidth * 100);
const nearlyEqual = (a: number, b: number) => Math.abs(a - b) < 0.001;

/** Keep native hit testing in screen pixels; the document's own zoom supplies
 * the visual scaling previously inherited from the canvas or reader shell. */
export function createDocxViewport(element: HTMLElement, getInstance: () => SuperDoc | null): DocxViewport {
  let host: HTMLElement | null = null;
  let canvas: HTMLElement | null = null;
  let canvasNode: HTMLElement | null = null;
  let readyInstance: SuperDoc | null = null;
  let disposed = false;
  let frame = 0;
  let remainingSamples = 0;
  let restoreFrame = 0;
  let stopGeometry: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let mutationObserver: MutationObserver | undefined;
  let snapshot: DocxZoomSnapshot = { mode: 'fit-width', value: 100 };
  let outerScale = 1;
  let width = 0;
  let height = 0;
  let cameraScale = 0;
  let containerWidthAtFit = 0;
  let paperWidthAtFit = 0;
  let stopZoomPaint: (() => void) | undefined;
  let applyingZoom = false;
  let expectedZoom: number | null = null;
  let bookmark: DocxReadingAnchor | undefined;
  let lastReading: DocxReadingAnchor | undefined;
  let sampleFrame = 0;
  let sample: AbortController | undefined;
  let navigation = 0;
  let movingToPage = false;
  let pageRequestedFor: DocxReadingAnchor | undefined;
  let reveal: AbortController | undefined;
  let sampledTop = 0, sampledLeft = 0;
  let sampledWidth = 0, sampledHeight = 0;
  let sampledVersion: ReturnType<SuperDoc['ui']['document']['getVersion']> | undefined;
  let restoreDeadline = 0;
  const listeners = new Set<() => void>();

  const publish = (next: DocxZoomSnapshot) => {
    if (snapshot.mode === next.mode && nearlyEqual(snapshot.value, next.value)) return;
    snapshot = next;
    listeners.forEach(listener => listener());
  };

  const canScroll = (candidate: HTMLElement) => {
    const style = getComputedStyle(candidate);
    return (/auto|scroll/.test(style.overflowY) && candidate.scrollHeight > candidate.clientHeight + 1)
      || (/auto|scroll/.test(style.overflowX) && candidate.scrollWidth > candidate.clientWidth + 1);
  };

  const scrollport = (): HTMLElement | null => {
    const viewport = getInstance()?.ui?.viewport as { getScrollContainer?(): HTMLElement | null } | undefined;
    const nativePort = viewport?.getScrollContainer?.();
    if (nativePort && element.contains(nativePort)) return nativePort;
    // The contained editor scrolls its sub-document. Resolve its current mount
    // on each lookup since the engine can replace it when a file is reloaded.
    const documentPort = element.querySelector<HTMLElement>('.superdoc__sub-document');
    if (documentPort && (documentPort.closest('.superdoc--contained') || canScroll(documentPort))) return documentPort;
    // Other layouts can put the scrollable overflow on a different element.
    return [element, ...element.querySelectorAll<HTMLElement>('*')].find(canScroll) ?? null;
  };

  const acceptReading = (anchor: DocxReadingAnchor, view: HTMLElement, instance: SuperDoc) => {
    lastReading = anchor;
    sampledTop = view.scrollTop;
    sampledLeft = view.scrollLeft;
    sampledWidth = view.clientWidth;
    sampledHeight = view.clientHeight;
    sampledVersion = instance.ui.document.getVersion();
  };

  const sampleReading = () => {
    if (sampleFrame || bookmark || stopZoomPaint || !host || !readyInstance) return;
    sampleFrame = requestAnimationFrame(() => {
      sampleFrame = 0;
      const view = scrollport(), instance = readyInstance;
      if (!view || !instance || !host?.isConnected || bookmark || stopZoomPaint || canvasZooming()) return;
      sample?.abort();
      const request = new AbortController();
      sample = request;
      void captureDocxReading(instance, view, request.signal).then(result => {
        if (!request.signal.aborted && result && !bookmark) acceptReading(result, view, instance);
      }).catch(() => {});
    });
  };

  const canvasZooming = () => !!canvas?.hasAttribute('data-reading-zoom-pending');
  const rememberScroll = () => {
    if (!movingToPage && bookmark && restoreDeadline > 0 && performance.now() > restoreDeadline) stopPendingRestore();
    bookmark ??= lastReading;
  };

  const restoreScroll = () => {
    const anchor = bookmark, instance = readyInstance;
    if (!anchor?.target.address || !host || !instance || getInstance() !== instance || canvasZooming()) return;
    const view = scrollport();
    if (!view) return;
    const geometry = instance.ui.viewport.getRect({ target: anchor.target.address });
    if (geometry.rect) {
      alignViewportAnchor(view, geometry.rect, anchor);
      acceptReading(anchor, view, instance);
    } else if (!movingToPage && pageRequestedFor !== anchor && geometry.reason !== 'invalid-target') {
      // A large change in pagination can leave the target page unmounted.
      // Ask the native editor to materialize it once, then align its exact line.
      const epoch = navigation;
      movingToPage = true;
      pageRequestedFor = anchor;
      void instance.ui.viewport.scrollIntoView({ target: anchor.target.address, block: 'center', behavior: 'instant' })
        .then(result => {
          if (epoch !== navigation || bookmark !== anchor) return;
          movingToPage = false;
          if (!result.success) { stopPendingRestore(); return; }
          restoreDeadline = performance.now() + 600;
          scheduleRestore();
        }).catch(() => { if (epoch === navigation) stopPendingRestore(); });
    }
  };

  const scheduleRestore = () => {
    if (!bookmark || restoreFrame || !host) return;
    restoreFrame = requestAnimationFrame(() => {
      restoreFrame = 0;
      if (disposed) return;
      restoreScroll();
      // One additional frame accommodates the public zoom propagation. Later
      // native repaints also invoke the geometry observer below.
      restoreFrame = requestAnimationFrame(() => {
        restoreFrame = 0;
        if (!disposed) restoreScroll();
      });
    });
  };

  const stopPendingRestore = () => {
    navigation++;
    sample?.abort();
    bookmark = undefined;
    movingToPage = false;
    pageRequestedFor = undefined;
    restoreDeadline = 0;
    if (restoreFrame) cancelAnimationFrame(restoreFrame);
    restoreFrame = 0;
  };

  const discardZoomPaint = () => {
    stopZoomPaint?.();
    stopZoomPaint = undefined;
  };

  const measureViewport = () => {
    if (disposed || !host?.isConnected || canvasZooming() || stopZoomPaint) return;
    if (!movingToPage && bookmark && restoreDeadline && performance.now() > restoreDeadline) stopPendingRestore();
    const rect = host.getBoundingClientRect();
    const style = getComputedStyle(host);
    const layoutWidth = parseFloat(style.width);
    if (!(rect.width > 0 && rect.height > 0 && layoutWidth > 0)) return;
    const scale = rect.width / layoutWidth;
    const geometryChanged = !nearlyEqual(outerScale, scale) || !nearlyEqual(width, rect.width) || !nearlyEqual(height, rect.height);
    const nextCameraScale = Number(canvas?.style.getPropertyValue('--tdag-zoom')) || 0;
    const cameraChanged = !!(cameraScale && nextCameraScale && cameraScale !== nextCameraScale);
    cameraScale = nextCameraScale;
    const instance = getInstance();
    const ready = instance && instance === readyInstance;
    let logicalZoom = snapshot.value;
    const documentWidth = ready ? instance.getViewportMetrics()?.documentWidth : undefined;
    if (snapshot.mode === 'fit-width' && documentWidth && documentWidth > 0) {
      // Preserve the document scale during camera zoom while the sheet still
      // fits. A smaller viewport can also use up the space for edge rounding.
      const containerWidth = canvasNode?.offsetWidth ?? layoutWidth;
      const paperNeedsSpace = logicalZoom / 100 * documentWidth > layoutWidth - 1;
      if (paperWidthAtFit !== documentWidth || containerWidthAtFit !== containerWidth || paperNeedsSpace) {
        logicalZoom = fitWidth(layoutWidth, documentWidth);
      }
      containerWidthAtFit = containerWidth;
      paperWidthAtFit = documentWidth;
    }
    const actualZoom = logicalZoom * scale;
    const nativeState = ready ? instance.getZoomState() : undefined;
    const updateZoomState = !!nativeState && (nativeState.mode !== 'manual' || !nearlyEqual(nativeState.value, actualZoom));
    const pageMetrics = ready ? instance.activeEditor?.pageMetrics : undefined;
    // The first native paint can still be at 100% when the configured zoom
    // already equals the fit target. Reapplying that state skips its watcher.
    const paintedZoom = updateZoomState ? undefined : pageMetrics?.getSnapshot().zoom.percent;
    const zoomChanged = updateZoomState || (paintedZoom !== undefined && !nearlyEqual(paintedZoom, actualZoom));
    if (cameraChanged && width && height && zoomChanged && pageMetrics) {
      const view = scrollport();
      if (view) {
        stopZoomPaint = prepareDocxCanvasZoom(element, view, pageMetrics, actualZoom, () => {
          stopZoomPaint = undefined;
          lastReading = undefined;
          sampleReading();
          refresh();
        });
        if (stopZoomPaint) {
          // Camera motion preserves document coordinates directly. A later
          // text-address restore would move the same content a second time.
          stopPendingRestore();
        }
      }
    }
    if (geometryChanged) {
      // Confirm two stable frames after a change, including animated zoom.
      remainingSamples = Math.max(remainingSamples, 2);
      // Resizing the canvas card's clip alone keeps its scroll origin. A
      // real document zoom below, or a reader resize, may need a text anchor.
      if (!canvas) rememberScroll();
      outerScale = scale;
      width = rect.width;
      height = rect.height;
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
      element.style.setProperty('--docx-viewport-compensation', String(1 / outerScale));
    }
    if (!ready) return;
    if (zoomChanged) {
      if (!stopZoomPaint) rememberScroll();
      expectedZoom = actualZoom;
      applyingZoom = true;
      try {
        if (updateZoomState) instance.setZoom(actualZoom);
        else pageMetrics?.setZoom(actualZoom);
      }
      catch (error) { discardZoomPaint(); throw error; }
      finally { applyingZoom = false; }
    }
    publish({ mode: snapshot.mode, value: logicalZoom });
    if (geometryChanged || zoomChanged) {
      if (bookmark) { restoreDeadline = performance.now() + 600; scheduleRestore(); }
      else sampleReading();
    }
  };

  const queueSample = () => {
    if (!disposed && host && remainingSamples > 0 && !frame) frame = requestAnimationFrame(synchronize);
  };

  const synchronize = () => {
    frame = 0;
    remainingSamples = Math.max(0, remainingSamples - 1);
    try { measureViewport(); }
    finally { queueSample(); }
  };

  const refresh = () => {
    // A cold engine gets its host geometry once in initialZoom, just before
    // construction. Camera transforms can scale that surface until the first
    // native layout is ready. Resizing it on every gesture restarts layout.
    if (disposed || !host || !readyInstance || getInstance() !== readyInstance) return;
    // Ancestor transform notifications can precede the updated client rect by
    // several frames. Only external notifications replenish this short window;
    // continuation samples never call refresh, so an idle editor stops polling.
    remainingSamples = Math.max(remainingSamples, 4);
    queueSample();
  };

  const disconnectHost = () => {
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    resizeObserver = undefined;
    mutationObserver = undefined;
    window.removeEventListener('resize', refresh);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    remainingSamples = 0;
  };

  const userNavigation = () => { discardZoomPaint(); reveal?.abort(); stopPendingRestore(); lastReading = undefined; sampleReading(); };
  const onScroll = () => { if (!movingToPage && (!bookmark || performance.now() > restoreDeadline)) { stopPendingRestore(); sampleReading(); } };
  element.addEventListener('scroll', onScroll, { passive: true, capture: true });

  // User interaction takes precedence over a pending post-layout restoration.
  element.addEventListener('wheel', userNavigation, { passive: true, capture: true });
  element.addEventListener('pointerdown', userNavigation, true);
  element.addEventListener('keydown', userNavigation, true);

  return {
    attach(nextHost) {
      if (disposed) return;
      discardZoomPaint();
      rememberScroll();
      reveal?.abort();
      navigation++;
      sample?.abort();
      disconnectHost();
      host = nextHost;
      canvasNode = host?.closest<HTMLElement>('.react-flow__node') ?? null;
      canvas = canvasNode?.closest<HTMLElement>('.react-flow') ?? null;
      cameraScale = 0;
      containerWidthAtFit = 0;
      if (!host) {
        // A detached session retains its last reading position until reattached;
        // only active post-layout restoration has a short expiry window.
        restoreDeadline = 0;
        if (restoreFrame) cancelAnimationFrame(restoreFrame);
        restoreFrame = 0;
        return;
      }
      width = 0;
      height = 0;
      restoreDeadline = performance.now() + 500;
      resizeObserver = new ResizeObserver(refresh);
      resizeObserver.observe(host);
      mutationObserver = new MutationObserver(records => {
        // React Flow changes this transform on every pan frame. Translation
        // cannot change the document's size or scale. Canvas zoom keeps the
        // current pages painted and publishes its final scale separately.
        // Other ancestor changes can affect a reader or canvas host's scale.
        if (records.some(record => !(record.attributeName === 'style'
          && record.target instanceof Element && record.target.classList.contains('react-flow__viewport')))) refresh();
      });
      for (let ancestor: HTMLElement | null = host; ancestor; ancestor = ancestor.parentElement) {
        mutationObserver.observe(ancestor, { attributes: true, attributeFilter: ['style', 'class', 'data-reading-zoom-pending'] });
      }
      window.addEventListener('resize', refresh);
      refresh();
    },
    refresh,
    cachedReadingAnchor: () => bookmark ?? lastReading,
    readingProgress() {
      const view = scrollport();
      return view && view.scrollHeight > view.clientHeight ? view.scrollTop / (view.scrollHeight - view.clientHeight) : undefined;
    },
    async readingAnchor() {
      const view = scrollport(), instance = readyInstance;
      if (!view || !instance || !host) return;
      const epoch = navigation;
      const anchor = bookmark ?? await captureDocxReading(instance, view, new AbortController().signal) ?? lastReading;
      if (!anchor || epoch !== navigation) return;
      const located = await withDocxPassage(instance, anchor).catch(() => anchor);
      return epoch === navigation && readyInstance === instance ? located : undefined;
    },
    restoreReadingAnchor(anchor) {
      discardZoomPaint();
      stopPendingRestore();
      const epoch = navigation, instance = readyInstance;
      if (!instance) return;
      void resolveDocxReading(instance, anchor).then(address => {
        if (!address || epoch !== navigation || !host || disposed) return;
        bookmark = { ...anchor, target: { ...anchor.target, address } };
        restoreDeadline = performance.now() + 800;
        scheduleRestore();
      }).catch(() => { if (epoch === navigation) stopPendingRestore(); });
    },
    beginNavigation() {
      // Resolve any pending host resize first. Its old scroll bookmark must
      // not overwrite an explicit navigation to another page.
      measureViewport();
      userNavigation();
      reveal = new AbortController();
      return reveal.signal;
    },
    initialZoom(paperWidth) {
      measureViewport();
      if (snapshot.mode === 'fit-width' && paperWidth && width > 0) return fitWidth(width / outerScale, paperWidth) * outerScale;
      return snapshot.value * outerScale;
    },
    engineReady() {
      discardZoomPaint();
      stopGeometry?.();
      readyInstance = getInstance();
      lastReading = undefined;
      expectedZoom = null;
      stopGeometry = readyInstance?.ui.viewport.observe(() => {
        if (movingToPage || canvasZooming() || stopZoomPaint) return;
        if (bookmark && performance.now() <= restoreDeadline) scheduleRestore();
        else if (restoreDeadline) { stopPendingRestore(); sampleReading(); }
        else {
          const view = scrollport(), instance = readyInstance;
          if (!lastReading || !view || !instance || sampledVersion !== instance.ui.document.getVersion()
            || sampledTop !== view.scrollTop || sampledLeft !== view.scrollLeft
            || sampledWidth !== view.clientWidth || sampledHeight !== view.clientHeight) { sampleReading(); return; }
          // A font or pagination pass can settle after the resize frame. Only
          // correct a stationary viewport on the same document revision.
          const address = lastReading.target.address;
          const line = address && instance.ui.viewport.getRect({ target: address }).rect;
          if (line) alignViewportAnchor(view, line, lastReading);
        }
      });
      refresh();
    },
    engineZoomChanged(change) {
      if (disposed || applyingZoom || !readyInstance || getInstance() !== readyInstance) return;
      if (expectedZoom !== null && nearlyEqual(change.zoom, expectedZoom)) return;
      if (!(change.zoom > 0 && Number.isFinite(change.zoom))) return;
      publish({ mode: change.mode, value: change.zoom / outerScale });
      refresh();
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setZoom(value) {
      if (disposed) return;
      if (value !== 'fit-width' && !(value > 0 && Number.isFinite(value))) return;
      discardZoomPaint();
      containerWidthAtFit = 0;
      rememberScroll();
      publish(value === 'fit-width' ? { ...snapshot, mode: 'fit-width' } : { mode: 'manual', value });
      refresh();
    },
    dispose() {
      disposed = true;
      discardZoomPaint();
      reveal?.abort();
      disconnectHost();
      stopPendingRestore();
      stopGeometry?.();
      stopGeometry = undefined;
      cancelAnimationFrame(sampleFrame);
      element.removeEventListener('scroll', onScroll, true);
      readyInstance = null;
      element.removeEventListener('wheel', userNavigation, true);
      element.removeEventListener('pointerdown', userNavigation, true);
      element.removeEventListener('keydown', userNavigation, true);
      listeners.clear();
    },
  };
}
