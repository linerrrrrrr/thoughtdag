import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, Check, ChevronDown, ChevronRight, FileText, Minus, Pencil,
  Plus, Scan, ScanText, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { ink, lineage, type ChapterTree as Tree } from '../../lib/structure/allocation';
import { rulerLabel } from '../../lib/structure/model';
import { compactTitle, frameBranch, planTree, project, railWidth, type Box, type RangeTracks } from '../../lib/structure/tree-layout';
import { ribbons } from '../../lib/structure/ribbons';
import { clamp, type ReadingSurface } from '../../lib/structure/surface';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { rangeLabel, type Scene } from './scene';
import './ChapterTree.css';

interface TreeProps {
  tree: Tree; scene: Scene; view: ReadingSurface; name: string;
  width: number; height: number; scroll: number;
  selected?: string; hot?: string; active: boolean; busy: boolean;
  reveal?: { id: string; follow?: boolean };
  onSelect: (id: string, scrollTo?: boolean) => void;
  onToggle: (id: string) => void;
  onHighlight: (id?: string) => void;
  onEdit: (id: string) => void;
  onRange: (id: string) => void;
  onAccept: (id: string) => void;
  onClear: () => void;
}

interface Transform { x: number; y: number; scale: number; fixedScale?: boolean }
const MAX = 1.8, MIN = .32, PAN_THRESHOLD = 4;
function layout(tree: Tree, open: Set<string>, width: number, height: number, focus?: string, previous?: ReturnType<typeof planTree>) {
  return { tree, open, width, height, focus, plan: planTree(tree, open, width, height, previous?.slots, focus) };
}

function mapBox(box: Box, { x, y, scale }: Transform) {
  return { ...box, x: box.x * scale + x, y: box.y * scale + y, width: box.width * scale, height: box.height * scale };
}

function FlowLayer({ tracks, boxes, scene, width, height, hot, selected, interactive, view, scroll, titleId }: {
  tracks: RangeTracks; boxes: Map<string, Box>; scene: Scene; width: number; height: number; hot?: string;
  selected?: string; interactive: boolean; view: ReadingSurface; scroll: number; titleId?: string;
}) {
  const flows = useMemo(() => ribbons(scene.tree, scene.bands, tracks, boxes, view, scroll, width, height, titleId),
    [scene, tracks, boxes, view, scroll, width, height, titleId]);
  const right = width + railWidth;
  // Promote every fragment of the selection, including its continuation to the page.
  // Keep all fills in one opacity group and all outlines above that group.
  const front = scene.cut?.id ?? selected;
  const normal: React.ReactNode[] = [], raised: React.ReactNode[] = [];
  const layer = (id: string) => id === front ? raised : normal;
  for (const f of flows) layer(f.id).push(
    <path key={f.id + '/' + f.start} d={f.d} fill={scene.colors.get(f.id)} data-flow-fill={f.id}
      stroke="transparent" strokeWidth={6} pointerEvents={interactive ? 'visible' : 'none'}
      data-cursor={interactive ? 'action' : undefined} />
  );
  for (const r of tracks) layer(r.id).push(
    <rect key={r.id + ':' + r.start} data-track-fill={r.id} x={width + r.x - .5} y={r.top}
      width={railWidth - r.x + .5} height={r.bottom - r.top} fill={scene.colors.get(r.id)} />
  );
  return <svg className="st-flows" width={right} height={height} aria-hidden="true">
    <g className="st-flow-fill">{normal.concat(raised)}</g>
    <g className="st-flow-lines" fill="none" strokeLinejoin="round">
      {flows.map(f => <path key={f.id + '/' + f.start} data-flow={f.id} data-rank={f.rank} data-active={hot === f.id || front === f.id}
        d={f.d} stroke={scene.colors.get(f.id)} strokeDasharray={scene.cut?.id === f.id ? '4 3' : undefined} />)}
    </g>
    {tracks.map(r => <line data-track={r.id} data-depth={r.depth} key={r.id + '/' + r.start}
      stroke={scene.colors.get(r.id)} x1={width + r.x} x2={width + r.x} y1={r.top} y2={r.bottom}
      opacity={hot && hot !== r.id ? .68 : .95} strokeWidth={hot === r.id || r.x === railWidth - 1 ? 2.15 : 1.55} />)}
  </svg>;
}

