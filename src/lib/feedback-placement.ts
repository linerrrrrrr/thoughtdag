import { browserZoom, uiRect, uiViewport } from './ui-scale';

/** Keep feedback in the outer margin if possible. When a dialog takes the
 * whole window, protect its focused row before giving space to the stack. */
export function followFeedback(stack: HTMLElement) {
  let modal: Element | null = null;
  let target: Element | null = null;
  let composer: Element | null = null;
  const place = () => {
    const firstQuestion = modal ? null : document.querySelector(
      '[data-focus-panel] .focus-panel-content:not([inert]) .focus-panel-conversation--unsplit > [data-awaiting-ask] > .question-composer',
    );
    if (composer !== firstQuestion) {
      if (composer) observer.unobserve(composer);
      composer = firstQuestion;
      if (composer) observer.observe(composer);
    }
    const style = getComputedStyle(stack);
    const inset = parseFloat(style.getPropertyValue('--spacing-canvas-inset'));
    const gap = parseFloat(style.getPropertyValue('--spacing-related'));
    const { width, height } = uiViewport();
    const left = width - inset - stack.offsetWidth;
    const limit = height - 2 * inset;
    const desired = stack.scrollHeight;
    let above = false;
    let room = limit;
    const avoid = (element: Element, requireFit: boolean) => {
      const rect = uiRect(element);
      if (rect.right + gap <= left || rect.bottom <= 0 || rect.top >= height || !rect.height) return true;
      const top = rect.top - gap - inset;
      const bottom = height - inset - rect.bottom - gap;
      if (Math.max(top, bottom) < (requireFit ? desired : 1)) return false;
      above = bottom < desired && top > bottom;
      room = Math.min(limit, above ? top : bottom);
      return true;
    };
    if (modal && !avoid(modal, true) && target) {
      const row = target.closest('[data-action-group], .editor-actions');
      if (!row || !avoid(row, true)) avoid(target, false);
    }
    // Leave the send action reachable even when feedback came from the canvas.
    const top = composer && uiRect(composer).top;
    const aboveEditor = top !== null && top > inset + gap && top < height;
    stack.style.bottom = aboveEditor ? `${height - top + gap}px` : '';
    if (aboveEditor) room = top - gap - inset;
    stack.toggleAttribute('data-feedback-above', above);
    stack.style.maxHeight = Math.max(0, Math.floor(room)) + 'px';
    stack.toggleAttribute('data-feedback-scroll', desired > room + 1);
    if (!stack.contains(document.activeElement) && !stack.matches(':hover')) {
      const latest = stack.querySelector<HTMLElement>('[data-toaster] > :last-child');
      // Start a tall task at its title and Stop action. Prefer the newest
      // notice if there is not enough room for both it and the task.
      stack.scrollTop = latest ? latest.offsetTop + Math.min(0, latest.offsetHeight - stack.clientHeight) : 0;
    }
  };

  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  });
  const focus = () => {
    const active = document.activeElement;
    if (stack.contains(active)) {
      observer.observe(stack);
      for (const child of stack.children) observer.observe(child);
      place();
      return;
    }
    modal?.removeEventListener('scroll', place, true);
    observer.disconnect();
    composer = null;
    target = active;
    modal = target?.closest('[aria-modal="true"]') ?? null;
    modal?.addEventListener('scroll', place, true);
    observer.observe(stack);
    for (const child of stack.children) observer.observe(child);
    if (modal) observer.observe(modal);
    if (target && modal && target !== modal) observer.observe(target);
    place();
  };
  const unsubscribe = browserZoom.subscribe(place);
  window.addEventListener('resize', place);
  document.addEventListener('focusin', focus);
  focus();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    unsubscribe();
    modal?.removeEventListener('scroll', place, true);
    window.removeEventListener('resize', place);
    document.removeEventListener('focusin', focus);
  };
}
