import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { excerptLength, readNativeText, readSavedDocxTables } from '../lib/docx-preview-text';
import type { DocxPreviewTable } from '../lib/docx-preview-tables';
import { rememberDocxAnchor, rememberedDocxAnchor } from '../lib/docx-session';
import { captureMarkdown, renderedRect } from '../lib/markdown-viewport';
import { alignViewportAnchor } from '../lib/viewport-anchor';
import { docxPassage, locateDocxPassage, type DocxReadingAnchor } from '../lib/docx-reading-anchor';
import { useDocxPreviewBlocks } from '../lib/docx-preview-blocks';
import { rehypeSourcePositions } from '../lib/markdown-source-map';
import { registerDocxRulerHost } from '../lib/docx-ruler-navigation';
import { findRichHighlightRange, projectedHighlightOffset } from '../lib/document-highlights';
import { revealHighlight } from '../lib/highlight-navigation';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import { defaultDocxPaper, DOCX_FIT_GUTTER, validDocxPaper } from '../lib/docx-paper';
import { projectedDocumentChapterOffset } from '../lib/document-outline-navigation';
import { documentOutlineSourceKey } from '../lib/document-outline';

const markdownPlugins = [remarkGfm];
const positionPlugins = [() => rehypeSourcePositions([])];
const readingElements = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'ul', 'ol', 'li',
  'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'br', 'hr'];
export interface DocxPreviewCaret { phrase: string; offset: number }

