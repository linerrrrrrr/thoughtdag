import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';

const min = 256, max = 960;
const limit = (n: number) => Math.max(min, Math.min(max, n));
type Drag = { pointer: number; x: number; start: number; zoom: number; next?: number };

export function SideChatWidth({ owner, host, saved, reading }: { owner: string; host: HTMLElement; saved?: number; reading?: boolean }) {
  const t = useT();
  const flow = useReactFlow();
  const bar = useRef<HTMLDivElement>(null);
  const gesture = useRef<Drag | null>(null);
  const [active, setActive] = useState(false);
  const [width, setWidth] = useState(320);

  // The rail and the dock resolve this same length against the live node box.
  function paint(value?: number) {
    if (value == null || !Number.isFinite(value)) host.style.removeProperty('--side-custom-width');
    else host.style.setProperty('--side-custom-width', limit(value) + 'px');
  }
  function save(value?: number) {
    const next = value == null ? undefined : limit(value);
    paint(next);
    if (next === saved) return;
    const state = useStore.getState();
    state.pushHistory();
    state.setNodes(state.nodes.map(n => n.id === owner ? { ...n, data: { ...n.data, sideChatWidth: next } } : n));
    state.pushHistory();
  }
  function finish(commit: boolean, pointer?: number) {
    const drag = gesture.current;
    if (!drag || (pointer !== undefined && drag.pointer !== pointer)) return;
    gesture.current = null;
    if (bar.current?.hasPointerCapture(drag.pointer)) bar.current.releasePointerCapture(drag.pointer);
    if (commit && drag.next != null) save(drag.next);
    else paint(saved);
    setActive(false);
  }
  useDismissableLayer({ open: active, priority: 30, refs: [bar], restoreFocus: false, dismissOnOutside: false, onDismiss: () => finish(false) });
  useLayoutEffect(() => {
    const dock = bar.current?.parentElement;
    if (!dock) return;
    if (Number.isFinite(saved)) host.style.setProperty('--side-custom-width', limit(saved!) + 'px');
    const read = () => setWidth(dock.offsetWidth);
    const ro = new ResizeObserver(read);
    ro.observe(dock);
    read();
    return () => { ro.disconnect(); host.style.removeProperty('--side-custom-width'); };
  }, [host, saved]);
  useLayoutEffect(() => {
    if (!active) return;
    const cancel = () => finish(false);
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  });

  function move(event: PointerEvent) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.pointer) return;
    const delta = drag.x - event.clientX;
    if (drag.next == null && Math.abs(delta) < 2) return;
    drag.next = limit(drag.start + Math.round(delta / drag.zoom));
    paint(drag.next);
  }
  return <div role="separator" aria-label={t(reading ? 'sideChat.resizePanels' : 'sideChat.resize')} aria-description={t('sideChat.resizeHint')}
    tabIndex={0} aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    ref={bar} data-side-width="" data-active={active || undefined} data-cursor="resize-width"
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary || gesture.current) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      gesture.current = { pointer: e.pointerId, x: e.clientX, start: width, zoom: flow.getZoom() };
      setActive(true);
    }}
    onPointerMove={move} onPointerUp={e => { move(e); finish(true, e.pointerId); }}
    onPointerCancel={e => finish(false, e.pointerId)} onLostPointerCapture={e => finish(false, e.pointerId)}
    onDoubleClick={e => { e.stopPropagation(); save(); }}
    onKeyDown={e => {
      if (gesture.current || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      save(e.key === 'Home' ? undefined : e.key === 'End' ? max : width + (e.key === 'ArrowLeft' ? 1 : -1) * (e.shiftKey ? 10 : 1));
    }} />;
}
