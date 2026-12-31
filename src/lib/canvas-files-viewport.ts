import { useLayoutEffect, useRef, useState, type UIEvent } from 'react';

export const rowHeight = 32;

export function scrollToRow(tree: HTMLDivElement, index: number) {
  const top = index * rowHeight;
  if (top < tree.scrollTop) tree.scrollTop = top;
  else if (top + rowHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = top + rowHeight - tree.clientHeight;
}

// Both trees can contain thousands of files after Expand all.
export function useTreeViewport() {
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0), [height, setHeight] = useState(320);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const measure = () => setHeight(el.clientHeight);
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const onScroll = (event: UIEvent<HTMLDivElement>) => setScroll(event.currentTarget.scrollTop);
  function range(length: number) {
    const first = Math.max(0, Math.min(length - 1, Math.floor(scroll / rowHeight) - 4));
    const end = Math.min(length, first + Math.ceil(height / rowHeight) + 9);
    return { first, end };
  }
  return { viewport, onScroll, range };
}
