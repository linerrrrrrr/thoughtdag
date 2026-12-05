import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { excerptLength, readNativeText, readSavedDocxTables } from '../lib/docx-preview-text';
import type { DocxPreviewTable } from '../lib/docx-preview-tables';
import { rememberDocxProgress, rememberedDocxProgress } from '../lib/docx-session';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import { findRichHighlightRange } from '../lib/document-highlights';
import { revealHighlight } from '../lib/highlight-navigation';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { defaultDocxPaper, DOCX_FIT_GUTTER, validDocxPaper } from '../lib/docx-paper';

const markdownPlugins = [remarkGfm];
const readingElements = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'ul', 'ol', 'li',
  'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'br', 'hr'];
export interface DocxPreviewCaret { phrase: string; offset: number }

function renderTableText(text: string, tables: DocxPreviewTable[], start: number, end: number): ReactNode[] {
  const blocks: ReactNode[] = [];
  function appendText(from: number, to: number) {
    if (to > from) blocks.push(<span key={'text-' + from} className="docx-preview-plain">{text.slice(from, to)}</span>);
  }
  let from = start;
  for (const table of tables) {
    if (table.start >= end) break;
    appendText(from, table.start);
    const rows: ReactNode[] = [];
    for (const cells of table.rows) {
      if (cells.length && cells[0].start >= end) break;
      rows.push(<tr key={rows.length}>{cells.map((cell, index) => {
        const cellEnd = text.slice(Math.max(cell.start, cell.end - 2), cell.end) === '\n\n' ? cell.end - 2 : cell.end;
        const visibleEnd = Math.min(end, cellEnd);
        return <td key={index} rowSpan={cell.rowSpan} colSpan={cell.colSpan} className="docx-preview-plain">
          {cell.tables?.length ? renderTableText(text, cell.tables, cell.start, visibleEnd) : text.slice(cell.start, visibleEnd)}
        </td>;
      })}</tr>);
    }
    blocks.push(<table key={'table-' + blocks.length}><tbody>{rows}</tbody></table>);
    from = table.end;
  }
  appendText(from, end);
  return blocks;
}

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

