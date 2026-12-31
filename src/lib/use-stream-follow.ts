import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Follow live prose inside its existing answer pane. Reading older text
 * suspends following until the reader returns to the actual live tail. */
export function useStreamFollow(active: boolean, identity: string) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [mountVersion, setMountVersion] = useState(0);
  const setContent = useCallback((element: HTMLDivElement | null) => {
    if (contentRef.current === element) return;
    contentRef.current = element;
    setMountVersion(version => version + 1);
  }, []);
  const following = useRef(true);

  useLayoutEffect(() => {
    following.current = true;
  }, [active, identity]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!active || !content) return;
    const view = content.closest<HTMLElement>('[data-conversation-split-answer]') ?? content;
    let previousTop = view.scrollTop;
    let previousBottom = previousTop + view.clientHeight;
    let automaticTop: number | undefined;
    let frame: number | undefined;
    let touch: { x: number; y: number } | undefined;

    const tailTop = () => {
      const maximum = Math.max(0, view.scrollHeight - view.clientHeight);
      if (view === content) return maximum;
      const box = view.getBoundingClientRect();
      if (!box.height) return view.scrollTop;
      // Client rectangles include canvas zoom / interface density; scrollTop
      // uses local layout units. Derive the transform from this scroll owner.
      const bottom = (content.getBoundingClientRect().bottom - box.top)
        * view.offsetHeight / box.height + view.scrollTop - view.clientTop;
      return Math.min(maximum, Math.max(0, bottom - view.clientHeight));
    };
    const scrollTolerance = 1;
    const atTail = () => Math.abs(tailTop() - view.scrollTop) <= scrollTolerance;
    const follow = () => {
      frame = undefined;
      if (!following.current || !content.isConnected) return;
      const top = tailTop();
      if (Math.abs(top - view.scrollTop) > 0.5) {
        view.scrollTo({ top, behavior: 'instant' });
        automaticTop = view.scrollTop;
      }
      previousTop = view.scrollTop;
      previousBottom = previousTop + view.clientHeight;
    };
    const scheduleFollow = () => {
      if (frame === undefined) frame = requestAnimationFrame(follow);
    };
    const move = (direction: number) => {
      if (direction < 0) {
        following.current = false;
      } else if (direction > 0 && atTail()) {
        following.current = true;
        scheduleFollow();
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey
        || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      move(event.deltaY);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing
        || (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) move(-1);
      else if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) move(1);
      else if (event.key === ' ' && !(event.target instanceof Element && event.target.closest('button, a, summary'))) move(event.shiftKey ? -1 : 1);
    };
    const onTouchStart = (event: TouchEvent) => {
      const point = event.touches.length === 1 ? event.touches[0] : undefined;
      touch = point ? { x: point.clientX, y: point.clientY } : undefined;
    };
    const onTouchMove = (event: TouchEvent) => {
      const point = event.touches.length === 1 ? event.touches[0] : undefined;
      if (point && touch && Math.abs(point.clientY - touch.y) > Math.abs(point.clientX - touch.x)) move(touch.y - point.clientY);
      touch = point ? { x: point.clientX, y: point.clientY } : undefined;
    };
    const onScroll = () => {
      const top = view.scrollTop;
      const bottom = top + view.clientHeight;
      const oldTop = previousTop;
      const oldBottom = previousBottom;
      previousTop = top;
      previousBottom = bottom;
      // A delayed event from our own scroll must not treat a newer chunk's
      // increased height as the reader leaving the bottom.
      if (automaticTop !== undefined && Math.abs(top - automaticTop) <= scrollTolerance) {
        automaticTop = undefined;
        return;
      }
      automaticTop = undefined;
      // Reflow can grow the pane while keeping its bottom fixed, or shrink
      // the document past the old position. Neither is an upward scroll.
      // Explicit wheel, key and touch intent still pauses before overflow.
      if (top < oldTop && oldBottom - bottom > scrollTolerance
        && oldBottom <= view.scrollHeight + scrollTolerance && tailTop() - top > scrollTolerance) following.current = false;
      else if (top > oldTop && atTail()) following.current = true;
    };

    view.addEventListener('wheel', onWheel, { capture: true, passive: true });
    view.addEventListener('keydown', onKeyDown, true);
    view.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    view.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    view.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(scheduleFollow);
    observer.observe(content);
    if (view !== content) observer.observe(view);
    follow();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer.disconnect();
      view.removeEventListener('wheel', onWheel, true);
      view.removeEventListener('keydown', onKeyDown, true);
      view.removeEventListener('touchstart', onTouchStart, true);
      view.removeEventListener('touchmove', onTouchMove, true);
      view.removeEventListener('scroll', onScroll);
    };
  }, [active, identity, mountVersion]);

  // A stable callback ref rebinds when a conditional stream surface remounts, even
  // while isLoading stays true (reasoning → answer or canvas detail changes).
  return setContent;
}
