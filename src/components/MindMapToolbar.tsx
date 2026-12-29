import { useCallback, useLayoutEffect, useState, type ReactNode } from 'react';
import { NodeToolbar, useInternalNode, useStore as useFlowStore, useViewport } from '@xyflow/react';
import { FlaskConical, FoldVertical, Link2, NotebookPen, UnfoldVertical, Unlink2 } from 'lucide-react';
import { useI18n, useT } from '../i18n';
import { useStore } from '../store';
import { useCanvasGeometry } from '../lib/canvas-geometry-session';
import { useSelectionPadObstacles } from '../lib/selection-pad-placement';
import { browserZoom, uiScale } from '../lib/ui-scale';
import { MIND_MAP_COLORS as colors } from '../lib/mind-map-colors';
import { associateTopic } from '../lib/mind-map';
import { mindMapIndex } from '../lib/mind-map-layout';
import { topicLinkTargets } from '../lib/mind-map-links';
import { topicLinkText } from '../lib/mind-map-drop';
import { useTopicBodyEdit } from '../lib/mind-map-editing';
import { closeResearch, showResearch, useResearch } from '../lib/research/session';
import TopicLink from './TopicLink';
import './MindMapToolbar.css';

type Props = {
  id: string;
  parent?: string;
  onBody: () => void;
  bodyLabel: string;
  onToggleFold?: () => void;
  folded: boolean;
  onColor: (color: string) => void;
  color: string;
  onDetach?: () => void;
};

type BarProps = { id: string; root: HTMLElement; children: ReactNode; edgeId?: string; other?: string };

/** A single screen-space bar belongs to the active subject. Only its
 * position and labeling respond to crowding. No camera change is needed. */
export function TopicActionBar({ id, root, children, edgeId, other }: BarProps) {
  const zh = useI18n(s => s.lang === 'zh');
  const node = useInternalNode(id);
  const peer = useInternalNode(other ?? id);
  const view = useViewport();
  const { x, y, zoom } = view;
  const width = useFlowStore(s => s.width);
  const height = useFlowStore(s => s.height);
  const busy = useFlowStore(s => s.paneDragging || s.connection.inProgress || s.userSelectionActive);
  const manipulating = useCanvasGeometry(s => !!s.session && s.session.root === root);
  const obstacles = useSelectionPadObstacles(root.querySelector<HTMLElement>('.react-flow__pane'));
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [midpoint, setMidpoint] = useState<{ x: number; y: number }>();
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const update = () => {
      const box = element.getBoundingClientRect();
      setSize(old => old.width === box.width && old.height === box.height
        ? old : { width: box.width, height: box.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!edgeId) return;
    const path = root.querySelector<SVGPathElement>('.react-flow__edge[data-id="' + CSS.escape(edgeId) + '"] .react-flow__edge-path');
    const collect = () => {
      const matrix = path?.getScreenCTM();
      if (!path?.getAttribute('d') || !matrix) return;
      const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(matrix);
      const area = root.getBoundingClientRect();
      setMidpoint({ x: p.x - area.left, y: p.y - area.top });
    };
    collect();
    const observer = new MutationObserver(collect);
    if (path) observer.observe(path, { attributes: true, attributeFilter: ['d'] });
    return () => observer.disconnect();
  }, [edgeId, root, x, y, zoom, width, height]);

  if (!node || node.dragging || manipulating || busy) return null;
  const scale = browserZoom.getState();
  const density = uiScale();
  const inset = 8 * scale, gap = 12 * scale;
  let left = x + node.internals.positionAbsolute.x * zoom;
  let top = y + node.internals.positionAbsolute.y * zoom;
  let right = left + (node.measured.width ?? node.width ?? 0) * zoom;
  let bottom = top + (node.measured.height ?? node.height ?? 0) * zoom;
  if (other && peer) {
    const px = x + peer.internals.positionAbsolute.x * zoom;
    const py = y + peer.internals.positionAbsolute.y * zoom;
    left = Math.min(left, px); top = Math.min(top, py);
    right = Math.max(right, px + (peer.measured.width ?? peer.width ?? 0) * zoom);
    bottom = Math.max(bottom, py + (peer.measured.height ?? peer.height ?? 0) * zoom);
  }
  if (edgeId && midpoint) { left = right = midpoint.x; top = bottom = midpoint.y; }
  if (right < 0 || left > width || bottom < 0 || top > height) return null;
  const idealX = (left + right - size.width) / 2;
  const idealY = top - size.height - gap;
  const clamp = (value: number, end: number) => Math.max(inset, Math.min(value, end - inset));
  const xs = [idealX, inset, width - size.width - inset];
  const ys = [idealY, bottom + gap, inset, height - size.height - inset];
  let available = width - inset * 2;
  const boxes = obstacles.map(rect => ({
    l: rect.left * scale - inset, r: rect.right * scale + inset,
    t: rect.top * scale - inset, b: rect.bottom * scale + inset,
  }));
  for (const b of boxes) {
    xs.push(b.l - size.width, b.r);
    ys.push(b.t - size.height, b.b);
    if (b.b - b.t > 140 * scale && top > b.t - 50 && top < b.b + 50) {
      if (b.l > width / 3 && b.l < width) available = Math.min(available, b.l - inset);
      if (b.r < width / 3 && b.r > 0) available = Math.min(available, width - b.r - inset);
    }
  }
  const max = Math.max(80, available / density);
  const icons = !edgeId && !other && max < (zh ? 635 : 796);
  let barX = 0, barY = 0, score = Infinity;
  for (const ax of xs) for (const ay of ys) {
    const lx = clamp(ax, width - size.width), ly = clamp(ay, height - size.height);
    const distance = Math.min(Math.abs(ly - idealY), Math.abs(ly - bottom - gap) + 22) + Math.abs(lx - idealX) * .45;
    if (score <= distance) continue;
    const overlap = (l: number, t: number, r: number, b: number) =>
      Math.max(0, Math.min(lx + size.width, r) - Math.max(lx, l)) * Math.max(0, Math.min(ly + size.height, b) - Math.max(ly, t));
    const cost = distance + overlap(left, top, right, bottom) + boxes.reduce((n, b) => n + 5 * overlap(b.l, b.t, b.r, b.b), 0);
    if (cost < score) { score = cost; barX = lx; barY = ly; }
  }

  return <NodeToolbar nodeId={id} isVisible data-type-surface="canvas-screen-tools" offset={gap} className="nodrag nopan nowheel" style={{
    transform: `translate(${barX / density}px, ${barY / density}px)`, visibility: size.width ? undefined : 'hidden',
  }}>
    <div ref={measure} role="group" aria-label={zh ? '主题操作' : 'Topic actions'} data-topic-icons={icons || undefined}
      data-mindmap-toolbar data-export-omit="edit" data-selection-menu
      className="canvas-toolbar mindmap-toolbar" style={{ maxWidth: max }}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key !== 'Escape' && !((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase()))) event.stopPropagation();
      }}>
      {children}
    </div>
  </NodeToolbar>;
}

