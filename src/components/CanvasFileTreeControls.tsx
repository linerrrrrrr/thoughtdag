import { useRef, useState, type PointerEvent } from 'react';
import { FoldVertical, Minus, Plus, UnfoldVertical } from 'lucide-react';
import { fmt, useT } from '../i18n';
import type { TreeDepthChange } from '../lib/canvas-files-depth';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { isImeComposing } from '../utils';

type Props = { depth: number; change: (command: TreeDepthChange) => void };
type Drag = { pointer: number; limit: number; level: number };

export default function CanvasFileTreeControls({ depth, change }: Props) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const rail = useRef<HTMLSpanElement>(null);
  // A deep branch can be closed and reopened without shrinking the scale.
  const [ceiling, setCeiling] = useState(5);
  if (depth > ceiling) setCeiling(depth);
  const [drag, setDrag] = useState<Drag>();
  const max = drag?.limit ?? Math.max(depth, ceiling);
  const value = drag?.level ?? depth;
  const hint = value ? fmt(t('folder.showLevel'), { n: value }) : t('folder.rootsOnly');

  function cancel() {
    if (drag && input.current?.hasPointerCapture(drag.pointer)) input.current.releasePointerCapture(drag.pointer);
    setDrag(undefined);
  }
  useDismissableLayer({ open: !!drag, refs: [input], onDismiss: cancel });

  function levelAt(x: number) {
    const bounds = rail.current!.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (x - bounds.left) / bounds.width)) * max);
  }
  function start(event: PointerEvent<HTMLInputElement>) {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ pointer: event.pointerId, level: levelAt(event.clientX), limit: max });
  }

  return <div className="canvas-tree-controls">
    <div className="canvas-tree-steps">
      <button type="button" data-button="quiet" data-icon-only data-tree-step="collapse"
        aria-label={t('folder.collapseStep')} onClick={() => change({ expand: false, level: 'step' })}>
        <Minus size={16} aria-hidden /></button>
      <div className="canvas-tree-slider">
        <span ref={rail} className="canvas-tree-rail" aria-hidden>
          <span style={{ width: (value / max * 100) + '%' }} />
        </span>
        <input type="range" min={0} max={max} step={1} value={value} ref={input} data-tree-slider
          data-cursor={drag ? 'dragging' : 'draggable'} aria-label={t('folder.treeDepth')} aria-valuetext={hint}
          data-tooltip={drag ? '' : hint} data-tooltip-above
          onPointerDown={start}
          onPointerMove={event => {
            if (drag?.pointer !== event.pointerId) return;
            const level = levelAt(event.clientX);
            if (drag.level !== level) setDrag({ ...drag, level });
          }}
          onPointerUp={event => {
            if (drag?.pointer !== event.pointerId) return;
            const level = levelAt(event.clientX);
            cancel();
            change({ level });
          }}
          onPointerCancel={cancel} onLostPointerCapture={cancel}
          onKeyDown={event => {
            if (isImeComposing(event) || event.key === 'Escape') return;
            event.stopPropagation();
            if (drag) event.preventDefault();
          }}
          onChange={event => { if (!drag) change({ level: event.currentTarget.valueAsNumber }); }} />
        {drag && <span className="tdag-tooltip" aria-hidden>{hint}</span>}
      </div>
      <button type="button" data-button="quiet" data-icon-only data-tree-step="expand"
        aria-label={t('folder.expandStep')} onClick={() => change({ expand: true, level: 'step' })}>
        <Plus size={16} aria-hidden /></button>
    </div>
    <div className="canvas-tree-all">
      <button type="button" data-button="quiet" data-icon-only data-tree-depth="expand"
        aria-label={t('folder.expandAll')} onClick={() => change({ expand: true, level: 'all' })}>
        <UnfoldVertical size={16} aria-hidden /></button>
      <button type="button" data-button="quiet" data-icon-only data-tree-depth="collapse"
        aria-label={t('folder.collapseAll')} onClick={() => change({ expand: false, level: 'all' })}>
        <FoldVertical size={16} aria-hidden /></button>
    </div>
  </div>;
}
