import type { MouseEvent } from 'react';

export function isPlainEditorPress(event: MouseEvent<HTMLElement>) {
  return !event.defaultPrevented && event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/** Only the frame and its writing space delegate focus. Native hits keep their caret or action. */
export function focusComposerBackground(event: MouseEvent<HTMLElement>) {
  const { currentTarget, target } = event;
  if (!isPlainEditorPress(event)) return;
  if (!(target instanceof HTMLElement) || target instanceof HTMLTextAreaElement || !currentTarget.contains(target)) return;
  const input = currentTarget.querySelector('textarea');
  if (!input || input.disabled || input.readOnly) return;
  // The viewport and content wrappers can be taller than the measured text.
  if (!target.contains(input) && !target.hasAttribute('data-question-attachments')) return;
  // A focusable canvas node would otherwise take focus and close a revision before click.
  event.preventDefault();
  input.focus({ preventScroll: true });
}
