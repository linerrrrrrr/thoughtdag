import { useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type RefObject } from 'react';
import { Pause, Play, Plus } from 'lucide-react';
import { useT } from '../../i18n';
import type { AttachmentRef, PromptItem } from '../../lib/prompt-queue/types';
import { PromptQueueRow, type PromptQueueRowProps, type PromptRowDragProps } from './PromptQueueRow';
import './PromptQueue.css';

export interface PromptQueueProps<A extends AttachmentRef = AttachmentRef> extends Pick<PromptQueueRowProps<A>,
  'fileAccept' | 'onEditStart' | 'onTextChange' | 'onModeChange' | 'onImportFiles' | 'onPreviewAttachment' | 'resolveAttachment' | 'onRemoveAttachment'> {
  items: readonly PromptItem<A>[];
  /** Logical canvas width: the row itself is W; the rail is additional width. */
  nodeWidth: number;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onAdd: () => string | null;
  onDelete?: (id: string) => boolean;
  readOnly?: boolean;
  lockedItemIds?: ReadonlySet<string>;
  railSide?: 'left' | 'right';
  modeSurface?: boolean;
  rowDragProps?: (item: PromptItem<A>) => PromptRowDragProps;
  registerRow?: (id: string, element: HTMLDivElement | null) => void;
  /** Keep the captured source ID present until pointer release. */
  previewOrder?: readonly string[] | null;
  hiddenPlaceholderId?: string | null;
  listRef?: RefObject<HTMLDivElement | null>;
  listDragging?: boolean;
  listPointerHandlers?: Pick<HTMLAttributes<HTMLDivElement>, 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture'>;
  containerRef?: RefObject<HTMLDivElement | null>;
  onSizeChange?: () => void;
  className?: string;
  style?: CSSProperties;
}

/** No execution API/store: every action is delegated to one model/controller. */
export function PromptQueue<A extends AttachmentRef = AttachmentRef>({
  items, nodeWidth, enabled, onEnabledChange, onAdd, onDelete, readOnly = false, lockedItemIds, railSide = 'right', modeSurface = false,
  rowDragProps, registerRow, previewOrder, hiddenPlaceholderId, listRef, listDragging, listPointerHandlers, containerRef, onSizeChange,
  className = '', style, ...rowCallbacks
}: PromptQueueProps<A>) {
  const t = useT(), ownContainer = useRef<HTMLDivElement>(null), ownList = useRef<HTMLDivElement>(null);
  const root = containerRef ?? ownContainer, list = listRef ?? ownList;
  const addButton = useRef<HTMLButtonElement>(null);
  const [addedItemId, setAddedItemId] = useState<string | null>(null);
  const notifySize = useRef(onSizeChange), lastSize = useRef({ width: -1, height: -1 });
  const focusedRequest = useRef<string | null>(null);
  useLayoutEffect(() => { notifySize.current = onSizeChange; });
  const byId = new Map(items.map(item => [item.id, item]));
  const ordered = previewOrder ? previewOrder.flatMap(id => { const item = byId.get(id); return item ? [item] : []; }) : items;
  const canRun = items.some(item => item.text.trim() || item.attachments.length);
  const runLabel = t(enabled ? 'promptQueue.pause' : 'promptQueue.run');
  const removeRow = (id: string) => {
    const index = ordered.findIndex(item => item.id === id);
    const handles = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('.prompt-queue-grip') ?? []);
    const neighbor = handles.slice(index + 1).find(handle => !handle.disabled)
      ?? handles.slice(0, index).reverse().find(handle => !handle.disabled);
    if (onDelete?.(id)) (neighbor ?? addButton.current)?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (lastSize.current.width === element.offsetWidth && lastSize.current.height === element.offsetHeight) return;
      lastSize.current = { width: element.offsetWidth, height: element.offsetHeight }; notifySize.current?.();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  useLayoutEffect(() => {
    if (!addedItemId || focusedRequest.current === addedItemId) return;
    for (const element of list.current?.querySelectorAll<HTMLDivElement>('[data-prompt-row]') ?? []) {
      if (element.dataset.promptRow !== addedItemId) continue;
      const field = element.querySelector<HTMLTextAreaElement>('textarea');
      if (field) { focusedRequest.current = addedItemId; field.focus({ preventScroll: true }); }
    }
  }, [addedItemId, items.length, list]);

  return <div ref={root} className={`prompt-queue nodrag nopan nowheel ${className}`.trim()}
    data-prompt-queue data-rail-side={railSide} data-mode-surface={modeSurface || undefined} data-type-surface="canvas-geometry" data-cursor="native"
    style={{ ...style, '--prompt-queue-node-width': `${nodeWidth}px` } as CSSProperties}>
    <div {...listPointerHandlers} ref={list} className="prompt-queue-list" role="list" aria-label={t('promptQueue.list')}
      data-cursor={listDragging ? 'dragging' : 'native'}>
      {ordered.map(item => <div key={item.id} className="prompt-queue-slot" role="listitem"
        data-prompt-placeholder={hiddenPlaceholderId === item.id || undefined} aria-hidden={hiddenPlaceholderId === item.id || undefined}>
        <PromptQueueRow {...rowCallbacks} item={item} readOnly={readOnly} placementLocked={lockedItemIds?.has(item.id)} modeSurface={modeSurface}
          onEditStart={itemId => { rowCallbacks.onEditStart?.(itemId); if (enabled && !rowCallbacks.onEditStart) onEnabledChange(false); }}
          onDelete={onDelete && removeRow}
          dragHandleProps={rowDragProps?.(item)} registerRow={registerRow} />
      </div>)}
    </div>
    <div className="prompt-queue-rail" role="group" aria-label={t('promptQueue.controls')}
      onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onKeyDown={event => { if (['Delete', 'Backspace', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) event.stopPropagation(); }}>
      <button type="button" className="prompt-queue-run" aria-label={runLabel} data-tooltip-icon-only aria-pressed={enabled}
        disabled={readOnly || (!enabled && !canRun)} onClick={() => onEnabledChange(!enabled)}>
        {enabled ? <Pause size={16} strokeWidth={1.75} aria-hidden /> : <Play size={16} strokeWidth={1.75} aria-hidden />}
      </button>
      <button ref={addButton} type="button" className="prompt-queue-add" aria-label={t('promptQueue.add')} data-tooltip-icon-only
        disabled={readOnly} onClick={() => setAddedItemId(onAdd())}><Plus size={16} strokeWidth={1.75} aria-hidden /></button>
    </div>
  </div>;
}

export { PromptQueueRow } from './PromptQueueRow';
export type { PromptQueueRowProps, PromptRowDragProps } from './PromptQueueRow';
export { GuidanceBubbles } from './GuidanceBubbles';
export type { GuidanceBubbleRecord } from './GuidanceBubbles';
export { PromptQueueDragPreview } from './PromptQueueDragPreview';
export type { PromptQueueDragPreviewProps, PromptQueueReadingStyle } from './PromptQueueDragPreview';