function renderTableText(text: string, tables: DocxPreviewTable[], start: number, end: number): ReactNode[] {
  const blocks: ReactNode[] = [];
  function appendText(from: number, to: number) {
    if (to > from) blocks.push(<span key={'text-' + from} className="docx-preview-plain" data-md-source={from + ' ' + to}>{text.slice(from, to)}</span>);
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
        return <td key={index} rowSpan={cell.rowSpan} colSpan={cell.colSpan} data-md-source={cell.start + ' ' + visibleEnd} className="docx-preview-plain">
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

export default function DocxCardPreview({ attachment, readOnly, opening, onOpen, readingKey, rulerMark, onRulerMarkHandled, draftText, resumeAnchor }: {
  attachment: Attachment; readOnly: boolean; opening: boolean; onOpen?: (caret?: DocxPreviewCaret) => void; readingKey?: string;
  draftText?: string; resumeAnchor?: DocxReadingAnchor;
  rulerMark?: OverviewRulerMark;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
}) {
  const t = useT();
  const revised = !!(attachment.editedDocxRevision || attachment.editedDocxSavedAt) || attachment.editedDocxContent !== undefined;
  const savedText = draftText ?? (revised ? attachment.editedText : attachment.extractedText);
  const [legacyTables, setLegacyTables] = useState<{ attachment: Attachment; tables: DocxPreviewTable[] }>();
  useEffect(() => {
    if (!revised || opening || draftText !== undefined || attachment.docxPreviewTables !== undefined) return;
    return readSavedDocxTables(attachment, tables => setLegacyTables({ attachment, tables }));
  }, [attachment, revised, opening, draftText]);
  const tables = revised && draftText === undefined ? attachment.docxPreviewTables ?? (legacyTables?.attachment === attachment ? legacyTables.tables : undefined) : undefined;
  const frozen = !onOpen;
  const [initialAnchor] = useState(() => readingKey ? rememberedDocxAnchor(readingKey) : undefined);
  const [restore, setRestore] = useState(initialAnchor);
  const interrupted = useRef(false);
  useLayoutEffect(() => { if (resumeAnchor && !interrupted.current) setRestore(resumeAnchor); }, [resumeAnchor]);
  const restoredTop = useRef<number | undefined>(undefined);
  const [readMore, setReadMore] = useState(false);
  const fullText = frozen || !!initialAnchor || !!resumeAnchor || readMore;
  const [fallback, setFallback] = useState<{ attachment: Attachment; full: boolean; text: string | null }>();
  useEffect(() => {
    if (savedText !== undefined || opening) return;
    return readNativeText(attachment, fullText, text => setFallback({ attachment, full: fullText, text }));
  }, [attachment, savedText, opening, fullText]);
  const nativeText = fallback?.attachment === attachment && (fallback.full || !fullText) ? fallback.text : undefined;
  const sourceText = savedText ?? nativeText;
  const viewport = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<OverviewRulerMark>();
  useEffect(() => { setJump(rulerMark); }, [rulerMark]);
  useLayoutEffect(() => {
    if (frozen && viewport.current) return registerDocxRulerHost(viewport.current, mark => setJump({ ...mark }));
  }, [frozen]);
  const mark = useMemo(() => jump?.documentMarkId && jump.attachmentId === attachment.id
    ? attachment.documentHighlights?.find(item => item.id === jump.documentMarkId)
      ?? { id: jump.documentMarkId, text: jump.text, fraction: jump.fraction, color: jump.color ?? '' } : undefined,
  [jump, attachment.id, attachment.documentHighlights]);
  const offset = useMemo(() => {
    if (!sourceText) return;
    if (jump?.documentAnchor) return projectedDocumentChapterOffset(sourceText, jump, documentOutlineSourceKey(attachment));
    if (mark) return projectedHighlightOffset(sourceText, mark);
    if (restore?.target.passage) return locateDocxPassage(sourceText, restore.target.passage);
  }, [sourceText, mark, restore, jump, attachment]);
  const hasMarkdown = !revised && draftText === undefined && savedText !== undefined;
  const blocks = useDocxPreviewBlocks(sourceText ?? '', tables, hasMarkdown, viewport, list, offset, mark?.text.length);
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || !sourceText || !view.clientHeight || (!restore && !mark && !jump?.documentAnchor)) return;
    const visible = blocks.blocks.slice(blocks.first, blocks.end);
    if (offset !== undefined && !visible.some(block => block.start <= offset && offset < block.end)) return;
    if (jump?.documentAnchor) {
      if (offset !== undefined) {
        const rect = renderedRect(view, sourceText, offset, !!jump.documentAnchor.offset);
        if (!rect) return;
        alignViewportAnchor(view, rect, { y: .35 });
      }
      onRulerMarkHandled?.(jump);
      setJump(undefined);
    } else if (mark && jump) {
      const range = offset !== undefined ? findRichHighlightRange(view, mark, true) : null;
      if (range) revealHighlight(view, range);
      onRulerMarkHandled?.(jump);
      setJump(undefined);
    } else if (restore && offset !== undefined) {
      // The first placement uses estimated spacer heights. Keep the same line
      // anchored while its newly visible neighbors report their actual sizes.
      let frame = 0, stableFrames = 0;
      const align = () => {
        const rect = renderedRect(view, sourceText, offset);
        if (!rect) { setRestore(undefined); return; }
        const top = view.scrollTop;
        alignViewportAnchor(view, rect, restore);
        restoredTop.current = view.scrollTop;
        stableFrames = Math.abs(top - view.scrollTop) < .5 ? stableFrames + 1 : 0;
        if (stableFrames >= 3) setRestore(undefined);
        else frame = requestAnimationFrame(align);
      };
      align();
      return () => cancelAnimationFrame(frame);
    }
    if (restore) setRestore(undefined);
  }, [blocks.blocks, blocks.first, blocks.end, blocks.before, sourceText, offset, mark, jump, restore, onRulerMarkHandled]);
  const label = t(readOnly ? 'docx.openPreview' : 'docx.editPreview');
  const content = <div ref={list}>
    {blocks.before > 0 && <div aria-hidden="true" className="docx-preview-spacer" style={{ height: blocks.before }} />}
    {blocks.blocks.slice(blocks.first, blocks.end).map((block, index) => <div key={block.start}
      className="docx-preview-block" data-docx-block={blocks.first + index} data-md-base={hasMarkdown ? block.start : undefined}>
      {hasMarkdown ? <ReactMarkdown remarkPlugins={markdownPlugins} rehypePlugins={positionPlugins} allowedElements={readingElements} unwrapDisallowed skipHtml>
        {sourceText!.slice(block.start, block.end)}</ReactMarkdown>
        : block.table ? renderTableText(sourceText!, [block.table], block.start, block.end)
        : <div className="docx-preview-plain" data-md-source={block.start + ' ' + block.end}>{sourceText!.slice(block.start, block.end)}</div>}
    </div>)}
    {blocks.after > 0 && <div aria-hidden="true" className="docx-preview-spacer" style={{ height: blocks.after }} />}
  </div>;
  const paper = validDocxPaper(attachment.docxPaper) ? attachment.docxPaper : defaultDocxPaper;
  const units = (pixels: number) => (100 * pixels / paper.width) + 'cqw';
  const style = {
    '--docx-paper-width': paper.width + 'px', '--docx-fit-gutter': DOCX_FIT_GUTTER + 'px',
    '--docx-paper-height': units(paper.height), '--docx-body-size': units(11 * 96 / 72),
    '--docx-paper-inset': [paper.top, paper.right, paper.bottom, paper.left].map(units).join(' '),
  } as CSSProperties;
  const interruptRestore = () => {
    interrupted.current = true;
    if (restore) setRestore(undefined);
    if (jump) setJump(undefined);
  };
  return <div ref={viewport} onPointerDownCapture={interruptRestore} onWheelCapture={interruptRestore} onKeyDownCapture={interruptRestore} data-docx-preview data-docx-preview-host={frozen ? attachment.id : undefined}
    data-opening={opening || undefined} aria-busy={opening || (!!restore && offset !== undefined)} className="docx-card-preview" style={frozen ? undefined : style}
    onScroll={event => {
      const view = event.currentTarget;
      if (readingKey && !restore && sourceText && restoredTop.current !== view.scrollTop) {
        restoredTop.current = undefined;
        const box = view.getBoundingClientRect();
        const hit = captureMarkdown(view, sourceText, { x: box.left + box.width * .32, y: box.top + box.height / 2 });
        if (hit) {
          const offset = hit.target.offset;
          const start = offset ? sourceText.lastIndexOf('\n', offset - 1) + 1 : 0;
          const end = sourceText.indexOf('\n', offset);
          const passage = docxPassage(sourceText.slice(start, end < 0 ? undefined : end), offset - start);
          rememberDocxAnchor(readingKey, { ...hit, target: { passage } });
        }
      }
      if (!fullText && savedText === undefined && (sourceText?.length ?? 0) >= excerptLength &&
        view.scrollTop + view.clientHeight >= view.scrollHeight - view.clientHeight / 2) {
        setReadMore(true);
      }
    }}>
    {frozen ? <article className="docx-frozen-reading markdown-body text-body text-ink" data-type-surface="reading" data-cursor="text">
      {sourceText == null && <span className="text-control text-ink-muted" role="status">
        {t(sourceText === null ? 'document.originalUnavailable' : 'reader.loading')}
      </span>}
      {content}
    </article> : <article className="docx-preview-sheet" data-cursor={opening ? 'neutral' : 'action'}
      onClick={event => { if (!opening) onOpen(clickedText(event)); }}>
      <button type="button" className={blocks.blocks.length ? 'sr-only' : 'docx-preview-empty text-control'} disabled={opening}>{label}</button>
      <div className="docx-preview-body" data-type-surface="native-document">{content}</div>
    </article>}
  </div>;
}
