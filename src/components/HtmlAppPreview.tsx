import { useEffect, useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { interactiveHtmlDocument, htmlPreviewEscape } from '../lib/html-material';
import { useT } from '../i18n';

// Each material revision or open file owns one temporary, explicitly started session.
export function HtmlAppPreview({ source, canvas, enabled, link }: {
  source: string;
  canvas: boolean;
  enabled: boolean;
  link?: { hash: string; onEscape: () => void };
}) {
  const t = useT();
  const [preview, setPreview] = useState<string>();
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!link || !preview) return;
    const receive = (event: MessageEvent) => {
      if (event.origin !== 'null' || event.data !== htmlPreviewEscape || document.activeElement !== frame.current) return;
      const outer = frame.current?.contentWindow;
      if (outer?.length && event.source === outer[0]) link.onEscape();
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [link, preview]);
  const Action = preview ? Square : Play;
  return <div data-html-app className={`flex h-full min-w-0 flex-col gap-related ${canvas ? '' : 'p-surface-inset'}`}>
    <div className={`flex shrink-0 items-center gap-related text-control text-ink-muted ${preview ? 'flex-wrap' : 'flex-col justify-center text-center my-auto py-surface-inset'}`}>
      <p>{t(!enabled ? 'reader.htmlExternal' : preview ? 'reader.htmlTemporary' : link ? 'local.htmlPreview' : 'reader.htmlRequiresScript')}</p>
      {enabled && <button type="button" data-html-run={!preview || undefined} data-html-stop={!!preview || undefined}
        className="nodrag nopan inline-flex items-center gap-control-gap min-h-control-size px-3 rounded-control font-medium bg-accent/10 text-accent hover:bg-accent/20"
        onDoubleClick={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          setPreview(preview ? undefined : interactiveHtmlDocument(source, t('md.interactivePreview'), link?.hash));
        }}>
        <Action size={14} strokeWidth={1.75} />{t(preview ? 'reader.htmlStop' : 'reader.htmlRun')}
      </button>}
    </div>
    {preview && <iframe ref={frame} data-html-interactive data-type-surface="native-document"
      aria-label={t('md.interactivePreview')} sandbox="allow-scripts" referrerPolicy="no-referrer"
      className="nodrag nopan nowheel block flex-auto min-h-[240px] h-[620px] w-full rounded-content border-0 bg-white"
      srcDoc={preview} />}
  </div>;
}