function SelectionTools({ tree, selected, onAccept, onSelect, onEdit, onRange, onClear, busy }: TreeProps) {
  const t = useT();
  const row = selected ? tree.nodes.get(selected) : undefined;
  if (!row) return null;
  const ids = [...tree.nodes.keys()], i = ids.indexOf(row.id);
  return <div className="st-float st-selection-tools" role="group" aria-label={row.title}>
    <button type="button" disabled={!i} aria-label={t('structure.prev')} data-tooltip={t('structure.prev')}
      onClick={() => onSelect(ids[i - 1])}><ArrowUpToLine size={15} /></button>
    <button type="button" disabled={i === ids.length - 1} aria-label={t('structure.next')} data-tooltip={t('structure.next')}
      onClick={() => onSelect(ids[i + 1])}><ArrowDownToLine size={15} /></button>
    <i className="st-divider" />
    {row.disabled && <button type="button" onClick={() => onAccept(row.id)} disabled={busy}
      aria-label={t('structure.accept')} data-tooltip={t('structure.accept')}><Check size={16} /></button>}
    <button type="button" data-structure-edit disabled={busy} data-tooltip={t('structure.edit')} aria-label={t('structure.edit')}
      onClick={() => onEdit(row.id)}><Pencil size={15} /><span>{t('structure.editShort')}</span></button>
    {!row.disabled && <button type="button" data-structure-adjust disabled={busy} aria-label={t('structure.redoSelection')}
      data-tooltip={t('structure.redoSelection')} onClick={() => onRange(row.id)}>
      <ScanText size={15} /><span>{t('structure.redoSelection')}</span></button>}
    <button type="button" aria-label={t('common.close')} onClick={onClear}><X size={15} /></button>
  </div>;
}

