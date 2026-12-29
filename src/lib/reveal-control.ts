/**
 * Reveal focus in one local scrollport, even when CSS zoom and a canvas
 * transform are both active. Never scroll an ancestor or move the camera.
 * Prefer the whole group, then its end if the focused item still fits.
 */
export function revealControl(owner: HTMLElement, active: HTMLElement, options: {
  group?: Element | null;
  inset?: boolean;
} = {}) {
  if (owner === active || !owner.contains(active) || owner.scrollHeight <= owner.clientHeight) return;
  const bounds = owner.getBoundingClientRect();
  const scale = bounds.height / owner.offsetHeight;
  if (!scale || !Number.isFinite(scale)) return;
  const style = getComputedStyle(owner);
  const gap = options.inset ? parseFloat(style.getPropertyValue('--spacing-control-gap')) || 0 : 0;
  const top = bounds.top + (parseFloat(style.borderTopWidth) + gap) * scale;
  const bottom = bounds.bottom - (parseFloat(style.borderBottomWidth) + gap) * scale;
  const available = bottom - top;
  if (available <= 0) return;
  const { group } = options;
  const row = group && owner.contains(group) && group.contains(active) ? group.getBoundingClientRect() : null;
  const target = row && row.height <= available ? row : active.getBoundingClientRect();
  const end = row && row.bottom - target.top <= available ? Math.max(row.bottom, target.bottom) : target.bottom;
  if (target.height > available) {
    // A multiline field can contain the entire viewport. Keep the current
    // portion in sight and leave caret scrolling inside the field alone.
    if (target.top > top) owner.scrollTop += Math.floor((target.top - top) / scale);
    else if (target.bottom < bottom) owner.scrollTop -= Math.floor((bottom - target.bottom) / scale);
  } else if (target.top < top) owner.scrollTop -= Math.ceil((top - target.top) / scale);
  else if (end > bottom) owner.scrollTop += Math.ceil((end - bottom) / scale);
}

/** A bounded form scrolls its fields first. An unconstrained form relies on
 * the nearest declared viewport. Recheck a stationary focus on resize too. */
export function observeFormViewport(fields: HTMLElement) {
  const form = fields.closest<HTMLElement>('[data-disclosure-layout="form"]');
  const viewport = form?.closest<HTMLElement>('[data-disclosure-viewport]');
  if (!form || !viewport) return;
  const initial = viewport.scrollTop;
  const reveal = () => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !form.contains(active)) return;
    const actions = active.closest('[data-action-group]');
    revealControl(fields, active);
    revealControl(form, active, { group: actions });
    // Leave clearance for a focus ring or a resize band at the visible edge.
    const bounded = fields.scrollHeight > fields.clientHeight;
    revealControl(viewport, active, { group: bounded ? form : actions, inset: true });
  };
  const onFocus = () => {
    if (document.activeElement?.matches(':focus-visible')) reveal();
  };
  reveal();
  const observer = new ResizeObserver(reveal);
  for (const owner of [viewport, form, fields]) observer.observe(owner);
  form.addEventListener('focusin', onFocus);
  return () => {
    form.removeEventListener('focusin', onFocus);
    observer.disconnect();
    viewport.scrollTop = initial;
  };
}
