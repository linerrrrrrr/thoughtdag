import { useProjects } from '../store/projects';

// Backups and source records share the export metadata without loading any UI
// renderer into the live graph store's dependency tree.
export const EXPORT_FORMAT_VERSION = 1;

export function activeProject() {
  const { projects, activeId } = useProjects.getState();
  return projects.find(project => project.id === activeId);
}

export function activeProjectName(): string {
  return activeProject()?.name ?? 'canvas';
}
