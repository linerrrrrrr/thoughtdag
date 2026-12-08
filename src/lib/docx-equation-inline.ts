import { docxEquationInlineContext, type DocxEquationCapture } from './docx-equation-native';

/** The portal stays inside the document session, including when that session
 * moves between the canvas and the reader. Never mount into a painter node. */
export function docxEquationInlineHost(capture: DocxEquationCapture): HTMLElement | null {
  return docxEquationInlineContext(capture)?.host ?? null;
}

/** Attach only the formula's positioning box here. The toolbar owns its tools
 * and dismissal boundary; this adapter never saves or consumes outside input. */
export function attachInlineEquation(capture: DocxEquationCapture, element: HTMLElement, onUnavailable: () => void): () => void {
  const context = docxEquationInlineContext(capture);
  const win = element.ownerDocument.defaultView;
  if (!context || !win || !context.host.contains(element)) {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) onUnavailable(); });
    return () => { cancelled = true; };
  }
  const { host, instance } = context;
  const previousStyle = element.getAttribute('style');
  const previousBoundary = element.getAttribute('data-docx-equation-inline');
  element.setAttribute('data-docx-equation-inline', '');
  let disposed = false, unavailable = false, frame = 0;
  let source: HTMLElement | null = null;
  let sourceVisibility = '', sourcePriority = '';
  let ancestors: Element[] = [];
  const sizedSources = new Set<Element>();

  const restoreSource = () => {
    if (!source) return;
    if (source.style.getPropertyValue('visibility') === 'hidden') {
      if (sourceVisibility) source.style.setProperty('visibility', sourceVisibility, sourcePriority);
      else source.style.removeProperty('visibility');
    }
    source = null;
  };
  const hideSource = (next: HTMLElement | null) => {
    if (source === next) return;
    restoreSource();
    source = next;
    if (!source) return;
    sourceVisibility = source.style.getPropertyValue('visibility');
    sourcePriority = source.style.getPropertyPriority('visibility');
    // Visibility retains native size, positions, source XML and export output.
    source.style.setProperty('visibility', 'hidden');
  };
  const loseTarget = () => {
    if (disposed || unavailable) return;
    unavailable = true;
    element.style.visibility = 'hidden';
    restoreSource();
    queueMicrotask(() => { if (!disposed) onUnavailable(); });
  };
  const schedule = () => {
    if (!disposed && !unavailable && !frame) frame = win.requestAnimationFrame(place);
  };
  const transforms = new MutationObserver(schedule);
  const watchAncestors = () => {
    const next: Element[] = [];
    for (let parent: Element | null = host; parent; parent = parent.parentElement) next.push(parent);
    if (next.length === ancestors.length && next.every((parent, index) => ancestors[index] === parent)) return;
    ancestors = next;
    transforms.disconnect();
    for (const parent of ancestors) transforms.observe(parent, { attributes: true, attributeFilter: ['style', 'class'] });
    if (host.parentElement) transforms.observe(host.parentElement, { childList: true });
  };
  const cssScale = (target: HTMLElement, axis: 'x' | 'y') => {
    const box = target.getBoundingClientRect(), style = win.getComputedStyle(target);
    const dimension = parseFloat(axis === 'x' ? style.width : style.height);
    const size = axis === 'x' ? box.width : box.height;
    const offset = axis === 'x' ? target.offsetWidth : target.offsetHeight;
    return size / (dimension > 0 ? dimension : offset || size || 1);
  };
  function place() {
    frame = 0;
    if (disposed || unavailable) return;
    if (!element.isConnected || !host.contains(element)) { loseTarget(); return; }
    watchAncestors();
    const geometry = context!.geometry();
    const bounds = host.getBoundingClientRect();
    if (!geometry || bounds.width <= 0 || bounds.height <= 0) { loseTarget(); return; }
    const { rect, equation, fontElement } = geometry;
    // Font loading and native repaint can resize an individual math glyph
    // without changing the document host or publishing a viewport event.
    const nextSources = new Set([equation, fontElement].filter((target): target is Element => !!target && target !== host));
    for (const target of sizedSources) if (!nextSources.has(target)) { resize.unobserve(target); sizedSources.delete(target); }
    for (const target of nextSources) if (!sizedSources.has(target)) { resize.observe(target); sizedSources.add(target); }
    const scaleX = cssScale(host, 'x'), scaleY = cssScale(host, 'y');
    if (!(scaleX > 0 && scaleY > 0 && Number.isFinite(scaleX) && Number.isFinite(scaleY))) { loseTarget(); return; }
    const left = (rect.left - bounds.left) / scaleX + host.scrollLeft - host.clientLeft;
    const top = (rect.top - bounds.top) / scaleY + host.scrollTop - host.clientTop;
    // Native pages can remain mounted just outside the visible scrollport.
    // Keep the editor anchored there and clipped by its owning document host.
    const visible = rect.right >= bounds.left && rect.left <= bounds.right
      && rect.bottom >= bounds.top && rect.top <= bounds.bottom;
    const font = fontElement ? win!.getComputedStyle(fontElement) : null;
    const scaledSource = equation ?? (fontElement instanceof HTMLElement ? fontElement : null);
    const fallbackScale = (instance.getZoomState()?.value ?? 100) / 100;
    const nativeScaleX = scaledSource ? cssScale(scaledSource, 'x') : fallbackScale;
    const nativeScaleY = scaledSource ? cssScale(scaledSource, 'y') : fallbackScale;
    if (!(nativeScaleX > 0 && nativeScaleY > 0 && Number.isFinite(nativeScaleX) && Number.isFinite(nativeScaleY))) {
      loseTarget(); return;
    }
    // Scale the complete authored math box, as the native painter does.
    // Changing only its font size does not scale absolute mathsize values,
    // and HTML inputs can keep a minimum font size inside MathML scripts.
    const fontSize = parseFloat(font?.fontSize ?? '') || 16;
    const viewportRight = win!.visualViewport
      ? win!.visualViewport.offsetLeft + win!.visualViewport.width : win!.innerWidth || bounds.right;
    const visibleRight = Math.min(bounds.right, viewportRight);
    Object.assign(element.style, {
      position: 'absolute', left: `${left}px`, top: `${top}px`,
      transform: `scale(${nativeScaleX / scaleX}, ${nativeScaleY / scaleY})`, transformOrigin: 'top left',
      minWidth: `${Math.max(rect.width / nativeScaleX, fontSize)}px`,
      maxWidth: `${Math.max(fontSize, (visibleRight - rect.left) / nativeScaleX - 4)}px`,
      minHeight: `${rect.height / nativeScaleY}px`,
      fontSize: `${fontSize}px`, fontFamily: font?.fontFamily || '"Cambria Math", math',
      visibility: visible ? 'visible' : 'hidden',
    });
    element.style.setProperty('--docx-equation-source-font-size', `${fontSize}px`);
    element.style.setProperty('--docx-equation-source-height', `${rect.height / nativeScaleY}px`);
    element.style.setProperty('--docx-equation-available-width', `${Math.max(fontSize, (visibleRight - rect.left) / nativeScaleX - 8)}px`);
    element.style.setProperty('--docx-equation-ink', font?.color || '#000');
    let paper = '#fff';
    for (let parent: Element | null = equation ?? fontElement; parent && host.contains(parent); parent = parent.parentElement) {
      const color = win!.getComputedStyle(parent).backgroundColor;
      if (color && color !== 'transparent' && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color)) { paper = color; break; }
    }
    element.style.setProperty('--docx-equation-paper', paper);
    hideSource(equation);
  }

  const resize = new ResizeObserver(schedule);
  resize.observe(host);
  const stopViewport = instance.ui.viewport.observe(schedule);
  const stopDocument = instance.ui.document.observe(schedule);
  const stopChanges = instance.ui.document.onChange(schedule);
  host.addEventListener('scroll', schedule, true);
  win.addEventListener('resize', schedule);
  win.visualViewport?.addEventListener('resize', schedule);
  win.visualViewport?.addEventListener('scroll', schedule);
  place();
  return () => {
    if (disposed) return;
    disposed = true;
    if (frame) win.cancelAnimationFrame(frame);
    stopViewport(); stopDocument(); stopChanges();
    resize.disconnect(); transforms.disconnect();
    host.removeEventListener('scroll', schedule, true);
    win.removeEventListener('resize', schedule);
    win.visualViewport?.removeEventListener('resize', schedule);
    win.visualViewport?.removeEventListener('scroll', schedule);
    restoreSource();
    if (previousStyle === null) element.removeAttribute('style'); else element.setAttribute('style', previousStyle);
    if (previousBoundary === null) element.removeAttribute('data-docx-equation-inline');
    else element.setAttribute('data-docx-equation-inline', previousBoundary);
  };
}