export default function DocxCardPreview({ attachment, readOnly, opening, onOpen, readingKey, rulerMark, onRulerMarkHandled }: {
  attachment: Attachment; readOnly: boolean; opening: boolean; onOpen?: (caret?: DocxPreviewCaret) => void; readingKey?: string;
  rulerMark?: OverviewRulerMark;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
}) {
  const t = useT();
  const revised = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt) || attachment.editedDocxContent !== undefined;
  const savedText = revised ? attachment.editedText : attachment.extractedText;
  const [legacyTables, setLegacyTables] = useState<{ attachment: Attachment; tables: DocxPreviewTable[] }>();
  useEffect(() => {
    if (!revised || opening || attachment.docxPreviewTables !== undefined) return;
    return readSavedDocxTables(attachment, tables => setLegacyTables({ attachment, tables }));
  }, [attachment, revised, opening]);
  const tables = revised ? attachment.docxPreviewTables ?? (legacyTables?.attachment === attachment ? legacyTables.tables : undefined) : undefined;
  const frozen = !onOpen;
  const [fallback, setFallback] = useState<{ attachment: Attachment; full: boolean; text: string | null }>();
  useEffect(() => {
    if (savedText !== undefined || opening) return;
    return readNativeText(attachment, frozen, text => setFallback({ attachment, full: frozen, text }));
  }, [attachment, savedText, opening, frozen]);
  const nativeText = fallback?.attachment === attachment && fallback.full === frozen ? fallback.text : undefined;
  const sourceText = savedText ?? nativeText;
  const [limit, setLimit] = useState(excerptLength);
  const viewport = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<OverviewRulerMark>();
  useEffect(() => { setJump(rulerMark); }, [rulerMark]);
  useLayoutEffect(() => {
    if (frozen && viewport.current) return registerDocxRulerHost(viewport.current, mark => setJump({ ...mark }));
  }, [frozen]);
  const restoreProgress = useRef(readingKey ? rememberedDocxProgress(readingKey) : undefined);
  useLayoutEffect(() => {
    const view = viewport.current;
    const progress = restoreProgress.current;
    if (!view || !progress || !sourceText || !view.clientHeight) return;
    const needed = Math.min(sourceText.length, Math.ceil(progress * sourceText.length) + excerptLength);
    if (limit < needed) { setLimit(needed); return; }
    const projectedHeight = view.scrollHeight * Math.max(1, sourceText.length / limit);
    view.scrollTop = progress * Math.max(0, projectedHeight - view.clientHeight);
    restoreProgress.current = undefined;
  }, [limit, sourceText]);
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || !sourceText || !jump?.documentMarkId || jump.attachmentId !== attachment.id) return;
    restoreProgress.current = undefined;
    const mark = attachment.documentHighlights?.find(item => item.id === jump.documentMarkId)
      ?? { id: jump.documentMarkId, text: jump.text, fraction: jump.fraction, color: jump.color ?? '' };
    const needed = Math.min(sourceText.length, Math.ceil(mark.fraction * sourceText.length) + excerptLength + mark.text.length);
    if (limit < needed) { setLimit(needed); return; }
    const fraction = Math.min(1, mark.fraction * sourceText.length / Math.min(sourceText.length, limit));
    const range = findRichHighlightRange(view, { ...mark, fraction });
    if (range) revealHighlight(view, range);
    else if (limit < sourceText.length) { setLimit(sourceText.length); return; }
    else view.scrollTop = jump.fraction * Math.max(0, view.scrollHeight - view.clientHeight);
    onRulerMarkHandled?.(jump);
    setJump(undefined);
  }, [jump, sourceText, limit, attachment.id, attachment.documentHighlights, onRulerMarkHandled]);
  useEffect(() => {
    const view = viewport.current;
    if (opening || !view || !sourceText || limit >= sourceText.length) return;
    // Fitting a narrow paper in a tall card can leave the entire excerpt
    // visible. Fill the available space until scrolling can take over.
    const observer = new ResizeObserver(() => {
      if (view.clientHeight > 0 && view.scrollHeight <= view.clientHeight) setLimit(limit + excerptLength);
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, [limit, sourceText, opening, tables]);
  const text = sourceText?.slice(0, limit) ?? '';
  const label = t(readOnly ? 'docx.openPreview' : 'docx.editPreview');
  const hasMarkdown = !revised && savedText !== undefined;
  // Only imported projections use Markdown. A native save and the legacy
  // byte-only excerpt contain literal text, including any typed markup.
  const content = useMemo(() => {
    if (hasMarkdown) return <ReactMarkdown remarkPlugins={markdownPlugins} allowedElements={readingElements} unwrapDisallowed skipHtml>{text}</ReactMarkdown>;
    if (tables?.length && savedText !== undefined) return renderTableText(savedText, tables, 0, text.length);
    return <div className="docx-preview-plain">{text}</div>;
  }, [hasMarkdown, text, tables, savedText]);
  const paper = validDocxPaper(attachment.docxPaper) ? attachment.docxPaper : defaultDocxPaper;
  const units = (pixels: number) => (100 * pixels / paper.width) + 'cqw';
  const style = {
    '--docx-paper-width': paper.width + 'px', '--docx-fit-gutter': DOCX_FIT_GUTTER + 'px',
    '--docx-paper-height': units(paper.height), '--docx-body-size': units(11 * 96 / 72),
    '--docx-paper-inset': [paper.top, paper.right, paper.bottom, paper.left].map(units).join(' '),
  } as CSSProperties;
  return <div ref={viewport} data-docx-preview data-docx-preview-host={frozen ? attachment.id : undefined}
    data-opening={opening || undefined} aria-busy={opening} className="docx-card-preview" style={frozen ? undefined : style}
    onScroll={event => {
      const view = event.currentTarget;
      if (readingKey && !restoreProgress.current && sourceText) {
        const projectedHeight = view.scrollHeight * Math.max(1, sourceText.length / limit);
        rememberDocxProgress(readingKey, view.scrollTop / Math.max(1, projectedHeight - view.clientHeight));
      }
      if (sourceText && limit < sourceText.length && view.scrollTop + view.clientHeight >= view.scrollHeight - view.clientHeight / 2) {
        setLimit(limit + excerptLength);
      }
    }}>
    {frozen ? <article className="docx-frozen-reading markdown-body text-body text-ink" data-type-surface="reading" data-cursor="text">
      {sourceText == null && <span className="text-control text-ink-muted" role="status">
        {t(sourceText === null ? 'document.originalUnavailable' : 'reader.loading')}
      </span>}
      {content}
    </article> : <article className="docx-preview-sheet" data-cursor={opening ? 'neutral' : 'action'}
      onClick={event => { if (!opening) onOpen(clickedText(event)); }}>
      <button type="button" className={text.trim() ? 'sr-only' : 'docx-preview-empty text-control'} disabled={opening}>{label}</button>
      <div className="docx-preview-body" data-type-surface="native-document">{content}</div>
    </article>}
  </div>;
}
