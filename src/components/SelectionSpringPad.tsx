import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { useT } from '../i18n';
import { canvasHistoryCommand } from '../lib/canvas-shortcuts';
import { RESIZE_HIT_SIZE, RESIZE_TARGET_GAP } from '../lib/resize-controls';
import { avoidSelectionEdges, placeSelectionPad, useSelectionPadObstacles } from '../lib/selection-pad-placement';
import { createSizePadMotion, padCenter } from '../lib/selection-size-pad';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import './SelectionSpringPad.css';

type Point = { x: number; y: number };
type ScreenRect = { left: number; top: number; width: number; height: number };
type Props = {
  pane: HTMLElement;
  screen: ScreenRect;
  zoom: number;
  members: readonly ScreenRect[];
  paneWidth: number;
  paneHeight: number;
  onStart: () => boolean;
  onStep: (dx: number, dy: number, direction: Point) => void;
  onFinish: (cancel: boolean) => void;
  onNudge: (dx: number, dy: number) => void;
  status: string;
};

const padSize = 64;
const inset = 6;
const cornerRadius = RESIZE_HIT_SIZE / 2;
const clearance = cornerRadius + RESIZE_TARGET_GAP;
const clamp = (value: number, max: number) => Math.max(inset, Math.min(value, max - padSize - inset));

export default function SelectionSpringPad({ pane, screen, zoom, members, paneWidth, paneHeight, onStart, onStep, onFinish, onNudge, status }: Props) {
  const t = useT();
  const statusId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ pointerId: number; motion: ReturnType<typeof createSizePadMotion> } | null>(null);
  const callbacks = useRef({ onStep, onFinish });
  useLayoutEffect(() => { callbacks.current = { onStep, onFinish }; }, [onStep, onFinish]);
  const [anchor, setAnchor] = useState<Point | null>(null);
  const [point, setPoint] = useState(padCenter);
  const [focused, setFocused] = useState(false);
  const obstacles = useSelectionPadObstacles(pane);
  const right = screen.left + screen.width, bottom = screen.top + screen.height;
  const position = anchor ?? avoidSelectionEdges(placeSelectionPad({
    x: clamp(right - padSize, paneWidth),
    y: clamp(bottom + clearance + padSize <= paneHeight ? bottom + clearance : bottom - padSize - clearance, paneHeight),
  }, paneWidth, paneHeight, padSize, RESIZE_TARGET_GAP, [...obstacles, {
    left: right - cornerRadius, right: right + cornerRadius, top: bottom - cornerRadius, bottom: bottom + cornerRadius,
  }]), paneWidth, paneHeight, padSize, RESIZE_TARGET_GAP, obstacles, screen, members);

  const finish = useCallback((cancel = false, flush = true) => {
    const drag = gesture.current;
    gesture.current = null;
    if (drag) {
      if (!cancel && flush) drag.motion.flush();
      drag.motion.stop();
      if (button.current?.hasPointerCapture(drag.pointerId)) button.current.releasePointerCapture(drag.pointerId);
      callbacks.current.onFinish(cancel);
    }
    setAnchor(null);
    setPoint(padCenter);
  }, []);

  useDismissableLayer({ open: anchor !== null, refs: [button], priority: 11,
    dismissOnOutside: false, restoreFocus: false, onDismiss: () => finish(true) });
  useLayoutEffect(() => {
    const blur = () => finish();
    const visibility = () => { if (document.hidden) finish(); };
    const history = (event: KeyboardEvent) => {
      // The normal canvas shortcut can undo the entire hold once it has settled.
      if (gesture.current && !event.isComposing && event.keyCode !== 229 && canvasHistoryCommand(event)) finish();
    };
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('keydown', history, true);
    return () => {
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('keydown', history, true);
      if (gesture.current) finish(false, false);
    };
  }, [finish]);
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || gesture.current) return;
    event.stopPropagation();
    if (!onStart()) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const motion = createSizePadMotion(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY,
      (dx, dy, direction) => callbacks.current.onStep(dx, dy, direction));
    gesture.current = { pointerId: event.pointerId, motion };
    setAnchor(position);
    setPoint(motion.point(event.clientX, event.clientY));
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    finish(cancel);
  };

  if (!anchor && (right <= 0 || bottom <= 0 || screen.left >= paneWidth || screen.top >= paneHeight)) return null;
  return <>
    <button ref={button} type="button" className="selection-size-pad nodrag nopan" data-selection-size-pad data-type-surface="canvas-screen-tools" data-pad-style="cross"
      aria-label={t('selection.sizePad')} aria-describedby={statusId} data-tooltip="" data-pad-axis={point.axis}
      data-pad-active={anchor ? true : undefined} data-cursor={anchor ? 'dragging' : 'crosshair'}
      style={{ left: (position.x - screen.left) / zoom, top: (position.y - screen.top) / zoom, width: padSize, height: padSize,
        '--pad-scale': 1 / zoom,
        '--pad-x': `${point.x * 100}%`, '--pad-y': `${point.y * 100}%` } as CSSProperties}
      onPointerDown={start} onPointerMove={event => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        setPoint(gesture.current.motion.point(event.clientX, event.clientY));
      }}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)}
      onLostPointerCapture={event => release(event, true)}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); finish(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const x = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        const y = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
        if (!x && !y) return;
        event.preventDefault(); event.stopPropagation();
        if (gesture.current) return;
        const step = event.shiftKey ? 10 : 1;
        onNudge(x * step, y * step);
        setPoint({ x: 0.5 + x * 0.25, y: 0.5 + y * 0.25, axis: x ? 'x' : 'y' });
      }}
      onKeyUp={event => { if (!gesture.current && event.key.startsWith('Arrow')) setPoint(padCenter); }}>
      <span className="selection-size-pad-grid" aria-hidden="true"><span className="selection-size-pad-thumb" /></span>
    </button>
    <output id={statusId} className="sr-only" data-selection-size-status data-type-surface="canvas-screen-tools"
      aria-live="polite" aria-atomic="true">{focused && !anchor ? status : ''}</output>
  </>;
}
