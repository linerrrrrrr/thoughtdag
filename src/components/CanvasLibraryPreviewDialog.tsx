import { Archive, ArchiveRestore, Check, Files, Folder, FolderInput, Inbox, LoaderCircle, Pencil, Trash2, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { fmt, useDateLocale, useT } from '../i18n';
import { toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useLibraryPreview } from '../lib/use-library-preview';
import type { ProjectAction } from '../lib/use-project-actions';
import { renameProject, type ProjectMeta } from '../store/projects';
import { isImeComposing } from '../utils';
import CanvasLibraryPreview from './CanvasLibraryPreview';
import ProjectUuid from './ProjectUuid';

interface Props {
  project: ProjectMeta;
  folderName: string;
  active: boolean;
  busy: boolean;
  restoreFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onMove: (opener: HTMLElement) => void;
  onDuplicate: () => void;
  onManage: (action: ProjectAction) => void;
  onRestore?: () => void;
  onEnter: () => void;
}

export default function CanvasLibraryPreviewDialog({ project, folderName, active, busy, restoreFocusRef, onClose, onMove,
  onDuplicate, onManage, onRestore, onEnter }: Props) {
  const t = useT(), locale = useDateLocale(), titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const renameFromName = useRef(false);
  const focusAfterSave = useRef(false);
  const pendingSave = useRef(false);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editing = draftName !== null;
  const preview = useLibraryPreview(project, active, true);
  const date = new Date(project.updatedAt ?? project.createdAt);
  useLayoutEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (!editing && focusAfterSave.current) {
      focusAfterSave.current = false;
      (renameFromName.current ? nameButton : renameButton).current?.focus({ preventScroll: true });
    }
  }, [editing]);
  const closeWhenIdle = () => { if (!busy && !pendingSave.current) onClose(); };
  useDismissableLayer({ open: true, refs: [ref], modal: true,
    // An outside pointer settles the editor before visiting this parent layer.
    // Read the synchronous guard so that event cannot unmount a pending save.
    get dismissOnOutside() { return !busy && !pendingSave.current; },
    get dismissOnEscape() { return !busy && !pendingSave.current; }, restoreFocusRef,
    onDismiss: reason => {
      if (busy || pendingSave.current) return;
      closeWhenIdle();
      if (reason === 'outside') requestAnimationFrame(() => {
        if (document.activeElement === document.body) restoreFocusRef.current?.focus({ preventScroll: true });
      });
    } });
  const startRename = (fromName = false) => {
    if (busy || editing) return;
    renameFromName.current = fromName;
    setDraftName(project.name);
  };
  async function saveName(returnFocus = false) {
    if (draftName === null || pendingSave.current) return;
    const name = draftName.trim();
    if (!name || name === project.name) {
      focusAfterSave.current = returnFocus;
      setDraftName(null);
      return;
    }
    pendingSave.current = true;
    setSaving(true);
    try {
      await renameProject(project.id, name);
      focusAfterSave.current = returnFocus && (document.activeElement === document.body || !!editorRef.current?.contains(document.activeElement));
      setDraftName(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('library.actionFailed'));
    } finally { pendingSave.current = false; setSaving(false); }
  }
  const edit = useInlineEditDismiss({
    active: editing && !saving, ref: editorRef,
    restoreFocusRef: { get current() { return (renameFromName.current ? nameButton : renameButton).current; } },
    onOutside: () => void saveName(), onCancel: () => setDraftName(null),
  });
  return <div data-scrim="surface" data-scrim-light="cool" className="canvas-library-dialog-backdrop" data-library-preview-backdrop>
    <div ref={ref} data-dialog-layout="flow" className="canvas-library-preview-dialog text-control" role="dialog" aria-modal="true"
      aria-labelledby={titleId} data-library-preview-dialog={project.id} tabIndex={-1}>
      <header className="canvas-library-preview-heading">
        <h2 id={titleId} aria-label={project.name} className={`text-heading font-semibold${editing ? ' sr-only' : ''}`}>
          {editing ? project.name : <button ref={nameButton} type="button" className="canvas-library-preview-name" data-library-name={project.id}
            disabled={busy} aria-label={fmt(t('library.renameCanvas'), { name: project.name })} data-tooltip=""
            onClick={event => { if (event.detail === 0) startRename(true); }}
            onDoubleClick={event => { event.preventDefault(); startRename(true); }}>{project.name}</button>}
        </h2>
        {draftName !== null && <div className="canvas-library-name-editor canvas-library-preview-name-editor" ref={editorRef} onBlur={edit.onBlur}>
          <input data-editor="field" data-library-rename-input={project.id} className="flex-1 text-heading font-semibold" autoFocus
            aria-label={t('library.canvasName')} value={draftName} readOnly={saving}
            onFocus={event => event.currentTarget.select()} onChange={event => setDraftName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); void saveName(true); }
            }} />
          <button type="button" className="canvas-library-icon-button" disabled={saving} aria-label={t('common.save')}
            onClick={() => void saveName(true)}><Check size={16} aria-hidden /></button>
          <button type="button" className="canvas-library-icon-button" disabled={saving} aria-label={t('common.cancel')}
            onClick={() => { focusAfterSave.current = true; setDraftName(null); }}><X size={16} aria-hidden /></button>
        </div>}
        <button type="button" className="canvas-library-icon-button" disabled={busy || saving} aria-label={t('common.close')}
          data-library-preview-dismiss onClick={closeWhenIdle}><X size={16} /></button>
      </header>
      <p className="text-control text-ink-muted">{t('library.previewPanorama')}</p>
      <CanvasLibraryPreview preview={preview} active={active} large />
      <div className="canvas-library-preview-meta text-meta text-ink-muted">
        {project.folderId ? <Folder size={14} /> : <Inbox size={14} />}
        <span>{folderName}</span>
        {preview && <span>{fmt(t('library.nodeCount'), { n: preview.count })}</span>}
        {Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>
          {date.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </time>}
      </div>
      <div className="canvas-library-preview-identity text-meta"><ProjectUuid id={project.id} /></div>
      <footer className="canvas-library-preview-actions">
        <div className="canvas-library-preview-manage">
          <button type="button" className="canvas-library-button object-action-danger" disabled={busy || editing} data-library-delete={project.id}
            aria-label={fmt(t('library.deleteCanvas'), { name: project.name })} onClick={() => onManage('delete')}>
            <Trash2 size={16} aria-hidden />{t('common.delete')}
          </button>
          <button type="button" className="canvas-library-button" disabled={busy || editing} data-library-move={project.id}
            aria-label={fmt(t('library.moveCanvas'), { name: project.name })} onClick={event => onMove(event.currentTarget)}>
            <FolderInput size={16} aria-hidden />{t('library.moveTitle')}
          </button>
          <button type="button" className="canvas-library-button" disabled={busy || editing} data-library-duplicate={project.id}
            aria-label={fmt(t('library.duplicateCanvas'), { name: project.name })} onClick={onDuplicate}>
            <Files size={16} aria-hidden />{t('library.duplicate')}
          </button>
          {project.archived && onRestore
            ? <button type="button" className="canvas-library-button" disabled={busy || editing} data-library-restore={project.id}
              aria-label={fmt(t('library.restoreCanvas'), { name: project.name })} onClick={onRestore}>
              <ArchiveRestore size={16} aria-hidden />{t('ctx.unarchive')}
            </button>
            : !project.archived && <button type="button" className="canvas-library-button" disabled={busy || editing} data-library-archive={project.id}
              aria-label={fmt(t('library.archiveCanvas'), { name: project.name })} onClick={() => onManage('archive')}>
              <Archive size={16} aria-hidden />{t('library.archive')}
            </button>}
          <button ref={renameButton} type="button" className="canvas-library-button" disabled={busy || editing} data-library-rename={project.id}
            aria-label={fmt(t('library.renameCanvas'), { name: project.name })} onClick={() => startRename()}>
            <Pencil size={16} aria-hidden />{t('switcher.rename')}
          </button>
        </div>
        <button type="button" data-button="primary" data-library-enter={project.id} disabled={busy || editing} aria-busy={busy}
          onClick={onEnter}>
          <span data-button-label>{t('library.enterCanvas')}</span>
          {busy && <LoaderCircle size={16} data-button-progress aria-hidden className="canvas-library-loading" />}
        </button>
      </footer>
    </div>
  </div>;
}
