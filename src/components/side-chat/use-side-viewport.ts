import { useLayoutEffect, type RefObject } from 'react';
import { useReactFlow, useStoreApi } from '@xyflow/react';
import { motionDuration } from '../../lib/motion';
import { conversationMinHeight } from '../../lib/node-content-height';
import type { SideView } from './side-chat-view';

// Reveal each opening once, after the owner has applied its port and width settings.
const revealed = new WeakSet<SideView>();
export function useRevealSide(panel: RefObject<HTMLElement | null>, host: HTMLElement | null, view: SideView | null, near = false, nested = false) {
  const flow = useReactFlow();
  useLayoutEffect(() => {
    if (!view || !host || revealed.has(view) || !!view.child !== nested) return;
    const reveal = () => {
      const el = panel.current;
      if (!el?.isConnected) return;
      revealed.add(view);
      const { x, y, zoom } = flow.getViewport(), rect = el.getBoundingClientRect();
      const bounds = host.closest('.react-flow')?.getBoundingClientRect();
      // Reveal the whole target column, including at zoom levels where it grows past the dock inset.
      const rail = near ? null : host.querySelector(':scope > .side-chat-rail')?.getBoundingClientRect();
      const palette = rail && host.closest('[data-canvas-pane]')?.querySelector('[data-content-palette]')?.getBoundingClientRect();
      const left = Math.max((bounds?.left ?? 0) + (near ? 20 : 62), (palette?.right ?? 0) + 8);
      const right = (bounds?.right ?? innerWidth) - 28;
      const dx = Math.max(left - (rail?.left ?? rect.left), Math.min(0, right - rect.right));
      if (Math.abs(dx) > .8) void flow.setViewport({ x: x + dx, y, zoom }, { duration: motionDuration(140) });
    };
    if (near) return reveal();
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [flow, panel, host, view, near, nested]);
}

// Floating passage windows alone reserve space for canvas controls.
export function passageLimits(height: number) {
  return { top: Math.min(54, height * .18), bottom: height - Math.min(42, height * .1) };
}

// All four edges are in owner-local canvas units. Fill the intersection
// until it reaches the conversation minimum, without growing past the owner.
function dockSpan(ownerHeight: number, canvasTop: number, canvasBottom: number) {
  const top = Math.max(0, canvasTop);
  const bottom = Math.min(ownerHeight, canvasBottom);
  const visible = bottom - top;
  if (visible <= 0) return null;

  const height = Math.min(ownerHeight, Math.max(conversationMinHeight, visible));
  // Keep the owner's visible end pinned. If the canvas itself is too short,
  // split the overflow evenly until the dock meets an edge of the owner.
  const start = Math.max(0, Math.min(top - (height - visible) / 2, ownerHeight - height));
  return { top: start, height };
}

// Measure in owner coordinates, but write only to each mounted panel. Inherited
// variables on the owner would restyle every PDF page and text run on each pan.
export function useSideViewport(host: HTMLElement, panelRef: RefObject<HTMLElement | null>, owner: string,
  placement: 'dock' | 'rail' | 'passage') {
  const flow = useStoreApi();
  useLayoutEffect(() => {
    const canvas = host.closest('.react-flow');
    const el = panelRef.current;
    if (!canvas || !el) return;
    let height = host.offsetHeight;
    let translation = host.style.translate;
    const update = () => {
      const state = flow.getState();
      const node = state.nodeLookup.get(owner);
      const [, pan, zoom] = state.transform;
      if (!node || !height || !state.height || !zoom) return;
      // A group drag temporarily translates the DOM before committing positions.
      const y = translation ? host.getBoundingClientRect().top - canvas.getBoundingClientRect().top
        : pan + node.internals.positionAbsolute.y * zoom;
      const dock = dockSpan(height, -y / zoom, (state.height - y) / zoom);
      el.toggleAttribute('data-side-outside', !dock);
      if (!dock) return;

      if (placement === 'dock') {
        el.style.top = dock.top + 'px';
        el.style.height = dock.height + 'px';
        return;
      }
      el.style.setProperty('--side-top', dock.top + 'px');
      if (placement === 'rail') {
        el.style.setProperty('--side-height', dock.height + 'px');
      } else {
        const limits = passageLimits(state.height);
        el.style.setProperty('--side-start', (limits.top - y) / zoom + 'px');
        el.style.setProperty('--side-end', (limits.bottom - y) / zoom + 'px');
      }
    };
    const unsubscribe = flow.subscribe((state, prev) => {
      if (state.transform[1] !== prev.transform[1] || state.transform[2] !== prev.transform[2]
        || state.height !== prev.height || state.nodes !== prev.nodes) update();
    });
    const resize = new ResizeObserver(([entry]) => {
      height = entry.borderBoxSize[0].blockSize;
      update();
    });
    resize.observe(host, { box: 'border-box' });
    const drag = new MutationObserver(() => {
      if (translation === host.style.translate) return;
      translation = host.style.translate;
      update();
    });
    drag.observe(host, { attributeFilter: ['style'] });
    update();
    return () => {
      unsubscribe();
      resize.disconnect();
      drag.disconnect();
      el.removeAttribute('data-side-outside');
      if (placement === 'dock') {
        el.style.removeProperty('top');
        el.style.removeProperty('height');
      } else {
        for (const key of ['--side-top', '--side-height', '--side-start', '--side-end']) el.style.removeProperty(key);
      }
    };
  }, [flow, host, panelRef, owner, placement]);
}
