import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  AppWindow, BookOpen, ChevronRight, ClipboardCopy, ClipboardPaste, Copy, ExternalLink,
  Folder, FolderOpen, FolderPlus, Info, LayoutGrid, Monitor, Pencil, Scissors, Trash2, X, type LucideIcon,
} from 'lucide-react';
import { canvasTextExtensions, viewableExtensions } from '../../runtime/local-file-types.json';
import { fmt, useDateLocale, useT } from '../i18n';
import { fileShortcut, type FileCommand } from '../lib/canvas-files';
import { fileIconFor, fileKindIcons } from '../lib/content-icons';
import { fileIdentity, fileSizeLabel } from '../lib/file-identity';
import type { CanvasFileEntry, CanvasFileInfo } from '../lib/managed-document-file';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { uiRect, uiViewport } from '../lib/ui-scale';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { isImeComposing } from '../utils';

export interface FileMenuTarget extends CanvasFileEntry { x: number; y: number; blank?: boolean }
type Action<Id = FileCommand> = { id: Id; label: string; icon: LucideIcon; shortcut?: string; divider?: boolean; disabled?: boolean };
const externalTypes = new Set([...viewableExtensions, ...canvasTextExtensions]);

interface MenuProps {
  target: FileMenuTarget;
  expanded: boolean;
  linked: boolean;
  canPaste: boolean;
  canChooseApp: boolean;
  tree: RefObject<HTMLElement | null>;
  onAction: (command: FileCommand) => void;
  onClose: () => void;
}

function placeMenu(menu: HTMLElement, x: number, y: number, reserveSide = false) {
  const viewport = uiViewport(), rect = uiRect(menu);
  if (x + rect.width + 8 > viewport.width && x - rect.width >= 8) x -= rect.width;
  if (y + rect.height + 8 > viewport.height && y - rect.height >= 8) y -= rect.height;
  // Leave room for Open with before the pointer enters the menu so the
  // trigger stays still while the user moves into the adjacent submenu.
  if (reserveSide && x < rect.width + 8 && x + 2 * rect.width + 8 > viewport.width) {
    x = x + rect.width / 2 < viewport.width / 2 ? viewport.width - 2 * rect.width - 8 : rect.width + 8;
  }
  menu.style.left = Math.max(8, Math.min(x, viewport.width - rect.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, viewport.height - rect.height - 8)) + 'px';
}

export function CanvasFileMenu({ target, expanded, linked, canPaste, canChooseApp, tree, onAction, onClose }: MenuProps) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null), choices = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const [submenu, setSubmenu] = useState<'hover' | 'focus'>();
  const { folder, path, blank } = target;
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const systemOpen = externalTypes.has(fileIdentity(path).extension.slice(1));
  useDismissableLayer({ open: true, refs: [menu, choices], restoreFocusRef: tree, dismissOnFocusOutside: true, onDismiss: onClose });
  useDismissableLayer({ open: !!submenu, refs: [choices, trigger], restoreFocusRef: trigger,
    dismissOnFocusOutside: true, onDismiss: () => setSubmenu(undefined) });
  useLayoutEffect(() => {
    const place = () => {
      if (!menu.current) return;
      placeMenu(menu.current, target.x, target.y, !target.folder);
      if (choices.current && trigger.current) {
        const anchor = uiRect(menu.current), child = uiRect(choices.current), viewport = uiViewport();
        const left = anchor.right + child.width <= viewport.width - 7 ? anchor.right : anchor.left - child.width;
        choices.current.style.left = Math.max(8, left) + 'px';
        choices.current.style.top = Math.max(8, Math.min(uiRect(trigger.current).top - 5, viewport.height - child.height - 8)) + 'px';
      }
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [target, submenu]);
  useLayoutEffect(() => { menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }); }, [target]);
  useLayoutEffect(() => {
    if (submenu === 'focus') choices.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [submenu]);

  const items: Action<FileCommand | 'openWith'>[] = [];
  if (!folder) {
    items.push({ id: 'open', label: t('canvasFiles.open'), icon: fileIconFor(path), shortcut: 'Enter' },
      { id: 'openWith', label: t('canvasFiles.openWith'), icon: AppWindow });
  } else {
    if (!blank) items.push({ id: 'open', label: t(expanded ? 'canvasFiles.collapse' : 'canvasFiles.expand'),
      icon: expanded ? Folder : FolderOpen, shortcut: 'Enter' });
    items.push({ id: 'newFolder', label: t('canvasFiles.newFolder'), icon: FolderPlus });
  }
  if (path) items.push({ id: 'cut', label: t('canvasFiles.cut'), icon: Scissors, shortcut: 'Ctrl+X', divider: true },
    { id: 'copy', label: t('actions.copy'), icon: Copy, shortcut: 'Ctrl+C' });
  if (folder || canPaste) items.push({ id: 'paste', label: t('canvasFiles.paste'), icon: ClipboardPaste, shortcut: 'Ctrl+V', disabled: !canPaste });
  if (path) items.push({ id: 'rename', label: t('canvasFiles.rename'), icon: Pencil, shortcut: 'F2' },
    { id: 'delete', label: t('common.delete'), icon: Trash2, shortcut: 'Del' });
  items.push({ id: 'properties', label: t('canvasFiles.properties'), icon: Info, shortcut: 'Alt+Enter', divider: true });
  const apps: Action[] = [
    { id: 'open', label: t('canvasFiles.onCanvas'), icon: LayoutGrid },
    { id: 'reader', label: t(linked ? 'attach.openReader' : 'canvasFiles.addAndRead'), icon: BookOpen },
  ];
  if (systemOpen) {
    apps.push({ id: 'default', label: t('canvasFiles.defaultApp'), icon: Monitor, divider: true });
    if (canChooseApp) apps.push({ id: 'choose', label: t('canvasFiles.chooseApp'), icon: ExternalLink });
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event)) return;
    window.clearTimeout(hoverTimer.current);
    const shortcut = fileShortcut(event);
    if (shortcut) {
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat && items.some(item => item.id === shortcut && !item.disabled)) onAction(shortcut);
    } else if (event.key === 'ArrowRight' && event.target === trigger.current) {
      event.preventDefault(); event.stopPropagation(); setSubmenu('focus');
    } else if (submenu && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
      event.preventDefault(); event.stopPropagation(); setSubmenu(undefined); trigger.current?.focus();
    } else navigateActionMenu(event, onClose);
  }
  return createPortal(<>
    <div ref={menu} role="menu" aria-label={t('canvasFiles.title')} data-canvas-file-menu data-type-surface="portal"
      className="canvas-file-menu text-control nodrag nopan nowheel" onContextMenu={e => e.preventDefault()}
      onKeyDown={keyboard} onScroll={() => setSubmenu(undefined)}>
      {items.map(({ id, label, icon: Icon, shortcut, divider, disabled }) => (
        <button key={id} type="button" role="menuitem" disabled={disabled} data-command={id} data-divider={divider || undefined}
          className={id === 'delete' ? 'object-action-danger' : undefined}
          ref={id === 'openWith' ? trigger : undefined} aria-haspopup={id === 'openWith' ? 'menu' : undefined}
          aria-expanded={id === 'openWith' ? !!submenu : undefined}
          onPointerEnter={e => {
            if (e.pointerType !== 'mouse') return;
            window.clearTimeout(hoverTimer.current);
            if (id === 'openWith') setSubmenu('hover');
            // Allow a diagonal pointer path from the trigger into the lower choices.
            else if (submenu) hoverTimer.current = window.setTimeout(() => setSubmenu(undefined), 200);
          }}
          onClick={() => id === 'openWith' ? setSubmenu('focus') : onAction(id)}>
          <Icon size={15} aria-hidden />{label}
          {id === 'openWith' ? <ChevronRight size={14} aria-hidden /> : <kbd aria-hidden className="text-meta">{shortcut}</kbd>}
        </button>
      ))}
    </div>
    {submenu && <div ref={choices} role="menu" aria-label={t('canvasFiles.openWith')} data-type-surface="portal" data-canvas-file-apps
      onPointerEnter={() => window.clearTimeout(hoverTimer.current)}
      className="canvas-file-menu text-control nodrag nopan nowheel" onContextMenu={e => e.preventDefault()} onKeyDown={keyboard}>
      {apps.map(({ id, label, icon: Icon, divider }) => <button key={id} type="button" role="menuitem"
        data-command={id} data-divider={divider || undefined} onClick={() => onAction(id)}>
        <Icon size={15} aria-hidden />{label}
      </button>)}
    </div>}
  </>, document.body);
}

