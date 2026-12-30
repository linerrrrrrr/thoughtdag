import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { fmt, useT } from '../../i18n';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { lineAt } from '../../lib/structure/model';
import { clamp, lineNear, pointAt, rowAt, type ReadingSurface } from '../../lib/structure/surface';
import { PassageHighlight, SourceContent, type PdfSource } from './SourceContent';
import type { Scene } from './scene';
import type { MarkdownSource } from '../../lib/structure/markdown-surface';
import './DocumentOverview.css';

interface OverviewProps {
  markdown?: MarkdownSource;
  thumbnails?: boolean;
  // A visible native scrollbar already provides document-wide navigation.
  scrollPort?: HTMLElement;
  scene: Pick<Scene, 'bands' | 'colors'> & { tree: { nodes: ReadonlyMap<string, { title: string }> } };
  view: ReadingSurface; pdf: PdfSource; scroll: number; width: number;
  room: number; height: number; onScroll: (y: number) => void; disabled: boolean;
}
interface Point { y: number; at: number; global: boolean }
interface Gesture extends Point { start: number; from: number; pointer: number; thumb: boolean; moved: boolean }

function overviewPage(props: OverviewProps, y: number, linePage?: number) {
  if (!props.thumbnails && !props.scrollPort) return linePage;
  const { pages } = props.view;
  const index = rowAt(pages, y);
  // The numbered gap belongs to the following sheet, just as in PdfPageTools.
  if (props.scrollPort && pages[index + 1] && y > pages[index].bottom) return pages[index + 1].number;
  return pages[index]?.number;
}

function Miniature({ view, scene, width, height, from, span, offset }: Pick<OverviewProps, 'view' | 'scene' | 'width' | 'height'> & {
  from: number; span: number; offset: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const element = canvas.current!;
    const ratio = Math.max(1.5, window.devicePixelRatio);
    element.width = Math.ceil(width * ratio);
    element.height = Math.ceil(height * ratio);
    const ctx = element.getContext('2d')!;
    const unassigned = getComputedStyle(element).color;
    ctx.setTransform(element.width / width, 0, 0, element.height / height, 0, 0);
    const sx = (width - 6) / view.width, sy = height / span;
    for (let i = rowAt(view.lines, from); i < view.lines.length; i++) {
      const row = view.lines[i];
      if (row.top > from + span) break;
      const left = 3 + row.left * sx, w = Math.max(1.5, (row.right - row.left) * sx);
      const h = clamp((row.bottom - row.top) * sy * .58, .65, row.heading ? 3.5 : 1.95);
      const y = ((row.top + row.bottom) * .5 - from) * sy - h / 2;
      let x = left;
      for (let j = lineAt(scene.bands, row.start); j >= 0 && j < scene.bands.length; j++) {
        const band = scene.bands[j], color = scene.colors.get(band.id);
        const right = band.end < row.end ? 3 + pointAt(view, band.end).x * sx : left + w;
        ctx.fillStyle = color ?? unassigned;
        ctx.globalAlpha = row.heading || band.start === row.start ? .82 : color ? .51 : .36;
        ctx.fillRect(x, y, right - x, h);
        if (band.end >= row.end) break;
        x = right;
      }
      if (row.text.length >= 12 && w > 18) {
        ctx.globalAlpha = .24;
        for (let k = 1; k < row.text.length; k++) {
          if (/\s|[，。；]/.test(row.text[k])) ctx.clearRect(left + k * w / row.text.length, y, Math.min(1.1, w / row.text.length), h);
        }
      }
    }
  }, [width, height, from, span, scene, view]);
  return <canvas ref={canvas} className="st-map-ink" aria-hidden="true" style={{ top: offset, height }} />;
}

