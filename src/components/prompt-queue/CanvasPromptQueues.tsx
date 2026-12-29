import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../../store';
import { addPrompt, beginPromptEdit, deletePrompt, detachPrompt, hidePromptQueue, importPromptFiles, queueScope, reorderPrompts, setQueueEnabled, updatePrompt } from '../../store/prompt-queues';
import { attachmentFileAccept } from '../../lib/attachments';
import { openAttachment } from '../../lib/open-attachment';
import { queueAttachment, queueOwnerBounds, type PromptQueueEntry } from '../../lib/prompt-queue/canvas-data';
import { defaultQueueFirstLineOffset, queueConnectorPath, queueLayout, queueSourcePoint, resolveQueueOrigin, revealQueueTranslation, translateQueueWithOwner, type QueuePoint } from '../../lib/prompt-queue/geometry';
import { canvasNodePositions } from '../../lib/canvas-alignment-scene';
import { useCanvasGeometry } from '../../lib/canvas-geometry-session';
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
type Props = { canvas: RefObject<HTMLDivElement | null>; reveal: QueueReveal | null; revealedSequence: RefObject<number>; disabled: boolean; projectId: string | null };

// React Flow can publish the node before mounting its wrapper on restore.
// Watch only wrapper insertion, never viewport transforms or streamed text.
function useQueueHost(ownerId: string, visible: boolean) {
  const root = useFlowStore(flow => flow.domNode);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const nodes = visible ? root?.querySelector('.react-flow__nodes') : null;
    const bind = () => {
      const node = nodes?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(ownerId)}"]`) ?? null;
      setHost(node);
      return node;
    };
    if (bind() || !nodes) return;
    const observer = new MutationObserver(() => { if (bind()) observer.disconnect(); });
    observer.observe(nodes, { childList: true });
    return () => observer.disconnect();
  }, [root, visible, ownerId]);
  return visible && host?.dataset.id === ownerId && host.isConnected ? host : null;
}

export function CanvasPromptQueues({ canvas, reveal, revealedSequence, disabled, projectId }: Props) {
  const entries = useStore(store => store.queueEntries);
  const moving = useCanvasGeometry(state => state.session?.members);
  const nodes = useStore(state => moving ? state.nodes : undefined);
  const committed = useMemo(() => nodes && canvasNodePositions(nodes), [nodes]);
  const [message, setMessage] = useState('');
  const queues = Object.values(entries).filter(({ state: { document }, dock }) =>
    document.projectId === projectId && !dock.collapsed && document.order.length > 0);
  return <>
    <span className="prompt-queue-live" data-prompt-status data-type-surface="conversation" role="status" aria-live="polite">{message}</span>
    {queues.map(entry => (
      <CanvasPromptQueue key={projectId + ':' + entry.state.document.id} entry={entry} canvas={canvas} reveal={reveal}
        revealedSequence={revealedSequence} disabled={disabled} announce={setMessage}
        committedOwner={moving?.has(entry.state.document.ownerNodeId) ? committed?.get(entry.state.document.ownerNodeId) : undefined} />
    ))}
  </>;
}

