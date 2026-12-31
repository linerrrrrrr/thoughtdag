import { useRef } from 'react';
import { useT } from '../i18n';
import { uiRect, uiViewport } from '../lib/ui-scale';

type Drag = { id: number; x: number; y: number; width: number; height: number; scale: number };

export default function CanvasFilesResize({ maximized, toggle }: { maximized: boolean; toggle: () => void }) {
  const t = useT();
  const drag = useRef<Drag | undefined>(undefined);
  const moved = useRef(false);
  return <button type="button" className="canvas-files-resize" data-cursor={maximized ? 'action' : 'resize-diagonal'}
    aria-label={t(maximized ? 'folder.restore' : 'folder.maximize')}
    data-tooltip={t(maximized ? 'folder.restoreHint' : 'folder.expandHint')} data-tooltip-above
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      moved.current = false;
      if (maximized) return;
      const panel = e.currentTarget.parentElement!;
      const { width, height } = uiRect(panel);
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, width, height, scale: panel.currentCSSZoom };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (!start || start.id !== e.pointerId || maximized) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!moved.current && Math.hypot(dx, dy) < 3) return;
      moved.current = true;
      const panel = e.currentTarget.parentElement!;
      const { x, y } = uiRect(panel), bounds = uiViewport();
      panel.style.width = Math.min(bounds.width - x, Math.max(280, start.width + dx / start.scale)) + 'px';
      panel.style.height = Math.min(bounds.height - y, Math.max(240, start.height + dy / start.scale)) + 'px';
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onClick={e => { if (e.detail === 0) toggle(); }}
    onDoubleClick={e => { e.stopPropagation(); if (!moved.current) toggle(); }}>
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" aria-hidden>
      <path d="M2 12 12 2M7 12 12 7" />
    </svg>
  </button>;
}
