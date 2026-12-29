import type { KeyboardEvent } from 'react';
import { isImeComposing } from '../utils';

/** Mixed control groups leave Tab and Escape to their dismissable layer. */
export function navigateActionMenu(event: KeyboardEvent<HTMLElement>, onClose?: () => void) {
  if (event.defaultPrevented || isImeComposing(event)) return;
  if (onClose && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
  if (onClose && event.key === 'Tab') { onClose(); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault(); event.stopPropagation();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (!buttons.length) return;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : index === -1 ? (event.key === 'ArrowUp' ? buttons.length - 1 : 0)
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
