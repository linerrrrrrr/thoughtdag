import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { Handle, Position, useNodeConnections, useStore as useFlowStore, useStoreApi } from '@xyflow/react';
import { XYHandle } from '@xyflow/system';
import { useBatchedNodeInternals } from '../lib/use-batched-node-internals';
import type { ThoughtData } from '../types';
import { fmt, useT } from '../i18n';
import { isOverviewRulerHandle, rulerDisplay, rulerGeometry, type OverviewRulerMark } from '../lib/overview-ruler';
import { pdfHighlightIndex } from '../lib/pdf-highlight-index';
import { canvasZoom } from '../lib/ui-scale';
import { COMPACT_MIN_ZOOM, SUMMARY_MIN_ZOOM } from '../lib/canvas-typography';
import { useCanvasTypographyPreferences } from '../lib/canvas-typography-preferences';
import { rulerDimensionStyles } from '../lib/canvas-dimensions';
import { useRulerAppearance } from '../lib/overview-ruler-style';
import { rulerDesign, rulerLane, rulerPlan, rulerNumberScale } from '../lib/ruler-design';
import { documentLines, measuredLines, miniatureLines, useRulerReading } from '../lib/ruler-reading';
import { readingEdge } from '../lib/ruler-gradient';
import { chapterNumbers, rulerMapSize, rulerRail, rulerStack } from '../lib/ruler-glyph';
import { rulerPositions, condensedChapters, rulerStackRoom } from '../lib/ruler-ports';
import { findHighlightedPassage, findSectionRange, revealHighlight, revealMountedPdfHighlight } from '../lib/highlight-navigation';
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
import { indexRulerStacks } from '../lib/ruler-branches';
import { RulerWiring } from '../lib/use-ruler-wiring';
import { referenceSummary } from '../lib/ruler-reference-labels';
import RulerReferencePicker from './RulerReferencePicker';
import './OverviewRuler.css';

function stackColor(mark: OverviewRulerMark, kind: string) {
  const type = mark.chapter?.kind ?? 'highlight';
  return type === kind ? 'currentColor' : `var(--ruler-${type}-color)`;
}