function OverviewPeek(props: OverviewProps & { point: Point }) {
  const { scene, view, pdf, height, room, width, point, markdown, thumbnails, scrollPort } = props;
  const t = useT();
  const [settled, settle] = useState<Point>();
  useEffect(() => {
    if (!thumbnails) return;
    const timer = setTimeout(() => settle(point), 90);
    return () => clearTimeout(timer);
  }, [point, thumbnails]);
  const line = lineNear(view, point.at);
  const page = overviewPage(props, point.at, line?.page);
  if (!line && !page) return null;
  const band = line && scene.bands[lineAt(scene.bands, line.start)], node = scene.tree.nodes.get(band?.id);
  const h = clamp(height * .29, Math.min(120, height), Math.min(height, 278));
  const header = 34, inset = 12;
  const top = clamp(point.y - (h + header) / 2, 0, height - h);
  const scale = Math.min(1, (room - inset * 2 - 2) / view.width);
  const span = Math.max(1, (h - header - 2) / scale);
  // Hovering over a figure or an image-only page should reveal the actual artwork.
  const onText = line && ((!thumbnails && !scrollPort) ||
    (line.text && line.page === page && point.at >= line.top && point.at <= line.bottom));
  const focus = onText ? (line.top + line.bottom) / 2 : point.at;
  // Keep the target line, pointer and overview crosshair on the same axis.
  // Preserve some context when the panel has hit the top or bottom of the reader.
  const pin = point.y - top - 1;
  const offset = clamp((pin - header) / scale, span * .2, span * .8);
  const start = clamp(focus - offset, 0, Math.max(0, view.height - span));
  const caption = page ? fmt(t('structure.page'), { n: page }) : fmt(t('structure.paragraph'), { n: line.paragraph + 1 });
  return <div className="st-peek" role="tooltip" data-page-preview={page || undefined} data-preview-at={line?.start}
    style={{ right: width + inset, width: room - 2 * inset, height: h, top,
      '--st-pin': clamp(pin, 6, h - 6) + 'px', '--st-color': scene.colors.get(band?.id) ?? 'var(--color-ink-muted)',
      '--st-tip': !view.pages.length || pin < header ? 'var(--color-card)' : 'white' } as CSSProperties}>
    <div className="st-peek-title"><i /><span>{node?.title ?? t('structure.source')}</span><small>{caption}</small></div>
    <div className="st-peek-view">
      <div className="st-peek-fragment" style={{ width: view.width, transform: 'scale(' + scale + ')' }}>
        <div style={{ transform: 'translateY(' + -start + 'px)' }}>
          <SourceContent view={view} pdf={pdf} top={start} height={span} markdown={markdown}
            projected={thumbnails} peekWidth={view.width * scale} moving={thumbnails && settled !== point} />
        </div>
        {onText && <PassageHighlight view={view} at={focus} top={start} />}
      </div>
    </div>
  </div>;
}