export function CanvasFileProperties({ info, linked, tree, onCopy, onClose }: {
  info: CanvasFileInfo; linked: number; tree: RefObject<HTMLElement | null>; onCopy: () => void; onClose: () => void;
}) {
  const t = useT(), locale = useDateLocale();
  const ref = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: true, refs: [ref], modal: true, restoreFocusRef: tree, onDismiss: onClose });
  const name = info.path.split(/[\\/]/).pop() || info.path;
  const identity = fileIdentity(name);
  const Icon = info.folder ? Folder : fileKindIcons[identity.kind];
  const ext = identity.extension.slice(1).toUpperCase();
  const date = (value: number) => new Date(value).toLocaleString(locale);
  return createPortal(<div data-type-surface="portal" className="canvas-file-properties-backdrop nodrag nopan nowheel">
    <div role="dialog" aria-modal="true" aria-labelledby="canvas-file-properties-title" ref={ref}
      className="canvas-file-properties text-control" data-canvas-file-properties>
      <header>
        <Icon size={18} aria-hidden />
        <h2 id="canvas-file-properties-title" className="text-title font-semibold">{name} · {t('canvasFiles.properties')}</h2>
        <button type="button" aria-label={t('common.close')} onClick={onClose}><X size={16} aria-hidden /></button>
      </header>
      <dl>
        <dt>{t('canvasFiles.type')}</dt>
        <dd>{info.folder ? t('canvasFiles.folder') : ext ? fmt(t('canvasFiles.fileType'), { ext }) : t('canvasFiles.file')}</dd>
        <dt>{t('canvasFiles.path')}</dt>
        <dd className="canvas-files-path"><span className="font-mono">{info.path}</span>
          <button type="button" aria-label={t('local.copyPath')} onClick={onCopy}><ClipboardCopy size={15} aria-hidden /></button>
        </dd>
        {info.size !== undefined && <><dt>{t('canvasFiles.size')}</dt><dd>{fileSizeLabel(info.size)}</dd></>}
        {info.count !== undefined && <><dt>{t('canvasFiles.contents')}</dt><dd>{fmt(t('canvasFiles.items'), { n: info.count })}</dd></>}
        <dt>{t('canvasFiles.created')}</dt><dd>{date(info.created)}</dd>
        <dt>{t('canvasFiles.modified')}</dt><dd>{date(info.modified)}</dd>
        {!!linked && <><dt>{t('canvasFiles.linked')}</dt><dd>{linked}</dd></>}
      </dl>
    </div>
  </div>, document.body);
}