export default function ChapterTree(props: TreeProps) {
  const { tree, scene, width, height, scroll, view, selected, hot, active, busy, reveal,
    onSelect, onToggle, onEdit, onHighlight, onClear } = props;
  const t = useT(), root = useRef<HTMLDivElement>(null);
  const focus = reveal?.id;
  const [geometry, arrange] = useState(() => layout(tree, scene.open, width, height, focus));
  const [custom, transform] = useState<Transform>();
  const [lastReveal, markReveal] = useState<typeof reveal>();
  const resized = geometry.width !== width || geometry.height !== height;
  const reflow = resized || geometry.tree !== tree || geometry.open !== scene.open || geometry.focus !== focus;
  if (reflow) {
    arrange(layout(tree, scene.open, width, height, focus, geometry.plan));
    if (resized) {
      if (!custom?.fixedScale) transform(undefined);
      markReveal(undefined);
    }
  }
  const { plan } = geometry;
  const camera = useMemo(() => {
    const { minY, maxY, scale } = plan;
    const y = Math.max(68 - minY * scale, (height - (minY + maxY) * scale) / 2);
    return custom ?? { scale, x: 20, y };
  }, [custom, plan, height]);
  const { scale, x, y } = camera;
  const tracks = useMemo(() => project(scene.tree, view, scene.open, scroll, height), [scene.tree, scene.open, view, scroll, height]);
  if (!reflow && lastReveal !== reveal) {
    markReveal(reveal);
    const target = reveal && plan.boxes.get(reveal.id);
    if (reveal && target) {
      const ids = lineage(tree, target.id).reverse().slice(0, 3);
      let preferred = camera;
      if (reveal.follow) {
        const center = target.y * scale + y;
        const start = 68 - plan.minY * scale, end = height - 68 - plan.maxY * scale;
        if (end < start && (center < height * .21 || center > height * .79)) {
          preferred = { ...camera, y: clamp(height * .47 - target.y * scale, end, start) };
        }
        ids.push(...tracks.map(r => r.id).reverse());
      }
      const next = frameBranch(plan, ids, preferred, width, height);
      if (next.x !== x || next.y !== y) transform({ ...next, fixedScale: custom?.fixedScale });
    }
  }
  const boxes = useMemo(() => new Map([...plan.boxes].map(([id, box]) => [id, mapBox(box, camera)])), [plan, camera]);
  const current = new Set(tracks.map(r => r.id));
  const path = new Set(lineage(tree, hot ?? selected ?? ''));
  const [drag, pan] = useState<{
    x: number; y: number; before: Transform; id: number; ratio: number; flow?: string; moved: boolean;
  }>();
  useDismissableLayer({ open: !!drag, refs: [root], priority: 6, restoreFocus: false, dismissOnOutside: false, onDismiss: () => {
    if (drag) transform(drag.before);
    pan(undefined);
  } });
  function zoom(n: number, cx = width / 2, cy = height / 2) {
    const next = clamp(n, MIN, MAX);
    transform({ fixedScale: true, scale: next, x: cx - (cx - x) * next / scale, y: cy - (cy - y) * next / scale });
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('button,.st-float')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = width / e.currentTarget.getBoundingClientRect().width;
    const flow = (e.target as Element).getAttribute('data-flow-fill') ?? undefined;
    pan({ id: e.pointerId, x: e.clientX, y: e.clientY, before: camera, ratio, flow, moved: false });
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < PAN_THRESHOLD) return;
      pan({ ...drag, moved: true });
    }
    transform({ ...drag.before, x: drag.before.x + dx * drag.ratio, y: drag.before.y + dy * drag.ratio });
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    if (drag?.id !== e.pointerId) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < PAN_THRESHOLD) {
      if (drag.flow) onSelect(drag.flow, false);
      else onClear();
    }
    pan(undefined);
  }
  function fit() {
    const s = clamp(Math.min((width - 64) / plan.width, (height - 132) / (plan.maxY - plan.minY)), MIN, 1.1);
    transform({ fixedScale: true, scale: s, x: 18, y: height / 2 + 5 - (plan.minY + plan.maxY) * s / 2 });
  }
  function wheel(e: React.WheelEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect(), ratio = width / rect.width;
    if (e.ctrlKey || e.metaKey) zoom(scale * Math.exp(-e.deltaY * .002), (e.clientX - rect.left) * ratio, (e.clientY - rect.top) * ratio);
    else transform({ ...camera, x: x - (e.shiftKey ? e.deltaY : e.deltaX) * ratio,
      y: y - (e.shiftKey ? 0 : e.deltaY) * ratio });
  }
  const title = props.name;
  return <div className="st-tree" ref={root} role="region" aria-label={t('structure.tree')} style={{ width }}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onLostPointerCapture={() => pan(undefined)}
    data-cursor={drag ? 'dragging' : 'draggable'} onWheel={wheel}>
    <FlowLayer {...{ tracks, boxes, scene, width, height, hot, selected, view, scroll }} titleId={plan.titleId} interactive={active && !drag} />
    <div className="st-tree-clip">
      <div className="st-world" style={{ transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' }}>
        <svg className="st-branches" aria-hidden="true" width="1" height="1" fill="none">
          {plan.branches.map(({ id, colorId, d }) => <path key={id} d={d} data-path={path.has(id)}
            stroke={scene.colors.get(colorId)} />)}
        </svg>
        {[...plan.boxes.values()].map(b => {
          const row = tree.nodes.get(b.id), n = row?.children.length ?? 0;
          const isOpen = scene.open.has(b.id), label = row?.title ?? title;
          const code = row && !row.disabled && rulerLabel(row.rulerLabel);
          const color = row ? scene.colors.get(row.id) ?? ink(row.swatch) : 'var(--color-line-strong)';
          const short = row ? compactTitle(label).replace(/（未完成）$/, '') : label;
          const location = row ? rangeLabel(view, row, t) : view.pages.length
            ? fmt(t('structure.totalPages'), { n: view.pages.length }) : fmt(t('structure.chars'), { n: tree.index.body.length });
          const toggle = t(isOpen ? 'structure.collapse' : 'structure.expand');
          return <div key={b.id} className="st-node" data-node-id={b.id} data-current={current.has(b.id)} data-structure-item={row ? row.id : undefined}
            data-selected={selected === b.id} data-hot={hot === b.id} data-review={!!row?.disabled}
            style={{ left: b.x, top: b.y - b.height / 2, width: b.width, height: b.height, '--st-node-color': color } as CSSProperties}
            onPointerEnter={() => onHighlight(b.id)} onPointerLeave={() => onHighlight(undefined)}>
            <button type="button" data-chapter={b.id} className="st-node-main" aria-label={label} data-tooltip={label}
              aria-pressed={selected === b.id} onClick={() => onSelect(b.id)}
              onDoubleClick={() => { if (row && !busy && active) onEdit(row.id); }}
              onKeyDown={e => {
                if (e.key === 'F2' && row && !busy && active) { e.preventDefault(); onEdit(row.id); }
                if (n && ((e.key === 'ArrowRight' && !isOpen) || (e.key === 'ArrowLeft' && isOpen))) {
                  e.preventDefault(); onToggle(b.id);
                }
              }}>
              <span className="st-node-title">{!row && <FileText size={15} />}{short}</span>
              <small style={n ? { paddingRight: 35 } : undefined}>
                {code && <b data-structure-label>{code}</b>}
                {row?.disabled ? t('structure.check') : location + (short !== label && label.endsWith('（未完成）') ? ' · ' + label.slice(-4, -1) : '')}
              </small>
            </button>
            {!!n && <button type="button" data-branch={b.id} className="st-fold" aria-expanded={isOpen}
              aria-label={toggle + ' · ' + label} data-tooltip={fmt(t('structure.children'), { n })} onClick={() => onToggle(b.id)}>
              {n}{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>}
          </div>;
        })}
      </div>
    </div>
    <div className="st-float st-tree-zoom">
      <button type="button" disabled={scale <= MIN} onClick={() => zoom(scale - .1)} aria-label={t('structure.zoomTreeOut')}><Minus size={15} /></button>
      <button type="button" onClick={() => zoom(1)} aria-label={t('structure.resetTree')}>{Math.round(scale * 100)}%</button>
      <button type="button" disabled={scale >= MAX} onClick={() => zoom(scale + .1)} aria-label={t('structure.zoomTreeIn')}><Plus size={15} /></button>
      <i className="st-divider" />
      <button type="button" onClick={fit} aria-label={t('structure.fitTree')} data-tooltip={t('structure.fitTree')}><Scan size={16} /></button>
    </div>
    {active && <SelectionTools {...props} />}
  </div>;
}
