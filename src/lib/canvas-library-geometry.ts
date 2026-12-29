import {
  clamp as libraryClamp, previewPlacement, sameGroups, type MagneticGroup, type MagneticPlacement,
} from './magnetic-sort/geometry.ts';

export {
  containsPoint as libraryContainsPoint, edgeVelocity as libraryEdgeVelocity, gridInsertionIndex as libraryInsertionIndex,
  listInsertionIndex as libraryListInsertionIndex, scrollportRect as libraryScrollportRect, type SortSlotRect as LibrarySlotRect,
} from './magnetic-sort/geometry.ts';

export interface LibraryDragGroup extends MagneticGroup {
  /** Undefined keeps each canvas in its folder when reordering a flat view. */
  folderId: string | null | undefined;
}
export interface LibraryPlacementIntent {
  projectId: string;
  folderId: string | null | undefined;
  targetId: string | null;
  placement: MagneticPlacement['placement'];
}

export function libraryPlacement(groups: readonly LibraryDragGroup[], intent: MagneticPlacement): LibraryPlacementIntent {
  const group = groups.find(g => g.id === intent.groupId);
  return { projectId: intent.itemId, folderId: group ? group.folderId : intent.groupId || null,
    targetId: intent.targetId, placement: intent.placement };
}

export function previewLibraryPlacement(groups: readonly LibraryDragGroup[], projectId: string, groupId: string, at: number) {
  const preview = previewPlacement(groups, projectId, groupId, at);
  return preview && { groups: preview.groups, intent: libraryPlacement(groups, preview.intent) };
}

export function sameLibraryGroups(a: readonly LibraryDragGroup[], b: readonly LibraryDragGroup[]) {
  return sameGroups(a, b) && a.every((group, index) => group.folderId === b[index].folderId);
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
  compact: boolean;
}
export interface LibraryPanelWidths {
  nav: number;
  panel: number;
  navMin: number;
  navMax: number;
  stacked: boolean;
  columns: number;
}

/** Layout v1 may also contain a manual outer width. Only the directory is
 * resizable, so restoring that setting can never change the collection. */
export function libraryNavPreference(stored: unknown): number | undefined {
  if (!stored || typeof stored !== 'object' || !('navWidth' in stored)) return;
  const { navWidth } = stored;
  return typeof navWidth === 'number' && Number.isFinite(navWidth) && navWidth > 0 ? navWidth : undefined;
}

/** Reserve the directory before counting full tracks. Keep the track count
 * independent of the saved width and live divider gesture. */
export function constrainLibraryPanels(preferredNav: number | undefined, metrics: LibraryPanelMetrics): LibraryPanelWidths {
  const { viewport, peek, cardWidth, gap, divider, compact } = metrics;
  const chrome = metrics.insetStart + metrics.insetEnd + metrics.scrollbar + metrics.edge + metrics.border;
  const available = Math.max(0, viewport - (compact ? 0 : peek));
  const navMin = 256;
  const room = compact ? available : available - navMin - divider;
  const columns = libraryClamp(Math.floor((room - chrome + gap) / (cardWidth + gap)), 1, 4);
  const collection = Math.min(room, columns * cardWidth + (columns - 1) * gap + chrome);
  const navMax = compact ? 480 : Math.min(480, available - collection - divider);
  const nav = libraryClamp(preferredNav ?? 352, navMin, navMax);
  const panel = compact ? available : collection + nav + divider;
  return { nav, panel, navMin, navMax, stacked: compact, columns };
}

export function resizeLibraryPanel(initial: LibraryPanelWidths, deltaClient: number, metrics: LibraryPanelMetrics) {
  if (initial.stacked) return initial;
  return constrainLibraryPanels(initial.nav + deltaClient / metrics.scale, metrics);
}
