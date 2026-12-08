/** Pointer/slot geometry uses client pixels. Panel dimensions use logical UI
 * pixels. Convert at the boundary, never inside the insertion algorithm. */
export interface LibraryPoint { x: number; y: number }
export interface LibraryRect extends LibraryPoint { width: number; height: number }
export interface LibrarySlotRect extends LibraryRect { otherIndex: number }
export interface LibraryDragGroup {
  id: string;
  /** Undefined keeps each canvas's folder when reordering a flat view. */
  folderId: string | null | undefined;
  ids: readonly string[];
}
export interface LibraryPlacementIntent {
  projectId: string;
  folderId: string | null | undefined;
  targetId: string | null;
  placement: 'before' | 'after' | 'end';
}
export const libraryClamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const sameLibraryOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, index) => id === b[index]);
export const libraryContainsPoint = (rect: LibraryRect, point: LibraryPoint) => rect.width > 0 && rect.height > 0
  && point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;

/** Include the hidden dragged slot when forming row bands. Omitting it makes
 * the fourth-to-fifth position oscillate between rows on a stationary pointer. */
export function libraryInsertionIndex(point: LibraryPoint, layout: readonly LibrarySlotRect[]): number {
  const count = layout.filter(rect => rect.otherIndex >= 0).length;
  if (!count) return 0;
  const rows: Array<{ y: number; height: number; items: LibrarySlotRect[] }> = [];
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

/** Directory rows insert vertically, independent of the pointer's horizontal
 * offset. Keep the hidden source slot in the layout so a parked row is stable. */
export function libraryListInsertionIndex(y: number, layout: readonly LibrarySlotRect[]): number {
  const rows = layout.filter(rect => rect.otherIndex >= 0);
  return rows.find(rect => y < rect.y + rect.height / 2)?.otherIndex ?? (rows.at(-1)?.otherIndex ?? -1) + 1;
}

/** A preview is an ID projection, never a copy of project metadata or graph data. */
export function previewLibraryPlacement(groups: readonly LibraryDragGroup[], projectId: string, groupId: string, at: number) {
  const target = groups.find(group => group.id === groupId);
  if (!target) return null;
  const others = target.ids.filter(id => id !== projectId), index = libraryClamp(at, 0, others.length);
  const targetId = others[index] ?? others.at(-1) ?? null;
  const intent: LibraryPlacementIntent = {
    projectId, folderId: target.folderId, targetId,
    placement: others[index] ? 'before' : targetId ? 'after' : 'end',
  };
  return { intent, groups: groups.map(group => {
    const ids = group.ids.filter(id => id !== projectId);
    if (group.id === groupId) ids.splice(index, 0, projectId);
    return { ...group, ids };
  }) };
}
export function sameLibraryGroups(a: readonly LibraryDragGroup[], b: readonly LibraryDragGroup[]) {
  return a.length === b.length && a.every((group, index) => group.id === b[index].id
    && group.folderId === b[index].folderId && sameLibraryOrder(group.ids, b[index].ids));
}
/** A distance in client pixels per frame; scrolling converts it to UI units. */
export function libraryEdgeVelocity(value: number, low: number, high: number): number {
  if (value < low || value >= high || high <= low) return 0;
  const margin = Math.min(42, (high - low) / 2);
  if (value < low + margin) return -Math.ceil((low + margin - value) / margin * 14);
  if (value > high - margin) return Math.ceil((value - high + margin) / margin * 14);
  return 0;
}
export function libraryScrollportRect(
  rect: LibraryRect, client: { left: number; top: number; width: number; height: number },
  scale: number, viewport: { width: number; height: number },
): LibraryRect {
  const x = Math.max(0, rect.x + client.left * scale), y = Math.max(0, rect.y + client.top * scale);
  const right = Math.min(viewport.width, rect.x + (client.left + client.width) * scale);
  const bottom = Math.min(viewport.height, rect.y + (client.top + client.height) * scale);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export interface LibraryPanelMetrics {
  viewport: number;
  /** Resolved CSS viewport margin, in logical UI pixels. */
  peek: number;
  scale: number;
  cardWidth: number;
  insetStart: number;
  insetEnd: number;
  gap: number;
  scrollbar: number;
  divider: number;
  edge: number;
  border: number;
  narrow: boolean;
  collapsed: boolean;
}
export interface LibraryPanelWidths { nav: number; panel: number }
export type LibraryPanelPreferences = Partial<LibraryPanelWidths>;
export type LibraryResizeKind = 'nav' | 'panel';
/** An omitted boundary follows the responsive default. Changing one boundary
 * must not freeze the measured width of the other one into a preference. */
export function updateLibraryPanelPreference(preferred: LibraryPanelPreferences, kind: LibraryResizeKind, value?: number): LibraryPanelPreferences {
  const next = { ...preferred };
  if (value === undefined) delete next[kind];
  else next[kind] = value;
  return next;
}
export function libraryPanelChrome(metrics: LibraryPanelMetrics) {
  return metrics.insetStart + metrics.insetEnd + metrics.scrollbar + metrics.edge + metrics.border;
}
export function libraryPanelLimits(widths: LibraryPanelWidths, metrics: LibraryPanelMetrics) {
  const scale = metrics.scale > 0 ? metrics.scale : 1;
  const navMin = 224 / scale, navMax = 360 / scale, navDefault = 288 / scale;
  const navVisible = !metrics.narrow && !metrics.collapsed;
  const chrome = libraryPanelChrome(metrics), navigation = navVisible ? widths.nav + metrics.divider : 0;
  const viewportMax = Math.max(0, metrics.viewport - metrics.peek);
  const natural = Math.ceil(navigation + metrics.cardWidth * 3 + metrics.gap * 2 + chrome);
  const panelDefault = Math.min(viewportMax, natural);
  // A narrower sidebar leaves the live outer boundary where the user put it.
  // Keep that allocation inside the handle's bounds until an outer resize or
  // responsive remeasure; resetting still chooses the current three-card fit.
  const panelMax = Math.min(viewportMax, Math.max(natural, widths.panel));
  const panelMin = Math.min(panelMax, Math.ceil(navigation + metrics.cardWidth + chrome));
  const availableNav = metrics.narrow || metrics.collapsed ? navMax
    : Math.max(navMin, Math.min(navMax, Math.floor(widths.panel - metrics.divider - metrics.cardWidth - chrome)));
  return {
    nav: { min: navMin, max: availableNav, default: libraryClamp(navDefault, navMin, availableNav) },
    panel: { min: panelMin, max: panelMax, default: panelDefault },
  };
}
export function constrainLibraryPanels(preferred: LibraryPanelPreferences, metrics: LibraryPanelMetrics): LibraryPanelWidths {
  const scale = metrics.scale > 0 ? metrics.scale : 1;
  const maxViewport = Math.max(0, metrics.viewport - metrics.peek);
  const navLimit = libraryPanelLimits({ nav: 288 / scale, panel: maxViewport }, metrics).nav;
  const nav = libraryClamp(preferred.nav ?? 288 / scale, navLimit.min, navLimit.max);
  // Stored sizes do not expand the responsive maximum. Only a live allocation
  // kept during a sidebar gesture may temporarily exceed the natural width.
  const bounds = libraryPanelLimits({ nav, panel: 0 }, metrics).panel;
  return { nav, panel: libraryClamp(preferred.panel ?? bounds.default, bounds.min, bounds.max) };
}
/** A pointer adjusts only its own boundary. The outer reset is computed from
 * the current navigation allocation when the user explicitly requests it. */
export function resizeLibraryPanel(
  initial: LibraryPanelWidths, kind: LibraryResizeKind, deltaClient: number, metrics: LibraryPanelMetrics,
): LibraryPanelWidths {
  const bounds = libraryPanelLimits(initial, metrics)[kind];
  const value = libraryClamp(initial[kind] + deltaClient / metrics.scale, bounds.min, bounds.max);
  return { ...initial, [kind]: value };
}
