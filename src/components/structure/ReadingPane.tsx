import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, Scan } from 'lucide-react';
import { useT } from '../../i18n';
import { generateId } from '../../utils';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { ownerAt, type ChapterCut } from '../../lib/structure/allocation';
import { autoRange, clamp, pointAt, positionAt, rowAt } from '../../lib/structure/surface';
import type { Passage } from '../../lib/structure/model';
import type { Scene } from './scene';
import type { Reading } from './use-reading';
import DocumentOverview from './DocumentOverview';
import { Coverage, SourceContent } from './SourceContent';
import './ReadingPane.css';

interface Props {
  scene: Scene; reading: Reading; mapWidth: number; hot?: string;
  match?: Passage; armed: boolean; busy: boolean; dockZoom: boolean;
  onPick: (at: number) => void;
  onHighlight: (id?: string) => void;
  onRange: (id: string, range: Passage) => void;
  onRestore: (cut?: ChapterCut) => void;
}

interface Drag {
  pointer: number; id: string; handle?: 'start' | 'end'; cut?: ChapterCut; anchor: number;
  x: number; y: number; clientX: number; clientY: number; moved: boolean;
}

function ReadingTools({ reading, mapWidth = 0 }: { reading: Reading; mapWidth?: number }) {
  const t = useT();
  const { page, paper, view, room, jump, zoom, scale, fit, scroll } = reading;
  const [number, setNumber] = useState<string>();
  const [hover, setHover] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const total = view.pages.length;
  const fitNow = scale !== 1;
  const line = view.lines[rowAt(view.lines, scroll + 52)];
  const overText = line && line.top < scroll + 54 && line.bottom > scroll + 10;
  const fitLabel = t(fitNow ? 'structure.fitWidth' : 'structure.fitPage');
  useDismissableLayer({ open: number !== undefined, refs: [field], priority: 5, restoreFocus: false, onDismiss: () => {
    setNumber(undefined); field.current?.blur();
  } });
  function submit() {
    const n = Number(number);
    if (Number.isInteger(n) && n > 0) jump(n);
    setNumber(undefined); field.current?.blur();
  }
  return <div className="st-read-tools" data-compact={paper && (overText || room < 365) && number === undefined && !hover}
    data-tight={room < 365} style={{ right: mapWidth + 14 }} onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
    onFocus={() => setHover(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setHover(false); }}>
    {paper && <div className="st-float st-pages">
      <button type="button" aria-label={t('structure.pagePrev')} disabled={page <= 1} onClick={() => jump(page - 1)}>
        <ChevronLeft size={15} /></button>
      <input data-editor="field" ref={field} data-structure-page inputMode="numeric" aria-label={t('structure.pageJump')}
        style={{ width: Math.max(34, String(total).length * 9 + 9) }} value={number ?? page}
        onChange={e => setNumber(e.target.value)} onFocus={e => { setNumber(String(page)); e.currentTarget.select(); }}
        onBlur={() => setNumber(undefined)} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); submit(); }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const n = clamp((Number(number) || page) + (e.key === 'ArrowUp' ? 1 : -1), 1, total);
            setNumber(String(n)); jump(n);
          }
        }} />
      <span>/ {total}</span>
      <button type="button" aria-label={t('structure.pageNext')} disabled={page >= total} onClick={() => jump(page + 1)}>
        <ChevronRight size={15} /></button>
    </div>}
    <div className="st-float st-source-zoom">
      <button type="button" aria-label={t('structure.zoomOut')} disabled={scale <= (paper ? .25 : .7)}
        onClick={() => zoom(scale - .1)}><Minus size={15} /></button>
      <button type="button" aria-label={t('structure.resetZoom')} onClick={() => zoom(1)}>{Math.round(scale * 100)}%</button>
      <button type="button" aria-label={t('structure.zoomIn')} disabled={scale >= (paper ? 3 : 2)}
        onClick={() => zoom(scale + .1)}><Plus size={15} /></button>
      {paper && <button type="button" aria-label={fitLabel} data-tooltip={fitLabel}
        onClick={() => zoom(fitNow ? 1 : fit)}><Scan size={15} /></button>}
    </div>
  </div>;
}

export { ReadingTools as ChapterReadingTools };

