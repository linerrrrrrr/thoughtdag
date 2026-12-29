import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKey, type RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useReactFlow, type ReactFlowInstance, type XYPosition as Point } from '@xyflow/react';
import { GitBranchPlus, GitPullRequestArrow, Link2, ListPlus, Merge, X } from 'lucide-react';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { t, useT } from '../i18n';
import { useStore } from '../store';
import { isImeComposing } from '../utils';
import { addAssociatedTopic, addTopic, associateTopic, reparentTopic } from '../lib/mind-map';
import { mindMapIndex } from '../lib/mind-map-layout';
import { topicLinkTargets, type TopicLinkAction } from '../lib/mind-map-links';
import { topicLinkText, overTools } from '../lib/mind-map-drop';
import { topicBox } from '../lib/mind-map-geometry';
import { MIND_MAP_COLORS } from '../lib/mind-map-colors';
import { closestTopicPort, previewPort, topicPort, topicPreviewPath, topicSides } from '../lib/mind-map-preview';
import { supportsFixedPorts, type AnchorSide } from '../lib/edge-anchors';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { uiScale } from '../lib/ui-scale';
import { toggleNodeSelection } from '../lib/canvas-editing';
import './TopicLink.css';

type Action = TopicLinkAction | 'child' | 'sibling';
type Pick = { kind: 'place' | 'cancel' | 'blocked' | 'float' | 'return'; label?: string }
  | { kind: 'associate' | 'reparent'; target: string; label: string }
  | { kind: 'start'; side: AnchorSide };
