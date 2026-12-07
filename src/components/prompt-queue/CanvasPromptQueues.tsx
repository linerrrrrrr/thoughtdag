import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useReactFlow, useStore as useFlowStore, ViewportPortal } from '@xyflow/react';
import { useStore } from '../../store';
import { addPrompt, beginPromptEdit, deletePrompt, detachPrompt, hidePromptQueue, importPromptFiles, queueScope, reorderPrompts, setQueueEnabled, updatePrompt } from '../../store/prompt-queues';
import { attachmentFileAccept } from '../../lib/attachments';
import { openAttachment } from '../../lib/open-attachment';
import { queueAttachment, type PromptQueueEntry } from '../../lib/prompt-queue/canvas-data';
import { pixelDimension } from '../../lib/node-content-height';
import { queueConnectorPath, queueLayout, queueSourcePoint, revealQueueTranslation, type QueuePoint, type QueueRect } from '../../lib/prompt-queue/geometry';
import { selectQueueItems, lockedPromptIds } from '../../lib/prompt-queue/model';
import { animateQueueReorder, captureQueueRows } from '../../lib/prompt-queue/motion';
import { usePromptQueueDrag } from '../../lib/prompt-queue/use-prompt-queue-drag';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useT } from '../../i18n';
import { PromptQueue } from './PromptQueue';
import { PromptQueueDragPreview, type PromptQueueReadingStyle } from './PromptQueueDragPreview';

export interface QueueReveal {
  queueId: string;
  sequence: number;
}
type Props = { canvas: RefObject<HTMLDivElement | null>; reveal: QueueReveal | null; disabled: boolean; projectId: string | null };

export function CanvasPromptQueues({ canvas, reveal, disabled, projectId }: Props) {
  const entries = useStore(store => store.queueEntries);
  const queues = Object.values(entries);
  if (!queues.length) return null;
  return <ViewportPortal><div data-prompt-queue-layer data-type-surface="canvas-geometry">{queues.map(entry => {
    const scope = queueScope(entry);
    return scope.projectId === projectId && !entry.dock.collapsed
      ? <CanvasPromptQueue key={scope.projectId + ':' + scope.queueId} entry={entry} canvas={canvas} reveal={reveal} disabled={disabled} />
      : null;
  })}</div></ViewportPortal>;
}

