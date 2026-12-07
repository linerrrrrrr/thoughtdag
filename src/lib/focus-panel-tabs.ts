export const focusPanelTabs = ['conversation', 'materials'] as const;
export type FocusPanelTab = typeof focusPanelTabs[number];

/** Native button activation works in both the application and the offline reader. */
export function handleFocusPanelTabKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || !(event.target instanceof HTMLButtonElement)) return;
  const tab = event.target;
  if (!tab.hasAttribute('data-focus-tab')) return;
  const tabs = tab.parentElement!.querySelectorAll<HTMLButtonElement>('[data-focus-tab]');
  let next: HTMLButtonElement;
  switch (event.key) {
    case 'Home': next = tabs[0]; break;
    case 'End': next = tabs[tabs.length - 1]; break;
    case 'ArrowLeft':
    case 'ArrowRight': next = tabs[0] === tab ? tabs[1] : tabs[0]; break;
    default: return;
  }
  event.preventDefault();
  next.focus();
  next.click();
}