export default function ReadingPane({ scene, reading, mapWidth, hot, armed, match, busy, dockZoom, onPick, onHighlight, onRange, onRestore }: Props) {
  const t = useT();
  const { pdf, view, room, height, scroll, seek, scroller, onScroll, paper } = reading;
  const sheet = useRef<HTMLDivElement>(null), pointer = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);
  const raf = useRef(0);
  const { cut } = scene;
  const inset = Math.max(0, (room - view.width) / 2);
  // Let the first viewport and text extraction share the PDF worker before
  // pre-rendering high-resolution pages outside the viewport.
  const overscan = reading.preview.status === 'mapping' ? 0 : 170;
  const bottom = Math.min(view.height, scroll + height + overscan), top = Math.max(0, scroll - overscan);
  function offset(clientX: number, clientY: number) {
    const rect = sheet.current!.getBoundingClientRect(), scale = view.width / rect.width;
    return positionAt(view, (clientX - rect.left) * scale, (clientY - rect.top) * scale);
  }
  function show(d: Drag) {
    if (!d.moved) return;
    const cursor = offset(d.clientX, d.clientY);
    const start = Math.min(cursor, d.anchor), end = Math.max(cursor, d.anchor);
    if (end > start && (start !== cut?.start || end !== cut.end)) onRange(d.id, { start, end });
  }
  // Keep the endpoint under the pointer while scrolling between pages.
  const advance = useEffectEvent(() => {
    const d = pointer.current, el = scroller.current;
    if (!d || !el) return;
    if (d.moved) {
      const rect = el.getBoundingClientRect();
      const delta = clamp(d.clientY - rect.bottom + 32, 0, 45) - clamp(rect.top + 32 - d.clientY, 0, 45);
      if (delta) { seek(el.scrollTop + delta * .5); show(d); }
    }
  });
  useEffect(() => {
    if (!dragging) return;
    function frame() { advance(); raf.current = requestAnimationFrame(frame); }
    raf.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf.current);
  }, [dragging]);
  function finish(revert: boolean) {
    const d = pointer.current;
    pointer.current = null;
    cancelAnimationFrame(raf.current);
    setDragging(false);
    if (d && revert) onRestore(d.cut);
  }
  useDismissableLayer({ open: dragging, refs: [sheet], dismissOnOutside: false, priority: 6, restoreFocus: false,
    onDismiss: () => finish(true) });
  function down(e: PointerEvent<HTMLDivElement>) {
    if (busy || e.button !== 0 || !e.isPrimary) return;
    const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-endpoint]')?.dataset.endpoint as Drag['handle'];
    if (e.pointerType === 'touch' && !handle && !armed) return;
    if (e.shiftKey && cut && !handle) {
      const at = offset(e.clientX, e.clientY);
      const anchor = at < cut.start ? cut.end : cut.start;
      onRange(cut.id, { start: Math.min(at, anchor), end: Math.max(at, anchor) });
      return;
    }
    const anchor = cut && handle ? (handle === 'start' ? cut.end : cut.start) : offset(e.clientX, e.clientY);
    e.currentTarget.setPointerCapture(e.pointerId);
    pointer.current = { pointer: e.pointerId, id: cut?.id ?? generateId(), cut, handle, anchor,
      x: e.clientX, y: e.clientY, clientX: e.clientX, clientY: e.clientY, moved: false };
    setDragging(true);
    onHighlight(undefined);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = pointer.current;
    if (!d) {
      if (e.pointerType === 'mouse' && !armed && view.lines.length) onHighlight(ownerAt(scene.tree, offset(e.clientX, e.clientY)));
      return;
    }
    if (d.pointer !== e.pointerId) return;
    d.clientX = e.clientX; d.clientY = e.clientY;
    if (Math.hypot(d.x - e.clientX, d.y - e.clientY) >= 3) d.moved = true;
    show(d);
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const d = pointer.current;
    if (d?.pointer !== e.pointerId) return;
    move(e);
    if (!d.moved && !d.handle) {
      if (armed || cut) onRange(d.id, autoRange(view, d.anchor));
      else onPick(d.anchor);
    }
    finish(false);
  }
  function endpoint(which: 'start' | 'end') {
    if (!cut) return null;
    const pos = pointAt(view, cut[which], which === 'end');
    const label = t(which === 'start' ? 'structure.rangeStart' : 'structure.rangeEnd');
    return <button type="button" className="st-handle" data-endpoint={which} aria-label={label} data-tooltip={label}
      data-cursor={dragging ? 'dragging' : 'draggable'} style={{ top: pos.y, left: clamp(pos.x, 10, view.width - 10) }}
      onKeyDown={e => {
        const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
        if (!delta) return;
        e.preventDefault();
        const body = scene.tree.index.body;
        let next = cut[which] + delta;
        if (/[\uDC00-\uDFFF]/.test(body.charAt(next))) next += delta;
        next = clamp(next, which === 'start' ? 0 : cut.start + 1, which === 'end' ? body.length : cut.end - 1);
        onRange(cut.id, { start: cut.start, end: cut.end, [which]: next });
      }}><i /></button>;
  }
  return <section className="st-reader" aria-label={t('structure.source')} data-paper={paper}
    data-located={!!view.lines.length} style={{ width: room + mapWidth }}>
    <div className="st-scroll" ref={scroller} tabIndex={0} onScroll={onScroll} style={{ width: room }} data-structure-source data-cursor="neutral">
      <div className="st-sheet" ref={sheet} style={{ width: view.width, height: Math.max(view.height, height), marginInline: inset }}
        data-cursor={busy ? 'neutral' : armed || cut ? 'crosshair' : 'text'} data-selecting={armed || !!cut}
        onPointerDown={down} onPointerMove={move} onPointerLeave={() => onHighlight(undefined)} onPointerUp={up}
        onPointerCancel={() => finish(true)} onLostPointerCapture={() => { if (pointer.current) finish(true); }}>
        <SourceContent {...{ view, top, height: bottom - top, pdf }} markdown={reading.markdown} measure={reading.measure}
          projected={reading.preview.thumbnails} />
        {!!view.lines.length && <>
          <Coverage {...{ scene, view, top, height: bottom - top, hot, match, inset }} />
          {endpoint('start')}{endpoint('end')}
        </>}
      </div>
    </div>
    {!dockZoom && <ReadingTools {...{ reading, mapWidth }} />}
    {(paper || !!view.lines.length) && <DocumentOverview key={paper ? 'pages' : 'text'} {...{ view, scene, pdf, scroll, room, height, width: mapWidth, onScroll: seek }}
      thumbnails={reading.preview.thumbnails} markdown={reading.markdown} disabled={dragging} />}
  </section>;
}
