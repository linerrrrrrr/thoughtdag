/** Resolve the current equivalent trigger after a resize or detail change. */
export function nodeHeaderFocusTarget(card: HTMLElement | null): HTMLButtonElement | null {
  const screenMenu = card?.querySelector<HTMLButtonElement>('[data-node-screen-menu]');
  if (screenMenu?.getClientRects().length) return screenMenu;
  const header = card?.querySelector('[data-node-details-header]');
  if (!header) return null;
  for (const selector of ['[data-node-header-menu]', '[data-node-header-delete]', '[data-node-details]', '[data-node-header-fold]']) {
    const button = header.querySelector<HTMLButtonElement>(selector);
    if (button && !button.disabled && button.getClientRects().length) return button;
  }
  return null;
}
