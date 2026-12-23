import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardCopy, Download, FileImage, FileText } from 'lucide-react';
import { useT } from '../i18n';
import { isImeComposing } from '../utils';
import { placeContextMenu } from '../lib/anchored-menu';
import { copyAttachmentImage, downloadAttachment, type AttachmentSource } from '../lib/attachment-actions';
import { attachmentOpenSurface } from '../lib/attachment-open-target';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { screenToUi, uiRect } from '../lib/ui-scale';
import { toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import './CanvasFilesPanel.css';

type Target = { trigger: HTMLElement; x: number; y: number };
type Source = AttachmentSource | (() => AttachmentSource);

function useAttachmentMenu(source?: Source) {
  const [target, setTarget] = useState<Target>();
  const handlers = source && {
    'aria-keyshortcuts': 'Shift+F10',
    ...(target && { 'aria-haspopup': 'menu' as const, 'aria-expanded': true }),
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      event.stopPropagation();
      setTarget({ trigger: event.currentTarget, x: screenToUi(event.clientX), y: screenToUi(event.clientY) });
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (isImeComposing(event) || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
      event.preventDefault();
      event.stopPropagation();
      const { left, bottom } = uiRect(event.currentTarget);
      setTarget({ trigger: event.currentTarget, x: left, y: bottom });
    },
  };
  const menu = target && source && <AttachmentMenu target={target} file={typeof source === 'function' ? source() : source}
    onClose={() => setTarget(undefined)} />;
  return { handlers, menu };
}

/** Keep the normal click route, including its owner, draft mode and snapshot. */
export function AttachmentButton({ file, ...props }: ComponentProps<'button'> & { file?: Source }) {
  const { handlers, menu } = useAttachmentMenu(file);
  return <><button {...props} {...handlers} />{menu}</>;
}

export function AttachmentImage({ file, ...props }: ComponentProps<'img'> & { file?: AttachmentSource }) {
  const source = file ?? (props.src && /^data:image\//i.test(props.src) ? { name: props.alt ?? '', imageUrl: props.src } : undefined);
  const { handlers, menu } = useAttachmentMenu(source);
  return <><img data-cursor="inherit" tabIndex={source ? 0 : undefined} aria-haspopup={source ? 'menu' : undefined} {...props} {...handlers} />{menu}</>;
}

function AttachmentMenu({ target, file, onClose }: { target: Target; file: AttachmentSource; onClose: () => void }) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null);
  const { trigger, x, y } = target;
  const image = 'imageUrl' in file || attachmentOpenSurface(file) === 'image-dialog';
  const OpenIcon = image ? FileImage : FileText;
  // The image dialog is a modal at priority 50. Escape must stop at its menu.
  useDismissableLayer({ open: true, refs: [menu], priority: 51, restoreFocusRef: { current: trigger },
    onDismiss: onClose, dismissOnFocusOutside: true, dismissOnRightClickOutside: true });
  useLayoutEffect(() => {
    const place = () => { if (menu.current) placeContextMenu(menu.current, x, y); };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [x, y]);
  // Register the child layer before moving focus out of an inline editor.
  useEffect(() => { menu.current?.querySelector('button')?.focus({ preventScroll: true }); }, [target]);
  const close = () => { onClose(); trigger.focus({ preventScroll: true }); };
  const copy = async () => {
    close();
    try {
      await copyAttachmentImage(file);
      toast('success', t('toast.copied'));
    } catch { toast('error', t('local.copyFailed')); }
  };
  const save = () => {
    close();
    void downloadAttachment(file).catch(() => toast('error', t('attach.originalUnreadable')));
  };
  return createPortal(<div ref={menu} role="menu" aria-label={file.name || t('attach.title')}
    data-attachment-menu data-selection-menu data-type-surface="portal" data-export-omit="attachment"
    className="canvas-file-menu text-control nodrag nopan nowheel"
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    onKeyDown={event => {
      if (isImeComposing(event)) return;
      navigateActionMenu(event, close);
      if (event.key !== 'Tab') event.stopPropagation();
    }}>
    {trigger instanceof HTMLButtonElement && <button type="button" role="menuitem" onClick={() => { close(); trigger.click(); }}>
      <OpenIcon size={15} aria-hidden />{t('canvasFiles.open')}
    </button>}
    {image && <button type="button" role="menuitem" onClick={copy}>
      <ClipboardCopy size={15} aria-hidden />{t('attach.copyImage')}
    </button>}
    <button type="button" role="menuitem" onClick={save}>
      <Download size={15} aria-hidden />{t('attach.saveAs')}
    </button>
  </div>, document.body);
}
