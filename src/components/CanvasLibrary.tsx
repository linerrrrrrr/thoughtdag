import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, FileDown, FileUp, Folder, Grid2X2, Inbox, LayoutList, LibraryBig, PanelLeft, Plus, Search, Undo2, X } from 'lucide-react';
import { fmt, t as translate, useT } from '../i18n';
import { duplicateLibraryCanvas, importLibraryCanvas } from '../lib/canvas-library-files';
import { toast } from '../lib/ui-store';
import { useCanvasLibraryDrag, type LibraryDragGroup, type LibraryPlacementIntent } from '../lib/use-canvas-library-drag';
import { useCanvasLibraryResize } from '../lib/use-canvas-library-resize';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useProjectActions } from '../lib/use-project-actions';
import { createProject, moveProjectToFolderWithUndo, orderLibraryProjects, placeLibraryProject, refreshProjectIndex,
  reorderProjectFolder, setProjectArchived, switchProject, undoLibraryOrganization, useProjects, type LibraryOrganizationUndo } from '../store/projects';
import CanvasLibraryCard from './CanvasLibraryCard';
import CanvasLibraryDialog, { type LibraryAction } from './CanvasLibraryDialog';
import CanvasLibraryPreviewDialog from './CanvasLibraryPreviewDialog';
import CanvasLibrarySidebar, { type LibraryDrag, type LibraryDrop } from './CanvasLibrarySidebar';
import CanvasLibraryStack from './CanvasLibraryStack';
import './CanvasLibrary.css';

