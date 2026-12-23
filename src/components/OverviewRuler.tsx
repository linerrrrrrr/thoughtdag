import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Handle, Position, useStore as useFlowStore } from '@xyflow/react';
import { useBatchedNodeInternals } from '../lib/use-batched-node-internals';
import type { ThoughtData } from '../types';
import { fmt, useT } from '../i18n';
import { overviewRulerMarks, overviewRulerTicks, rulerGeometry, type OverviewRulerMark } from '../lib/overview-ruler';
import { rulerDimensionStyles } from '../lib/canvas-dimensions';
import { findHighlightedPassage, revealHighlight, revealMountedPdfHighlight } from '../lib/highlight-navigation';
import { revealHtmlHighlight } from '../lib/html-highlights';
import { indexRulerHeadings, rulerHeadingRange } from '../lib/ruler-heading-navigation';
import { revealMountedDocxHighlight } from '../lib/docx-ruler-navigation';
import { observeRulerLayout, type RulerLayout, type RulerTextSurface } from '../lib/overview-ruler-layout';
import { findRichHighlightRange, missingDocumentIndices } from '../lib/document-highlights';
import { useUiStore } from '../lib/ui-store';
import { hasNativeDocxSource, isDocxDocument } from '../lib/document-copy';
import { useStore } from '../store';
import { subscribeDocxHighlights } from '../lib/docx-highlight-drafts';
import { liveDocxRulerData } from '../lib/docx-ruler-data';
import './OverviewRuler.css';

function findRulerPassage(scopes: Iterable<HTMLElement>, mark: OverviewRulerMark) {
  if (!mark.chapter) return findHighlightedPassage(scopes, mark.text, mark.occurrence, mark.guidanceId);
  const heading = indexRulerHeadings(scopes)(mark);
  return heading && rulerHeadingRange(heading);
}

function revealConversationTurn(host: Element, turn: 'question' | 'response', mark: OverviewRulerMark) {
  const selector = `[data-highlight-turn="${turn}"]`;
  const range = findRulerPassage(host.querySelectorAll<HTMLElement>(selector), mark);
  if (!range) return false;
  const body = range.startContainer.parentElement?.closest<HTMLElement>(selector);
  if (!body?.getClientRects().length) return false;
  const activity = body.closest<HTMLElement>('.activity-scroll');
  const pane = body.closest<HTMLElement>('[data-conversation-split-question], [data-conversation-split-answer], .focus-panel-conversation--unsplit');
  if (activity) revealHighlight(activity, range);
  revealHighlight(pane ?? body, range);
  return true;
}

function jumpToRulerMark(id: string, data: ThoughtData, mark: OverviewRulerMark, tick: HTMLElement) {
  const ui = useUiStore.getState();
  const card = tick.closest<HTMLElement>('.react-flow__node');
  const conversationTurn = !mark.attachmentId && !['file', 'link', 'markdown'].includes(data.stepKind ?? '')
    ? mark.source ?? 'response' : undefined;
  const openReader = () => ui.setReaderNodeId(id, { rulerMark: { ...mark }, attachmentId: mark.attachmentId, conversationTurn });
  if (ui.readerNodeId === id) { openReader(); return; }
  if (conversationTurn && ui.panelOpen && ui.panelNodeId === id) {
    const panel = document.querySelector(`[data-focus-node-id="${CSS.escape(id)}"]`);
    if (panel && revealConversationTurn(panel, conversationTurn, mark)) return;
  }
  if (card) {
    if (mark.htmlAnchor && revealHtmlHighlight(card, mark)) return;
    if (mark.attachmentId) {
      const doc = card.querySelector<HTMLElement>(`[data-document-card="${CSS.escape(mark.attachmentId)}"]`);
      if (doc && mark.documentMarkId) {
        if (revealMountedPdfHighlight(doc, mark) || revealMountedDocxHighlight(doc, mark)) return;
        const rich = doc.querySelector<HTMLElement>('[data-document-rich-body]');
        const scroller = rich?.closest<HTMLElement>('[data-content-body]');
        const saved = data.attachments.find(att => att.id === mark.attachmentId)?.documentHighlights?.find(item => item.id === mark.documentMarkId);
        const range = rich && saved && findRichHighlightRange(rich, saved);
        if (range && scroller?.clientHeight) { revealHighlight(scroller, range); return; }
      }
    } else if (conversationTurn) {
      if (revealConversationTurn(card, conversationTurn, mark)) return;
    } else {
      const body = card.querySelector<HTMLElement>('[data-content-body] .markdown-body');
      const scroller = body?.closest<HTMLElement>('[data-content-body]');
      const range = body && findRulerPassage([body], mark);
      if (range && scroller?.clientHeight && body.getClientRects().length) { revealHighlight(scroller, range); return; }
    }
  }
  openReader();
}

