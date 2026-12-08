import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type DragEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronRight, FileDown, FileUp, Folder, Inbox, PanelLeft, Plus, Search, Undo2, X } from 'lucide-react';
import { fmt, t as translate, useT } from '../i18n';
import { importLibraryCanvas } from '../lib/canvas-library-files';
import { screenToUi, uiRect } from '../lib/ui-scale';
import { toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useProjectActions } from '../lib/use-project-actions';
import { moveProjectToFolderWithUndo, refreshProjectIndex, reorderProjectFolder, switchProject, undoLibraryOrganization, useProjects, type LibraryOrganizationUndo } from '../store/projects';
import CanvasLibraryCard from './CanvasLibraryCard';
import CanvasLibraryDialog, { type LibraryAction } from './CanvasLibraryDialog';
import CanvasLibraryPreviewDialog from './CanvasLibraryPreviewDialog';
import CanvasLibrarySidebar, { type LibraryDrag, type LibraryDrop } from './CanvasLibrarySidebar';
import './CanvasLibrary.css';

interface Props {
  onClose: () => void;
  onSwitched: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

const INTERNAL_DRAG = 'application/x-thoughtdag-library';
const DEFAULT_NAV_WIDTH = 248;
function isFileDrag(event: DragEvent) { return event.dataTransfer.types.includes('Files'); }

export default function CanvasLibrary({ onClose, onSwitched, triggerRef }: Props) {
  const t = useT(), pageTitleId = useId(), resultsId = useId();
  const { projects, folders, activeId } = useProjects();
  const projectActions = useProjectActions(onSwitched);
  const activeFolder = projects.find(project => project.id === activeId)?.folderId;
  // null = all canvases; empty string = unfiled canvases. Folders remain flat.
  const [scope, setScope] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(() => new Set(['', ...(activeFolder ? [activeFolder] : [])]));
  const [view, setView] = useState<'folders' | 'recent'>('folders');
  const [query, setQuery] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const [narrowNav, setNarrowNav] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [navWidth, setNavWidth] = useState(DEFAULT_NAV_WIDTH);
  const [resizeActive, setResizeActive] = useState(false);
  const [action, setAction] = useState<LibraryAction | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [fileDragging, setFileDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [undoReceipt, setUndoReceipt] = useState<LibraryOrganizationUndo | null>(null);
  const [drop, setDrop] = useState<LibraryDrop | null>(null);
  const [dragHint, setDragHint] = useState('');
  const [status, setStatus] = useState('');
  const dragDepth = useRef(0), importingRef = useRef(false), enteringRef = useRef(false), organizingRef = useRef(false);
  const internalDrag = useRef<LibraryDrag | null>(null);
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredFolder = useRef<string | null>(null);
  const resize = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const pickerDestination = useRef<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const navButton = useRef<HTMLButtonElement>(null);
  const resizeButton = useRef<HTMLButtonElement>(null);
  const previewOpener = useRef<HTMLElement | null>(null);
  const actionOpener = useRef<HTMLElement | null>(null);
  const navigationHandoff = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  // Moving a canvas can remove its card from this directory. Restore to the
  // library itself when the original trigger no longer exists or is hidden.
  const focusTarget = (opener: RefObject<HTMLElement | null>) => ({
    get current() { const current = opener.current; return current?.isConnected && current.getClientRects().length ? current : pageRef.current; },
  });
  const busy = projectActions.busy || entering || organizing || importing;
  const isExternalFileDrag = (event: DragEvent) => isFileDrag(event) && !internalDrag.current && !event.dataTransfer.types.includes(INTERNAL_DRAG);
  const closeLibrary = () => { if (!enteringRef.current) onClose(); };
  useDismissableLayer({ open: true, refs: [pageRef], modal: true, dismissOnOutside: false, dismissOnEscape: !entering,
    restoreFocusRef: triggerRef, onDismiss: closeLibrary });
  useDismissableLayer({ open: mobileNav, refs: [navRef], modal: true, restoreFocusRef: navButton,
    get restoreFocus() { return !navigationHandoff.current; },
    dismissOnOutside: false, onDismiss: () => setMobileNav(false) });
  const finishResize = (cancel: boolean) => {
    const current = resize.current;
    if (cancel && current) setNavWidth(current.startWidth);
    resize.current = null; setResizeActive(false);
    if (current && resizeButton.current?.hasPointerCapture(current.pointerId)) resizeButton.current.releasePointerCapture(current.pointerId);
  };
  useDismissableLayer({ open: resizeActive, refs: [resizeButton], dismissOnOutside: false,
    restoreFocusRef: resizeButton, onDismiss: () => finishResize(true) });
  useEffect(() => {
    void refreshProjectIndex().catch(() => setStatus(translate('library.loadFailed')));
    return () => { if (expandTimer.current) clearTimeout(expandTimer.current); };
  }, []);
  useEffect(() => {
    const container = pageRef.current?.parentElement;
    if (!container) return;
    const update = () => {
      const narrow = uiRect(container).width <= 42 * parseFloat(getComputedStyle(document.documentElement).fontSize);
      setNarrowNav(narrow);
      if (!narrow) setMobileNav(false);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (scope && !folders.some(folder => folder.id === scope)) setScope(null); }, [folders, scope]);
  useEffect(() => {
    if (previewId && !projects.some(project => project.id === previewId && !project.archived)) setPreviewId(null);
  }, [projects, previewId]);

  const visible = useMemo(() => projects.filter(project => !project.archived).sort((a, b) => b.updatedAt - a.updatedAt), [projects]);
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
  const name = selected?.name ?? t(scope === '' ? 'library.unfiled' : 'library.all');
  const scopedMembers = scope === null ? visible : grouped.get(scope) ?? [];
  const needle = query.trim().toLocaleLowerCase();
  const members = scopedMembers.filter(project => project.name.toLocaleLowerCase().includes(needle));
  const destination = selected?.id ?? null;
  const destinationName = selected?.name ?? t('library.unfiled');
  const previewProject = visible.find(project => project.id === previewId);
  const folderName = (id: string | null | undefined) => folders.find(folder => folder.id === id)?.name ?? t('library.unfiled');
  const showGrouped = scope === null && view === 'folders' && !needle;
  const sections = showGrouped
    ? [...folders.map(folder => ({ id: folder.id, name: folder.name, members: grouped.get(folder.id) ?? [] })),
      { id: '', name: t('library.unfiled'), members: grouped.get('') ?? [] }].filter(section => section.members.length)
    : [{ id: scope ?? 'all', name: t(selected ? 'library.folderCanvases' : 'library.canvases'), members }];
  const selectScope = (id: string | null) => {
    setScope(id); setQuery('');
    if (id !== null) setExpanded(before => new Set(before).add(id));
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
  const openCanvas = async (id: string) => {
    if (enteringRef.current || busy || useProjects.getState().switching) return;
    enteringRef.current = true; setEntering(true);
    try {
      const previousId = useProjects.getState().activeId;
      if (previousId !== id) await switchProject(id);
      // switchProject can intentionally return without switching (e.g. a
      // protected document). A resolved promise alone is not a navigation.
      if (useProjects.getState().activeId !== id) {
        toast('error', t('library.loadFailed')); return;
      }
      if (previousId !== id) onSwitched();
      onClose();
    } catch (cause) {
      toast('error', cause instanceof Error ? cause.message : t('library.loadFailed'));
    } finally { enteringRef.current = false; setEntering(false); }
  };
  const organize = async (operation: () => Promise<LibraryOrganizationUndo | null>, message: string) => {
    if (organizingRef.current || enteringRef.current || importingRef.current || useProjects.getState().switching) throw new Error(t('library.actionFailed'));
    organizingRef.current = true; setOrganizing(true);
    try {
      const receipt = await operation();
      if (receipt) { setUndoReceipt(receipt); setStatus(message); }
    } finally { organizingRef.current = false; setOrganizing(false); }
  };
  const moveCanvas = async (id: string, folderId: string | null) => {
    const project = projects.find(item => item.id === id);
    await organize(() => moveProjectToFolderWithUndo(id, folderId), fmt(t('library.movedCanvas'), { name: project?.name ?? '', folder: folderName(folderId) }));
    setExpanded(before => new Set(before).add(folderId ?? ''));
  };
  const reorderFolder = (id: string, targetId: string, placement: 'before' | 'after') => {
    void organize(() => reorderProjectFolder(id, targetId, placement), t('library.foldersReordered'))
      .catch(cause => toast('error', cause instanceof Error ? cause.message : t('library.actionFailed')));
  };
  const undoOrganization = async () => {
    if (!undoReceipt || organizingRef.current || enteringRef.current || importingRef.current || useProjects.getState().switching) return;
    organizingRef.current = true; setOrganizing(true);
    try {
      const result = await undoLibraryOrganization(undoReceipt);
      setUndoReceipt(null);
      setStatus(t(result === 'undone' ? 'library.organizationUndone' : result === 'conflict' ? 'library.undoConflict' : 'library.undoMissing'));
    } catch (cause) { toast('error', cause instanceof Error ? cause.message : t('library.actionFailed')); }
    finally { organizingRef.current = false; setOrganizing(false); }
  };
  const clearHover = () => {
    if (expandTimer.current) clearTimeout(expandTimer.current);
    expandTimer.current = null; hoveredFolder.current = null;
  };
  const endInternalDrag = () => { internalDrag.current = null; setDrop(null); setDragHint(''); clearHover(); };
  const startInternalDrag = (item: LibraryDrag, event: DragEvent<HTMLElement>) => {
    if (busy) { event.preventDefault(); return; }
    event.stopPropagation(); internalDrag.current = item;
    dragDepth.current = 0; setFileDragging(false);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(INTERNAL_DRAG, JSON.stringify(item));
    setDragHint(t(item.kind === 'canvas' ? 'library.dragCanvasHint' : 'library.dragFolderHint'));
  };
  const dragOverFolder = (folderId: string, event: DragEvent<HTMLElement>) => {
    const item = internalDrag.current;
    if (!item || busy || isExternalFileDrag(event) || !event.dataTransfer.types.includes(INTERNAL_DRAG)) return;
    if (item.kind === 'folder' && (!folderId || folderId === item.id)) { setDrop(null); return; }
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
    if (item.kind === 'canvas') {
      setDrop({ folderId, placement: 'inside' });
      setDragHint(fmt(t('library.dropInto'), { name: folderName(folderId) }));
      if (hoveredFolder.current !== folderId) {
        clearHover(); hoveredFolder.current = folderId;
        if (!expanded.has(folderId)) expandTimer.current = setTimeout(() => {
          if (internalDrag.current?.kind === 'canvas' && hoveredFolder.current === folderId) setExpanded(before => new Set(before).add(folderId));
        }, 650);
      }
    } else {
      clearHover();
      const bounds = event.currentTarget.getBoundingClientRect(), placement = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
      setDrop({ folderId, placement });
      setDragHint(fmt(t(placement === 'before' ? 'library.dropBefore' : 'library.dropAfter'), { name: folderName(folderId) }));
    }
  };
  const dropOnFolder = (folderId: string, event: DragEvent<HTMLElement>) => {
    const item = internalDrag.current;
    if (!item || busy || event.dataTransfer.getData(INTERNAL_DRAG) !== JSON.stringify(item)) return;
    event.preventDefault(); event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect(), placement = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
    endInternalDrag();
    if (item.kind === 'canvas') void moveCanvas(item.id, folderId || null).catch(cause => toast('error', cause instanceof Error ? cause.message : t('library.actionFailed')));
    else if (folderId && folderId !== item.id) reorderFolder(item.id, folderId, placement);
  };
  const leaveFolder = (event: DragEvent<HTMLElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDrop(null); clearHover();
  };
  const importFiles = async (files: File[], folderId: string | null) => {
    if (!files.length || importingRef.current || organizingRef.current || enteringRef.current || projectActions.busy || useProjects.getState().switching) return;
    importingRef.current = true; setImporting(true); setStatus('');
    const label = folderName(folderId); let imported = 0; const failed: string[] = [];
    try {
      // Backups can request confirmation; present only one request at a time.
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
  const showAction = (next: LibraryAction, opener: HTMLElement | null) => {
    if (busy) return;
    actionOpener.current = mobileNav ? navButton.current : opener;
    navigationHandoff.current = mobileNav;
    setMobileNav(false); setAction(next);
  };
  const maxNavWidth = () => Math.min(340, Math.max(200, (pageRef.current ? uiRect(pageRef.current).width : 900) - 360));
  const pageStyle = { '--library-nav-width': `${navWidth}px` } as CSSProperties;
  return createPortal(<div className="canvas-library-overlay text-control" data-type-surface="portal" data-canvas-library
    onDragOver={event => { if (isFileDrag(event)) { event.preventDefault(); event.stopPropagation(); } }}
    onDrop={event => { if (isFileDrag(event)) { event.preventDefault(); event.stopPropagation(); } }}>
    <div ref={pageRef} style={pageStyle} className={`canvas-library-page${mobileNav ? ' is-nav-open' : ''}${navCollapsed ? ' is-nav-collapsed' : ''}`}
      role="dialog" aria-modal="true" aria-label={t('library.title')} tabIndex={-1}>
      {mobileNav && <button type="button" className="canvas-library-backdrop" data-tooltip="" aria-label={t('common.close')} onClick={() => setMobileNav(false)} />}
      <CanvasLibrarySidebar navRef={navRef} projects={visible} folders={folders} grouped={grouped} activeId={activeId}
        scope={scope} expanded={expanded} busy={busy} drop={drop} onScope={selectScope} onToggle={toggleExpanded}
        onPreview={showPreview} onMove={(id, opener) => showAction({ type: 'move', projectId: id }, opener)}
        onNewFolder={opener => showAction({ type: 'new-folder' }, opener)}
        onRenameFolder={(id, opener) => showAction({ type: 'rename-folder', folderId: id }, opener)}
        onReorderFolder={reorderFolder} onCollapse={() => { setNavCollapsed(true); requestAnimationFrame(() => navButton.current?.focus()); }}
        onCloseMobile={() => setMobileNav(false)} onDragStart={startInternalDrag} onDragEnd={endInternalDrag}
        onDragOver={dragOverFolder} onDrop={dropOnFolder} onDragLeave={leaveFolder} />
      <button ref={resizeButton} type="button" className="canvas-library-resize" data-library-resize data-cursor="resize-width"
        aria-label={t('library.resizeNavigation')} aria-pressed={resizeActive}
        onPointerDown={event => {
          if (event.button !== 0 || resize.current) return;
          event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
          resize.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: navWidth }; setResizeActive(true);
        }} onPointerMove={event => {
          if (resize.current?.pointerId !== event.pointerId) return;
          setNavWidth(Math.max(200, Math.min(maxNavWidth(), resize.current.startWidth + screenToUi(event.clientX - resize.current.startX))));
        }} onPointerUp={event => { if (resize.current?.pointerId === event.pointerId) finishResize(false); }}
        onPointerCancel={event => { if (resize.current?.pointerId === event.pointerId) finishResize(true); }}
        onLostPointerCapture={() => { if (resize.current) finishResize(true); }} onDoubleClick={() => setNavWidth(DEFAULT_NAV_WIDTH)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault(); event.stopPropagation();
          setNavWidth(before => Math.max(200, Math.min(maxNavWidth(), before + (event.key === 'ArrowRight' ? 12 : -12))));
        }} />
      <main className="canvas-library-main" data-page-profile="collection" aria-labelledby={pageTitleId} data-drag-active={fileDragging}
        onDragEnter={event => { if (isExternalFileDrag(event)) { event.preventDefault(); dragDepth.current++; setFileDragging(true); } }}
        onDragLeave={event => { if (isExternalFileDrag(event) && --dragDepth.current <= 0) { dragDepth.current = 0; setFileDragging(false); } }}
        onDragOver={event => { if (isExternalFileDrag(event)) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy'; } }}
        onDrop={event => {
          if (!isExternalFileDrag(event)) return;
          event.preventDefault(); event.stopPropagation(); dragDepth.current = 0; setFileDragging(false);
          if (!busy) void importFiles(Array.from(event.dataTransfer.files), destination);
        }}>
        <div className="canvas-library-path"><nav className="canvas-library-breadcrumb" aria-label={t('library.navigation')}>
          <button type="button" ref={navButton} className="canvas-library-button canvas-library-nav-toggle" data-library-nav-toggle
            aria-expanded={narrowNav ? mobileNav : !navCollapsed} onClick={() => {
              navigationHandoff.current = false;
              if (narrowNav) setMobileNav(before => !before);
              else {
                setNavCollapsed(false);
                requestAnimationFrame(() => navRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }));
              }
            }}><PanelLeft size={16} />{t('library.navigation')}</button>
          <button type="button" className="canvas-library-crumb" onClick={() => selectScope(null)}>{t('library.title')}</button>
          <ChevronRight size={13} /><span className="truncate" data-tooltip={name} data-tooltip-overflow>{name}</span>
        </nav><button type="button" className="canvas-library-button" data-library-back disabled={entering} onClick={closeLibrary}>
          <ArrowLeft size={16} />{t('library.back')}</button></div>
        <div data-collection-part="groups">
          <header className="canvas-library-header">
            <div className="canvas-library-titlebar"><div className="canvas-library-title">
              <h1 id={pageTitleId} data-collection-part="title">{name}</h1>
              <span className="canvas-library-count" data-collection-part="metadata">{fmt(t('library.count'), { n: scopedMembers.length })}</span>
            </div><div className="canvas-library-actions">
              <button type="button" data-library-new-canvas data-collection-part="primary-action" disabled={busy}
                onClick={event => showAction({ type: 'new-canvas', folderId: destination }, event.currentTarget)}><Plus size={16} />{t('switcher.newCanvas')}</button>
            </div></div>
            <div className="canvas-library-toolbar">
              {scope === null ? <div className="canvas-library-view" role="group" aria-label={t('library.viewMode')}>
                <button type="button" className="canvas-library-button" data-library-view="folders" aria-pressed={view === 'folders'} onClick={() => setView('folders')}>{t('library.byFolder')}</button>
                <button type="button" className="canvas-library-button" data-library-view="recent" aria-pressed={view === 'recent'} onClick={() => setView('recent')}>{t('library.recentUpdated')}</button>
              </div> : <span className="text-control text-ink-muted">{t('library.recentUpdated')}</span>}
              <label className="canvas-library-search" data-editor="field"><Search size={15} aria-hidden />
                <input type="search" value={query} data-library-search aria-label={t('library.searchCanvases')} placeholder={t('library.searchCanvases')}
                  onChange={event => setQuery(event.target.value)} />
                {query && <button type="button" className="canvas-library-icon-button" aria-label={t('library.clearSearch')} onClick={() => setQuery('')}><X size={14} /></button>}
              </label>
              <input ref={input} type="file" multiple accept=".json,application/json" hidden data-library-file-input onChange={event => {
                const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; void importFiles(files, pickerDestination.current);
              }} />
              <button type="button" data-library-upload data-collection-part="utility" className="canvas-library-button canvas-library-import"
                disabled={busy} aria-busy={importing} data-tooltip={fmt(t('library.dropHint'), { name: destinationName })}
                onClick={() => { pickerDestination.current = destination; input.current?.click(); }}><FileUp size={16} />{t(importing ? 'library.importing' : 'library.import')}</button>
              {selected && <button type="button" className="canvas-library-button" data-library-export data-collection-part="utility" disabled={busy}
                onClick={event => showAction({ type: 'export', folderId: selected.id }, event.currentTarget)}><FileDown size={16} />{t('library.exportFolder')}</button>}
            </div>
            {fileDragging && <p className="canvas-library-file-drop text-control">{fmt(t('library.dropHint'), { name: destinationName })}</p>}
            {(dragHint || status || undoReceipt) && <div role="status" aria-live="polite" className="canvas-library-status text-control">
              <span>{dragHint || status}</span>
              {undoReceipt && !dragHint && <button type="button" className="canvas-library-button" data-library-undo disabled={busy} onClick={() => void undoOrganization()}>
                <Undo2 size={15} />{t('library.undoOrganization')}</button>}
            </div>}
          </header>
          {sections.map((section, index) => <section key={section.id} data-collection-part="section" aria-labelledby={`${resultsId}-${index}`}>
            <div className="canvas-library-group-heading">
              {showGrouped && (section.id ? <Folder size={16} /> : <Inbox size={16} />)}
              <h2 id={`${resultsId}-${index}`} data-collection-part="section-title">{section.name}</h2>
              <span data-collection-part="metadata">{section.members.length}</span>
              {showGrouped && <button type="button" className="canvas-library-button" onClick={() => selectScope(section.id)}>{t(section.id ? 'library.browseFolder' : 'library.browseUnfiled')}</button>}
            </div>
            {section.members.length ? <div className="canvas-library-grid" data-collection-part="items">
              {section.members.map(project => <CanvasLibraryCard key={project.id} project={project} active={project.id === activeId} busy={busy}
                folderLabel={scope === null && !showGrouped ? folderName(project.folderId) : undefined}
                onFolderNavigate={() => selectScope(folders.some(folder => folder.id === project.folderId) ? project.folderId ?? '' : '')}
                onOpen={opener => showPreview(project.id, opener)}
                onMove={opener => showAction({ type: 'move', projectId: project.id }, opener)} onManage={kind => void projectActions.run(project, kind)}
                onDragStart={event => startInternalDrag({ kind: 'canvas', id: project.id }, event)} onDragEnd={endInternalDrag} />)}
            </div> : <div className="canvas-library-empty" data-library-empty data-library-drop={scope !== null && drop?.folderId === scope ? drop.placement : undefined}
              onDragOver={event => { if (scope !== null && internalDrag.current?.kind === 'canvas') dragOverFolder(scope, event); }}
              onDrop={event => { if (scope !== null && internalDrag.current?.kind === 'canvas') dropOnFolder(scope, event); }}>
              <p>{t(needle ? 'library.noSearchResults' : 'library.emptyFolder')}</p>
              {!needle && <p className="text-control text-ink-muted">{t('library.emptyFolderHint')}</p>}
            </div>}
          </section>)}
          {showGrouped && !sections.length && <section data-collection-part="section" aria-labelledby={`${resultsId}-empty`}>
            <h2 id={`${resultsId}-empty`} data-collection-part="section-title">{t('library.canvases')}</h2>
            <p className="canvas-library-empty">{t('library.emptyFolder')}</p>
          </section>}
        </div>
      </main>
      {previewProject && <CanvasLibraryPreviewDialog project={previewProject} active={previewProject.id === activeId}
        folderName={folderName(previewProject.folderId)} busy={busy} restoreFocusRef={focusTarget(previewOpener)}
        onClose={() => setPreviewId(null)} onMove={opener => showAction({ type: 'move', projectId: previewProject.id }, opener)}
        onEnter={() => void openCanvas(previewProject.id)} />}
      {action && <CanvasLibraryDialog key={JSON.stringify(action)} action={action} restoreFocusRef={focusTarget(actionOpener)}
        onClose={() => setAction(null)} onFolderCreated={selectScope} onMove={moveCanvas} />}
    </div>
    <button type="button" tabIndex={-1} className="canvas-library-side-dismiss" data-tooltip="" disabled={entering} onClick={closeLibrary} aria-label={t('library.back')} />
  </div>, document.body);
}
