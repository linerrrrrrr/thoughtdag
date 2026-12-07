import { useState, type ComponentProps } from 'react';
import { useUiStore } from '../../lib/ui-store';
import { useT } from '../../i18n';
import { appSettings } from '../../lib/disk-storage';
import { clampPanelWidth, PANEL_WIDTH_KEY, PANEL_MIN_WIDTH, PANEL_DEFAULT_WIDTH, PANEL_MAX_WINDOW_FRACTION, PANEL_CANVAS_RESERVE } from '../../lib/constants';
import { handleCanvasPanelKeyDown } from '../../lib/canvas-shortcuts';
import { screenToUi, uiViewport } from '../../lib/ui-scale';
import './FocusPanel.css';

export default function ReadingPanelShell({ inactive = false, children, ...props }: ComponentProps<'div'> & { inactive?: boolean }) {
  const t = useT();
  // Resizable width, persisted on drag end; double-click resets the default.
  const panelWidth = useUiStore((s) => s.panelWidth);
  const setPanelWidth = useUiStore((s) => s.setPanelWidth);
  const [resizing, setResizing] = useState(false);

  const onResizePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setResizing(true);
  };
  const onResizePointerMove = (e: React.PointerEvent) => {
    if (!resizing) return;
    const width = uiViewport().width;
    setPanelWidth(clampPanelWidth(width - screenToUi(e.clientX), width));
  };
  const onResizePointerUp = (e: React.PointerEvent) => {
    if (!resizing) return;
    setResizing(false);
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    appSettings.setItem(PANEL_WIDTH_KEY, String(useUiStore.getState().panelWidth));
  };
  const onResizeDoubleClick = () => {
    setPanelWidth(PANEL_DEFAULT_WIDTH);
    appSettings.removeItem(PANEL_WIDTH_KEY);
  };

  return (
    <div
      {...props} data-type-surface="reading" data-focus-panel={inactive ? undefined : true} data-hidden-reading-panel={inactive || undefined}
      inert={inactive} aria-hidden={inactive || undefined}
      role="complementary" data-cursor="native"
      className={`focus-panel-shell absolute inset-y-0 right-0 z-20 overflow-clip flex flex-col ${resizing ? 'select-none' : ''}`}
      style={{ width: panelWidth, minWidth: PANEL_MIN_WIDTH,
        maxWidth: `min(${100 * PANEL_MAX_WINDOW_FRACTION} * var(--ui-vw), 100 * var(--ui-vw) - ${PANEL_CANVAS_RESERVE}px)` }}
      onKeyDown={handleCanvasPanelKeyDown}
    >
      {/* The left edge remains draggable without a visible grip. */}
      <div
        onPointerDown={onResizePointerDown}
        onPointerMove={onResizePointerMove}
        onPointerUp={onResizePointerUp}
        onDoubleClick={onResizeDoubleClick}
        data-cursor="resize-column" className="absolute left-0 top-0 h-full w-[8px] -ml-[3px] z-20"
        role="separator" aria-orientation="vertical" aria-label={t('panel.resizeTitle')}
        data-panel-resize
      />
      {children}
    </div>
  );
}
