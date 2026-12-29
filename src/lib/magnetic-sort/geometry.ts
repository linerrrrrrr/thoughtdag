/** Hit testing always uses client pixels, including on scaled canvases. */
export interface SortPoint { x: number; y: number }
export interface SortRect extends SortPoint { width: number; height: number }
export interface SortSlotRect extends SortRect { otherIndex: number }
export interface MagneticGroup {
  id: string;
  ids: readonly string[];
}
export interface MagneticPlacement {
  itemId: string;
  groupId: string;
  targetId: string | null;
  placement: 'before' | 'after' | 'end';
}
/** Resolve an intent against the latest rows, excluding the source. Missing
 * neighbors cancel the operation rather than appending to a stale list. */
export function placementIndex(ids: readonly string[], move: MagneticPlacement) {
  const rest = ids.filter(id => id !== move.itemId);
  if (move.placement === 'end') return rest.length;
  const anchor = move.targetId === null ? -1 : rest.indexOf(move.targetId);
  return anchor === -1 ? -1 : anchor + Number(move.placement === 'after');
}
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, index) => id === b[index]);
export const containsPoint = (rect: SortRect, point: SortPoint) => rect.width > 0 && rect.height > 0
  && point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;

/** Include the hidden dragged slot when forming row bands. Omitting it makes
 * the fourth-to-fifth position oscillate between rows on a stationary pointer. */
export function gridInsertionIndex(point: SortPoint, layout: readonly SortSlotRect[]): number {
  const count = layout.filter(rect => rect.otherIndex >= 0).length;
  if (!count) return 0;
  const rows: Array<{ y: number; height: number; items: SortSlotRect[] }> = [];
  for (const rect of layout) {
    let row = rows.at(-1);
    if (!row || Math.abs(row.y - rect.y) > Math.max(4, Math.min(row.height, rect.height) * .15)) {
      row = { y: rect.y, height: rect.height, items: [] }; rows.push(row);
    }
    row.height = Math.max(row.height, rect.height); row.items.push(rect);
  }
  if (!rows.length || point.y < rows[0].y - 8) return 0;
  const last = rows.at(-1)!;
  if (point.y > last.y + last.height + 8) return count;
  let chosen = last;
  for (let index = 0; index < rows.length - 1; index++) {
    const midpoint = (rows[index].y + rows[index].height / 2 + rows[index + 1].y + rows[index + 1].height / 2) / 2;
    if (point.y < midpoint) { chosen = rows[index]; break; }
  }
  const candidates = chosen.items.filter(rect => rect.otherIndex >= 0);
  if (!candidates.length) {
    const after = layout.slice(layout.indexOf(chosen.items.at(-1)!) + 1).find(rect => rect.otherIndex >= 0);
    return after?.otherIndex ?? count;
  }
  return candidates.find(rect => point.x < rect.x + rect.width / 2)?.otherIndex ?? candidates.at(-1)!.otherIndex + 1;
}

/** List rows insert vertically, independent of the pointer's horizontal
 * offset. Keep the hidden source slot in the layout so a parked row is stable. */
export function listInsertionIndex(y: number, layout: readonly SortSlotRect[]): number {
  const rows = layout.filter(rect => rect.otherIndex >= 0);
  return rows.find(rect => y < rect.y + rect.height / 2)?.otherIndex ?? (rows.at(-1)?.otherIndex ?? -1) + 1;
}

/** Only the ID order changes during preview. The caller owns the actual content. */
export function previewPlacement<G extends MagneticGroup>(groups: readonly G[], itemId: string, groupId: string, at: number) {
  const target = groups.find(group => group.id === groupId);
  if (!target) return null;
  const others = target.ids.filter(id => id !== itemId), index = clamp(at, 0, others.length);
  const targetId = others[index] ?? others.at(-1) ?? null;
  const intent: MagneticPlacement = {
    itemId, groupId, targetId,
    placement: others[index] ? 'before' : targetId ? 'after' : 'end',
  };
  return { intent, groups: groups.map(group => {
    const ids = group.ids.filter(id => id !== itemId);
    if (group.id === groupId) ids.splice(index, 0, itemId);
    return { ...group, ids };
  }) };
}
export function sameGroups(a: readonly MagneticGroup[], b: readonly MagneticGroup[]) {
  return a.length === b.length && a.every((group, index) => group.id === b[index].id
    && sameOrder(group.ids, b[index].ids));
}
/** A distance in client pixels per frame; scrolling converts it to UI units. */
export function edgeVelocity(value: number, low: number, high: number): number {
  if (value < low || value >= high || high <= low) return 0;
  const margin = Math.min(42, (high - low) / 2);
  if (value < low + margin) return -Math.ceil((low + margin - value) / margin * 14);
  if (value > high - margin) return Math.ceil((value - high + margin) / margin * 14);
  return 0;
}
export function scrollportRect(
  rect: SortRect, client: { left: number; top: number; width: number; height: number },
  scale: number, viewport: { width: number; height: number },
): SortRect {
  const x = Math.max(0, rect.x + client.left * scale), y = Math.max(0, rect.y + client.top * scale);
  const right = Math.min(viewport.width, rect.x + (client.left + client.width) * scale);
  const bottom = Math.min(viewport.height, rect.y + (client.top + client.height) * scale);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}
