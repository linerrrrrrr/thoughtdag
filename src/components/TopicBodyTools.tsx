import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, NotebookPen, PanelBottomClose, PanelRightClose } from 'lucide-react';
import { useT } from '../i18n';
import { useStore } from '../store';
import { PANEL_MIN_WINDOW_WIDTH } from '../lib/constants';
import { uiRect, uiScale } from '../lib/ui-scale';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { captureEditorResizeEscape, focusTopicEditor } from '../lib/office-embedded';
import { TopicActionBar } from './MindMapToolbar';

const defaultWidth = 414;
const minWidth = 376;
const canvasReserve = 456;

function placement(workspace: HTMLElement) {
  const reader = workspace.querySelector(':scope > :is([data-reader-docked], [data-reader-strip])');
  const width = uiRect(workspace).width;
  const available = width - (reader ? uiRect(reader).width : 0);
  const bottom = width < PANEL_MIN_WINDOW_WIDTH || available < minWidth + canvasReserve ||
    !!workspace.querySelector(':scope > :is([data-focus-panel], [data-hidden-reading-panel])');
  return { bottom, max: Math.max(minWidth, Math.min(720, Math.floor(available - canvasReserve))) };
}

/** The native editor owns every command. The surrounding controls only manage
 * its workspace, leaving the frame and the current text selection mounted. */
export function TopicBodyTools({ id, canvas, workspace, boundary, disabled, finish }: {
  id: string;
  canvas: HTMLElement;
  workspace: HTMLElement;
  boundary: RefObject<HTMLElement | null>;
  disabled: boolean;
  finish: () => void;
}) {
  const t = useT();
  const name = useStore(s => s.nodes.find(n => n.id === id)?.data.question);
  const [collapsed, setCollapsed] = useState(false);
  const [{ bottom, max }, setPlacement] = useState(() => placement(workspace));
  const [preferred, setWidth] = useState(defaultWidth);
  const width = Math.min(max, preferred);
  const handle = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ pointer: number; start: number; width: number; previous: number }>();
  const cancelDrag = useCallback(() => {
    if (drag) {
      setWidth(drag.previous);
      if (handle.current?.hasPointerCapture(drag.pointer)) handle.current.releasePointerCapture(drag.pointer);
      setDrag(undefined);
    }
  }, [drag]);
  useDismissableLayer({ refs: [handle], open: !!drag, dismissOnOutside: false, onDismiss: cancelDrag, restoreFocus: false });
  useLayoutEffect(() => {
    if (drag) return captureEditorResizeEscape(cancelDrag);
  }, [drag, cancelDrag]);
  useLayoutEffect(() => {
    const measure = () => {
      const next = placement(workspace);
      setPlacement(old => old.bottom === next.bottom && old.max === next.max ? old : next);
    };
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(workspace);
      const reader = workspace.querySelector(':scope > :is([data-reader-docked], [data-reader-strip])');
      if (reader) sizes.observe(reader);
      measure();
    };
    const changes = new MutationObserver(watch);
    changes.observe(workspace, { childList: true });
    watch();
    window.addEventListener('resize', measure);
    return () => { sizes.disconnect(); changes.disconnect(); window.removeEventListener('resize', measure); };
  }, [workspace]);
  useLayoutEffect(() => {
    // Set the pane inset before the shared column observer measures removal.
    if (collapsed || !bottom) return;
    workspace.setAttribute('data-topic-tools-bottom', '');
    return () => workspace.removeAttribute('data-topic-tools-bottom');
  }, [workspace, collapsed, bottom]);
  const toggle = () => {
    setCollapsed(value => !value);
    focusTopicEditor(workspace.querySelector<HTMLIFrameElement>('[data-topic-office-stage] iframe'));
  };
  const done = <button type="button" data-button="primary" data-topic-done aria-label={t('common.done')}
    data-tooltip={t('common.done') + ' · Ctrl + Enter'} disabled={disabled} onClick={finish}>
    <Check size={17} />{t('common.done')}</button>;
  const Close = bottom ? PanelBottomClose : PanelRightClose;
  if (collapsed) return <TopicActionBar root={canvas} id={id}>
    <section ref={boundary} data-topic-tools-mini data-office-host
      onMouseDown={e => e.preventDefault()}>
      <button type="button" onClick={toggle} aria-expanded={false} disabled={disabled}>
        <NotebookPen size={17} />{t('map.bodyTools')}</button>{done}
    </section>
  </TopicActionBar>;
  return createPortal(<aside ref={boundary} data-topic-tools data-bottom={bottom || undefined} data-office-host
    data-type-surface="reading" data-export-omit="edit" data-selection-menu
    aria-label={t('map.bodyTools')} className="nodrag nopan nowheel text-control"
    style={{ width: bottom ? undefined : width }}
    onDoubleClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    {!bottom && <div ref={handle} role="separator" aria-orientation="vertical" aria-label={t('map.resizeTools')}
      aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={max} data-cursor="resize-column"
      tabIndex={0} data-topic-divider data-dragging={!!drag || undefined}
      onDoubleClick={() => setWidth(defaultWidth)}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || disabled) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ pointer: event.pointerId, start: event.clientX, width, previous: preferred });
      }}
      onPointerMove={event => {
        if (drag?.pointer !== event.pointerId) return;
        const value = Math.round(drag.width + (drag.start - event.clientX) / uiScale());
        setWidth(Math.min(max, Math.max(minWidth, value)));
      }}
      onLostPointerCapture={() => setDrag(undefined)} onPointerCancel={cancelDrag}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const step = event.shiftKey ? 32 : 8;
        setWidth(event.key === 'Home' ? defaultWidth : event.key === 'End' ? max :
          Math.min(max, Math.max(minWidth, width + (event.key === 'ArrowLeft' ? step : -step))));
      }} />}
    <header>
      <NotebookPen size={20} aria-hidden="true" />
      <h3 className="text-title font-semibold truncate" data-tooltip={name || t('map.bodyTools')} data-tooltip-overflow>{name || t('map.bodyTools')}</h3>
      <button type="button" disabled={disabled} aria-label={t('map.hideTools')} data-tooltip={t('map.hideTools')}
        aria-expanded={true} onClick={toggle}><Close size={18} /></button>
      {done}
    </header>
    <div data-topic-command-area />
  </aside>, workspace);
}
