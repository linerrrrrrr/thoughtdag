import { Archive, ArrowLeft, ChevronDown, ChevronRight, ChevronUp, Ellipsis, Folder, FolderInput, FolderOpen, FolderPlus, GripVertical, Inbox, LayoutGrid, PanelLeftClose, Pencil, Workflow, X } from 'lucide-react';
import { useId, useImperativeHandle, useMemo, useRef, useState, type DragEvent, type RefObject } from 'react';
import { fmt, useT } from '../i18n';
import { useCanvasLibraryDrag, type LibraryDragGroup, type LibraryPlacementIntent } from '../lib/use-canvas-library-drag';
import type { ProjectFolder, ProjectMeta } from '../store/projects';
import CanvasLibraryMenu from './CanvasLibraryMenu';

export type LibraryDrag = { kind: 'canvas' | 'folder'; id: string };
export type LibraryDrop = { folderId: string; placement: 'inside' | 'before' | 'after' };

interface Props {
  navRef: RefObject<HTMLElement | null>;
  projects: ProjectMeta[];
  folders: ProjectFolder[];
  grouped: Map<string, ProjectMeta[]>;
  activeId: string | null;
  scope: string | null;
  expanded: Set<string>;
  busy: boolean;
  drop: LibraryDrop | null;
  onScope: (scope: string | null) => void;
  onToggle: (folderId: string) => void;
  onPreview: (projectId: string, opener: HTMLElement) => void;
  onMove: (projectId: string, opener: HTMLElement) => void;
  onNewFolder: (opener: HTMLElement) => void;
  onRenameFolder: (folderId: string, opener: HTMLElement | null) => void;
  onReorderFolder: (folderId: string, targetId: string, placement: 'before' | 'after') => void;
  onCollapse: () => void;
  onCloseMobile: () => void;
  onBack: () => void;
  backDisabled?: boolean;
  archivedCount?: number;
  archivedActive?: boolean;
  onArchived?: () => void;
  dragDisabled: boolean;
  cancelDragRef: RefObject<(() => void) | null>;
  onPlaceCanvas: (intent: LibraryPlacementIntent) => Promise<void>;
  onCanvasDragError: (error: unknown) => void;
  onDragStart: (item: LibraryDrag, event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (folderId: string, event: DragEvent<HTMLElement>) => void;
  onDrop: (folderId: string, event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
}

export default function CanvasLibrarySidebar(props: Props) {
  const { navRef, projects, folders, grouped, activeId, scope, expanded, busy } = props;
  const t = useT(), menuId = useId();
  const [menuFolderId, setMenuFolderId] = useState<string | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menuHandoff = useRef(false);
  const menuFolder = folders.find(folder => folder.id === menuFolderId);
  const menuIndex = folders.findIndex(folder => folder.id === menuFolderId);
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects]);
  const dragGroups = useMemo<LibraryDragGroup[]>(() => [...folders.map(folder => folder.id), ''].map(id => ({
    id, folderId: id || null, ids: (grouped.get(id) ?? []).map(project => project.id),
  })), [folders, grouped]);
  const magnetic = useCanvasLibraryDrag({ surface: 'sidebar', scopeKey: scope ?? 'all', groups: dragGroups, items: projects,
    rootRef: navRef, scrollRef: navRef, disabled: props.dragDisabled || !!menuFolderId,
    onPlace: props.onPlaceCanvas, onError: props.onCanvasDragError,
    onHoverFolder: id => { if (!expanded.has(id)) props.onToggle(id); },
  });
  useImperativeHandle(props.cancelDragRef, () => magnetic.cancel, [magnetic.cancel]);
  const displayGroups = magnetic.previewGroups ?? dragGroups;
  const membersFor = (id: string) => (displayGroups.find(group => group.id === id)?.ids ?? []).flatMap(projectId => {
    const project = projectById.get(projectId); return project ? [project] : [];
  });
  const drop = magnetic.hoverFolderId !== null ? { folderId: magnetic.hoverFolderId, placement: 'inside' as const } : props.drop;
  const closeAndRun = (run: () => void, handoff = false) => { menuHandoff.current = handoff; setMenuFolderId(null); run(); };
  const rowDrop = (folderId: string) => drop?.folderId === folderId ? drop.placement : undefined;
  const canvasRows = (members: ProjectMeta[]) => members.map(project => <div key={project.id}
    className={`canvas-library-sidebar-slot${magnetic.hiddenId === project.id ? ' is-drag-placeholder' : ''}`}
    ref={element => magnetic.registerSlot(project.id, element)}>
    <div className="canvas-library-sidebar-canvas" ref={element => magnetic.registerCard(project.id, element)}>
      <button type="button" className="canvas-library-nav-row" disabled={busy} data-library-sidebar-canvas={project.id}
        draggable={false} {...magnetic.cardDragProps(project.id)}
        aria-current={project.id === activeId ? 'page' : undefined} data-tooltip={project.name} data-tooltip-overflow
        onClick={event => props.onPreview(project.id, event.currentTarget)}><Workflow size={14} /><span>{project.name}</span></button>
      <button type="button" className="canvas-library-icon-button" disabled={busy}
        aria-label={fmt(t('library.moveCanvas'), { name: project.name })} onClick={event => props.onMove(project.id, event.currentTarget)}>
        <FolderInput size={14} aria-hidden />
      </button>
    </div>
  </div>);
  return <>
    <aside ref={navRef} className="canvas-library-nav" aria-label={t('library.navigation')}
      data-cursor={magnetic.active ? 'dragging' : 'neutral'} {...magnetic.pointerHandlers}>
      <header className="canvas-library-nav-header">
        <button type="button" className="canvas-library-return" data-library-back disabled={props.backDisabled} onClick={props.onBack}>
          <ArrowLeft size={18} aria-hidden /><span>{t('library.back')}</span>
        </button>
        <button type="button" className="canvas-library-icon-button canvas-library-desktop-only ml-auto"
          aria-label={t('library.collapseNavigation')} onClick={props.onCollapse}><PanelLeftClose size={16} /></button>
        <button type="button" className="canvas-library-icon-button canvas-library-mobile-only ml-auto"
          aria-label={t('common.close')} onClick={props.onCloseMobile}><X size={16} /></button>
      </header>
      <button type="button" className={`canvas-library-nav-row${scope === null ? ' is-selected' : ''}`}
        aria-pressed={scope === null} data-library-folder="all" onClick={() => props.onScope(null)}>
        <LayoutGrid size={16} />{t('library.all')}<span className="canvas-library-nav-count text-meta font-normal">{projects.length}</span>
      </button>
      <section className="canvas-library-nav-section">
        <div className="canvas-library-nav-label">
          <h3 className="text-control font-medium">{t('library.folders')}</h3>
          <button type="button" className="canvas-library-icon-button" disabled={busy} data-library-new-folder aria-label={t('library.newFolder')}
            onClick={event => props.onNewFolder(event.currentTarget)}><FolderPlus size={16} /></button>
        </div>
        {folders.map(folder => {
          const children = membersFor(folder.id), open = expanded.has(folder.id);
          return <div key={folder.id}>
            <div className={`canvas-library-folder-row${scope === folder.id ? ' is-selected' : ''}`} draggable={!busy}
              data-library-folder-row={folder.id} data-library-drop={rowDrop(folder.id)} data-cursor={busy ? 'neutral' : 'draggable'}
              onDragStart={event => { if (magnetic.active) event.preventDefault(); else props.onDragStart({ kind: 'folder', id: folder.id }, event); }} onDragEnd={props.onDragEnd}
              onDragOver={event => props.onDragOver(folder.id, event)} onDrop={event => props.onDrop(folder.id, event)} onDragLeave={props.onDragLeave}>
              <span className="canvas-library-folder-grip" aria-hidden="true"><GripVertical size={12} /></span>
              <button type="button" className="canvas-library-icon-button" aria-expanded={open}
                aria-label={fmt(t(open ? 'library.collapseFolder' : 'library.expandFolder'), { name: folder.name })}
                onClick={() => props.onToggle(folder.id)}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
              <button type="button" className="canvas-library-nav-row" data-library-folder={folder.id}
                aria-pressed={scope === folder.id} onClick={() => props.onScope(folder.id)} data-tooltip={folder.name} data-tooltip-overflow>
                {open ? <FolderOpen size={16} /> : <Folder size={16} />}
                <span>{folder.name}</span><span className="canvas-library-nav-count text-meta font-normal">{children.length}</span>
              </button>
              <button type="button" className="canvas-library-icon-button" data-library-folder-menu={folder.id} disabled={busy}
                aria-label={fmt(t('library.folderActions'), { name: folder.name })} aria-haspopup="menu"
                aria-expanded={menuFolderId === folder.id} aria-controls={menuFolderId === folder.id ? menuId : undefined}
                onClick={event => { menuHandoff.current = false; menuButton.current = event.currentTarget; setMenuFolderId(before => before === folder.id ? null : folder.id); }}>
                <Ellipsis size={14} />
              </button>
            </div>
            {open && <div className="canvas-library-folder-children" data-library-sidebar-group={folder.id}>{children.length ? canvasRows(children)
              : <p className="text-meta text-ink-muted canvas-library-empty-children">{t('library.emptyFolder')}</p>}</div>}
          </div>;
        })}
      </section>
      <section className="canvas-library-nav-section">
        <div className={`canvas-library-folder-row${scope === '' ? ' is-selected' : ''}`} data-library-folder-row=""
          data-library-drop={rowDrop('')} onDragOver={event => props.onDragOver('', event)}
          onDrop={event => props.onDrop('', event)} onDragLeave={props.onDragLeave}>
          <button type="button" className="canvas-library-icon-button" aria-expanded={expanded.has('')}
            aria-label={fmt(t(expanded.has('') ? 'library.collapseFolder' : 'library.expandFolder'), { name: t('library.unfiled') })}
            onClick={() => props.onToggle('')}>{expanded.has('') ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
          <button type="button" className="canvas-library-nav-row" data-library-folder="" aria-pressed={scope === ''}
            onClick={() => props.onScope('')}><Inbox size={16} /><span>{t('library.unfiled')}</span>
            <span className="canvas-library-nav-count text-meta font-normal">{membersFor('').length}</span>
          </button>
        </div>
        {expanded.has('') && <div className="canvas-library-folder-children" data-library-sidebar-group="">{canvasRows(membersFor(''))}</div>}
      </section>
      {props.onArchived && <section className="canvas-library-nav-footer">
        <button type="button" className={`canvas-library-nav-row${props.archivedActive ? ' is-selected' : ''}`}
          data-library-archived aria-pressed={props.archivedActive ?? false} onClick={props.onArchived}>
          <Archive size={16} aria-hidden /><span>{t('library.archived')}</span>
          <span className="canvas-library-nav-count text-meta font-normal">{props.archivedCount ?? 0}</span>
        </button>
      </section>}
    </aside>
    {menuFolder && <CanvasLibraryMenu id={menuId} label={fmt(t('library.folderActions'), { name: menuFolder.name })}
      anchorRef={menuButton} suppressRestoreRef={menuHandoff} onClose={() => setMenuFolderId(null)}>
      <button type="button" role="menuitem" disabled={busy}
        onClick={() => closeAndRun(() => props.onRenameFolder(menuFolder.id, menuButton.current), true)}>
        <Pencil size={16} />{t('library.renameFolder')}
      </button>
      <button type="button" role="menuitem" disabled={busy || menuIndex <= 0} onClick={() => closeAndRun(() => {
        const target = folders[menuIndex - 1]; if (target) props.onReorderFolder(menuFolder.id, target.id, 'before');
      })}><ChevronUp size={16} />{t('library.folderUp')}</button>
      <button type="button" role="menuitem" disabled={busy || menuIndex >= folders.length - 1} onClick={() => closeAndRun(() => {
        const target = folders[menuIndex + 1]; if (target) props.onReorderFolder(menuFolder.id, target.id, 'after');
      })}><ChevronDown size={16} />{t('library.folderDown')}</button>
    </CanvasLibraryMenu>}
  </>;
}
