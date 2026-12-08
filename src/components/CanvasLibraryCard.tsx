import { Archive, ArchiveRestore, Check, Files, Folder, FolderInput, Inbox, Pencil, Scan, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEventHandler } from 'react';
import { fmt, useDateLocale, useT } from '../i18n';
import { toast } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useLibraryPreview } from '../lib/use-library-preview';
import type { ProjectAction } from '../lib/use-project-actions';
import { renameProject, type ProjectMeta } from '../store/projects';
import { isImeComposing } from '../utils';
import CanvasLibraryPreview from './CanvasLibraryPreview';
import ProjectUuid from './ProjectUuid';
import './CanvasLibrary.css';

interface Props {
  project: ProjectMeta;
  active: boolean;
  busy: boolean;
  folderLabel?: string;
  onFolderNavigate?: () => void;
  onOpen: (opener: HTMLElement | null) => void;
  onPreview: (opener: HTMLElement | null) => void;
  onMove: (opener: HTMLElement | null) => void;
  onManage: (action: ProjectAction) => void;
  onDuplicate: () => void;
  onRestore?: () => void;
  onPointerDown?: PointerEventHandler<HTMLElement>;
  dragging?: boolean;
}

export default function CanvasLibraryCard({ project, active, busy, folderLabel, onFolderNavigate, onOpen, onPreview, onMove, onManage,
  onDuplicate, onRestore, onPointerDown, dragging = false }: Props) {
  const t = useT(), locale = useDateLocale(), infoId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const renameFromName = useRef(false);
  const focusAfterSave = useRef(false);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const editing = draftName !== null;
  const draggable = !!onPointerDown && !busy && !editing && !project.archived;
  const preview = useLibraryPreview(project, active, visible);
  const date = new Date(project.createdAt);
  useLayoutEffect(() => {
    if (!editing && focusAfterSave.current) {
      focusAfterSave.current = false;
      (renameFromName.current ? nameButton : renameButton).current?.focus({ preventScroll: true });
    }
  }, [editing]);

  const startRename = (fromName = false) => {
    if (busy || dragging || editing) return;
    renameFromName.current = fromName;
    setDraftName(project.name);
  };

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
    active: editing && !saving, ref: editorRef,
    restoreFocusRef: { get current() { return (renameFromName.current ? nameButton : renameButton).current; } },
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
  return <article className="canvas-library-card" ref={cardRef} data-canvas-library-card={project.id}
      draggable={false} data-cursor={dragging ? 'dragging' : draggable ? 'draggable' : 'neutral'}
      onPointerDown={event => {
        if (!draggable) return;
        const control = (event.target as Element).closest('button, input, textarea, select, a, [contenteditable="true"]');
        if (control && !control.classList.contains('canvas-library-card-open')) return;
        onPointerDown?.(event);
      }}
      onClick={event => {
        if (busy || editing || dragging || (event.target as Element).closest('button, input, textarea, select, a, [contenteditable="true"]')) return;
        onOpen(openButton.current);
      }}>
      <div className="canvas-library-card-visual">
        <button ref={openButton} type="button" className="canvas-library-card-open" data-tooltip=""
          data-cursor={busy || editing ? 'neutral' : dragging ? 'dragging' : draggable ? 'draggable' : 'action'}
          onClick={event => { if (!dragging) onOpen(event.currentTarget); }} disabled={busy || editing}
          aria-current={active ? 'page' : undefined} aria-label={fmt(t('library.openCanvas'), { name: project.name })} aria-describedby={infoId}>
          <span aria-hidden="true"><CanvasLibraryPreview preview={preview} active={active} /></span>
        </button>
        <button type="button" className="canvas-library-button canvas-library-card-preview" data-library-preview={project.id}
          disabled={busy || editing} aria-label={fmt(t('library.previewCanvas'), { name: project.name })}
          onClick={event => onPreview(event.currentTarget)}><Scan size={16} aria-hidden />{t('library.previewTitle')}</button>
      </div>
      <div className="canvas-library-card-body" data-collection-part="item-copy">
        <div className="canvas-library-card-name-row">
          {draftName === null ?
            <button ref={nameButton} type="button" className="canvas-library-card-name" data-collection-part="item-title"
              data-library-name={project.id} data-tooltip={project.name} data-tooltip-overflow disabled={busy}
              aria-label={fmt(t('library.renameCanvas'), { name: project.name })}
              onClick={event => { event.stopPropagation(); if (event.detail === 0) startRename(true); }}
              onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); startRename(true); }}>{project.name}</button>
          : <div className="canvas-library-name-editor" ref={editorRef} onBlur={edit.onBlur}>
            <input data-editor="field" data-library-rename-input={project.id} className="flex-1 text-title" autoFocus aria-label={t('library.canvasName')} value={draftName}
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
          {preview && <span className="sr-only">{fmt(t('library.nodeCount'), { n: preview.count })}</span>}
          {Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>
            <span data-tooltip={`${t('timeline.created')} ${date.toLocaleString(locale)}`}>
              {t('timeline.created')} {date.toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </span>
          </time>}
        </span>
        <div className="canvas-library-card-uuid" data-collection-part="metadata"><ProjectUuid id={project.id} compact /></div>
        <div className="canvas-library-card-actions">
          <button ref={renameButton} type="button" className="canvas-library-icon-button" disabled={busy || editing} data-library-rename={project.id}
            aria-label={fmt(t('library.renameCanvas'), { name: project.name })} onClick={() => startRename()}><Pencil size={16} aria-hidden /></button>
          {project.archived && onRestore
            ? <button type="button" className="canvas-library-icon-button" disabled={busy || editing} data-library-restore={project.id}
              aria-label={fmt(t('library.restoreCanvas'), { name: project.name })} onClick={onRestore}><ArchiveRestore size={16} aria-hidden /></button>
            : !project.archived && <button type="button" className="canvas-library-icon-button" disabled={busy || editing} data-library-archive={project.id}
              aria-label={fmt(t('library.archiveCanvas'), { name: project.name })} onClick={() => onManage('archive')}><Archive size={16} aria-hidden /></button>}
          <button type="button" className="canvas-library-icon-button" disabled={busy || editing} data-library-duplicate={project.id}
            aria-label={fmt(t('library.duplicateCanvas'), { name: project.name })} onClick={onDuplicate}><Files size={16} aria-hidden /></button>
          <button type="button" className="canvas-library-icon-button canvas-library-card-move" disabled={busy || editing} data-library-move={project.id}
            aria-label={fmt(t('library.moveCanvas'), { name: project.name })} onClick={event => onMove(event.currentTarget)}><FolderInput size={16} aria-hidden /></button>
          <button type="button" className="canvas-library-icon-button object-action-danger" disabled={busy || editing} data-library-delete={project.id}
            aria-label={fmt(t('library.deleteCanvas'), { name: project.name })} onClick={() => onManage('delete')}><Trash2 size={16} aria-hidden /></button>
        </div>
        {folderLabel && <button type="button" className="canvas-library-card-path" data-collection-part="metadata"
          data-tooltip={folderLabel} data-tooltip-overflow onClick={onFolderNavigate}>
          {project.folderId ? <Folder size={14} aria-hidden /> : <Inbox size={14} aria-hidden />}<span>{folderLabel}</span>
        </button>}
      </div>
    </article>;
}
