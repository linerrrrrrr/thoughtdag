import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useStoreApi } from '@xyflow/react';
import type { SideChatThread } from '../types';
import type { ChatPassage } from './side-chat-selection';
import { browserZoom, screenToUi, uiRect, uiViewport } from './ui-scale';

type Point = { x: number; y: number };
type Dock = Pick<SideChatThread, 'side' | 'offset'>;
const gap = 12;
export const sideChatWidth = 344;

function placeInReader(panel: HTMLElement, { bounds, column }: ChatPassage, moved?: Point) {
  const viewport = uiViewport();
  const { width, height } = uiRect(panel);
  const left = screenToUi(bounds.left);
  const right = screenToUi(bounds.right);
  const top = screenToUi(bounds.top);
  const bottom = screenToUi(bounds.bottom);
  // Prefer the edge of the reading column, so the rest of the sentence
  // stays readable. Fall back to the selection itself in a wide reader.
  const beside = (start: number, end: number) => end + width + 2 * gap <= viewport.width ? end + gap
    : start >= width + 2 * gap ? start - width - gap : undefined;
  const side = (column && beside(screenToUi(column.left), screenToUi(column.right))) ?? beside(left, right);
  const x = side ?? (left + right - width) / 2;
  const y = side !== undefined ? top - gap : (viewport.height - bottom >= top ? bottom + gap : top - height - gap);
  panel.style.left = Math.max(gap, Math.min(moved?.x ?? x, viewport.width - width - gap)) + 'px';
  panel.style.top = Math.max(gap, Math.min(moved?.y ?? y, viewport.height - height - gap)) + 'px';
}

// Place the sheet in front of canvas controls. Fit on resize, never on every pan.
function fitSheet(panel: HTMLDivElement, canvas: HTMLElement) {
  const sheet = panel.parentElement!;
  const bounds = canvas.getBoundingClientRect();
  sheet.style.setProperty('--side-chat-pane-width', bounds.width + 'px');
  const box = sheet.getBoundingClientRect();
  const scale = box.width / panel.offsetWidth;
  if (!scale) return;
  const x = Math.max(bounds.left + gap, Math.min(box.left, bounds.right - box.width - gap));
  const y = Math.max(bounds.top + 60, Math.min(box.top, bounds.bottom - box.height - gap));
  panel.style.translate = `${(x - box.left) / scale}px ${(y - box.top) / scale}px`;
}

export function useSideChatPosition(ref: RefObject<HTMLDivElement | null>, reader: ChatPassage | undefined,
  nodeId: string, chat: SideChatThread, commit: (dock: Dock) => void) {
  const flow = useStoreApi();
  const moved = useRef<Point | undefined>(undefined);
  const [grab, setGrab] = useState<Point | null>(null);
  const preview = useRef<Dock | null>(null);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const canvas = flow.getState().domNode;
    if (!canvas) return;
    const projection = panel.closest<HTMLElement>('[data-side-chat-projection]');
    const project = ([x, y]: number[]) => {
      if (projection) projection.style.translate = `${x}px ${y}px`;
    };
    if (projection) {
      canvas.setAttribute('data-side-chat-expanded', '');
      project(flow.getState().transform);
    }
    const detach = projection && flow.subscribe((state, previous) => {
      if (state.transform !== previous.transform) project(state.transform);
    });
    const position = () => reader ? placeInReader(panel, reader, moved.current) : fitSheet(panel, canvas);
    position();
    const resize = new ResizeObserver(position);
    resize.observe(panel);
    resize.observe(canvas);
    const unsubscribe = browserZoom.subscribe(position);
    window.addEventListener('resize', position);
    return () => {
      if (projection) canvas.removeAttribute('data-side-chat-expanded');
      detach?.();
      resize.disconnect();
      unsubscribe();
      window.removeEventListener('resize', position);
    };
  }, [reader, ref, flow, chat.offset, chat.side]);

  return {
    dragging: !!grab,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button || !ref.current || (event.target as Element).closest('button, select')) return;
      const box = ref.current.getBoundingClientRect();
      event.currentTarget.setPointerCapture(event.pointerId);
      setGrab({ x: event.clientX - box.left, y: event.clientY - box.top });
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (!grab || !ref.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const point = { x: event.clientX - grab.x, y: event.clientY - grab.y };
      if (reader) {
        moved.current = { x: screenToUi(point.x), y: screenToUi(point.y) };
        placeInReader(ref.current, reader, moved.current);
        return;
      }
      const anchor = ref.current.closest<HTMLElement>('[data-side-chat-side]');
      const { nodeLookup, transform: [x, y, zoom], domNode } = flow.getState();
      const owner = nodeLookup.get(nodeId);
      if (!anchor || !domNode || !owner) return;
      const parent = domNode.getBoundingClientRect();
      const { positionAbsolute: origin } = owner.internals;
      const width = owner.measured.width ?? owner.width ?? 0;
      const height = owner.measured.height ?? owner.height ?? 0;
      const side = (event.clientX - parent.left - x) / zoom < origin.x + width / 2 ? 'left' : 'right';
      const offset = Math.max(6, Math.min(height - 32, Math.round((point.y - parent.top - y) / zoom - origin.y)));
      preview.current = { side, offset };
      anchor.style.translate = `${side === chat.side ? 0 : side === 'left' ? -width : width}px ${origin.y + offset - anchor.offsetTop}px`;
      anchor.dataset.sideChatSide = side;
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      setGrab(null);
      const dock = preview.current;
      preview.current = null;
      const anchor = event.currentTarget.closest<HTMLElement>('[data-side-chat-side]');
      if (!anchor || !dock) return;
      anchor.style.removeProperty('translate');
      anchor.dataset.sideChatSide = chat.side;
      if (dock.side !== chat.side || dock.offset !== chat.offset) commit(dock);
    },
  };
}
