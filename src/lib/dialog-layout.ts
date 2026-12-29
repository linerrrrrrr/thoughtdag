import { revealControl } from './reveal-control';

/**
 * Keep the title and final actions outside a long list while a full row
 * fits. At smaller heights hand scrolling to the dialog, including the
 * list. Measure the translated, wrapped controls at the live interface zoom.
 */
export function observeDialogLayout(panel: HTMLElement) {
  const body = panel.querySelector<HTMLElement>(':scope > [data-dialog-body]');
  let frame = 0;
  const update = () => {
    if (body) {
      // In either mode the shell's occupied height minus the body gives
      // the fixed chrome, margins, gaps and padding. No viewport breakpoint.
      const fixed = panel.scrollHeight - body.offsetHeight;
      const minBody = parseFloat(getComputedStyle(body).minBlockSize);
      const whole = fixed + minBody > panel.clientHeight + 1;
      if (whole !== panel.hasAttribute('data-dialog-scroll-all')) {
        panel.toggleAttribute('data-dialog-scroll-all', whole);
      }
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== panel && panel.contains(active)) {
      // Only move the scroll owner. A zoomed native scrollIntoView can
      // target the shell just as scrolling returns to the inner list.
      const owner = body?.contains(active) && !panel.hasAttribute('data-dialog-scroll-all') ? body : panel;
      revealControl(owner, active, { group: active.closest('[data-action-group], .editor-actions'), inset: true });
    }
  };
  // ResizeObserver can fire during layout. Avoid changing the observed
  // elements until the next frame, especially while scrollbars relocate.
  const request = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(update);
  };
  // A focused native button loses focus as soon as it becomes disabled.
  // Hold it on the dialog only for this request. A new focus target wins.
  let pending: HTMLButtonElement | null = null;
  const busy = new MutationObserver(([mutation]) => {
    const button = mutation.target;
    if (!(button instanceof HTMLButtonElement) || !panel.contains(button) || !panel.isConnected) return;
    // Native blur may follow the disabled mutation in a later frame.
    const active = document.activeElement;
    if (button.disabled && button.ariaBusy === 'true' && (active === button || active === document.body)) {
      pending = button;
      panel.focus({ preventScroll: true });
    } else if (pending === button && !button.disabled) {
      pending = null;
      if (document.activeElement === panel) button.focus({ preventScroll: true });
    }
  });
  const trackFocus = () => {
    request();
    const target = document.activeElement;
    if (target === panel && pending) return;
    pending = null;
    busy.disconnect();
    if (target instanceof HTMLButtonElement && panel.contains(target)) {
      busy.observe(target, { attributes: true, attributeFilter: ['disabled', 'aria-busy'] });
    }
  };
  const observer = new ResizeObserver(request);
  panel.addEventListener('focusin', trackFocus);
  trackFocus();
  update();
  observer.observe(panel);
  if (body) for (const child of panel.children) observer.observe(child);
  return () => {
    panel.removeEventListener('focusin', trackFocus);
    busy.disconnect();
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
