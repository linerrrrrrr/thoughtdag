import { useLayoutEffect } from 'react';
import { useStoreApi } from '@xyflow/react';
import { conversationMinHeight } from '../../lib/node-content-height';
import type { SideView } from './side-chat-view';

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

// Only the open conversation tracks the camera. Keep the limits in the
// owner's coordinate space so the dock, switches and popup share one scale.
export function useSideViewport(host: HTMLElement, view: SideView) {
  const flow = useStoreApi();
  useLayoutEffect(() => {
    const canvas = host.closest('.react-flow');
    if (!canvas) return;
    const popup = view.mode === 'passage' || !!view.child;
    let height = host.offsetHeight;
    let translation = host.style.translate;
    const update = () => {
      const state = flow.getState();
      const node = state.nodeLookup.get(view.owner);
      const [, pan, zoom] = state.transform;
      if (!node || !height || !state.height || !zoom) return;
      // A group drag temporarily translates the DOM before committing positions.
      const y = translation ? host.getBoundingClientRect().top - canvas.getBoundingClientRect().top
        : pan + node.internals.positionAbsolute.y * zoom;
      const dock = dockSpan(height, -y / zoom, (state.height - y) / zoom);
      host.toggleAttribute('data-side-outside', !dock);
      if (!dock) return;

      host.style.setProperty('--side-top', dock.top + 'px');
      host.style.setProperty('--side-height', dock.height + 'px');
      if (popup) {
        const limits = passageLimits(state.height);
        host.style.setProperty('--side-start', (limits.top - y) / zoom + 'px');
        host.style.setProperty('--side-end', (limits.bottom - y) / zoom + 'px');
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
      host.removeAttribute('data-side-outside');
      for (const key of ['--side-top', '--side-height', '--side-start', '--side-end']) host.style.removeProperty(key);
    };
  }, [flow, host, view]);
}