export default function DocumentOverview(props: OverviewProps) {
  const { scene, view, width, height, scroll, disabled, onScroll, scrollPort } = props;
  const t = useT(), panel = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [point, setPoint] = useState<Point>(), queued = useRef<Point | undefined>(undefined);
  const [drag, setDrag] = useState<Gesture>();
  const [anchor, pin] = useState<{ scroll: number; offset: number }>();
  const full = props.thumbnails ? view.height : Math.max(height, view.height), maxScroll = Math.max(0, full - height);
  const unit = view.pages.length ? full / view.pages.length : Math.max(120, height);
  const strip = clamp(Math.round(width * .155), 10, 15);
  // Page pictures keep the document aspect ratio. A short document only needs part of the rail.
  const span = props.thumbnails ? Math.min(full, height * view.width / Math.max(1, width - strip - 6))
    : view.pages.length && view.pages.length <= 12 ? full :
    Math.min(full, Math.max(height * 1.5, height * unit / clamp((width - 12) * 1.58, 84, 132)));
  const local = span < full - 1, track = local && !scrollPort ? strip : 0;
  const face = props.thumbnails ? Math.min(width - track, 6 + height * view.width / span) : width - track;
  const mapHeight = props.thumbnails ? span * (face - 6) / view.width : height;
  // Keep the same passage under the pointer after a seek. Subsequent scrolling
  // gradually brings the window back to the center over one overview length.
  const middle = scroll + (height - span) / 2;
  const offset = anchor ? anchor.offset * Math.max(0, 1 - Math.abs(scroll - anchor.scroll) / span) : 0;
  const origin = scrollPort ? middle + offset : (Math.floor((scroll + height * .5) / unit) + .5) * unit - span / 2;
  const from = local ? clamp(drag && !drag.global ? drag.from : origin, 0, full - span) : 0;
  // Slide a buffered canvas between paints instead of rasterizing every wheel step.
  const buffer = local && scrollPort ? span / 2 : 0;
  const paintFrom = buffer ? Math.floor(from / buffer) * buffer : from;
  const scale = mapHeight / span;
  const indicator = clamp(height / span * mapHeight, Math.min(14, mapHeight), mapHeight);
  const top = clamp((scroll - from) / span * mapHeight, 0, mapHeight - indicator);
  const globalHeight = clamp(mapHeight * height / full, Math.min(20, mapHeight), mapHeight);
  const globalTop = scroll / Math.max(1, maxScroll) * (mapHeight - globalHeight);
  const active = point && !disabled && !drag ? point : undefined;
  const at = active?.at ?? Math.min(full, scroll + height * .5);
  const line = lineNear(view, at);
  const page = overviewPage(props, at, line?.page);
  const band = line && scene.bands[lineAt(scene.bands, line.start)];
  const color = scene.colors.get(band?.id) ?? 'var(--color-accent)';
  function hide() {
    clearTimeout(timer.current);
    timer.current = undefined;
    queued.current = undefined;
    setPoint(undefined);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  function cue(next: Point, now = false) {
    if (disabled || drag) return;
    queued.current = next;
    if (now || point) { setPoint(next); return; }
    if (timer.current == null) timer.current = setTimeout(() => {
      timer.current = undefined;
      setPoint(queued.current);
    }, 105);
  }
  function stop(revert = false) {
    if (revert && drag) onScroll(drag.start);
    setDrag(undefined);
    hide();
  }
  useDismissableLayer({ open: !!(point || drag), refs: [panel], restoreFocus: false,
    priority: 5, dismissOnOutside: true, onDismiss: () => stop(true) });
  function locate(e: PointerEvent<HTMLElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const y = clamp((e.clientY - box.top) / box.height * mapHeight, 0, mapHeight);
    const global = drag?.global ?? (track > 0 && (e.clientX - box.left) * width / box.width >= face);
    return { y, global, at: clamp((global ? 0 : from) + y / mapHeight * (global ? full : span), 0, full) };
  }
  function down(e: PointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.button !== 0 || disabled || drag) return;
    const p = locate(e);
    const thumb = p.global ? p.y >= globalTop && p.y <= globalTop + globalHeight : p.y >= top && p.y <= top + indicator;
    e.currentTarget.setPointerCapture(e.pointerId);
    hide();
    setDrag({ ...p, pointer: e.pointerId, thumb, start: scroll, from, moved: false });
  }
  function follow(e: PointerEvent<HTMLElement>, finish = false) {
    const p = locate(e);
    if (!drag) { if (!e.buttons && e.pointerType !== 'touch') cue(p); return; }
    if (drag.pointer !== e.pointerId) return;
    const delta = p.y - drag.y;
    const moved = drag.moved || Math.abs(delta) >= 2;
    if (!moved && (!finish || (scrollPort && drag.thumb))) return;
    if (!finish && !drag.moved) setDrag({ ...drag, moved: true });
    const ratio = p.global ? maxScroll / Math.max(1, mapHeight - globalHeight) : span / mapHeight;
    const target = clamp(moved && drag.thumb ? drag.start + delta * ratio : p.at - height / 2, 0, maxScroll);
    if (finish && scrollPort && local) pin({ scroll: target, offset: from - (target + (height - span) / 2) });
    onScroll(target);
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onScroll(at - height / 2);
      stop(); return;
    }
    const step = view.pages.length ? unit / 35 : view.lineHeight;
    const values: Record<string, number> = { ArrowUp: at - step, ArrowDown: at + step, PageUp: at - unit,
      PageDown: at + unit, Home: 0, End: full };
    if (!(e.key in values)) return;
    e.preventDefault();
    const next = clamp(values[e.key], 0, full), global = track > 0 && (next < from || next > from + span);
    cue({ at: next, global, y: mapHeight * (global ? next / full : clamp((next - from) / span, 0, 1)) }, true);
  }
  return <>
    <aside className="st-map" ref={panel} tabIndex={disabled ? -1 : 0} role="slider" data-overview
      aria-orientation="vertical" aria-label={t('structure.overview')} aria-disabled={disabled}
      aria-valuemin={view.pages.length ? 1 : 0} aria-valuemax={view.pages.length || 100}
      aria-valuenow={page || Math.round(at / full * 100)}
      aria-valuetext={(page ? fmt(t('structure.page'), { n: page }) : Math.round(at / full * 100) + '%') + ' ' +
        (scene.tree.nodes.get(band?.id)?.title ?? '')}
      data-cursor={disabled ? 'neutral' : drag ? 'dragging' : 'action'} data-dragging={!!drag}
      style={{ width, height: mapHeight, '--st-strip': track + 'px', '--st-rail-height': height + 'px' } as CSSProperties}
      onPointerEnter={follow} onPointerMove={follow} onPointerDown={down}
      onPointerLeave={() => { if (!drag) stop(); }}
      onPointerUp={e => {
        if (drag?.pointer !== e.pointerId) return;
        follow(e, true);
        stop();
      }}
      onPointerCancel={() => stop(true)} onLostPointerCapture={() => { if (drag) stop(); }}
      onWheel={e => {
        e.stopPropagation();
        stop();
        // The detail reader scrolls its ancestor natively. The canvas map is
        // a sibling of the viewport and forwards each wheel delta exactly once.
        if (!scrollPort) onScroll(scroll + e.deltaY);
        else if (!scrollPort.contains(e.currentTarget)) scrollPort.scrollBy(e.deltaX, e.deltaY);
      }} onKeyDown={keys} onBlur={() => { if (!drag) stop(); }}>
      <div className="st-map-near" aria-hidden="true" style={{ width: face, marginInline: 'auto' }}>
        {props.thumbnails && <SourceContent pdf={props.pdf} view={view} top={from} height={span} thumbnailScale={mapHeight / span} projected />}
        <Miniature view={view} scene={scene} width={face} height={(span + buffer) * scale}
          span={span + buffer} from={paintFrom} offset={(paintFrom - from) * scale} />
        <span className="st-map-window" data-cursor={drag ? 'dragging' : 'draggable'} style={{ top, height: indicator }} />
      </div>
      {track > 0 && <div className="st-map-global" aria-hidden="true"><span data-cursor={drag ? 'dragging' : 'draggable'}
        style={{ top: globalTop, height: globalHeight }} /></div>}
      {active && <i className="st-map-cross" data-global={active.global} style={{ top: active.y, background: color }} />}
    </aside>
    {active && <OverviewPeek {...props} point={active} />}
  </>;
}