/** Every tick is a measured canvas port, including ticks outside the current reading viewport. */
export default function OverviewRuler({ id, data, textSurface }: { id: string; data: ThoughtData; textSurface?: RulerTextSurface }) {
  const t = useT();
  const rulerData = useSyncExternalStore(subscribeDocxHighlights, () => liveDocxRulerData(data), () => data);
  const marks = useMemo(() => overviewRulerMarks(rulerData), [rulerData]);
  const rulerRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<RulerLayout>();
  useLayoutEffect(() => {
    const ruler = rulerRef.current;
    if (ruler) return observeRulerLayout(ruler, marks, textSurface, setLayout);
  }, [marks, textSurface]);
  const connectable = useFlowStore(state => state.nodesConnectable && state.nodeLookup.get(id)?.connectable !== false);
  const updateNodeInternals = useBatchedNodeInternals();
  useEffect(() => {
    let active = true;
    for (const att of data.attachments ?? []) {
      if (!isDocxDocument(att) || (att.documentHighlights !== undefined
        && (att.docxChapters !== undefined || !hasNativeDocxSource(att)))) continue;
      void missingDocumentIndices(att).then(indices => {
        const state = useStore.getState();
        const current = state.nodes.find(node => node.id === id)?.data.attachments.find(item => item.id === att.id);
        if (active && current === att && indices) state.setAttachmentData(id, att.id, indices);
      }).catch(() => { /* Unavailable legacy bytes still have a readable text copy. */ });
    }
    return () => { active = false; };
  }, [id, data.attachments]);
  // Static HTML for an offscreen node has no layout effects. Its snapshot
  // supplies the same outer height that the edge resolver uses.
  const initialHeight = useFlowStore(state => state.nodeLookup.get(id)?.measured.height
    ?? state.nodeLookup.get(id)?.height ?? 240);
  const trackHeight = layout?.height ?? Math.max(0, initialHeight - 2 * rulerGeometry.inset);
  const ticks = useMemo(() => overviewRulerTicks(marks, trackHeight, layout?.tops), [marks, trackHeight, layout]);
  const fallbackBorder = 'var(--ruler-parent-border, var(--node-shell-stroke, 1px))';
  const borderRight = layout ? `${layout.borderRight}px` : fallbackBorder;
  const hadMarks = useRef(false);
  useLayoutEffect(() => {
    if (ticks.length || hadMarks.current) updateNodeInternals(id);
    hadMarks.current = ticks.length > 0;
  }, [id, ticks, borderRight, updateNodeInternals]);
  if (ticks.length === 0) return null;
  return <div ref={rulerRef} className="overview-ruler nodrag nopan" data-overview-ruler data-type-surface="canvas-geometry"
    role="group" aria-label={t('overviewRuler.title')}
    style={{ ...rulerDimensionStyles,
      top: layout ? rulerGeometry.inset - layout.borderTop : `calc(${rulerGeometry.inset}px - ${fallbackBorder})`,
      bottom: layout ? rulerGeometry.inset - layout.borderBottom : `calc(${rulerGeometry.inset}px - ${fallbackBorder})`,
      width: rulerGeometry.tickWidth, left: `calc(100% + ${rulerGeometry.axisOffset - rulerGeometry.tickWidth / 2}px + ${borderRight})` } as CSSProperties}
    onDoubleClick={event => event.stopPropagation()}>
    <span data-overview-ruler-track aria-hidden="true" />
    {ticks.map(({ mark, left, top, width }) => {
      const excerpt = mark.text.trim();
      const passage = excerpt.length > 160 ? excerpt.slice(0, 159) + '…' : excerpt || t('overviewRuler.area');
      const location = mark.page ? fmt(t('overviewRuler.page'), { page: mark.page, text: passage }) : passage;
      const kind = mark.chapter?.kind;
      const readLabel = kind
        ? fmt(t(kind === 'chapter' ? 'overviewRuler.jumpChapter' : 'overviewRuler.jumpSection'), { text: location })
        : fmt(t('overviewRuler.jump'), { text: location });
      const label = !connectable ? readLabel : kind ? fmt(t('overviewRuler.connectHeading'), { heading: readLabel })
        : fmt(t('overviewRuler.extend'), { text: location });
      return <Handle key={mark.id} id={mark.id} type="source" position={Position.Right}
        isConnectable={connectable} isConnectableStart={connectable} isConnectableEnd={false}
        className="overview-ruler-mark nodrag nopan" data-overview-ruler-mark={mark.id} data-ruler-kind={kind ?? 'highlight'}
        data-export-ruler-label={readLabel} style={{ top: `${trackHeight ? top / trackHeight * 100 : 0}%`, left, width }}
        role="button" tabIndex={0} aria-label={label} data-tooltip-trigger-only={kind ? true : undefined}
        onPointerDownCapture={event => { delete event.currentTarget.dataset.rulerDragged; }}
        onClickCapture={event => {
          event.stopPropagation();
          if (!event.currentTarget.dataset.rulerDragged) jumpToRulerMark(id, data, mark, event.currentTarget);
        }}
        onKeyDown={event => {
          if ((event.key !== 'Enter' && event.key !== ' ') || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) jumpToRulerMark(id, data, mark, event.currentTarget);
        }} />;
    })}
  </div>;
}
