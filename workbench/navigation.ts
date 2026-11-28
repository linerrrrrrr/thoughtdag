import { useSyncExternalStore } from 'react';

export const ruleIndex = 'design-rules--index';
export const pageInspectorId = 'page-inspector--inspect';

export function storyLink(id: string, token?: string) {
  const url = new URL('./', window.location.href);
  url.searchParams.set('path', '/story/' + id);
  if (token) url.searchParams.set('args', 'token:' + token);
  return url.href;
}

function observeTheme(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function useRuleValues() {
  useWorkbenchTheme();
  const styles = getComputedStyle(document.documentElement);
  return (token: string) => styles.getPropertyValue(token).trim() || '未定义';
}

export function useWorkbenchTheme() {
  return useSyncExternalStore(observeTheme, () => document.documentElement.dataset.theme ?? 'light');
}