function findRulerPassage(scopes: Iterable<HTMLElement>, mark: OverviewRulerMark) {
  if (!mark.chapter) return findHighlightedPassage(scopes, mark.text, mark.occurrence, mark.guidanceId);
  if (mark.section) return findSectionRange(scopes, mark.section);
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
      if (doc && mark.previewAnchor?.page && revealMountedPdfHighlight(doc, mark)) return;
      if (doc && (mark.documentMarkId || mark.section)) {
        if (revealMountedPdfHighlight(doc, mark) || revealMountedDocxHighlight(doc, mark)) return;
        const rich = doc.querySelector<HTMLElement>('[data-document-rich-body]');
        const scroller = rich?.closest<HTMLElement>('[data-content-body]');
        const saved = data.attachments.find(att => att.id === mark.attachmentId)?.documentHighlights?.find(item => item.id === mark.documentMarkId);
        const range = rich && (mark.section ? findSectionRange([rich], mark.section) : saved && findRichHighlightRange(rich, saved));
        if (range && scroller?.clientHeight) { revealHighlight(scroller, range); return; }
      }
      if (mark.section || mark.previewAnchor) {
        const text = card.querySelector<HTMLElement>(`[data-file-text-preview="${CSS.escape(mark.attachmentId)}"]`);
        const scroll = text?.closest<HTMLElement>('[data-content-body]');
        const range = text && findRulerPassage([text], mark);
        if (range && scroll?.clientHeight) { revealHighlight(scroll, range); return; }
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

/** A picker row is a gesture origin, not a second port. Give React Flow the
 * member's actual handle at the shared tick and use its normal drop pipeline. */
function useStackWire(nodeId: string, close: () => void) {
  const flow = useStoreApi();
  const [wiring, setWiring] = useState<string>();
  const active = useRef<PointerEvent | null>(null);
  const cancel = useCallback(() => {
    if (!active.current) return;
    active.current = null;
    flow.getState().cancelConnection();
    document.body.classList.remove('tdag-connecting');
  }, [flow]);
  const dismiss = useCallback(() => { cancel(); setWiring(undefined); close(); }, [cancel, close]);
  useLayoutEffect(() => {
    if (!wiring) return;
    const cancelPointer = (e: PointerEvent) => { if (active.current?.pointerId === e.pointerId) dismiss(); };
    window.addEventListener('blur', dismiss);
    window.addEventListener('pointercancel', cancelPointer);
    return () => {
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('pointercancel', cancelPointer);
      cancel();
    };
  }, [wiring, cancel, dismiss]);
  function start(anchor: HTMLElement, handleId: string, event: PointerEvent) {
    const nodeElement = anchor.closest<HTMLDivElement>('.react-flow__node');
    const state = flow.getState();
    if (!nodeElement || !state.nodesConnectable || state.connection.inProgress ||
        state.nodeLookup.get(nodeId)?.connectable === false) return;
    // Only materialize the pressed item, even for a stack of thousands.
    flushSync(() => setWiring(handleId));
    if (anchor.dataset.handleid !== handleId) {
      state.updateNodeInternals(new Map([[nodeId, { id: nodeId, nodeElement, force: true }]]), { triggerFitView: false });
    }
    const current = flow.getState();
    if (!current.nodeLookup.get(nodeId)?.internals.handleBounds?.source?.some(handle => handle.id === handleId)) {
      setWiring(undefined);
      return;
    }
    active.current = event;
    XYHandle.onPointerDown(event, {
      nodeId, handleId, handleDomNode: anchor, flowId: current.rfId, isTarget: false, dragThreshold: 0,
      domNode: current.domNode, lib: current.lib, nodeLookup: current.nodeLookup,
      connectionMode: current.connectionMode, connectionRadius: current.connectionRadius,
      isValidConnection: current.isValidConnection, onConnectStart: current.onConnectStart,
      updateConnection: current.updateConnection, cancelConnection: current.cancelConnection,
      autoPanOnConnect: current.autoPanOnConnect, autoPanSpeed: current.autoPanSpeed,
      // Escape may precede mouseup while the pointer is parked at an edge.
      panBy: delta => active.current === event ? current.panBy(delta) : Promise.resolve(false),
      getTransform: () => flow.getState().transform,
      getFromHandle: () => active.current === event ? flow.getState().connection.fromHandle : null,
      onConnect: link => { if (active.current === event) flow.getState().onConnect?.(link); },
      onConnectEnd: (up, connection) => {
        if (active.current !== event) return;
        active.current = null;
        setWiring(undefined);
        close();
        flow.getState().onConnectEnd?.(up, connection);
      },
    });
  }
  return { wiring, start, dismiss };
}

/** Every tick is a measured canvas port, including ticks outside the current reading viewport. */
export default function OverviewRuler({ id, data, textSurface, reduced }: { id: string; reduced?: 'summary' | 'compact'; data: ThoughtData; textSurface?: RulerTextSurface }) {
  const t = useT();
  const rulerData = useSyncExternalStore(subscribeDocxHighlights, () => liveDocxRulerData(data), () => data);
  const marks = useMemo(() => rulerDisplay(rulerData).visible, [rulerData]);
  const pref = useRulerAppearance();
  const { style: appearance, trackWidth } = pref;
  const design = useMemo(() => rulerDesign(pref), [pref]);
  const plan = useMemo(() => rulerPlan(design), [design]);
  const passive = !!(plan.progress || plan.lines);
  const mounted = marks.length > 0 || passive;
  // Keep the user's 100% drawing at reduced-card scale. Leave the document
  // axis in canvas units so scrolling and density changes never move ports.
  const exponent = useCanvasTypographyPreferences(s => s.settings.summaryExponent);
  const scale = useFlowStore(state => {
    if (!reduced || !mounted) return 1;
    const zoom = canvasZoom(state.transform[2]);
    return Math.max(1, reduced === 'summary' ? Math.max(zoom, SUMMARY_MIN_ZOOM) ** (exponent - 1)
      : 1 / Math.max(zoom, COMPACT_MIN_ZOOM));
  });
  const numbers = chapterNumbers(marks);
  const digits = String(numbers.size).length;
  const rulerRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<RulerLayout>();
  useLayoutEffect(() => {
    const ruler = rulerRef.current;
    if (ruler) return observeRulerLayout(ruler, marks, textSurface, design.fillRange, setLayout);
  }, [marks, textSurface, mounted, design.fillRange]);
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
  const { columns, outer, glyphs } = useMemo(() => rulerRail(design, digits), [design, digits]);
  const doc = data.attachments?.find(item => item.id === marks[0]?.attachmentId)
    ?? (!marks.length && data.stepKind === 'file' ? data.attachments?.[0] : undefined);
  const [rows, setRows] = useState<ReturnType<typeof measuredLines>>();
  useLayoutEffect(() => {
    const rail = rulerRef.current;
    if (!design.lines || !textSurface || !rail?.parentElement || !layout) return;
    setRows(measuredLines(rail.parentElement, rail.getBoundingClientRect(), layout.height));
  }, [design.lines, layout, textSurface]);
  const samples = useMemo(() => !design.lines ? undefined : textSurface && rows?.length ? rows :
    doc ? documentLines(doc, trackHeight) : undefined, [design.lines, doc, rows, textSurface, trackHeight]);
  const extent = useMemo(() => rulerPositions(marks, trackHeight, appearance, layout?.tops, design, samples, layout?.source),
    [marks, trackHeight, appearance, layout?.tops, design, samples, layout?.source]);
  const spans = useMemo(() => new Map(extent.chapterSpans.map(span => [span.id, span])), [extent]);
  const { ticks } = extent;
  const bridge = useContext(RulerWiring);
  const stacks = useMemo(() => indexRulerStacks(ticks), [ticks]);
  useLayoutEffect(() => {
    if (stacks.size) return bridge?.register(id, stacks);
  }, [bridge, stacks, id]);
  const map = rulerMapSize(design, columns[0].width);
  const railInsets = plan.layout.trackContent ? layout?.contentTrack : layout?.nodeTrack;
  // The cue center follows the marks. Only its soft ends may extend into
  // unused rail space. A shorter background never clips the active range.
  const clipStart = Math.min(0, railInsets?.top ?? 0);
  const clipEnd = trackHeight - Math.min(0, railInsets?.bottom ?? 0);
  useRulerReading(rulerRef, design, trackHeight, extent,
    Math.max(doc?.numPages ?? 0, doc?.readingStructure?.lines?.at(-1)?.page ?? 0),
    scale, layout?.scrollport, clipStart, clipEnd);
  const connections = useNodeConnections({ id, handleType: 'source' });
  const hasRulerWire = connections.some(edge => isOverviewRulerHandle(edge.sourceHandle));
  const pdfNumbers = useMemo(() => {
    if (reduced || !hasRulerWire || data.stepKind !== 'file') return;
    const files = new Map<string, ReadonlyMap<string, number>>();
    for (const file of data.attachments ?? []) {
      if (file.pdfAnnotations?.length) files.set(file.id, pdfHighlightIndex(file.pdfAnnotations).numbers);
    }
    return files;
  }, [data.attachments, data.stepKind, hasRulerWire, reduced]);
  const [choice, setChoice] = useState<{ anchor: HTMLElement; id: string } | null>(null);
  const closePicker = useCallback(() => setChoice(null), []);
  const wire = useStackWire(id, closePicker);
  const choices = choice && ticks.find(tick => tick.mark.id === choice.id || tick.members?.some(entry => entry.id === choice.id))?.members;
  const [picked, setPicked] = useState<string>();
  const ports = useMemo(() => {
    const wired = new Set(connections.map(edge => edge.sourceHandle));
    if (wire.wiring) wired.add(wire.wiring);
    const compact = design.mark !== 'ticks' ? condensedChapters(ticks, design.numberSize, scale) : undefined;
    // On short cards a shared highlight can cross the adjacent chapter number.
    // Reserve the digits only where the two drawings actually meet. Keep the
    // outgoing tip and the full click area fixed, including while dragging.
    const labels = scale > 1 && design.mark === 'dash'
      ? ticks.filter(t => t.mark.chapter?.kind === 'chapter' && !compact?.has(t.mark.id)) : [];
    let label = 0;
    return ticks.flatMap((tick, i) => {
      const kind = tick.mark.chapter?.kind ?? 'highlight';
      let glyph = glyphs[kind];
      while (label + 1 < labels.length && Math.abs(tick.top - labels[label + 1].top) < Math.abs(tick.top - labels[label].top)) label++;
      const lane = rulerLane(design, kind);
      if (!lane && labels.length && kind !== 'chapter' && glyph.left < glyphs.chapter.left &&
          Math.abs(labels[label].top - tick.top) < (design.numberSize + glyph.height + 2) * scale / 2) {
        const left = Math.min(glyphs.chapter.left, glyph.end - 2);
        glyph = { ...glyph, left, width: glyph.end - left };
      }
      const number = glyph.labelX === undefined ? undefined : numbers.get(tick.mark.id);
      const stack = tick.members && rulerStack(design, glyph, kind, tick.members.length, rulerStackRoom(ticks, i, design), scale);
      const linked = wired.has(tick.mark.id) || tick.members?.some(member => wired.has(member.id));
      // Split overlapping targets at the gap between tracks, otherwise let
      // the whole row respond. The visible handle retains its exact bounds.
      const paired = design.lanes !== 'shared' && [ticks[i - 1], ticks[i + 1]].some(other =>
        other && lane !== rulerLane(design, other.mark.chapter?.kind ?? 'highlight') && Math.abs(tick.top - other.top) < rulerGeometry.hitHeight * 2 * scale);
      const condensed = compact?.has(tick.mark.id);
      // A stack can represent several passages. Keep its original tick, as
      // well as any tick without room for the 18-unit badge and a small gap.
      const numbered = pdfNumbers && linked && !tick.members && tick.mark.pdfRect;
      const nearest = compact?.size || numbered ? Math.min(tick.top - (ticks[i - 1]?.top ?? -Infinity),
        (ticks[i + 1]?.top ?? Infinity) - tick.top) : Infinity;
      const gap = compact?.size ? nearest : Infinity;
      const pdfNumber = numbered && nearest >= 20 && tick.mark.attachmentId && tick.mark.documentMarkId
        ? pdfNumbers.get(tick.mark.attachmentId)?.get(tick.mark.documentMarkId) : undefined;
      const port = { ...tick, lane, glyph, kind, number, pdfNumber, linked, paired, condensed, gap, stack, tickId: tick.mark.id, alias: false };
      if (!tick.members) return [port];
      const mark = tick.members.find(item => item.id === picked) ?? tick.mark;
      return [{ ...port, mark }, ...tick.members.filter(item => item !== mark && wired.has(item.id))
        .map(item => ({ ...port, mark: item, alias: true }))];
    });
  }, [ticks, connections, picked, glyphs, numbers, pdfNumbers, design, scale, wire.wiring]);
  const lines = useMemo(() => !extent.lines.length ? [] : miniatureLines(extent.lines,
    ports.filter(port => !port.lane && !port.alias), design.step, trackHeight, design.mark !== 'ticks', design.numberSize, scale),
    [extent.lines, ports, design, trackHeight, scale]);
  const fallbackBorder = 'var(--ruler-parent-border, var(--node-shell-stroke, 1px))';
  const borderRight = layout ? `${layout.borderRight}px` : fallbackBorder;
  const hadMarks = useRef(false);
  useLayoutEffect(() => {
    if (!wire.wiring && (ticks.length || hadMarks.current)) updateNodeInternals(id, hasRulerWire ? rulerRef.current : null);
    hadMarks.current = ticks.length > 0;
  }, [id, ticks, ports, borderRight, layout?.top, layout?.bottom, hasRulerWire, updateNodeInternals, wire.wiring]);
  if (!mounted) return null;
  const inset = Math.min(plan.layout.gap * scale, rulerGeometry.axisOffset - rulerGeometry.tickWidth / 2);
  return <div ref={rulerRef} className="overview-ruler nodrag nopan" data-overview-ruler data-type-surface="canvas-geometry"
    data-ruler-style={appearance} data-ruler-label={design.mark} data-ruler-dot={design.point || undefined}
    data-ruler-reading={plan.progress?.method} data-ruler-fill={plan.distribution.fill || undefined}
    data-ruler-composed={!!pref.design || undefined} role="group" aria-label={t('overviewRuler.title')}
    style={{ ...rulerDimensionStyles,
      '--ruler-drawing-scale': scale,
      '--ruler-track-width': trackWidth * scale + 'px',
      '--ruler-number-scale': rulerNumberScale(design) * scale,
      '--ruler-highlight-scale': design.highlightWeight / 100 * scale,
      '--ruler-dot-radius': 2.05 * design.highlightWeight / 100 * scale + 'px',
      top: layout?.top ?? `calc(${rulerGeometry.inset}px - ${fallbackBorder})`,
      bottom: layout?.bottom ?? `calc(${rulerGeometry.inset}px - ${fallbackBorder})`,
      width: outer * scale - inset, left: `calc(100% + ${inset}px + ${borderRight})` } as CSSProperties}
    onDoubleClick={event => event.stopPropagation()}>
    {columns.map((col, i) => <span key={i} data-overview-ruler-track={i === 0 || undefined}
      data-ruler-highlight-track={i !== 0 && i === columns.length - 1 || undefined}
      data-ruler-lane={i} data-ruler-solid={design.solid && (ticks.length > 0 || lines.length > 0) || undefined} aria-hidden="true"
      style={{ ...railInsets, left: col.left * scale - inset, width: (plan.layout.solid || passive ? col.width : 2) * scale }} />)}
    {passive && <span data-ruler-projection aria-hidden="true"
      style={{ left: columns[0].left * scale - inset, width: columns[0].width * scale,
        '--ruler-band-left': plan.progress ? -readingEdge(design.nodeGap).inset * scale + 'px' : undefined,
        clipPath: `inset(${clipStart}px 0 ${trackHeight - clipEnd}px var(--ruler-band-left, 0px) round 3px)` } as CSSProperties}>
      {plan.progress && <span data-reading-band hidden />}
      {lines.length > 0 && <svg data-ruler-lines width={columns[0].width * scale} height="100%"
        viewBox={`0 0 ${columns[0].width} ${Math.max(1, trackHeight)}`} preserveAspectRatio="none">
        <path d={lines.map(l => `M${map.left} ${l.top}h${l.length * map.length}`).join('')}
          strokeWidth={map.weight * scale} />
      </svg>}
    </span>}
    {choice && choices && <RulerReferencePicker anchor={choice.anchor} source={id} marks={marks}
      entries={choices} onClose={wire.dismiss}
      wiring={!!wire.wiring} onWire={connectable ? (chosen, event) => {
        bridge?.arm({ source: id, anchor: choice.anchor, entries: choices, marks, chosen });
        wire.start(choice.anchor, chosen[0].id, event);
      } : undefined}
      onPick={item => {
        closePicker();
        setPicked(item.id);
        jumpToRulerMark(id, data, item, choice.anchor);
      }} />}
    {ports.map(({ mark, top, lane, glyph, kind: inkKind, number, pdfNumber, linked, paired, condensed, gap, members, stack, tickId, alias }) => {
      const splitLeft = paired && lane < columns.length - 1;
      const hitStart = paired && lane ? columns[lane].left - 2 : Math.max(1, plan.layout.gap - 4);
      const hitEnd = splitLeft ? columns[lane].right + 2 : outer + 4;
      const style = {
        top: (trackHeight ? top / trackHeight * 100 : 0) + '%', left: glyph.left * scale - inset, width: glyph.width * scale,
        '--ruler-tick-height': glyph.height * scale + 'px',
        '--ruler-tick-width': glyph.width * scale + 'px',
        '--ruler-hit-start': (hitStart - glyph.left) * scale + 'px',
        '--ruler-row-width': (hitEnd - hitStart) * scale + 'px',
        '--ruler-hit-width': splitLeft ? '0px' : undefined,
        '--ruler-neighbor-gap': gap > 0 && gap < rulerGeometry.hitHeight * scale ? gap + 'px' : undefined,
        '--ruler-number-x': glyph.labelX === undefined ? undefined : (glyph.labelX - glyph.left) * scale + 'px',
      } as CSSProperties;
      if (alias) return <Handle key={mark.id} id={mark.id} type="source" position={Position.Right}
        isConnectable={false} className="overview-ruler-mark" data-ruler-alias aria-hidden="true"
        style={{ ...style, opacity: 0, pointerEvents: 'none' }} />;
      // A press on a different card clears the old selection during pointerdown.
      // Arm the same mouse/touch event React Flow uses to start the wire.
      const arm = (event: React.SyntheticEvent<HTMLElement>) => {
        delete event.currentTarget.dataset.rulerDragged;
        if (connectable && members) bridge?.arm({ source: id, anchor: event.currentTarget, entries: members, marks });
      };
      const open = (anchor: HTMLElement) => {
        if (members) setChoice({ anchor, id: mark.id });
        else { setPicked(mark.id); jumpToRulerMark(id, data, mark, anchor); }
      };
      const excerpt = mark.text.trim();
      const passage = excerpt.length > 160 ? excerpt.slice(0, 159) + '…' : excerpt || t('overviewRuler.area');
      const location = mark.page ? fmt(t('overviewRuler.page'), { page: mark.page, text: passage }) : passage;
      const kind = mark.chapter?.kind;
      const span = plan.chapter.span && inkKind === 'chapter' ? spans.get(tickId) : undefined;
      const readLabel = mark.section && mark.chapter ? fmt(t('structure.jump'), { level: mark.chapter.depth, text: location }) : kind
        ? fmt(t(kind === 'chapter' ? 'overviewRuler.jumpChapter' : 'overviewRuler.jumpSection'), { text: location })
        : fmt(t('overviewRuler.jump'), { text: location });
      const label = members ? (connectable ? fmt(t('rulerRefs.mixedHint'), { summary: referenceSummary(members, t) }) : referenceSummary(members, t))
        : !connectable ? readLabel : kind ? fmt(t('overviewRuler.connectHeading'), { heading: readLabel })
        : fmt(t('overviewRuler.extend'), { text: location });
      // Keep the painted element tracked by the reading gradient when the picked source changes.
      return <Handle key={members ? 'stack:' + tickId : mark.id} id={mark.id} type="source" position={Position.Right}
        isConnectable={connectable} isConnectableStart={connectable} isConnectableEnd={false}
        className="overview-ruler-mark nodrag nopan" data-overview-ruler-mark={mark.id} data-ruler-kind={inkKind}
        data-ruler-main={lane === 0 || undefined} data-ruler-number={number} data-ruler-condensed={condensed || undefined}
        data-ruler-linked={linked || undefined} aria-current={picked === mark.id || undefined}
        data-export-ruler-label={readLabel} style={style}
        data-ruler-stacked={!!members || undefined} data-pdf-count={inkKind !== 'highlight' ? members?.length : undefined}
        data-mixed-stack={members && inkKind !== 'highlight' && members.some(m => !m.chapter) || undefined}
        aria-haspopup={members ? 'dialog' : undefined}
        aria-expanded={members ? choice?.id === mark.id && !wire.wiring : undefined}
        role="button" tabIndex={0} aria-label={label} data-tooltip-trigger-only={kind ? true : undefined}
        onMouseDownCapture={arm} onTouchStartCapture={arm}
        onClickCapture={event => {
          event.stopPropagation();
          if (!event.currentTarget.dataset.rulerDragged) open(event.currentTarget);
        }}
        onKeyDown={event => {
          if ((event.key !== 'Enter' && event.key !== ' ') || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) open(event.currentTarget);
        }}>
        {span && span.bottom > span.top && <span aria-hidden="true" data-ruler-span
          style={{ left: (columns[lane].left - glyph.left - 2) * scale, top: `calc(50% + ${span.top - top}px)`,
            height: Math.max(1, span.bottom - span.top - 3) }} />}
        {number && <span aria-hidden="true" className="ruler-number" data-type-surface="ruler-number">{number}</span>}
        {stack && members && <span aria-hidden="true" data-ruler-stack={stack.rows} style={{
          width: stack.width, height: stack.height, marginTop: -stack.inkHeight / 2,
          background: (members[0].chapter?.kind ?? 'highlight') !== inkKind ? stackColor(members[0], inkKind) : undefined,
          boxShadow: Array.from({ length: stack.rows - 1 }, (_, i) =>
            '0 ' + (i + 1) * stack.pitch + 'px 0 ' + stackColor(members[i + 1], inkKind)).join(','),
        }} />}
        {pdfNumber != null && <span aria-hidden="true" data-pdf-highlight-number={pdfNumber}
          data-attachment-id={mark.attachmentId}>{String(pdfNumber).padStart(2, '0')}</span>}
      </Handle>;
    })}
  </div>;
}