export function CanvasPromptQueue({ entry, canvas, reveal, revealedSequence, disabled, announce, committedOwner }: Omit<Props, 'projectId'> & {
  entry: PromptQueueEntry;
  announce: (message: string) => void;
  committedOwner?: QueuePoint;
}) {
  const { state, dock } = entry;
  const scope = queueScope(entry), ownerId = state.document.ownerNodeId;
  const rf = useReactFlow();
  const bounds = useFlowStore(useShallow(flow => {
    const node = flow.nodeLookup.get(ownerId);
    return node && !node.hidden ? queueOwnerBounds(node, node.internals.positionAbsolute) : undefined;
  }));
  // The node wrapper owns both DOM tie-breaking and focus/search opacity.
  // Mount beside the card so its reading viewport cannot clip the dock.
  const host = useQueueHost(ownerId, !!bounds);
  const visible = !!host, width = bounds?.width;
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const previousBoxes = useRef<Map<string, DOMRect> | null>(null);
  const animation = useRef<() => void>(undefined);
  const [readingStyle, setReadingStyle] = useState<PromptQueueReadingStyle>();
  const [focused, setFocused] = useState(false);
  const [metrics, setMetrics] = useState({ railGap: 6, railWidth: 32, firstLineOffset: defaultQueueFirstLineOffset, rowHeight: 48 });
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
    announce: result => announce(t(`promptQueue.${result}`)),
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
    const firstLineOffset = first ? (first.getBoundingClientRect().top - element.getBoundingClientRect().top) / rf.getZoom() + (line || 0) / 2
      : defaultQueueFirstLineOffset;
    const next = { railGap: element.offsetWidth - rail.offsetWidth - column.offsetWidth,
      railWidth: rail.offsetWidth, firstLineOffset, rowHeight: column.offsetHeight };
    if (next.railWidth <= 0 || next.railGap < 0) return;
    setMetrics(current => Object.keys(next).every(key => Math.abs(next[key as keyof typeof next] - current[key as keyof typeof next]) < .1) ? current : next);
  }, [rf]);
  useLayoutEffect(measure, [measure, visible, width, order, draftItems]);

  useLayoutEffect(() => {
    if (!reveal || reveal.queueId !== scope.queueId || revealedSequence.current >= reveal.sequence || !visible || !root.current) return;
    const element = root.current;
    const frame = requestAnimationFrame(() => {
      const surface = canvas.current?.getBoundingClientRect();
      if (!surface || !element.isConnected || revealedSequence.current >= reveal.sequence) return;
      revealedSequence.current = reveal.sequence;
      const panel = document.querySelector('[data-edge-inspector], [data-focus-panel]')?.getBoundingClientRect();
      const viewport = { x: surface.x, y: surface.y, width: panel && panel.left > surface.x ? Math.min(surface.width, panel.left - surface.x) : surface.width, height: surface.height };
      const { delta } = revealQueueTranslation(element.getBoundingClientRect(), viewport);
      if (Math.abs(delta.x) < 1 && Math.abs(delta.y) < 1) return;
      const camera = rf.getViewport();
      void rf.setViewport({ ...camera, x: camera.x + delta.x, y: camera.y + delta.y });
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, reveal, revealedSequence, rf, scope.queueId, visible]);

  if (!bounds || !host || width === undefined) return null;
  // The wrapper supplies the live translation. Saved side docks are relative
  // to the committed position until a move or resize is applied.
  const local = { x: 0, y: 0, width, height: bounds.height };
  const localDock = dock.anchor.side === 'bottom' ? dock
    : { ...dock, rowOrigin: translateQueueWithOwner(dock.rowOrigin, committedOwner ?? bounds, local) };
  const source = queueSourcePoint(local, dock.anchor);
  const origin = resolveQueueOrigin(local, localDock);
  const layout = queueLayout(origin, metrics.rowHeight, { rowWidth: width, ...metrics }, dock.anchor.side);
  const attachments = (id: string) => useStore.getState().queueEntries[scope.queueId]?.state.document.items[id]?.attachments;
  return createPortal(<div data-prompt-queue-layer data-type-surface="canvas-geometry" data-export-omit>
    <svg className="prompt-queue-wire" aria-hidden="true">
      <path d={queueConnectorPath(source, layout.target, dock.anchor.side)} />
    </svg>
    <div ref={layer} className="prompt-queue-position" style={{ left: origin.x, top: origin.y }} data-queue-side={layout.railSide} data-queue-owner={ownerId}
      onFocusCapture={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      <PromptQueue items={items} nodeWidth={width} enabled={state.runtime.enabled} readOnly={disabled} railSide={layout.railSide}
        lockedItemIds={locked} containerRef={root} listRef={list}
        listDragging={drag.active} listPointerHandlers={drag.pointerHandlers}
        onSizeChange={measure} fileAccept={attachmentFileAccept()} onEnabledChange={enabled => setQueueEnabled(scope, enabled)}
        onAdd={() => addPrompt(scope)} onEditStart={() => beginPromptEdit(scope)} onDelete={id => deletePrompt(scope, id)}
        onTextChange={(id, text) => updatePrompt(scope, id, { text })} onModeChange={(id, mode) => updatePrompt(scope, id, { mode })}
        onImportFiles={(id, files) => { void importPromptFiles(scope, id, files); }}
        resolveAttachment={ref => queueAttachment(ref, useStore.getState().queueResources)}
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
  </div>, host);
}
