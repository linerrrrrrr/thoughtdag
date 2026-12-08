/** Pure catalog operations. Storage may retry them after a compare-and-set conflict. */
export interface OrganizedProject {
  id: string;
  folderId?: string;
  folderPlacementRevision?: string;
  updatedAt?: number;
}

export interface OrganizedFolder { id: string }

export interface OrganizationCatalog {
  projects: OrganizedProject[];
  folders?: OrganizedFolder[];
  folderOrderRevision?: string;
  /** Optional for legacy catalogs. Membership still has a single source in folderId. */
  projectOrder?: string[];
  projectOrderRevision?: string;
}

interface ProjectOrderPosition {
  previousNeighborId: string | null;
  nextNeighborId: string | null;
}

export interface ProjectFolderMoveUndo {
  kind: 'project-move';
  projectId: string;
  fromFolderId: string | null;
  toFolderId: string | null;
  revision: string;
  /** Older move receipts did not change or record the custom order. */
  order?: ProjectOrderPosition;
}

export interface ProjectCardOrderUndo {
  kind: 'project-reorder';
  projectId: string;
  fromFolderId: string | null;
  toFolderId: string | null;
  revision: string;
  order: ProjectOrderPosition;
}

export interface ProjectFolderOrderUndo {
  kind: 'folder-reorder';
  folderId: string;
  previousNeighborId: string | null;
  nextNeighborId: string | null;
  revision: string;
}

export type LibraryOrganizationUndo = ProjectFolderMoveUndo | ProjectCardOrderUndo | ProjectFolderOrderUndo;
export type LibraryOrganizationUndoStatus = 'undone' | 'conflict' | 'missing';
export type FolderOrderPlacement = 'before' | 'after';
export type ProjectOrderPlacement = FolderOrderPlacement | 'end';

interface OrganizationChange<T> { index: T; undo: LibraryOrganizationUndo | null }
interface OrganizationUndoResult<T> { index: T; status: LibraryOrganizationUndoStatus }

export class LibraryOrganizationError extends Error {
  readonly reason: 'missing-project' | 'missing-folder' | 'invalid-revision' | 'invalid-target';

