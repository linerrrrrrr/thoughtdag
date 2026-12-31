import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Code2, Eye } from 'lucide-react';
import { useT } from '../i18n';
import { ImageDialog } from './QuestionAttachmentDialog';
import { fitHtmlPage } from '../lib/material-content-height';
import { handleDismissableLayerKeyDown } from '../lib/use-dismissable-layer';

/** An HTML sample remains copyable as code. Never grant scripts, navigation
 * or network access to model output. The host fits the static page and
 * opens its sanitized, embedded images in the normal conversation viewer. */
export function ChatHtmlBlock({ code, source, pending, sourceBounds }: {
  code: string; source: ReactNode; pending: boolean; sourceBounds?: string;
}) {
  const t = useT();
  const frame = useRef<HTMLIFrameElement>(null);
  const [preview, setPreview] = useState<{ code: string; srcDoc?: string }>();
  const [showSource, setShowSource] = useState(false);
  const current = !pending && preview?.code === code ? preview : undefined;
  const [height, setHeight] = useState(80);
  const [loaded, setLoaded] = useState<Document>();
  const [picture, setPicture] = useState<{ name: string; imageUrl: string }>();
  useEffect(() => {
    if (pending) return;
    let live = true;
    void import('../lib/html-material').then(({ chatHtmlDocument }) => chatHtmlDocument(code))
      .then(srcDoc => { if (live) setPreview({ code, srcDoc }); })
      .catch(() => { if (live) setPreview({ code }); });
    return () => { live = false; };
  }, [code, pending]);

  useEffect(() => {
    const el = frame.current;
    if (!loaded || !el || el.contentDocument !== loaded || loaded.URL !== 'about:srcdoc') return;
    const fit = () => {
      if (el.contentDocument !== loaded) return;
      const next = fitHtmlPage(el);
      if (next !== undefined) setHeight(Math.min(next, 480));
    };
    const pictures = new Set(Array.from(loaded.images).filter(img => img.hasAttribute('src')));
    for (const img of pictures) {
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', img.alt || img.title || t('md.image'));
      img.setAttribute('aria-haspopup', 'dialog');
      img.dataset.cursor = 'zoom-in';
    }
    const enlarge = (event: Event) => {
      const img = event.target as HTMLImageElement;
      if (!pictures.has(img) || !img.naturalWidth) return;
      event.preventDefault();
      setPicture({ imageUrl: img.src, name: img.alt || img.title || t('md.image') });
    };
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') handleDismissableLayerKeyDown(event);
      else if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) enlarge(event);
    };
    fit();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    loaded.addEventListener('click', enlarge);
    loaded.addEventListener('keydown', key);
    loaded.addEventListener('load', fit, true);
    void loaded.fonts.ready.then(() => { if (el.isConnected) fit(); });
    return () => {
      observer.disconnect();
      loaded.removeEventListener('click', enlarge);
      loaded.removeEventListener('keydown', key);
      loaded.removeEventListener('load', fit, true);
    };
  }, [loaded, t]);

  if (current && !current.srcDoc) return source;
  return <div className="relative min-w-0" data-action-scope data-md-source={sourceBounds} data-chat-html-block>
    {showSource ? source : current?.srcDoc ?
      <iframe ref={frame} data-chat-html aria-label={t('md.htmlPreview')} data-type-surface="native-document"
        sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={current.srcDoc}
        onLoad={event => setLoaded(event.currentTarget.contentDocument ?? undefined)} style={{ height }}
        className="block w-full rounded-content border border-line bg-white nowheel nodrag nopan" />
      : <div className="flex items-center h-12 px-related text-control text-ink-muted">{t('md.htmlPending')}</div>}
    <button type="button" onClick={event => { event.stopPropagation(); setLoaded(undefined); setShowSource(value => !value); }}
      aria-label={t(showSource ? 'md.htmlView' : 'md.diagramSource')} data-chat-html-toggle data-reveal-action
      className={`absolute top-1.5 ${showSource ? 'right-9' : 'right-1.5'} w-6 h-6 rounded-control bg-card border border-line text-ink-faint hover:text-accent flex items-center justify-center transition-colors nodrag nopan`}>
      {showSource ? <Eye size={12} strokeWidth={1.75} /> : <Code2 size={12} strokeWidth={1.75} />}
    </button>
    {picture && <ImageDialog {...picture} onClose={() => setPicture(undefined)} />}
  </div>;
}
