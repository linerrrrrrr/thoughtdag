type DragKind = 'palette' | 'minimap';
const claims = new WeakMap<HTMLElement, Map<DragKind, number>>();

/** Each canvas releases only its own gesture, including in component previews
 * that mount multiple controls in the same document. */
export function holdCanvasDragCursor(body: HTMLElement, kind: DragKind) {
  let active = claims.get(body);
  if (!active) { active = new Map(); claims.set(body, active); }
  active.set(kind, (active.get(kind) ?? 0) + 1);
  body.dataset[kind + 'Dragging'] = '';
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (active.get(kind) ?? 1) - 1;
    if (remaining) { active.set(kind, remaining); return; }
    active.delete(kind);
    delete body.dataset[kind + 'Dragging'];
    if (!active.size) claims.delete(body);
  };
}
