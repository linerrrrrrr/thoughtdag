import { useEffect, useRef, useState, type AnchorHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardCopy, ExternalLink, FileText, FolderOpen, X } from 'lucide-react';
import { fileKindIcons } from '../lib/content-icons';
import { fileIdentity } from '../lib/file-identity';
import { useT } from '../i18n';
import { localTargetOf, localFileHref, basenameOf, safeMarkdownUrl, type LocalTarget } from '../lib/local-target';
import { openLocalPath, revealLocalPath as reveal } from '../lib/local-path';
import { toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { screenToUi, uiRect, uiViewport } from '../lib/ui-scale';
import { isViewerMode } from '../lib/viewer-mode';
import { HtmlAppPreview } from './HtmlAppPreview';
import './ConversationLink.css';

interface Preview { target: LocalTarget; text: string; truncated: boolean; html: boolean }

function FilePreview({ value, onClose }: { value: Preview; onClose: () => void }) {
  const identity = fileIdentity(value.target.path);
  const Icon = fileKindIcons[identity.kind];
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLSpanElement>(null);
  const { isTopLayer } = useDismissableLayer({ open: true, refs: [ref], onDismiss: onClose, modal: true });
  const { target: { path, hash, line }, html } = value;
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('[data-file-preview-close]')?.focus();
    selected.current?.scrollIntoView({ block: 'center' });
  }, []);
  return createPortal(<div data-type-surface="portal" className="file-preview-backdrop nodrag nopan" onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <div ref={ref} className="file-preview" role="dialog" aria-modal="true" aria-label={t('local.preview')} data-file-preview data-file-html={html || undefined}>
      <header>
        <Icon size={17} />
        <div className="file-preview-heading"><strong>{basenameOf(path)}{hash}</strong><span data-tooltip={path} data-tooltip-overflow>{path}</span></div>
        <button type="button" aria-label={t('local.reveal')} onClick={() => void reveal(path)}><FolderOpen size={17} /></button>
        <button type="button" aria-label={t('common.close')} data-file-preview-close onClick={onClose}><X size={18} /></button>
      </header>
      {value.truncated && <div className="file-preview-notice">{t(html ? 'local.htmlIncomplete' : 'local.previewTruncated')}</div>}
      {html && !value.truncated && <HtmlAppPreview canvas={false} source={value.text} enabled
        link={{ hash: hash ?? '', onEscape: () => { if (isTopLayer()) onClose(); } }} />}
      {!html && <pre tabIndex={0} className="file-preview-content" aria-label={basenameOf(path)}>{value.text.split('\n').map((text, i) =>
        <span key={i} ref={i + 1 === line ? selected : undefined} data-file-line={i + 1} data-selected={i + 1 === line || undefined}><span aria-hidden="true">{i + 1}</span><code>{text || ' '}</code></span>,
      )}</pre>}
    </div>
  </div>, document.body);
}

/** One link behavior is shared by answers, commentary, and tool file references. */
export function ConversationLink({ base, title, labelText, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { base?: string; labelText?: string }) {
  const t = useT();
  const href = safeMarkdownUrl(props.href ?? '');
  const target = localTargetOf(href, base);
  const linkHref = target ? localFileHref(target) : href;
  let hint = title?.trim();
  if (target) {
    const location = [target.path, target.line, target.column].filter(Boolean).join(':') + (target.hash ?? '');
    const label = labelText ?? (typeof props.children === 'string' ? props.children : '');
    const distinctTitle = hint && hint !== label && hint !== target.path && hint !== location;
    if (!distinctTitle) hint = location;
    else if (location !== label) hint = `${hint}\n${location}`;
  }
  const anchor = useRef<HTMLAnchorElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useDismissableLayer({ open: !!point, refs: [menu], restoreFocusRef: anchor, onDismiss: () => setPoint(null),
    dismissOnFocusOutside: true, dismissOnRightClickOutside: true });
  useEffect(() => { if (point) menu.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true }); }, [point]);
  const run = async (action: 'open' | 'reveal') => {
    if (!target) { if (href) window.open(href, '_blank', 'noopener,noreferrer'); return; }
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (action === 'reveal') await reveal(target.path);
      else {
        const html = !isViewerMode && !target.line && /\.html?$/i.test(target.path);
        const result = await openLocalPath(target.path, { preview: html ? 'html' : true });
        if (alive.current && result) setPreview({ target, html, ...result });
      }
    } finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); }
    catch { toast('error', t('local.copyFailed')); }
  };
  const action = (fn: () => void) => { setPoint(null); anchor.current?.focus({ preventScroll: true }); fn(); };
  return <>
    <a {...props} href={linkHref || undefined} ref={anchor} target={target || !href ? undefined : '_blank'} rel={target ? undefined : 'noreferrer noopener'}
      className={[props.className, 'conversation-link nodrag nopan', target ? 'conversation-file-link' : ''].filter(Boolean).join(' ')}
      data-local-path={target?.path} data-file-line-ref={target?.line} aria-busy={busy || undefined}
      data-tooltip={hint}
      onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); if (!href) e.preventDefault(); else if (target) { e.preventDefault(); void run('open'); } }}
      onAuxClick={e => { if (target) { e.preventDefault(); e.stopPropagation(); if (e.button === 1) void run('open'); } }}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setPoint({ x: screenToUi(e.clientX), y: screenToUi(e.clientY) }); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault(); e.stopPropagation(); const r = anchor.current ? uiRect(anchor.current) : null;
          if (r) setPoint({ x: r.left, y: r.bottom });
        }
      }}
    />
    {point && createPortal(<div ref={menu} role="menu" aria-label={target ? t('local.open') : t('local.openLink')} data-type-surface="portal" data-file-menu
      className="conversation-link-menu nodrag nopan" style={{ left: Math.max(8, Math.min(point.x, uiViewport().width - 240)), top: Math.max(8, Math.min(point.y, uiViewport().height - (target ? 250 : 105))) }}
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}>
      {target && <div className="conversation-link-menu-path" data-tooltip={target.path}>{basenameOf(target.path)}{target.hash}{target.line ? `:${target.line}` : ''}</div>}
      <button type="button" role="menuitem" onClick={() => action(() => void run('open'))}>{target ? <FileText size={15} /> : <ExternalLink size={15} />}{t(target ? 'local.open' : 'local.openLink')}</button>
      {target && <>
        <button type="button" role="menuitem" onClick={() => action(() => void run('reveal'))}><FolderOpen size={15} />{t('local.reveal')}</button>
        <button type="button" role="menuitem" onClick={() => action(() => void copy(target.path))}><ClipboardCopy size={15} />{t('local.copyPath')}</button>
        <button type="button" role="menuitem" onClick={() => action(() => void copy(basenameOf(target.path)))}><ClipboardCopy size={15} />{t('local.copyName')}</button>
      </>}
      <button type="button" role="menuitem" onClick={() => action(() => void copy(linkHref))}><ClipboardCopy size={15} />{t('local.copyLink')}</button>
    </div>, document.body)}
    {preview && <FilePreview value={preview} onClose={() => { setPreview(null); anchor.current?.focus({ preventScroll: true }); }} />}
  </>;
}
