import { Folder, FolderInput, Inbox, LoaderCircle, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type RefObject } from 'react';
import { fmt, useDateLocale, useT } from '../i18n';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useLibraryPreview } from '../lib/use-library-preview';
import type { ProjectMeta } from '../store/projects';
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
  onEnter: () => void;
}

export default function CanvasLibraryPreviewDialog({ project, folderName, active, busy, restoreFocusRef, onClose, onMove, onEnter }: Props) {
  const t = useT(), locale = useDateLocale(), titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const preview = useLibraryPreview(project, active, true);
  const date = new Date(project.updatedAt ?? project.createdAt);
  useLayoutEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  useDismissableLayer({ open: true, refs: [ref], modal: true, dismissOnOutside: !busy, dismissOnEscape: !busy, restoreFocusRef,
    onDismiss: reason => {
      if (busy) return;
      onClose();
      if (reason === 'outside') requestAnimationFrame(() => {
        if (document.activeElement === document.body) restoreFocusRef.current?.focus({ preventScroll: true });
      });
    } });
  return <div className="canvas-library-dialog-backdrop" data-library-preview-backdrop>
    <div ref={ref} className="canvas-library-preview-dialog text-control" role="dialog" aria-modal="true"
      aria-labelledby={titleId} data-library-preview-dialog={project.id} tabIndex={-1}>
      <header className="canvas-library-preview-heading">
        <h2 id={titleId} className="text-heading font-semibold">{project.name}</h2>
        <button type="button" className="canvas-library-icon-button" disabled={busy} aria-label={t('common.close')}
          data-library-preview-dismiss onClick={onClose}><X size={16} /></button>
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
        <button type="button" className="canvas-library-button" disabled={busy} onClick={event => onMove(event.currentTarget)}>
          <FolderInput size={16} />{t('library.moveTitle')}
        </button>
        <button type="button" className="canvas-library-enter" data-library-enter={project.id} disabled={busy} aria-busy={busy}
          onClick={onEnter}>{busy && <LoaderCircle size={16} className="canvas-library-loading" />}{t('library.enterCanvas')}</button>
      </footer>
    </div>
  </div>;
}
