import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileDown, X } from 'lucide-react';
import { useUiStore } from '../../lib/ui-store';
import { exportActiveProjectJson } from '../../lib/export';
import { useT } from '../../i18n';

export default function ShareDialog() {
  const open = useUiStore((s) => s.shareDialogOpen);
  const t = useT();
  const [readonlyMark, setReadonlyMark] = useState(true);
  const close = () => useUiStore.getState().setShareDialogOpen(false);

  const layerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [layerRef], onDismiss: close, modal: true });

  if (!open) return null;

  return createPortal((
    <div data-scrim="viewport" data-scrim-light="soft" className="fixed inset-0 z-[80] flex items-center justify-center animate-fade-in" data-type-surface="portal" data-share-dialog>
      <div ref={layerRef} role="dialog" aria-modal="true" data-dialog-layout="flow" aria-label={t('share.exportCanvas')} tabIndex={-1} className="bg-surface rounded-panel shadow-lg border border-line w-[min(480px,calc(92*var(--ui-vw)))] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-3">
          <div className="text-title font-semibold text-ink flex items-center gap-2">
            <FileDown size={15} strokeWidth={1.75} className="text-accent" /> {t('share.exportCanvas')}
          </div>
          <button onClick={close} aria-label={t('common.close')} data-button="quiet" data-icon-only className="-my-0.5">
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>

        <p className="text-control text-ink-muted mb-3">{t('share.fileNote')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => void exportActiveProjectJson({ sharedReadonly: readonlyMark })}
            data-share-fullfile
            data-button="secondary"
          >
            <FileDown size={13} strokeWidth={1.75} />
            {t('share.fullFile')}
          </button>
          <label data-cursor="action" className="flex items-center gap-1.5 text-control text-ink-muted select-none">
            <input type="checkbox" checked={readonlyMark} onChange={(e) => setReadonlyMark(e.target.checked)}
              className="accent-[color:var(--color-accent)]" />
            {t('share.readonlyMark')}
          </label>
        </div>
      </div>
    </div>
  ), document.body);
}
