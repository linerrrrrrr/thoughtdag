import { useMemo, type RefObject } from 'react';
import { useMagneticSort } from './magnetic-sort/use-magnetic-sort';
import { libraryPlacement, type LibraryDragGroup, type LibraryPlacementIntent } from './canvas-library-geometry';

export type { LibraryDragGroup, LibraryPlacementIntent } from './canvas-library-geometry';
export interface CanvasLibraryDragOptions {
  surface: 'main' | 'sidebar';
  scopeKey: string;
  groups: readonly LibraryDragGroup[];
  items: readonly { id: string; folderId?: string | null }[];
  rootRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  disabled?: boolean;
  onPlace: (intent: LibraryPlacementIntent) => unknown | Promise<unknown>;
  onError?: (error: unknown) => void;
  /** The raw folder key uses the existing sidebar convention: '' is unfiled. */
  onHoverFolder?: (folderId: string) => void;
}

/** Adapt folder identity, library actions and the card appearance to the shared sorter. */
export function useCanvasLibraryDrag(options: CanvasLibraryDragOptions) {
  const { surface, groups, items, scopeKey } = options;
  const scope = useMemo(() => JSON.stringify([scopeKey, items.map(item => [item.id, item.folderId ?? null]),
    groups.map(group => group.folderId)]), [scopeKey, items, groups]);
  const sort = useMagneticSort({
    layout: surface === 'main' ? 'grid' : 'list', scopeKey: scope, groups,
    rootRef: options.rootRef, scrollRef: options.scrollRef, disabled: options.disabled,
    onPlace: intent => options.onPlace(libraryPlacement(groups, intent)),
    onError: options.onError, onHoverGroup: options.onHoverFolder,
    ignoreHit: hit => !!hit.closest('.canvas-library-header,.canvas-library-path'),
    canStart: hit => {
      const button = hit.closest('button,a');
      return surface !== 'main' || !button || button.matches('.canvas-library-card-open,[data-library-drag-handle]');
    },
    receiverAt: hit => {
      const element = hit.closest<HTMLElement>('[data-library-folder-row],[data-library-folder-stack]');
      return element && { element, id: element.dataset.libraryFolderRow ?? element.dataset.libraryFolderStack ?? '' };
    },
    preparePreview: (avatar, clone, source) => {
      avatar.classList.add('canvas-library-drag-preview', 'text-control');
      avatar.dataset.libraryDragSurface = surface;
      avatar.dataset.pageProfile = 'collection';
      const computed = getComputedStyle(source);
      for (const name of computed) {
        if (name.startsWith('--library-') || name.startsWith('--collection-')) avatar.style.setProperty(name, computed.getPropertyValue(name));
      }
      if (surface === 'sidebar') clone.querySelector('.canvas-library-nav-row[aria-current="page"]')?.classList.add('is-selected');
    },
  });
  return { ...sort, registerGrid: sort.registerList, cardDragProps: sort.handleProps, hoverFolderId: sort.hoverGroupId,
    pointerHandlers: { ...sort.pointerHandlers, 'data-library-dragging': sort.hiddenId ?? undefined } };
}
