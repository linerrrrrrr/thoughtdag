import { Archive, Check, Ellipsis, Folder, FolderInput, Inbox, Pencil, Scan, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { fmt, useDateLocale, useT } from '../i18n';
import { toast } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useLibraryPreview } from '../lib/use-library-preview';
import type { ProjectAction } from '../lib/use-project-actions';
import { renameProject, type ProjectMeta } from '../store/projects';
import { isImeComposing } from '../utils';
import CanvasLibraryPreview from './CanvasLibraryPreview';
import CanvasLibraryMenu from './CanvasLibraryMenu';
import './CanvasLibrary.css';

interface Props {
  project: ProjectMeta;
  active: boolean;
  busy: boolean;
  folderLabel?: string;
  onFolderNavigate?: () => void;
  onOpen: (opener: HTMLElement | null) => void;
  onMove: (opener: HTMLElement | null) => void;
  onManage: (action: ProjectAction) => void;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
}

export default function CanvasLibraryCard({ project, active, busy, folderLabel, onFolderNavigate, onOpen, onMove, onManage, onDragStart, onDragEnd }: Props) {
  const t = useT(), locale = useDateLocale(), infoId = useId(), menuId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const menuHandoff = useRef(false);
  const focusAfterSave = useRef(false);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const [menuOpen, setMenuOpen] = useState(false);
  const editing = draftName !== null;
  const draggable = !!onDragStart && !busy && !editing && !menuOpen;
  const preview = useLibraryPreview(project, active, visible);
  const date = new Date(project.updatedAt ?? project.createdAt);
  useLayoutEffect(() => {
    if (!editing && focusAfterSave.current) {
      focusAfterSave.current = false;
      moreButton.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  useEffect(() => { if (busy) setMenuOpen(false); }, [busy]);

  async function saveName(returnFocus = false) {
    if (draftName === null || saving) return;
    const name = draftName.trim();
    if (!name || name === project.name) {
      focusAfterSave.current = returnFocus;
      setDraftName(null);
      return;
    }
    setSaving(true);
    try {
      await renameProject(project.id, name);
      focusAfterSave.current = returnFocus && (document.activeElement === document.body || !!editorRef.current?.contains(document.activeElement));
      setDraftName(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('library.actionFailed'));
    } finally { setSaving(false); }
  }
  const edit = useInlineEditDismiss({
    active: editing && !saving, ref: editorRef, restoreFocusRef: moreButton,
    onOutside: () => void saveName(), onCancel: () => setDraftName(null),
  });
  useEffect(() => {
    if (visible || !cardRef.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '160px' });
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [visible]);
  const dismissMenu = (run: () => void) => { menuHandoff.current = true; setMenuOpen(false); run(); };
  return <>
    <article className="canvas-library-card" ref={cardRef} data-canvas-library-card={project.id}
      draggable={draggable} data-cursor={draggable ? 'draggable' : 'neutral'}
      onDragStart={event => {
        if (draggable) onDragStart?.(event);
        else event.preventDefault();
      }} onDragEnd={onDragEnd}>
      <button type="button" className="canvas-library-card-open" data-tooltip="" onClick={event => onOpen(event.currentTarget)} disabled={busy || editing}
        aria-current={active ? 'page' : undefined} aria-label={fmt(t('library.previewCanvas'), { name: project.name })} aria-describedby={infoId}>
        <span aria-hidden="true"><CanvasLibraryPreview preview={preview} active={active} /></span>
      </button>
      <div className="canvas-library-card-body" data-collection-part="item-copy">
        <div className="canvas-library-card-name" data-collection-part="item-title">
          {draftName === null ? project.name : <div className="canvas-library-name-editor" ref={editorRef} onBlur={edit.onBlur}>
            <input data-editor="field" className="flex-1 text-title" autoFocus aria-label={t('library.canvasName')} value={draftName}
              readOnly={saving} onFocus={event => event.currentTarget.select()} onChange={event => setDraftName(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); void saveName(true); }
              }} />
            <button type="button" className="canvas-library-icon-button" disabled={saving} aria-label={t('common.save')}
              onClick={() => void saveName(true)}><Check size={16} aria-hidden /></button>
            <button type="button" className="canvas-library-icon-button" disabled={saving} aria-label={t('common.cancel')}
              onClick={() => { focusAfterSave.current = true; setDraftName(null); }}><X size={16} aria-hidden /></button>
          </div>}
        </div>
        <span id={infoId} className="canvas-library-card-meta" data-collection-part="metadata">
          {preview && <span>{fmt(t('library.nodeCount'), { n: preview.count })}</span>}
          {Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>
            {date.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </time>}
        </span>
        {folderLabel && <button type="button" className="canvas-library-card-path" data-collection-part="metadata"
          data-tooltip={folderLabel} data-tooltip-overflow onClick={onFolderNavigate}>
          {project.folderId ? <Folder size={14} /> : <Inbox size={14} />}<span>{folderLabel}</span>
        </button>}
        <div className="canvas-library-card-actions">
          <button ref={moreButton} type="button" className="canvas-library-icon-button" disabled={busy || editing}
            data-library-card-menu={project.id} aria-label={fmt(t('library.canvasActions'), { name: project.name })}
            aria-expanded={menuOpen} aria-haspopup="menu" aria-controls={menuOpen ? menuId : undefined}
            onClick={() => { menuHandoff.current = false; setMenuOpen(before => !before); }}><Ellipsis size={16} aria-hidden /></button>
        </div>
      </div>
    </article>
    {menuOpen && <CanvasLibraryMenu id={menuId} label={fmt(t('library.canvasActions'), { name: project.name })}
      anchorRef={moreButton} suppressRestoreRef={menuHandoff} onClose={() => setMenuOpen(false)}>
      <button type="button" role="menuitem" onClick={() => dismissMenu(() => onOpen(moreButton.current))}><Scan size={16} />{t('library.previewTitle')}</button>
      <button type="button" role="menuitem" aria-label={fmt(t('library.renameCanvas'), { name: project.name })}
        onClick={() => dismissMenu(() => setDraftName(project.name))}><Pencil size={16} />{t('switcher.rename')}</button>
      <button type="button" role="menuitem" className="canvas-library-card-move" aria-label={fmt(t('library.moveCanvas'), { name: project.name })}
        onClick={() => dismissMenu(() => onMove(moreButton.current))}><FolderInput size={16} />{t('library.moveTitle')}</button>
      <button type="button" role="menuitem" aria-label={fmt(t('library.archiveCanvas'), { name: project.name })}
        onClick={() => dismissMenu(() => onManage('archive'))}><Archive size={16} />{t('switcher.archiveHint')}</button>
      <button type="button" role="menuitem" className="object-action-danger" aria-label={fmt(t('library.deleteCanvas'), { name: project.name })}
        onClick={() => dismissMenu(() => onManage('delete'))}><Trash2 size={16} />{t('common.delete')}</button>
    </CanvasLibraryMenu>}
  </>;
}