type Flow = ReactFlowInstance<ThoughtNode, ThoughtEdge>;
type Gesture = {
  action: Action; id: string; origin: HTMLButtonElement; root: HTMLElement; flow: Flow;
  start: Point; point: Point; drag: boolean; key?: string; keyboard?: boolean;
  port?: AnchorSide; pinned?: boolean; sign: number; render?: (point: Point) => Pick;
};
const pointOf = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY });
const rectOf = (el: Element, root: DOMRect) => {
  const r = el.getBoundingClientRect();
  return { x: r.x - root.x, y: r.y - root.y, width: r.width, height: r.height };
};
const center = (r: DOMRect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const within = (p: Point, r: DOMRect) => p.x >= r.left - 3 && p.x <= r.right + 3 && p.y >= r.top - 3 && p.y <= r.bottom + 3;
const nodeOf = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>('.react-flow__node[data-id="' + CSS.escape(id) + '"]');
const creates = (mode: Action) => mode === 'child' || mode === 'sibling';
const clamp = (n: number, max: number) => Math.max(8, Math.min(max - 8, n));

function setupDrawing(g: Gesture, glass: HTMLDivElement, svg: SVGSVGElement) {
  const { root, id, action, flow, origin } = g;
  const { nodes, edges } = useStore.getState();
  const { children, parent } = mindMapIndex(edges);
  const sourceId = action === 'sibling' ? parent.get(id) : id;
  const source = nodes.find(n => n.id === sourceId);
  const node = source && nodeOf(root, source.id);
  if (!source?.data.mindMap || !node) return;
  const check = creates(action) ? null : topicLinkTargets(nodes, edges, id, action);
  const line = svg.querySelector('path')!;
  const marker = glass.querySelector<HTMLElement>('[data-topic-marker]')!;
  const ghost = glass.querySelector<HTMLElement>('[data-topic-ghost]')!;
  const hint = glass.querySelector<HTMLElement>('[role=status]')!;
  const dots = [...glass.querySelectorAll<HTMLElement>('[data-topic-point]')];
  const inspector = root.closest('[data-canvas-workspace]')?.querySelector('[data-selection-properties]')?.getBoundingClientRect();
  const count = children.get(source.id)?.length ?? 0;
  const color = parent.has(source.id) ? source.data.mindMap.color : MIND_MAP_COLORS[(count + 1) % MIND_MAP_COLORS.length];
  const box = topicBox(t('map.newTopic'), false, { color });
  const scale = uiScale();
  ghost.style.borderColor = color;
  let hintSize: DOMRect | undefined;
  const render = (p: Point): Pick => {
    const bounds = root.getBoundingClientRect();
    const at = { x: p.x - bounds.x, y: p.y - bounds.y };
    const from = rectOf(node, bounds);
    const zoom = flow.getZoom();
    const arm = action === 'associate' && !g.drag && !g.pinned && !g.keyboard;
    // A move queued before pointerup can paint after pinning the start.
    // It still refers to the chosen port, not a second link to this topic.
    const atStart = g.pinned && !g.keyboard && Math.hypot(p.x - g.start.x, p.y - g.start.y) < 2;
    const side = arm ? closestTopicPort(from, at) : atStart ? g.port : undefined;
    const hit = document.elementsFromPoint(p.x, p.y).find(el => !glass.contains(el) && !svg.contains(el));
    const target = check && hit?.closest<HTMLElement>('.react-flow__node[data-id]');
    const pick = (): Pick => {
      if (within(p, origin.getBoundingClientRect())) return { kind: 'return' };
      if (!hit || !root.contains(hit) || hit.closest(overTools)) return { kind: 'cancel' };
      if (!check) return { kind: 'place' };
      if (side) return { kind: 'start', side };
      const key = target?.dataset.id;
      if (key) {
        const result = check(key);
        if ('error' in result) return { kind: 'blocked', label: topicLinkText(result) };
        if (!result.target.data.mindMap && root.dataset.fixedConnectionLayout && supportsFixedPorts(result.target.data.stepKind)
          && !hit.closest('[data-node-input-region], [data-connection-role=target]')) {
          return { kind: 'blocked', label: t('map.inputTarget') };
        }
        return { kind: result.action, target: key, label: topicLinkText(result) };
      }
      if (g.pinned && hit.matches('.react-flow__pane')) return { kind: 'float', label: t('map.placeLinked') };
      return { kind: 'cancel' };
    };
    const item = pick();
    const feedback = item.kind !== 'cancel' && item.kind !== 'return' && item.kind !== 'start';
    const draw = item.kind !== 'return' && item.kind !== 'start' && within(p, bounds)
      && !(item.kind === 'cancel' && !check) && !(arm && within(p, node.getBoundingClientRect()));
    const rect = target ? rectOf(target, bounds) : undefined;
    const ports = action === 'associate' && !g.drag && !g.keyboard &&
      (rect && item.kind === 'associate' && target?.querySelector('[data-mindmap-topic]') ? rect : arm ? from : null);
    glass.dataset.topicHit = item.kind;
    glass.dataset.cursor = item.kind === 'blocked' || (item.kind === 'cancel' && g.drag) ? 'unavailable' : 'crosshair';
    if (draw) {
      g.port ??= previewPort(source, from, { x: g.start.x - bounds.left, y: g.start.y - bounds.top }, at, zoom);
      const path = topicPreviewPath(g.port, from, at, zoom, g);
      line.setAttribute('d', path.path);
    } else line.removeAttribute('d');
    marker.hidden = !rect || !feedback;
    if (rect && feedback) Object.assign(marker.style, { width: rect.width + 6 + 'px', height: rect.height + 6 + 'px',
      transform: `translate(${rect.x - 3}px,${rect.y - 3}px)` });
    ghost.hidden = item.kind !== 'place';
    if (!ghost.hidden) Object.assign(ghost.style, { width: box.width + 'px', height: box.height + 'px',
      transform: `translate(${at.x}px,${at.y}px) translate(-50%,-50%) scale(${zoom})` });
    for (const [i, dot] of dots.entries()) {
      dot.hidden = !ports;
      if (ports) {
        const pos = topicPort(ports, topicSides[i]);
        dot.style.transform = `translate(${pos.x}px,${pos.y}px) translate(-50%,-50%)`;
        dot.toggleAttribute('data-near', Math.hypot(at.x - pos.x, at.y - pos.y) <= 16);
      }
    }
    const label = feedback && 'label' in item ? item.label : '';
    hint.hidden = !label;
    if (label) {
      const limit = inspector?.width ? Math.min(inspector.left - bounds.left, bounds.width) : bounds.width;
      const room = limit >= 166 * scale ? limit : bounds.width;
      const maxWidth = Math.max(1, Math.min(380, (room - 20) / scale)) + 'px';
      if (!hintSize || hint.textContent !== label || hint.style.maxWidth !== maxWidth) {
        hint.textContent = label;
        hint.style.maxWidth = maxWidth;
        hintSize = hint.getBoundingClientRect();
      }
      const size = hintSize;
      const left = clamp(at.x + 17, room - size.width);
      let top = at.y + 21 + size.height <= bounds.height - 8 ? at.y + 21 : at.y - size.height - 16;
      if (inspector && room > limit && left + size.width >= limit) {
        top = inspector.bottom - bounds.top + 10 + size.height < bounds.height ?
          inspector.bottom - bounds.top + 8 : inspector.top - bounds.top - size.height - 8;
      }
      hint.style.transform = `translate(${left / scale}px,${clamp(top, bounds.height - size.height) / scale}px)`;
    }
    return item;
  };
  return render;
}

export function TopicPreview({ root, action, svg, layer }: {
  root: HTMLElement; action: Action; svg: RefObject<SVGSVGElement | null>; layer: RefObject<HTMLDivElement | null>;
}) {
  const pane = root.querySelector<HTMLElement>('.react-flow__pane')!;
  return <>
    {createPortal(<svg ref={svg} data-topic-guide={action} data-export-omit="edit" aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth={2} strokeDasharray={action === 'associate' ? '2 5' : '6 5'} strokeLinecap="round"/>
    </svg>, pane)}
    {createPortal(<div ref={layer} data-selection-menu data-topic-gesture={action} data-export-omit="edit" data-cursor="crosshair"
      className="nodrag nopan nowheel" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
      <div hidden data-topic-marker=""/>
      <div hidden data-topic-ghost="" aria-hidden="true" data-type-surface="topic-title" className="text-body">
        {t(action === 'sibling' ? 'map.sibling' : 'map.child')}
      </div>
      {action === 'associate' && topicSides.map(side => <i hidden key={side} data-topic-point={side}/>)}
      <div hidden role="status" data-type-surface="canvas-screen-tools" className="topic-drop-hint text-control" />
    </div>, pane)}
  </>;
}

type Props = { id: string; action: Action; root: HTMLElement; merge?: boolean; compact?: boolean };

export default function TopicLink({ id, action, root, merge, compact }: Props) {
  const flow = useReactFlow<ThoughtNode, ThoughtEdge>();
  const tr = useT();
  const [active, setActive] = useState(false);
  const current = useRef<Gesture | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const press = useRef<AbortController | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const suppressed = useRef(false);
  useLayoutEffect(() => {
    const g = current.current;
    if (!active || !g || !layer.current || !svg.current) return;
    const render = setupDrawing(g, layer.current, svg.current);
    g.render = render;
    render?.(g.point);
    const original = g.action === 'reparent' && useStore.getState().edges.find(e => e.data?.mindMap && e.target === g.id);
    const old = original && g.root.querySelector<HTMLElement>('.react-flow__edge[data-id="' + CSS.escape(original.id) + '"]');
    if (old) old.setAttribute('data-topic-changing', '');
    return () => { if (old) old.removeAttribute('data-topic-changing'); g.render = undefined; };
  }, [active]);

  const cancel = useCallback(() => {
    press.current?.abort();
    press.current = null;
    current.current = null;
    setActive(false);
  }, []);
  const begin = useCallback((p: Point, drag: boolean, start: Point = p) => {
    if (!button.current) return;
    current.current = { root, id, action, flow, origin: button.current, start, point: p, drag, sign: 0 };
    setActive(true);
  }, [root, id, action, flow]);
  const finish = useCallback((p: Point) => {
    const g = current.current;
    if (!g) return;
    const item = g.render?.(p);
    if (item?.kind === 'start') {
      g.port = item.side;
      g.pinned = true;
      g.start = p;
      g.point = p;
      return;
    }
    if (item?.kind === 'blocked' && !g.drag) return;
    cancel();
    if (!item) return;
    if (item.kind === 'place') addTopic(id, action === 'sibling', flow.screenToFlowPosition(p, { snapToGrid: false }));
    if (item.kind === 'float') addAssociatedTopic(id, flow.screenToFlowPosition(p, { snapToGrid: false }));
    if (item.kind === 'reparent') reparentTopic(id, item.target);
    if (item.kind === 'associate') associateTopic(id, item.target);
  }, [action, cancel, flow, id]);

  useDismissableLayer({ open: active, refs: [button, layer], priority: 70, onDismiss: cancel,
    restoreFocus: false, dismissOnRightClickOutside: true });

  useLayoutEffect(() => {
    const control = button.current;
    if (!control) return;
    const title = action === 'associate' && nodeOf(root, id)?.querySelector<HTMLElement>('.mind-map-topic-label');
    const down = (event: PointerEvent) => {
      const shortcut = event.currentTarget === title;
      if (event.button !== 0 || !event.isPrimary || press.current ||
          (shortcut && (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
            (event.target as Element).closest('button,input,textarea')))) return;
      if (shortcut) {
        event.preventDefault();
        event.stopPropagation();
      }
      suppressed.current = false;
      if (current.current) return;
      const pointer = event.pointerId;
      const start = pointOf(event);
      const area = control.getBoundingClientRect();
      const handle = event.currentTarget as HTMLElement;
      handle.setPointerCapture(pointer);
      const stop = new AbortController();
      press.current = stop;
      const options = { capture: true, signal: stop.signal };
      const move = (e: PointerEvent) => {
        if (e.pointerId !== pointer || current.current) return;
        const p = pointOf(e);
        if (Math.hypot(p.x - start.x, p.y - start.y) < 5 || (!shortcut && within(p, area))) return;
        suppressed.current = true;
        control.focus({ preventScroll: true });
        // A single move followed by release must already have a hit tester.
        flushSync(() => begin(p, true, start));
      };
      const up = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return;
        stop.abort();
        press.current = null;
        if (e.type !== 'pointerup') { suppressed.current = true; cancel(); return; }
        if (shortcut && !current.current) toggleNodeSelection(id);
        if (current.current?.drag) {
          e.preventDefault();
          e.stopPropagation();
          finish(pointOf(e));
        } else if (!shortcut && !within(pointOf(e), area)) suppressed.current = true;
      };
      window.addEventListener('pointermove', move, options);
      window.addEventListener('pointerup', up, options);
      window.addEventListener('pointercancel', up, options);
      window.addEventListener('blur', cancel, { signal: stop.signal });
    };
    control.addEventListener('pointerdown', down);
    if (title) title.addEventListener('pointerdown', down, true);
    const blockClick = (e: MouseEvent) => {
      if (e.shiftKey && !(e.target as Element).closest('button,input')) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    if (title) title.addEventListener('click', blockClick, true);
    return () => {
      press.current?.abort();
      press.current = null;
      control.removeEventListener('pointerdown', down);
      if (title) {
        title.removeEventListener('pointerdown', down, true);
        title.removeEventListener('click', blockClick, true);
      }
    };
  }, [root, id, action, begin, cancel, finish]);

  useLayoutEffect(() => {
    const gesture = current.current;
    if (!active || !gesture) return;
    const controller = new AbortController();
    const opts = { capture: true, signal: controller.signal };
    let frame = 0;
    const move = (e: PointerEvent) => {
      if (!e.isPrimary || gesture !== current.current) return;
      gesture.keyboard = false;
      gesture.point = pointOf(e);
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        gesture.render?.(gesture.point);
      });
    };
    const choose = (e: PointerEvent) => {
      if (!layer.current?.contains(e.target as Node)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.button !== 0) { cancel(); return; }
      if (!gesture.drag && e.type === 'pointerup') finish(pointOf(e));
    };
    window.addEventListener('pointermove', move, opts);
    window.addEventListener('pointerdown', choose, opts);
    window.addEventListener('pointerup', choose, opts);
    window.addEventListener('blur', cancel, { signal: controller.signal });
    window.addEventListener('pointercancel', cancel, opts);
    const stop = useStore.subscribe((next, previous) => {
      if (next.nodes !== previous.nodes && !next.nodes.some(n => n.id === id && n.data.mindMap)) cancel();
    });
    return () => { stop(); controller.abort(); cancelAnimationFrame(frame); };
  }, [active, id, cancel, finish]);

  function keyDown(e: ReactKey<HTMLButtonElement>) {
    const g = current.current;
    if (isImeComposing(e) || !g || e.key === 'Escape') return;
    e.stopPropagation();
    if (e.key === 'Tab') { cancel(); return; }
    e.preventDefault();
    if (e.key === 'Enter' || e.key === ' ') {
      if (g.keyboard) finish(g.point);
      else cancel();
      return;
    }
    if (!['ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight'].includes(e.key)) return;
    g.keyboard = true;
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    const { nodes, edges } = useStore.getState();
    const check = topicLinkTargets(nodes, edges, id, action === 'associate' ? action : 'reparent');
    const candidates = nodes.filter(n => !('error' in check(n.id))).flatMap(n => {
      const node = nodeOf(root, n.id);
      if (!node) return [];
      const area = node.querySelector('[data-node-input-region]') ?? node;
      const p = center(area.getBoundingClientRect());
      return within(p, root.getBoundingClientRect()) ? [{ key: n.id, p }] : [];
    });
    if (!candidates.length) return;
    const index = candidates.findIndex(n => n.key === g.key);
    const next = candidates[index < 0 ? (dir > 0 ? 0 : candidates.length - 1) : (index + dir + candidates.length) % candidates.length];
    g.key = next.key;
    g.point = next.p;
    g.render?.(next.p);
  }

  const name = tr(active ? 'common.cancel' : action === 'child' ? 'map.addChild' : action === 'sibling' ? 'map.addSibling'
    : merge ? 'map.merge' : action === 'associate' ? 'map.associate' : 'map.reparent');
  const label = active || !creates(action) ? name : tr(action === 'child' ? 'map.child' : 'map.sibling');
  const Icon = active ? X : action === 'child' ? GitBranchPlus : action === 'sibling' ? ListPlus :
    merge ? Merge : action === 'associate' ? Link2 : GitPullRequestArrow;
  const hint = creates(action) ? tr('map.childHint') + ' · ' + (action === 'child' ? 'Tab' : 'Enter') :
    tr(action === 'associate' ? 'map.associateHint' : merge ? 'map.mergeHint' : 'map.reparentHint');
  return <>
    <button ref={button} type="button" className="canvas-toolbar-button topic-link-action" data-topic-action={action}
      data-topic-merge={merge || undefined} data-compact={compact || undefined} aria-label={name} aria-pressed={active}
      data-tooltip={active ? tr('common.cancel') + ' · Esc' : (compact ? name + '\n' : '') + hint}
      aria-description={active && !creates(action) ? tr('map.linkKeys') : undefined}
      aria-keyshortcuts={action === 'child' ? 'Tab' : action === 'sibling' ? 'Enter' : undefined}
      onKeyDown={keyDown}
      onClick={e => {
        if (e.detail && suppressed.current) { suppressed.current = false; return; }
        if (current.current) { cancel(); return; }
        if (creates(action)) { addTopic(id, action === 'sibling'); return; }
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.focus({ preventScroll: true });
        begin(center(box), false);
      }}>
      <Icon size={18} aria-hidden="true"/><span className="topic-action-label">
        <span aria-hidden="true">{active ? tr(merge ? 'map.merge' : `map.${action}`) : label}</span>
        {active && <span>{label}</span>}
      </span>
    </button>
    {active && <TopicPreview svg={svg} root={root} action={action} layer={layer}/>}
  </>;
}