export function CanvasPromptQueue({ entry, canvas, reveal, disabled }: Omit<Props, 'projectId'> & { entry: PromptQueueEntry }) {
  const { state, dock } = entry;
  const scope = queueScope(entry), ownerId = state.document.ownerNodeId;
  const rf = useReactFlow();
  const position = useFlowStore(flow => flow.nodeLookup.get(ownerId)?.internals.positionAbsolute);
  const visible = useFlowStore(flow => {
    const node = flow.nodeLookup.get(ownerId);
    return !!node && !node.hidden;
  });
  const width = useFlowStore(flow => {
    const node = flow.nodeLookup.get(ownerId);
    return node?.width ?? pixelDimension(node?.style?.width) ?? node?.measured?.width ?? 560;
  });
  const height = useFlowStore(flow => {
    const node = flow.nodeLookup.get(ownerId);
    return node?.measured?.height ?? node?.height ?? 240;
  });
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const previousBoxes = useRef<Map<string, DOMRect> | null>(null);
  const animation = useRef<() => void>(undefined);
  const revealed = useRef(-1);
  const [readingStyle, setReadingStyle] = useState<PromptQueueReadingStyle>();
  const [focusId, setFocusId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [message, setMessage] = useState('');
  const [metrics, setMetrics] = useState({ railGap: 6, railWidth: 32, firstLineOffset: 24, rowHeight: 48 });
  const { items: draftItems, order } = state.document;
  const items = useMemo(() => selectQueueItems(state), [state]);
  const locked = lockedPromptIds(state);

  useDismissableLayer({ open: focused && visible && !disabled, refs: [layer], dismissOnOutside: false,
    onDismiss: () => hidePromptQueue(scope) });
  const register = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) rows.current.set(id, element);
    else rows.current.delete(id);
  }, []);
  const capture = useCallback(() => {
    previousBoxes.current = captureQueueRows(rows.current);
  }, []);
  const drag = usePromptQueueDrag({
    items, scopeId: scope.projectId + '/' + scope.queueId, listRef: list, disabled: disabled || !visible,
    screenToFlowPosition: (point: QueuePoint) => rf.screenToFlowPosition(point, { snapToGrid: false }),
    onBeforeDrag: id => {
      if (locked.has(id)) return false;
      beginPromptEdit(scope);
      const row = rows.current.get(id);
      if (row) {
        const computed = getComputedStyle(row);
        const vars = ['--text-meta', '--text-control', '--text-body', '--text-body--line-height',
          '--text-meta--line-height', '--text-control--line-height'];
        setReadingStyle({ fontFamily: computed.fontFamily,
          ...Object.fromEntries(vars.map(name => [name, computed.getPropertyValue(name)])) });
      }
      return true;
    },
    beforeOrderChange: capture,
    onReorder: ids => reorderPrompts(scope, ids),
    onDetach: (id, point) => detachPrompt(scope, id, point),
    canDetachAt: point => {
      const element = document.elementFromPoint(point.x, point.y);
      return !!element && !!canvas.current?.contains(element) && element.matches('.react-flow__pane');
    },
    announce: result => setMessage(t(`promptQueue.${result}`)),
  });
  const registerDragRow = drag.registerRow;
  const registerRow = useCallback((id: string, element: HTMLDivElement | null) => {
    register(id, element);
    registerDragRow(id, element);
  }, [register, registerDragRow]);
  useLayoutEffect(() => {
    if (!previousBoxes.current) return;
    animation.current?.();
    animation.current = animateQueueReorder(previousBoxes.current, rows.current, rf.getZoom());
    previousBoxes.current = null;
  }, [drag.previewOrder, order, rf]);
  useLayoutEffect(() => () => animation.current?.(), []);

  const measure = useCallback(() => {
    const element = root.current, column = list.current;
    const rail = element?.querySelector<HTMLElement>('.prompt-queue-rail');
    if (!element || !column || !rail) return;
    const first = column.querySelector<HTMLTextAreaElement>('textarea');
    const line = first ? Number.parseFloat(getComputedStyle(first).lineHeight) : 0;
    const firstLineOffset = first ? (first.getBoundingClientRect().top - element.getBoundingClientRect().top) / rf.getZoom() + (line || 0) / 2 : 24;
    const next = { railGap: element.offsetWidth - rail.offsetWidth - column.offsetWidth,
      railWidth: rail.offsetWidth, firstLineOffset, rowHeight: column.offsetHeight };
    if (next.railWidth <= 0 || next.railGap < 0) return;
    setMetrics(current => Object.keys(next).every(key => Math.abs(next[key as keyof typeof next] - current[key as keyof typeof next]) < .1) ? current : next);
  }, [rf]);
  useLayoutEffect(measure, [measure, width, order, draftItems]);

  useLayoutEffect(() => {
    if (!reveal || reveal.queueId !== scope.queueId || revealed.current === reveal.sequence || !visible || !root.current) return;
    revealed.current = reveal.sequence;
    const element = root.current;
    const frame = requestAnimationFrame(() => {
      const surface = canvas.current?.getBoundingClientRect();
      if (!surface || !element.isConnected) return;
      const panel = document.querySelector('[data-edge-inspector], [data-focus-panel]')?.getBoundingClientRect();
      const viewport = { x: surface.x, y: surface.y, width: panel && panel.left > surface.x ? Math.min(surface.width, panel.left - surface.x) : surface.width, height: surface.height };
      const { delta } = revealQueueTranslation(element.getBoundingClientRect(), viewport);
      if (Math.abs(delta.x) < 1 && Math.abs(delta.y) < 1) return;
      const camera = rf.getViewport();
      void rf.setViewport({ ...camera, x: camera.x + delta.x, y: camera.y + delta.y });
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, reveal, rf, scope.queueId, visible]);

  if (!visible || !position || width <= 0) return null;
  const bounds: QueueRect = { ...position, width, height };
  const source = queueSourcePoint(bounds, { ...dock.anchor, offsetY: Math.min(dock.anchor.offsetY, height) });
  const origin = dock.anchor.side === 'left' ? { ...dock.rowOrigin, x: Math.min(dock.rowOrigin.x, position.x - width - 20) }
    : dock.anchor.side === 'right' ? { ...dock.rowOrigin, x: Math.max(dock.rowOrigin.x, position.x + width + 20) }
      : { x: position.x, y: Math.max(dock.rowOrigin.y, position.y + height + 20) };
  const layout = queueLayout(origin, metrics.rowHeight, { rowWidth: width, ...metrics }, dock.anchor.side);
  const add = () => {
    const id = addPrompt(scope);
    if (id) setFocusId(id);
  };
  const attachments = (id: string) => useStore.getState().queueEntries[scope.queueId]?.state.document.items[id]?.attachments;
  return <>
    <svg className="prompt-queue-wire" aria-hidden="true">
      <path d={queueConnectorPath(source, layout.target, dock.anchor.side)} />
    </svg>
    <div ref={layer} className="prompt-queue-position" style={{ left: origin.x, top: origin.y }} data-queue-side={layout.railSide}
      onFocusCapture={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      <PromptQueue items={items} nodeWidth={width} enabled={state.runtime.enabled} readOnly={disabled} railSide={layout.railSide}
        lockedItemIds={locked} containerRef={root} listRef={list} focusItemId={focusId} liveMessage={message}
        listDragging={drag.active} listPointerHandlers={drag.pointerHandlers}
        onSizeChange={measure} fileAccept={attachmentFileAccept()} onEnabledChange={enabled => setQueueEnabled(scope, enabled)}
        onAdd={add} onEditStart={() => beginPromptEdit(scope)} onDelete={id => deletePrompt(scope, id)}
        onTextChange={(id, text) => updatePrompt(scope, id, { text })} onModeChange={(id, mode) => updatePrompt(scope, id, { mode })}
        onImportFiles={(id, files) => { void importPromptFiles(scope, id, files); }}
        onPreviewAttachment={(id, attachmentId) => {
          const ref = attachments(id)?.find(file => file.id === attachmentId);
          if (ref) openAttachment({ kind: 'snapshot', snapshotKey: 'queue:' + ref.resourceRevision, ownerNodeId: ownerId, originNodeId: ownerId },
            queueAttachment(ref, useStore.getState().queueResources));
        }}
        onRemoveAttachment={(id, attachmentId) => updatePrompt(scope, id, { attachments: attachments(id)?.filter(file => file.id !== attachmentId) })}
        rowDragProps={drag.rowDragProps} registerRow={registerRow} previewOrder={drag.previewOrder} hiddenPlaceholderId={drag.hiddenPlaceholderId} />
    </div>
    <PromptQueueDragPreview preview={drag.dragPreview} item={items.find(item => item.id === drag.dragPreview?.itemId)}
      readingStyle={readingStyle} nodeWidth={width} />
  </>;
}
