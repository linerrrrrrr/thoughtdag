import { useLayoutEffect, useRef } from 'react';

/** The index always refers to the presented choices. The empty list has no choice. */
export function activeOptionIndex<T>(items: readonly T[], id: string | null, key: (item: T) => string) {
  return items.length ? Math.max(0, items.findIndex(item => key(item) === id)) : -1;
}

export function adjacentOption(index: number, count: number, direction: 'ArrowUp' | 'ArrowDown', edge: 'stop' | 'wrap') {
  if (!count) return -1;
  const next = index + (direction === 'ArrowDown' ? 1 : -1);
  return edge === 'wrap' ? (next + count) % count : Math.min(count - 1, Math.max(0, next));
}

/** Keep the selected row in its own scroll area. The list is its offset
 * parent, so CSS zoom and the canvas projection never enter this calculation. */
export function revealListItem(list: HTMLElement, option: HTMLElement) {
  const height = list.clientHeight;
  if (!height) return;
  const bottom = option.offsetTop + option.offsetHeight;
  if (option.offsetTop < list.scrollTop || option.offsetHeight > height) list.scrollTop = option.offsetTop;
  else if (bottom > list.scrollTop + height) list.scrollTop = bottom - height;
}

export function useOptionScroll<T extends HTMLElement>(active: number, id?: string) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    const option = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !option) return;
    revealListItem(list, option);
    const observer = new ResizeObserver(() => revealListItem(list, option));
    observer.observe(list);
    observer.observe(option);
    return () => observer.disconnect();
  }, [active, id]);
  return ref;
}
