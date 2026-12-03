import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { loadDocumentContent } from '../lib/attachment-vault';
import { defaultDocxPaper, DOCX_FIT_GUTTER, validDocxPaper } from '../lib/docx-paper';

const excerptLength = 2400;
const nativeExcerpts = new WeakMap<Attachment, string>();
const markdownPlugins = [remarkGfm];
const readingElements = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'ul', 'ol', 'li',
  'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'br', 'hr'];
export interface DocxPreviewCaret { phrase: string; offset: number }

function clickedText(event: MouseEvent<HTMLElement>): DocxPreviewCaret | undefined {
  if (!event.detail) return;
  const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = range?.startContainer;
  if (!range || !(node instanceof Text) || !event.currentTarget.contains(node)) return;
  const offset = range.startOffset;
  const left = node.data.slice(Math.max(0, offset - 24), offset).split('\n').at(-1) ?? '';
  const right = node.data.slice(offset, offset + 24).split('\n')[0];
  if ((left + right).trim()) return { phrase: left + right, offset: left.length };
}

export default function DocxCardPreview({ attachment, readOnly, opening, onOpen }: {
  attachment: Attachment; readOnly: boolean; opening: boolean; onOpen: (caret?: DocxPreviewCaret) => void;
}) {
  const t = useT();
  const revised = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt) || attachment.editedDocxContent !== undefined;
  const savedText = revised ? attachment.editedText : attachment.extractedText;
  const [limit, setLimit] = useState(excerptLength);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = viewport.current;
    if (opening || !view || !savedText || limit >= savedText.length) return;
    // Fitting a narrow paper in a tall card can leave the entire excerpt
    // visible. Fill the available space until scrolling can take over.
    const observer = new ResizeObserver(() => {
      if (view.clientHeight > 0 && view.scrollHeight <= view.clientHeight) setLimit(limit + excerptLength);
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, [limit, savedText, opening]);
  const [fallback, setFallback] = useState<{ attachment: Attachment; text: string }>();
  useEffect(() => {
    if (savedText !== undefined || nativeExcerpts.has(attachment) || opening) return;
    let cancelled = false;
    let worker: Worker | undefined;
    void loadDocumentContent(attachment).then(content => {
      if (cancelled || !content) return;
      worker = new Worker(new URL('../lib/docx-preview.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<string>) => {
        const body = new DOMParser().parseFromString('<body>' + data + '</body>', 'application/xml');
        const text = body.querySelector('parsererror') ? '' : body.documentElement.textContent ?? '';
        const excerpt = text.slice(0, excerptLength);
        nativeExcerpts.set(attachment, excerpt);
        setFallback({ attachment, text: excerpt });
        worker?.terminate();
      };
      worker.postMessage(content);
    }).catch(() => { /* The native reader reports missing or damaged sources on open. */ });
    return () => { cancelled = true; worker?.terminate(); };
  }, [attachment, savedText, opening]);
  const text = savedText?.slice(0, limit) ?? (fallback?.attachment === attachment ? fallback.text : nativeExcerpts.get(attachment) ?? '');
  const label = t(readOnly ? 'docx.openPreview' : 'docx.editPreview');
  const hasMarkdown = !revised && savedText !== undefined;
  // Only imported projections use Markdown. A native save and the legacy
  // byte-only excerpt contain literal text, including any typed markup.
  const content = useMemo(() => hasMarkdown
    ? <ReactMarkdown remarkPlugins={markdownPlugins} allowedElements={readingElements} unwrapDisallowed skipHtml>{text}</ReactMarkdown>
    : <div className="docx-preview-plain">{text}</div>, [hasMarkdown, text]);
  const paper = validDocxPaper(attachment.docxPaper) ? attachment.docxPaper : defaultDocxPaper;
  const units = (pixels: number) => (100 * pixels / paper.width) + 'cqw';
  const style = {
    '--docx-paper-width': paper.width + 'px', '--docx-fit-gutter': DOCX_FIT_GUTTER + 'px',
    '--docx-paper-height': units(paper.height), '--docx-body-size': units(11 * 96 / 72),
    '--docx-paper-inset': [paper.top, paper.right, paper.bottom, paper.left].map(units).join(' '),
  } as CSSProperties;
  return <div ref={viewport} data-docx-preview data-opening={opening || undefined} aria-busy={opening} className="docx-card-preview" style={style}
    onScroll={event => {
      const view = event.currentTarget;
      if (savedText && limit < savedText.length && view.scrollTop + view.clientHeight >= view.scrollHeight - view.clientHeight / 2) {
        setLimit(limit + excerptLength);
      }
    }}>
    <article className="docx-preview-sheet" data-cursor={opening ? 'neutral' : 'action'}
      onClick={event => { if (!opening) onOpen(clickedText(event)); }}>
      <button type="button" className={text.trim() ? 'sr-only' : 'docx-preview-empty text-control'} disabled={opening}>{label}</button>
      <div className="docx-preview-body" data-type-surface="native-document">{content}</div>
    </article>
  </div>;
}
