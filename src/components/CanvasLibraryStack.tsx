import { ChevronRight } from 'lucide-react';
import { useRef } from 'react';
import { fmt, useT } from '../i18n';
import { useLibraryPreview, useLibraryPreviewVisible } from '../lib/use-library-preview';
import type { ProjectMeta } from '../store/projects';
import CanvasLibraryPreview from './CanvasLibraryPreview';

interface Props {
  folderId: string;
  name: string;
  count: number;
  projects: ProjectMeta[];
  activeId?: string | null;
  current: boolean;
  drop: boolean;
  onOpen: () => void;
}

export function StackThumbnail({ project, active, visible }: { project: ProjectMeta; active: boolean; visible: boolean }) {
  const preview = useLibraryPreview(project, active, visible);
  return <CanvasLibraryPreview preview={preview} />;
}

export default function CanvasLibraryStack({ folderId, name, count, projects, activeId, current, drop, onOpen }: Props) {
  const t = useT(), ref = useRef<HTMLButtonElement>(null);
  const visible = useLibraryPreviewVisible(ref);
  const label = fmt(t('library.viewFolderStack'), { n: count });
  return <button ref={ref} type="button" data-library-folder-stack={folderId} className="canvas-library-stack"
    data-library-drop={drop ? 'inside' : undefined} onClick={onOpen}
    aria-label={`${name} · ${label}${current ? ' · ' + t('library.currentCanvas') : ''}`}>
    <span className="canvas-library-stack-cards" aria-hidden>
      {projects.map(project => <StackThumbnail key={project.id} project={project} active={project.id === activeId} visible={visible} />)}
    </span>
    <span className="canvas-library-stack-label text-control">{label}<ChevronRight size={16} aria-hidden /></span>
    {current && <span className="canvas-library-card-flag text-meta">{t('library.currentCanvas')}</span>}
  </button>;
}