  constructor(reason: 'missing-project' | 'missing-folder' | 'invalid-revision' | 'invalid-target') {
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

/** Read a legacy catalog without writing a migration. Explicit order ignores
 * stale/duplicate IDs and includes canvases created by an older writer. */
export function orderLibraryProjects<T extends OrganizedProject>(
  projects: readonly T[],
  projectOrder?: readonly string[],
): T[] {
  const recent = () => [...projects].sort((a, b) => {
    const updated = (item: T) => Number.isFinite(item.updatedAt) ? item.updatedAt! : 0;
    return updated(b) - updated(a);
  });
  if (!projectOrder) return recent();
  const byId = new Map(projects.map(project => [project.id, project]));
  const ordered: T[] = [];
  for (const id of projectOrder) {
    const project = byId.get(id);
    if (!project) continue;
    ordered.push(project); byId.delete(id);
  }
  return [...ordered, ...recent().filter(project => byId.has(project.id))];
}

/** Place one canvas against current IDs inside the atomic catalog update.
 * Undefined folderId is a flat-view reorder and preserves the canvas's folder;
 * null explicitly moves it to the unfiled group. No graph timestamps change. */
export function applyProjectPlacement<T extends OrganizationCatalog>(
  index: T,
  projectId: string,
  folderId: string | null | undefined,
  targetId: string | null,
  placement: ProjectOrderPlacement,
  revision: string,
): OrganizationChange<T> {
  assertRevision(revision);
  const project = index.projects.find(item => item.id === projectId);
  if (!project) throw new LibraryOrganizationError('missing-project');
  if (folderId !== undefined && !hasFolder(index, folderId)) throw new LibraryOrganizationError('missing-folder');
  const fromFolderId = project.folderId ?? null;
  const toFolderId = folderId === undefined ? fromFolderId : folderId;
  const target = targetId === null ? undefined : index.projects.find(item => item.id === targetId);
  if (placement === 'end') {
    if (targetId !== null) throw new LibraryOrganizationError('invalid-target');
  } else {
    if (!target) throw new LibraryOrganizationError('missing-project');
    if (folderId !== undefined && (target.folderId ?? null) !== folderId) throw new LibraryOrganizationError('invalid-target');
    if (target.id === projectId) return { index, undo: null };
  }

  const original = orderLibraryProjects(index.projects, index.projectOrder).map(item => item.id);
  const originalAt = original.indexOf(projectId);
  const reordered = original.filter(id => id !== projectId);
  let insertion = reordered.length;
  if (placement !== 'end') {
    insertion = reordered.indexOf(targetId!) + Number(placement === 'after');
  } else if (folderId !== undefined) {
    const members = new Set(index.projects.filter(item => (item.folderId ?? null) === folderId).map(item => item.id));
    let lastMemberAt = -1;
    for (let position = reordered.length - 1; position >= 0; position--) {
      if (members.has(reordered[position])) { lastMemberAt = position; break; }
    }
    // Dropping the last (or only) member back onto its own folder has no
    // visible effect and must not shuffle it past unrelated flat-view items.
    if (fromFolderId === toFolderId
      && (lastMemberAt === -1 || original.indexOf(reordered[lastMemberAt]) < originalAt)) return { index, undo: null };
    if (lastMemberAt !== -1) insertion = lastMemberAt + 1;
  }
  reordered.splice(insertion, 0, projectId);
  if (fromFolderId === toFolderId && reordered.every((id, position) => id === original[position])) return { index, undo: null };

  const placed = { ...project, folderPlacementRevision: revision };
  if (toFolderId === null) delete placed.folderId;
  else placed.folderId = toFolderId;
  return {
    index: {
      ...index, projects: index.projects.map(item => item.id === projectId ? placed : item),
      projectOrder: reordered, projectOrderRevision: revision,
    },
    undo: {
      kind: fromFolderId === toFolderId ? 'project-reorder' : 'project-move',
      projectId, fromFolderId, toFolderId, revision,
      order: { previousNeighborId: original[originalAt - 1] ?? null, nextNeighborId: original[originalAt + 1] ?? null },
    },
  };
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
  return applyProjectPlacement(index, projectId, folderId, null, 'end', revision);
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
  if (undo.kind === 'project-move' || undo.kind === 'project-reorder') {
    const project = index.projects.find(item => item.id === undo.projectId);
    if (!project || !hasFolder(index, undo.fromFolderId)) return { index, status: 'missing' };
    if (project.folderPlacementRevision !== undo.revision || (project.folderId ?? null) !== undo.toFolderId) {
      return { index, status: 'conflict' };
    }
    let projectOrder = index.projectOrder;
    if (undo.order) {
      if (index.projectOrderRevision !== undo.revision) return { index, status: 'conflict' };
      const original = orderLibraryProjects(index.projects, index.projectOrder).map(item => item.id);
      const { previousNeighborId, nextNeighborId } = undo.order;
      if ((previousNeighborId !== null && !original.includes(previousNeighborId))
        || (nextNeighborId !== null && !original.includes(nextNeighborId))) return { index, status: 'missing' };
      projectOrder = original.filter(id => id !== undo.projectId);
      const insertion = previousNeighborId !== null ? projectOrder.indexOf(previousNeighborId) + 1
        : nextNeighborId !== null ? projectOrder.indexOf(nextNeighborId) : 0;
      projectOrder.splice(insertion, 0, undo.projectId);
    }
    const restored = { ...project, folderPlacementRevision: revision };
    if (undo.fromFolderId === null) delete restored.folderId;
    else restored.folderId = undo.fromFolderId;
    return {
      index: {
        ...index, projects: index.projects.map(item => item.id === undo.projectId ? restored : item),
        ...(projectOrder && { projectOrder, projectOrderRevision: revision }),
      },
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
