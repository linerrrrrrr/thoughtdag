/** Pure catalog operations. Storage may retry them after a compare-and-set conflict. */
export interface OrganizedProject {
  id: string;
  folderId?: string;
  folderPlacementRevision?: string;
}

export interface OrganizedFolder { id: string }

export interface OrganizationCatalog {
  projects: OrganizedProject[];
  folders?: OrganizedFolder[];
  folderOrderRevision?: string;
}

export interface ProjectFolderMoveUndo {
  kind: 'project-move';
  projectId: string;
  fromFolderId: string | null;
  toFolderId: string | null;
  revision: string;
}

export interface ProjectFolderOrderUndo {
  kind: 'folder-reorder';
  folderId: string;
  previousNeighborId: string | null;
  nextNeighborId: string | null;
  revision: string;
}

export type LibraryOrganizationUndo = ProjectFolderMoveUndo | ProjectFolderOrderUndo;
export type LibraryOrganizationUndoStatus = 'undone' | 'conflict' | 'missing';
export type FolderOrderPlacement = 'before' | 'after';

interface OrganizationChange<T> { index: T; undo: LibraryOrganizationUndo | null }
interface OrganizationUndoResult<T> { index: T; status: LibraryOrganizationUndoStatus }

export class LibraryOrganizationError extends Error {
  readonly reason: 'missing-project' | 'missing-folder' | 'invalid-revision';

  constructor(reason: 'missing-project' | 'missing-folder' | 'invalid-revision') {
    super(reason);
    this.name = 'LibraryOrganizationError';
    this.reason = reason;
  }
}

function hasFolder(index: OrganizationCatalog, id: string | null): boolean {
  return id === null || !!index.folders?.some(folder => folder.id === id);
}

function assertRevision(revision: string): void {
  if (!revision) throw new LibraryOrganizationError('invalid-revision');
}

/** Change placement only; graph timestamps and all unrelated metadata survive. */
export function applyProjectFolderMove<T extends OrganizationCatalog>(
  index: T,
  projectId: string,
  folderId: string | null,
  revision: string,
): OrganizationChange<T> {
  assertRevision(revision);
  if (!hasFolder(index, folderId)) throw new LibraryOrganizationError('missing-folder');
  const project = index.projects.find(item => item.id === projectId);
  if (!project) throw new LibraryOrganizationError('missing-project');
  const fromFolderId = project.folderId ?? null;
  if (fromFolderId === folderId) return { index, undo: null };
  const moved = { ...project, folderPlacementRevision: revision };
  if (folderId === null) delete moved.folderId;
  else moved.folderId = folderId;
  return {
    index: { ...index, projects: index.projects.map(item => item.id === projectId ? moved : item) },
    undo: { kind: 'project-move', projectId, fromFolderId, toFolderId: folderId, revision },
  };
}

/** Resolve both IDs in the latest catalog rather than applying a stale array index. */
export function applyProjectFolderOrder<T extends OrganizationCatalog>(
  index: T,
  folderId: string,
  targetId: string,
  placement: FolderOrderPlacement,
  revision: string,
): OrganizationChange<T> {
  assertRevision(revision);
  const folders = index.folders ?? [];
  const originalAt = folders.findIndex(folder => folder.id === folderId);
  const targetAt = folders.findIndex(folder => folder.id === targetId);
  if (originalAt < 0 || targetAt < 0) throw new LibraryOrganizationError('missing-folder');
  if (folderId === targetId) return { index, undo: null };
  const reordered = folders.filter(folder => folder.id !== folderId);
  const insertion = reordered.findIndex(folder => folder.id === targetId) + Number(placement === 'after');
  reordered.splice(insertion, 0, folders[originalAt]);
  if (reordered.every((folder, position) => folder.id === folders[position].id)) return { index, undo: null };
  return {
    index: { ...index, folders: reordered, folderOrderRevision: revision },
    undo: {
      kind: 'folder-reorder', folderId, revision,
      previousNeighborId: folders[originalAt - 1]?.id ?? null,
      nextNeighborId: folders[originalAt + 1]?.id ?? null,
    },
  };
}

/** One-step, conditional undo. Never replay a saved catalog snapshot.
 * A fresh revision consumes the receipt and rejects an ABA move in another window. */
export function applyLibraryOrganizationUndo<T extends OrganizationCatalog>(
  index: T,
  undo: LibraryOrganizationUndo,
  revision: string,
): OrganizationUndoResult<T> {
  assertRevision(revision);
  if (undo.kind === 'project-move') {
    const project = index.projects.find(item => item.id === undo.projectId);
    if (!project || !hasFolder(index, undo.fromFolderId)) return { index, status: 'missing' };
    if (project.folderPlacementRevision !== undo.revision || (project.folderId ?? null) !== undo.toFolderId) {
      return { index, status: 'conflict' };
    }
    const restored = { ...project, folderPlacementRevision: revision };
    if (undo.fromFolderId === null) delete restored.folderId;
    else restored.folderId = undo.fromFolderId;
    return {
      index: { ...index, projects: index.projects.map(item => item.id === undo.projectId ? restored : item) },
      status: 'undone',
    };
  }

  const folders = index.folders ?? [];
  const folder = folders.find(item => item.id === undo.folderId);
  if (!folder
    || !hasFolder(index, undo.previousNeighborId)
    || !hasFolder(index, undo.nextNeighborId)) return { index, status: 'missing' };
  if (index.folderOrderRevision !== undo.revision) return { index, status: 'conflict' };
  const remaining = folders.filter(item => item.id !== undo.folderId);
  // An unrelated folder appended in another window survives. The old neighbors
  // restore this item only; their names and the rest of the catalog stay current.
  const insertion = undo.previousNeighborId !== null
    ? remaining.findIndex(item => item.id === undo.previousNeighborId) + 1
    : undo.nextNeighborId !== null
      ? remaining.findIndex(item => item.id === undo.nextNeighborId)
      : 0;
  remaining.splice(insertion, 0, folder);
  return { index: { ...index, folders: remaining, folderOrderRevision: revision }, status: 'undone' };
}
