import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { screenToUi, uiScale } from '../../lib/ui-scale';
import type { AttachmentRef, PromptItem } from '../../lib/prompt-queue/types';
import type { PromptDragPreview } from '../../lib/prompt-queue/use-prompt-queue-drag';
import { PromptQueueRow } from './PromptQueueRow';

export type PromptQueueReadingStyle = CSSProperties & Partial<Record<`--${string}`, string | number>>;
export interface PromptQueueDragPreviewProps<A extends AttachmentRef = AttachmentRef> {
  preview: PromptDragPreview | null;
  item: PromptItem<A> | undefined;
  /** The source row's unscaled logical canvas width. */
  nodeWidth: number;
  /** Copy the source reading variables, font and line-height, not screen measurements. */
  readingStyle?: PromptQueueReadingStyle;
  modeSurface?: boolean;
  /** Match whether the source row renders its attachment-remove controls. */
  showAttachmentRemove?: boolean;
}
const noAction = () => undefined;

/** Body already has UI density. Convert client position once and compensate
 * that density once in the inner canvas scale; no viewport zoom API is needed. */
export function PromptQueueDragPreview<A extends AttachmentRef = AttachmentRef>({
  preview, item, nodeWidth, readingStyle, modeSurface = false, showAttachmentRemove = true,
}: PromptQueueDragPreviewProps<A>) {
  if (!preview || !item || item.id !== preview.itemId || typeof document === 'undefined') return null;
  const { rect, delta } = preview;
  const density = uiScale();
  const clientX = rect.x + delta.x, clientY = rect.y + delta.y;
  if (![nodeWidth, density, rect.width, rect.height, clientX, clientY].every(Number.isFinite)
    || nodeWidth <= 0 || density <= 0 || rect.width <= 0 || rect.height <= 0) return null;
  const canvasScale = rect.width / nodeWidth;
  const innerScale = canvasScale / density;
  return createPortal(
    <div data-prompt-drag-preview data-type-surface="prompt-queue-drag" aria-hidden="true" inert
      style={{ position: 'fixed', left: screenToUi(clientX), top: screenToUi(clientY),
        width: screenToUi(rect.width), height: screenToUi(rect.height),
        pointerEvents: 'none', zIndex: 60 }}>
      <div className="prompt-queue-preview-body" style={{ ...readingStyle, width: nodeWidth, '--prompt-queue-preview-scale': innerScale } as PromptQueueReadingStyle}>
        <PromptQueueRow item={item} presentation="ghost" modeSurface={modeSurface}
          onRemoveAttachment={showAttachmentRemove ? noAction : undefined} />
      </div>
    </div>, document.body,
  );
}