export default function MindMapToolbar({
  id, parent, onBody, bodyLabel, onToggleFold, folded, color, onColor, onDetach,
}: Props) {
  const t = useT();
  const root = useFlowStore(s => s.domNode);
  const available = useFlowStore(s => s.nodesConnectable && s.nodeLookup.get(id)?.connectable !== false);
  const researching = useResearch(s => s.panel?.id === id);
  const merge = useStore(s => !parent && s.nodes.some(n => n.id !== id && !!n.data.mindMap
    && !n.hidden && n.connectable !== false && !mindMapIndex(s.edges).parent.has(n.id)));
  if (!root) return null;
  const nextColor = colors[(colors.indexOf(color.toUpperCase()) + 1) % colors.length];
  const fold = t(folded ? 'map.expand' : 'map.collapse');
  return <TopicActionBar id={id} root={root}>
    <TopicLink id={id} root={root} action="child"/>
    {parent && <TopicLink id={id} root={root} action="sibling"/>}
    {available && <TopicLink id={id} root={root} action="associate"/>}
    <span className="mindmap-toolbar-divider" aria-hidden="true"/>
    <button type="button" className="canvas-toolbar-button topic-body-action" data-topic-action="body"
      aria-label={bodyLabel} data-tooltip={bodyLabel} data-tooltip-icon-only="" onClick={onBody}>
      <NotebookPen size={19} aria-hidden="true"/><span>{bodyLabel}</span>
    </button>
    <button type="button" className="canvas-toolbar-button topic-body-action" data-topic-action="research"
      aria-label={t('research.title')} aria-expanded={researching} aria-controls={researching ? 'topic-research' : undefined}
      data-tooltip={t('research.title')} data-tooltip-icon-only="" onClick={() => researching ? closeResearch() : showResearch(id)}>
      <FlaskConical size={19} aria-hidden="true"/><span>{t('research.title')}</span>
    </button>
    <button type="button" className="canvas-toolbar-button" data-topic-action="color" aria-label={t('map.tint')}
      data-tooltip={t('map.tint') + (onToggleFold ? '\n' + t('map.tintHint') : '')} onClick={() => onColor(nextColor)}>
      <span className="mindmap-toolbar-swatch" style={{ backgroundColor: color }}/>
    </button>
    {onToggleFold && <button type="button" className="canvas-toolbar-button" data-topic-action="fold"
      aria-pressed={folded} aria-label={fold} aria-keyshortcuts="Space" data-tooltip={fold + ' · Space'} onClick={onToggleFold}>
      {folded ? <UnfoldVertical size={19} aria-hidden="true"/> : <FoldVertical size={19} aria-hidden="true"/>}
    </button>}
    {available && (parent || merge) && <TopicLink id={id} root={root} action="reparent" compact={!!parent} merge={merge}/>}
    {onDetach && <button type="button" className="canvas-toolbar-button" data-topic-action="detach"
      aria-label={t('map.detach')} data-tooltip={t('map.detach') + '\n' + t('map.detachHint')} onClick={onDetach}>
      <Unlink2 size={19} aria-hidden="true"/>
    </button>}
  </TopicActionBar>;
}

export function TopicSelectionTools({ id, other, edgeId }: { id: string; other?: string; edgeId?: string }) {
  const t = useT();
  const root = useFlowStore(s => s.domNode);
  const editing = useTopicBodyEdit(s => !!s.session);
  const warning = useStore(s => {
    if (!other) return;
    const plan = topicLinkTargets(s.nodes, s.edges, id, 'associate')(other);
    return 'error' in plan ? topicLinkText(plan) : undefined;
  });
  if (!root || editing) return null;
  return <TopicActionBar id={id} other={other} edgeId={edgeId} root={root}>
    {other ? <button type="button" className="canvas-toolbar-button topic-body-action" data-topic-pair
      aria-label={t('map.pair')} data-tooltip={warning ?? t('map.pairHint')} aria-disabled={!!warning}
      onClick={() => { if (!warning) associateTopic(id, other); }}>
      <Link2 size={18} aria-hidden="true"/>{t('map.pair')}
    </button> : <TopicLink id={id} root={root} action="reparent"/>}
  </TopicActionBar>;
}