interface Props {
  onClose: () => void;
  onSwitched: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

const INTERNAL_DRAG = 'application/x-thoughtdag-library';
const ARCHIVED_SCOPE = '@archived';
function isFileDrag(event: DragEvent) { return event.dataTransfer.types.includes('Files'); }

export default function CanvasLibrary({ onClose, onSwitched, triggerRef }: Props) {
  const t = useT(), pageTitleId = useId(), resultsId = useId();
  const { projects, folders, projectOrder, activeId } = useProjects();
  const projectActions = useProjectActions(onSwitched);
  const activeFolder = projects.find(project => project.id === activeId)?.folderId;
  // null = all; empty string = unfiled. Logical folders remain flat.
  const [scope, setScope] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(() => new Set(['', ...(activeFolder ? [activeFolder] : [])]));
  const [view, setView] = useState<'folders' | 'flat'>('folders');
  const [query, setQuery] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [action, setAction] = useState<LibraryAction | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [fileDragging, setFileDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [working, setWorking] = useState(false);
  const [undoReceipt, setUndoReceipt] = useState<LibraryOrganizationUndo | null>(null);
  const [folderDrop, setFolderDrop] = useState<LibraryDrop | null>(null);
  const [status, setStatus] = useState('');
  const dragDepth = useRef(0), importingRef = useRef(false), enteringRef = useRef(false), organizingRef = useRef(false), workingRef = useRef(false);
  const internalDrag = useRef<LibraryDrag | null>(null);
  const cancelDrag = useRef<() => void>(() => {});
  const cancelSidebarDrag = useRef<(() => void) | null>(null);
  const pickerDestination = useRef<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null), mainRef = useRef<HTMLElement>(null), navRef = useRef<HTMLElement>(null);
  const navButton = useRef<HTMLButtonElement>(null);
  const previewOpener = useRef<HTMLElement | null>(null), actionOpener = useRef<HTMLElement | null>(null);
  const navigationHandoff = useRef(false), input = useRef<HTMLInputElement>(null);
  // A move can remove the original opener. Never restore focus to a hidden or
  // detached card; the collection remains a usable fallback.
  const focusTarget = (opener: RefObject<HTMLElement | null>) => ({
    get current() { const current = opener.current; return current?.isConnected && current.getClientRects().length ? current : pageRef.current; },
  });
  const busy = projectActions.busy || entering || organizing || importing || working;
  const archived = scope === ARCHIVED_SCOPE;
  const isExternalFileDrag = (event: DragEvent) => isFileDrag(event) && !internalDrag.current && !event.dataTransfer.types.includes(INTERNAL_DRAG);
  const closeLibrary = () => { if (!enteringRef.current) onClose(); };
  useDismissableLayer({ open: true, refs: [pageRef], modal: true, dismissOnOutside: false, dismissOnEscape: !entering,
    restoreFocusRef: triggerRef, onDismiss: closeLibrary });
  useDismissableLayer({ open: mobileNav, refs: [navRef], modal: true, restoreFocusRef: navButton,
    get restoreFocus() { return !navigationHandoff.current; },
    dismissOnOutside: false, onDismiss: () => setMobileNav(false) });
  const resize = useCanvasLibraryResize({ pageRef, mainRef, collapsed: navCollapsed,
    disabled: busy || !!action || !!previewId, onBeforeResize: () => cancelDrag.current() });
  const narrowNav = resize.narrow;

  useEffect(() => { void refreshProjectIndex().catch(() => setStatus(translate('library.loadFailed'))); }, []);
  useEffect(() => { if (!narrowNav) setMobileNav(false); }, [narrowNav]);
  useEffect(() => { if (scope && scope !== ARCHIVED_SCOPE && !folders.some(folder => folder.id === scope)) setScope(null); }, [folders, scope]);
  useEffect(() => { if (previewId && !projects.some(project => project.id === previewId)) setPreviewId(null); }, [projects, previewId]);

  const ordered = useMemo(() => orderLibraryProjects(projects, projectOrder), [projects, projectOrder]);
  const visible = useMemo(() => ordered.filter(project => !project.archived), [ordered]);
  const archivedProjects = useMemo(() => ordered.filter(project => project.archived), [ordered]);
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects]);
  const grouped = useMemo(() => {
    const result = new Map<string, typeof visible>(), knownFolders = new Set(folders.map(folder => folder.id));
    for (const project of visible) {
      const key = project.folderId && knownFolders.has(project.folderId) ? project.folderId : '';
      const group = result.get(key);
      if (group) group.push(project); else result.set(key, [project]);
    }
    return result;
  }, [visible, folders]);
  const selected = folders.find(folder => folder.id === scope);
  const name = selected?.name ?? t(archived ? 'library.archived' : scope === '' ? 'library.unfiled' : 'library.all');
  const scopedMembers = useMemo(() => archived ? archivedProjects : scope === null ? visible : grouped.get(scope) ?? [],
    [archived, archivedProjects, scope, visible, grouped]);
  const needle = query.trim().toLocaleLowerCase();
  const destination = selected?.id ?? null;
  const destinationName = selected?.name ?? t('library.unfiled');
  const previewProject = previewId ? projectById.get(previewId) : undefined;
  const folderName = (id: string | null | undefined) => folders.find(folder => folder.id === id)?.name ?? t('library.unfiled');
  const showGrouped = scope === null && view === 'folders' && !needle;
  const unfiledLabel = t('library.unfiled'), sectionLabel = t(selected ? 'library.folderCanvases' : 'library.canvases');
  const sections = useMemo(() => {
    if (showGrouped) return [...folders.map(folder => ({ id: folder.id, name: folder.name, folderId: folder.id as string | null | undefined,
      members: grouped.get(folder.id) ?? [] })),
    { id: '', name: unfiledLabel, folderId: null, members: grouped.get('') ?? [] }].filter(section => section.members.length);
    return [{ id: scope ?? 'all', name: sectionLabel,
      folderId: scope === null || archived ? undefined : scope || null,
      members: scopedMembers.filter(project => project.name.toLocaleLowerCase().includes(needle) || project.id.toLocaleLowerCase().includes(needle)) }];
  }, [showGrouped, folders, grouped, scope, archived, scopedMembers, needle, unfiledLabel, sectionLabel]);
  const dragGroups = useMemo<LibraryDragGroup[]>(() => sections.map(section => ({ id: section.id,
    folderId: section.folderId, ids: section.members.map(project => project.id) })), [sections]);

  const selectScope = (id: string | null) => {
    cancelDrag.current(); setScope(id); setQuery('');
    mainRef.current?.scrollTo({ top: 0, behavior: 'instant' });
    if (id !== null && id !== ARCHIVED_SCOPE) setExpanded(before => new Set(before).add(id));
    if (mobileNav) requestAnimationFrame(() => navButton.current?.focus({ preventScroll: true }));
    setMobileNav(false);
  };
  const toggleExpanded = (id: string) => setExpanded(before => {
    const next = new Set(before); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  const showPreview = (id: string, opener: HTMLElement | null) => {
    if (busy) return;
    previewOpener.current = mobileNav ? navButton.current : opener;
    navigationHandoff.current = mobileNav;
    setMobileNav(false); setPreviewId(id);
  };
  const showAction = (next: LibraryAction, opener: HTMLElement | null) => {
    if (busy) return;
    actionOpener.current = mobileNav ? navButton.current : opener;
    navigationHandoff.current = mobileNav;
    setMobileNav(false); setAction(next);
  };
  const openCanvas = async (id: string) => {
    if (enteringRef.current || busy || useProjects.getState().switching) return;
    enteringRef.current = true; setEntering(true);
    try {
      const previousId = useProjects.getState().activeId;
      if (previousId !== id) await switchProject(id);
      // A protected document can prevent switching without rejecting.
      if (useProjects.getState().activeId !== id) { toast('error', t('library.loadFailed')); return; }
      if (previousId !== id) onSwitched();
      onClose();
    } catch (cause) { toast('error', cause instanceof Error ? cause.message : t('library.loadFailed')); }
    finally { enteringRef.current = false; setEntering(false); }
  };
  const fail = (cause: unknown) => toast('error', cause instanceof Error ? cause.message : t('library.actionFailed'));
  const organize = async (operation: () => Promise<LibraryOrganizationUndo | null>, message: string) => {
    if (organizingRef.current || enteringRef.current || importingRef.current || workingRef.current || useProjects.getState().switching) throw new Error(t('library.actionFailed'));
    organizingRef.current = true; setOrganizing(true);
    try {
      const receipt = await operation();
      if (receipt) { setUndoReceipt(receipt); setStatus(message); }
    } finally { organizingRef.current = false; setOrganizing(false); }
  };
  const moveCanvas = async (id: string, folderId: string | null) => {
    await organize(() => moveProjectToFolderWithUndo(id, folderId), fmt(t('library.movedCanvas'), { name: projectById.get(id)?.name ?? '', folder: folderName(folderId) }));
    setExpanded(before => new Set(before).add(folderId ?? ''));
  };
  const placeCanvas = async (intent: LibraryPlacementIntent) => {
    await organize(() => placeLibraryProject(intent.projectId, intent.folderId, intent.targetId, intent.placement), t('library.canvasesReordered'));
    if (intent.folderId !== undefined) setExpanded(before => new Set(before).add(intent.folderId ?? ''));
  };
  const dragDisabled = busy || resize.active || archived || !!action || !!previewId;
  const magnetic = useCanvasLibraryDrag({ surface: 'main', scopeKey: `${scope ?? 'all'}:${view}:${needle}`, groups: dragGroups, items: visible,
    rootRef: mainRef, scrollRef: mainRef, disabled: dragDisabled,
    onPlace: placeCanvas, onError: fail,
  });
  cancelDrag.current = () => { magnetic.cancel(); cancelSidebarDrag.current?.(); };
  const displayGroups = magnetic.previewGroups ?? dragGroups;
  const reorderFolder = (id: string, targetId: string, placement: 'before' | 'after') => {
    void organize(() => reorderProjectFolder(id, targetId, placement), t('library.foldersReordered')).catch(fail);
  };
  const undoOrganization = async () => {
    if (!undoReceipt || busy || organizingRef.current) return;
    organizingRef.current = true; setOrganizing(true);
    try {
      const result = await undoLibraryOrganization(undoReceipt); setUndoReceipt(null);
      setStatus(t(result === 'undone' ? 'library.organizationUndone' : result === 'conflict' ? 'library.undoConflict' : 'library.undoMissing'));
    } catch (cause) { fail(cause); }
    finally { organizingRef.current = false; setOrganizing(false); }
  };
  const runWork = async (operation: () => Promise<void>) => {
    if (busy || workingRef.current) return;
    workingRef.current = true; setWorking(true);
    try { await operation(); } catch (cause) { fail(cause); }
    finally { workingRef.current = false; setWorking(false); }
  };
  const duplicate = (id: string) => void runWork(async () => {
    const copied = await duplicateLibraryCanvas(id); setStatus(fmt(t('library.duplicated'), { name: copied }));
  });
  const restoreCanvas = (id: string) => void runWork(async () => {
    await setProjectArchived(id, false);
    setStatus(fmt(t('library.restoredCanvas'), { name: projectById.get(id)?.name ?? '' }));
  });
  const createAtBlank = (event: MouseEvent<HTMLElement>) => {
    if (archived || busy || magnetic.active || resize.active || action || previewId || event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest('button, input, textarea, select, a, h1, h2, nav, [data-canvas-library-card], [data-editor]')) return;
    if (!target.matches('main, [data-collection-part="groups"], [data-collection-part="section"], .canvas-library-grid, .canvas-library-empty')) return;
    const scrollport = mainRef.current;
    if (!scrollport) return;
    const bounds = scrollport.getBoundingClientRect(), scale = bounds.width / scrollport.offsetWidth;
    if (event.clientX >= bounds.left + scrollport.clientWidth * scale) return;
    event.preventDefault(); event.stopPropagation();
    const section = target.closest<HTMLElement>('[data-library-section-folder]');
    const folderId = section ? section.dataset.librarySectionFolder || null : destination;
    void runWork(async () => {
      const id = await createProject(t('library.untitledCanvas'), 'chat', { folderId, activate: false });
      setQuery(''); setExpanded(before => new Set(before).add(folderId ?? ''));
      setStatus(fmt(t('library.createdCanvas'), { folder: folderName(folderId) }));
      requestAnimationFrame(() => pageRef.current?.querySelector<HTMLButtonElement>(`[data-canvas-library-card="${CSS.escape(id)}"] .canvas-library-card-open`)?.focus({ preventScroll: true }));
    });
  };

  // Folder ordering keeps the native list gesture. Canvas gestures use the
  // magnetic controller; external file drags have their own import boundary.
  const endInternalDrag = () => { internalDrag.current = null; setFolderDrop(null); };
  const startInternalDrag = (item: LibraryDrag, event: DragEvent<HTMLElement>) => {
    if (busy || magnetic.active || item.kind !== 'folder') { event.preventDefault(); return; }
    event.stopPropagation(); internalDrag.current = item;
    dragDepth.current = 0; setFileDragging(false);
    event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(INTERNAL_DRAG, JSON.stringify(item));
  };
  const dragOverFolder = (folderId: string, event: DragEvent<HTMLElement>) => {
    const item = internalDrag.current;
    if (!item || busy || !folderId || folderId === item.id || !event.dataTransfer.types.includes(INTERNAL_DRAG)) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
    const bounds = event.currentTarget.getBoundingClientRect();
    setFolderDrop({ folderId, placement: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' });
  };
  const dropOnFolder = (folderId: string, event: DragEvent<HTMLElement>) => {
    const item = internalDrag.current;
    if (!item || busy || event.dataTransfer.getData(INTERNAL_DRAG) !== JSON.stringify(item)) return;
    event.preventDefault(); event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect(); endInternalDrag();
    if (folderId && folderId !== item.id) reorderFolder(item.id, folderId, event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after');
  };
  const importFiles = async (files: File[], folderId: string | null) => {
    if (!files.length || importingRef.current || organizingRef.current || enteringRef.current || workingRef.current || projectActions.busy || useProjects.getState().switching) return;
    importingRef.current = true; setImporting(true); setStatus('');
    const label = folderName(folderId); let imported = 0; const failed: string[] = [];
    try {
      for (const file of files) {
        try {
          const result = await importLibraryCanvas(file, folderId);
          if (result === 'imported') imported++;
          else if (typeof result === 'object') failed.push(fmt(t('library.fileIssue'), { file: file.name, reason: result.error }));
        } catch (cause) { failed.push(fmt(t('library.fileIssue'), { file: file.name, reason: cause instanceof Error ? cause.message : t('library.actionFailed') })); }
      }
      const notes = [];
      if (imported) notes.push(fmt(t('library.imported'), { n: imported, name: label }));
      if (failed.length) notes.push(fmt(t('library.importFailed'), { names: failed.join(t('library.listSeparator')) }));
      setStatus(notes.join(' '));
    } finally { importingRef.current = false; setImporting(false); }
  };

  return createPortal(<div className="canvas-library-overlay text-control" data-type-surface="portal" data-canvas-library
    onDragOver={event => { if (isFileDrag(event)) { event.preventDefault(); event.stopPropagation(); } }}
    onDrop={event => { if (isFileDrag(event)) { event.preventDefault(); event.stopPropagation(); } }}>
    <div ref={pageRef} style={resize.style} data-cursor="neutral"
      className={`canvas-library-page${narrowNav ? ' is-nav-drawer' : navCollapsed ? ' is-nav-collapsed' : ''}${mobileNav ? ' is-nav-open' : ''}`}
      role="dialog" aria-modal="true" aria-label={t('library.title')} tabIndex={-1}>
      {mobileNav && <button type="button" className="canvas-library-backdrop" data-tooltip="" aria-label={t('common.close')} onClick={() => setMobileNav(false)} />}
      <CanvasLibrarySidebar navRef={navRef} projects={visible} folders={folders} grouped={grouped} activeId={activeId}
        scope={scope} expanded={expanded} busy={busy} drop={folderDrop} onScope={selectScope} onToggle={toggleExpanded}
        dragDisabled={dragDisabled || (narrowNav ? !mobileNav : navCollapsed)} cancelDragRef={cancelSidebarDrag}
        onPlaceCanvas={placeCanvas} onCanvasDragError={fail}
        onBack={closeLibrary} backDisabled={entering} archivedCount={archivedProjects.length} archivedActive={archived} onArchived={() => selectScope(ARCHIVED_SCOPE)}
        onOpen={id => void openCanvas(id)} onMove={(id, opener) => showAction({ type: 'move', projectId: id }, opener)}
        onNewFolder={opener => showAction({ type: 'new-folder' }, opener)}
        onRenameFolder={(id, opener) => showAction({ type: 'rename-folder', folderId: id }, opener)}
        onReorderFolder={reorderFolder} onCollapse={() => { cancelSidebarDrag.current?.(); setNavCollapsed(true); requestAnimationFrame(() => navButton.current?.focus()); }}
        onCloseMobile={() => { cancelSidebarDrag.current?.(); setMobileNav(false); }} onDragStart={startInternalDrag} onDragEnd={endInternalDrag}
        onDragOver={dragOverFolder} onDrop={dropOnFolder} onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFolderDrop(null);
        }} />
      <button type="button" className="canvas-library-resize" {...resize.navProps} aria-label={t('library.resizeNavigation')} />
      <main ref={mainRef} className="canvas-library-main" data-page-profile="collection" data-cursor={magnetic.active ? 'dragging' : 'neutral'} aria-labelledby={pageTitleId} data-drag-active={fileDragging}
        {...magnetic.pointerHandlers}
        onDoubleClick={createAtBlank}
        onDragEnter={event => {
          if (!isExternalFileDrag(event) || archived) return;
          event.preventDefault(); event.stopPropagation(); dragDepth.current++; setFileDragging(true);
        }} onDragOver={event => {
          if (!isExternalFileDrag(event) || archived) return;
          event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
        }} onDragLeave={event => {
          if (!isExternalFileDrag(event)) return;
          event.preventDefault(); event.stopPropagation(); dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setFileDragging(false);
        }} onDrop={event => {
          if (!isExternalFileDrag(event)) return;
          event.preventDefault(); event.stopPropagation(); dragDepth.current = 0; setFileDragging(false);
          if (!archived) void importFiles(Array.from(event.dataTransfer.files), destination);
        }}>
        <div className="canvas-library-path"><nav className="canvas-library-breadcrumb" aria-label={t('library.navigation')}>
          <button type="button" ref={navButton} className="canvas-library-button canvas-library-nav-toggle" data-library-nav-toggle
            aria-expanded={narrowNav ? mobileNav : !navCollapsed} onClick={() => {
              navigationHandoff.current = false;
              if (narrowNav) setMobileNav(before => !before);
              else { setNavCollapsed(false); requestAnimationFrame(() => navRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })); }
            }}><PanelLeft size={16} />{t('library.navigation')}</button>
          <button type="button" className="canvas-library-crumb" onClick={() => selectScope(null)}>
            <LibraryBig size={16} aria-hidden />{t('library.title')}
          </button>
          {scope !== null && <><ChevronRight size={14} /><span className="truncate" data-tooltip={name} data-tooltip-overflow>{name}</span></>}
        </nav>
          {(status || undoReceipt) && <div role="status" aria-live="polite" className="canvas-library-status text-control">
            <span data-tooltip={status} data-tooltip-overflow>{status}</span>
            {undoReceipt && <button type="button" className="canvas-library-button" data-library-undo disabled={busy} onClick={() => void undoOrganization()}>
              <Undo2 size={15} />{t('library.undoOrganization')}</button>}
          </div>}
        </div>
        <div className="canvas-library-groups" data-collection-part="groups">
          <header className="canvas-library-header">
            <div className="canvas-library-titlebar"><div className="canvas-library-title">
              <h1 id={pageTitleId} data-collection-part="title">{name}</h1>
              <span className="canvas-library-count" data-collection-part="metadata">{fmt(t('library.count'), { n: scopedMembers.length })}</span>
            </div><div className="canvas-library-actions">
              {!archived && <><button type="button" data-library-upload data-collection-part="utility" className="canvas-library-button canvas-library-import"
                disabled={busy} aria-busy={importing} onClick={() => { pickerDestination.current = destination; input.current?.click(); }}>
                <FileUp size={16} />{t(importing ? 'library.importing' : 'library.import')}</button>
              <button type="button" data-library-new-canvas data-collection-part="primary-action" disabled={busy}
                onClick={event => showAction({ type: 'new-canvas', folderId: destination }, event.currentTarget)}><Plus size={16} />{t('switcher.newCanvas')}</button></>}
            </div></div>
            <div className="canvas-library-toolbar">
              {scope === null && <div className="canvas-library-view" role="group" aria-label={t('library.viewMode')}>
                <button type="button" className="canvas-library-button" data-library-view="folders" aria-pressed={view === 'folders'}
                  onClick={() => { magnetic.cancel(); setView('folders'); }}><LayoutList size={16} />{t('library.byFolder')}</button>
                <button type="button" className="canvas-library-button" data-library-view="flat" aria-pressed={view === 'flat'}
                  onClick={() => { magnetic.cancel(); setView('flat'); }}><Grid2X2 size={16} />{t('library.flat')}</button>
              </div>}
              {selected && <button type="button" className="canvas-library-button" data-library-export data-collection-part="utility" disabled={busy}
                onClick={event => showAction({ type: 'export', folderId: selected.id }, event.currentTarget)}><FileDown size={16} />{t('library.exportFolder')}</button>}
              <label className="canvas-library-search" data-editor-frame="field"><Search size={16} aria-hidden />
                <input type="search" data-editor="embedded" value={query} data-library-search aria-label={t('library.searchCanvases')} placeholder={t('library.searchCanvases')}
                  onChange={event => setQuery(event.target.value)} />
                {query && <button type="button" className="canvas-library-icon-button" aria-label={t('library.clearSearch')} onClick={() => setQuery('')}><X size={14} /></button>}
              </label>
              <input ref={input} type="file" multiple accept=".json,application/json" hidden data-library-file-input onChange={event => {
                const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; void importFiles(files, pickerDestination.current);
              }} />
            </div>
            {fileDragging && <p className="canvas-library-file-drop text-control">{fmt(t('library.dropHint'), { name: destinationName })}</p>}
          </header>
          {sections.map((section, index) => {
            const ids = displayGroups.find(group => group.id === section.id)?.ids ?? [];
            // Only cap the rendered row. Dragging, search and navigation use the complete folder.
            const stacked = showGrouped && ids.length > Math.min(3, resize.columns);
            const row = stacked ? ids.slice(0, resize.columns - 1) : ids;
            // Prefer the next three canvases, filling the back of a short stack from the row.
            const stackIds = stacked ? ids.slice(0, row.length + 3).slice(-3).reverse() : [];
            return <section key={section.id} data-collection-part="section" aria-labelledby={`${resultsId}-${index}`}
              data-library-section-folder={section.folderId === undefined ? undefined : section.folderId ?? ''}>
              <div className="canvas-library-group-heading" data-library-folder-row={showGrouped ? section.id : undefined}
                data-library-drop={magnetic.hoverFolderId === section.id ? 'inside' : undefined}>
                <h2 id={`${resultsId}-${index}`} data-collection-part="section-title">
                  {showGrouped ? <button type="button" className="canvas-library-group-open" onClick={() => selectScope(section.id)}
                    aria-label={section.name} aria-description={t(section.id ? 'library.browseFolder' : 'library.browseUnfiled')}
                    data-tooltip={section.name} data-tooltip-overflow>
                    {section.id ? <Folder size={20} aria-hidden /> : <Inbox size={20} aria-hidden />}
                    <span className="truncate">{section.name}</span>
                    <span data-collection-part="metadata">{ids.length}</span>
                  </button> : section.name}
                </h2>
                {!showGrouped && <span data-collection-part="metadata">{ids.length}</span>}
                {!archived && <button type="button" className="canvas-library-icon-button canvas-library-group-create" disabled={busy}
                  aria-label={fmt(t('library.newCanvasInFolder'), { name: section.folderId === undefined ? destinationName : folderName(section.folderId) })}
                  onClick={event => showAction({ type: 'new-canvas', folderId: section.folderId ?? destination }, event.currentTarget)}><Plus size={16} /></button>}
              </div>
              <div ref={element => magnetic.registerGrid(section.id, element)} className={ids.length || showGrouped ? 'canvas-library-grid' : 'canvas-library-empty'}
                data-collection-part="items" data-library-empty={!ids.length ? '' : undefined}>
                {row.map(id => {
                  const project = projectById.get(id);
                  if (!project) return null;
                  return <div key={id} className={`canvas-library-slot${magnetic.hiddenId === id ? ' is-drag-placeholder' : ''}`}
                    ref={element => { magnetic.registerSlot(id, element); magnetic.registerCard(id, element?.querySelector<HTMLElement>('.canvas-library-card') ?? null); }}>
                    <CanvasLibraryCard project={project} active={id === activeId} busy={busy} dragging={magnetic.hiddenId === id}
                      onPointerDown={magnetic.cardDragProps(id).onPointerDown}
                      folderLabel={(!showGrouped && scope === null) || archived ? folderName(project.folderId) : undefined}
                      onFolderNavigate={() => selectScope(folders.some(folder => folder.id === project.folderId) ? project.folderId ?? '' : '')}
                      onOpen={() => void openCanvas(id)} onPreview={opener => showPreview(id, opener)} onDuplicate={() => duplicate(id)}
                      onMove={opener => showAction({ type: 'move', projectId: id }, opener)} onManage={kind => void projectActions.run(project, kind)}
                      onRestore={() => restoreCanvas(id)} />
                  </div>;
                })}
                {stacked && <CanvasLibraryStack folderId={section.id} name={section.name} count={ids.length}
                  projects={stackIds.flatMap(id => projectById.get(id) ?? [])}
                  activeId={activeId} current={!!activeId && !row.includes(activeId) && ids.includes(activeId)}
                  drop={magnetic.hoverFolderId === section.id} onOpen={() => selectScope(section.id)} />}
                {!ids.length && !showGrouped && <p>{t(needle ? 'library.noSearchResults' : 'library.emptyFolder')}</p>}
              </div>
            </section>;
          })}
          {showGrouped && !sections.length && <section data-collection-part="section" aria-labelledby={`${resultsId}-empty`}>
            <h2 id={`${resultsId}-empty`} data-collection-part="section-title">{t('library.canvases')}</h2>
            <div className="canvas-library-empty" data-library-empty><p>{t('library.emptyFolder')}</p></div>
          </section>}
          {showGrouped && folders.some(folder => !grouped.get(folder.id)?.length) && <div className="canvas-library-empty-folders">
            <span data-collection-part="metadata">{t('library.emptyFolders')}</span>
            {folders.filter(folder => !grouped.get(folder.id)?.length).map(folder => <button key={folder.id} type="button"
              className="canvas-library-button" data-library-folder-row={folder.id} data-library-drop={magnetic.hoverFolderId === folder.id ? 'inside' : undefined}
              onClick={() => selectScope(folder.id)}><Folder size={15} /><span className="truncate">{folder.name}</span><span data-collection-part="metadata">0</span></button>)}
          </div>}
        </div>
      </main>
      <div className="canvas-library-edge" aria-hidden />
      {previewProject && <CanvasLibraryPreviewDialog project={previewProject} active={previewProject.id === activeId}
        folderName={folderName(previewProject.folderId)} busy={busy} restoreFocusRef={focusTarget(previewOpener)}
        onClose={() => setPreviewId(null)} onMove={opener => showAction({ type: 'move', projectId: previewProject.id }, opener)}
        onDuplicate={() => duplicate(previewProject.id)} onManage={kind => void projectActions.run(previewProject, kind)}
        onRestore={() => restoreCanvas(previewProject.id)}
        onEnter={() => void openCanvas(previewProject.id)} />}
      {action && <CanvasLibraryDialog key={JSON.stringify(action)} action={action} restoreFocusRef={focusTarget(actionOpener)}
        onClose={() => setAction(null)} onFolderCreated={selectScope} onMove={moveCanvas} />}
    </div>
    <button type="button" tabIndex={-1} className="canvas-library-side-dismiss" data-tooltip="" disabled={entering} onClick={closeLibrary} aria-label={t('library.back')} />
  </div>, document.body);
}
