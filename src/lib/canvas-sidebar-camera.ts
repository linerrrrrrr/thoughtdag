type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

function nodeTitleBounds(card: Element): Bounds | undefined {
  const name = card.querySelector('[data-node-name]');
  if (name) {
    // A short name can occupy a full-width flex item. Measure only its visible text.
    const box = name.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(name);
    const lines = Array.from(range.getClientRects()).filter(line => line.bottom > box.top && line.top < box.bottom);
    if (lines.length) return {
      left: Math.max(box.left, Math.min(...lines.map(line => line.left))),
      right: Math.min(box.right, Math.max(...lines.map(line => line.right))),
      top: Math.max(box.top, lines[0].top),
      bottom: Math.min(box.bottom, lines[lines.length - 1].bottom),
    };
  }
  // Full cards fold the name into a disclosure. Keep the visible header identity in view.
  const header = card.querySelector('[data-node-details-header]');
  for (const selector of ['.node-header-author', '.node-header-identity', '.node-header-actions']) {
    const box = header?.querySelector(selector)?.getBoundingClientRect();
    if (box?.width && box.height) return box;
  }
}

// Align the nearer edge if clipped. A title already spanning the available space stays put.
function revealDelta(start: number, end: number, visibleStart: number, visibleEnd: number) {
  const toStart = visibleStart - start, toEnd = visibleEnd - end;
  if (toStart > 0 && toEnd > 0) return Math.min(toStart, toEnd);
  if (toStart < 0 && toEnd < 0) return Math.max(toStart, toEnd);
  return 0;
}

// Bring just one pixel of a culled card into view so its real title can be measured.
function mountDelta(start: number, end: number, visibleStart: number, visibleEnd: number) {
  if (end <= visibleStart) return visibleStart + 1 - end;
  if (start >= visibleEnd) return visibleEnd - 1 - start;
  return 0;
}

/** React Flow's translation and DOM client rects are both in screen CSS pixels. */
export function observeCanvasSidebarCamera(canvas: HTMLElement, panBy: (dx: number, dy: number) => void,
  culledBounds?: (id: string) => Bounds | undefined) {
  const workspace = canvas.closest<HTMLElement>('[data-canvas-workspace]');
  if (!workspace) return;
  const detailsSelector = ':scope > [data-focus-panel]';
  const readerSelector = ':scope > :is([data-reader-docked], [data-reader-strip])';
  let details = workspace.querySelector<HTMLElement>(detailsSelector);
  let reader = workspace.querySelector(readerSelector);
  let lastTarget = details?.dataset.focusNodeId;
  let hadSidebar = Boolean(reader || details);
  let previousWidth = canvas.getBoundingClientRect().width;
  const measure = (afterMount = false) => {
    const bounds = canvas.getBoundingClientRect();
    const hasSidebar = Boolean(reader || details);
    // The pane tracks its own screen origin. Move the viewport by the change in its local center.
    let dx = hasSidebar || hadSidebar ? (bounds.width - previousWidth) / 2 : 0;
    let dy = 0;
    previousWidth = bounds.width;
    hadSidebar = hasSidebar;
    const target = details?.dataset.focusNodeId;
    const changedTarget = target !== lastTarget;
    const switchingDetails = Boolean(lastTarget) && changedTarget;
    if (changedTarget) mounts.disconnect();
    if (target && (switchingDetails || afterMount)) {
      const card = canvas.querySelector(`.react-flow__node[data-id="${CSS.escape(target)}"]`);
      const title = card && nodeTitleBounds(card);
      if (card && afterMount) mounts.disconnect();
      const rect = card ? title : switchingDetails && culledBounds?.(target);
      if (rect) {
        // Check the title in the viewport with the new center.
        const delta = title ? revealDelta : mountDelta;
        dx += delta(rect.left + dx, rect.right + dx, bounds.left, bounds.right);
        dy += delta(rect.top + dy, rect.bottom + dy, bounds.top, bounds.bottom);
        if (!card) {
          const layer = canvas.querySelector('.react-flow__nodes');
          if (layer) mounts.observe(layer, { childList: true });
        }
      }
    }
    lastTarget = target;
    if (dx || dy) panBy(dx, dy);
  };
  const mounts = new MutationObserver(() => measure(true));
  const sizes = new ResizeObserver(() => measure());
  const changes = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList')) watchColumns();
    measure();
  });
  const watchColumns = () => {
    changes.disconnect();
    changes.observe(workspace, { childList: true });
    details = workspace.querySelector<HTMLElement>(detailsSelector);
    reader = workspace.querySelector(readerSelector);
    for (const column of [reader, details]) {
      if (column) changes.observe(column, { attributeFilter: ['style', 'data-focus-node-id'] });
    }
  };
  watchColumns();
  sizes.observe(canvas);
  return () => { sizes.disconnect(); changes.disconnect(); mounts.disconnect(); };
}
