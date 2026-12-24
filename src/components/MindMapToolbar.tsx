import { useCallback, useState } from 'react';
import { NodeToolbar, useInternalNode, useNodeId, useStore as useFlowStore, useViewport } from '@xyflow/react';
import { FoldVertical, GitBranchPlus, ListPlus, PencilLine, UnfoldVertical, Unlink2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { useCanvasGeometry } from '../lib/canvas-geometry-session';
import { useSelectionPadObstacles } from '../lib/selection-pad-placement';
import { browserZoom, uiScale } from '../lib/ui-scale';
import { MIND_MAP_COLORS as colors } from '../lib/mind-map-colors';
import './MindMapToolbar.css';

const layouts = ['left', 'both', 'right'] as const;
type Layout = typeof layouts[number];
type Props = {
  onAddChild: () => void;
  onAddSibling?: () => void;
  onRename: () => void;
  onToggleFold?: () => void;
  folded: boolean;
  onColor: (color: string) => void;
  color: string;
  onLayout?: (direction: Layout) => void;
  layout?: Layout;
  onDetach?: () => void;
};

/** NodeToolbar projects the anchor in screen pixels. Only the commands inside
 * it inherit UI density. Keep the bar out of the dock and overlaid controls. */
export default function MindMapToolbar({
  onAddChild, onAddSibling, onRename, onToggleFold, folded, color, onColor, layout, onLayout, onDetach,
}: Props) {
  const zh = useI18n(s => s.lang === 'zh');
  const id = useNodeId();
  const node = useInternalNode(id ?? '');
  const { x, y, zoom } = useViewport();
  const root = useFlowStore(s => s.domNode);
  const width = useFlowStore(s => s.width);
  const height = useFlowStore(s => s.height);
  const busy = useFlowStore(s => s.paneDragging || s.connection.inProgress || s.userSelectionActive);
  const manipulating = useCanvasGeometry(s => !!s.session && s.session.root === root);
  const obstacles = useSelectionPadObstacles(root?.querySelector<HTMLElement>('.react-flow__pane'));
  const [size, setSize] = useState({ width: 0, height: 0 });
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

  if (!node || !node.selected || node.dragging || manipulating || busy) return null;
  const scale = browserZoom.getState();
  const inset = 10 * scale, gap = 12 * scale;
  const left = x + node.internals.positionAbsolute.x * zoom;
  const top = y + node.internals.positionAbsolute.y * zoom;
  const right = left + (node.measured.width ?? node.width ?? 0) * zoom;
  const bottom = top + (node.measured.height ?? node.height ?? 0) * zoom;
  if (right < 0 || left > width || bottom < 0 || top > height) return null;
  const idealX = (left + right - size.width) / 2;
  const idealY = top - size.height - gap;
  const clamp = (value: number, end: number) => Math.max(inset, Math.min(value, end - inset));
  let barX = clamp(idealX, width - size.width);
  let barY = clamp(idealY, height - size.height);
  const lowerY = clamp(bottom + gap, height - size.height);
  const covered = (x0: number, y0: number) => obstacles.some(rect => x0 < rect.right * scale + inset
    && x0 + size.width > rect.left * scale - inset && y0 < rect.bottom * scale + inset
    && y0 + size.height > rect.top * scale - inset);
  if ((idealY < inset || covered(barX, barY)) && lowerY >= bottom && !covered(barX, lowerY)) {
    barY = lowerY;
  } else if (covered(barX, barY)) {
    // A tall inspector can cover both placements. Slide to its nearest edge.
    const candidates = obstacles.flatMap(r => [r.left * scale - inset - size.width, r.right * scale + inset])
      .filter(x0 => x0 >= inset && x0 + size.width <= width - inset)
      .sort((a, b) => Math.abs(a - idealX) - Math.abs(b - idealX));
    barY = idealY < inset && lowerY >= bottom ? lowerY : barY;
    barX = candidates.find(x0 => !covered(x0, barY)) ?? barX;
  }
  const labels = zh
    ? { left: '向左展开', both: '双向展开', right: '向右展开' }
    : { left: 'Branch left', both: 'Branch both ways', right: 'Branch right' };
  const hint = (label: string) => ({ 'aria-label': label, 'data-tooltip': label });
  const nextColor = colors[(colors.indexOf(color.toUpperCase()) + 1) % colors.length];

  return <NodeToolbar data-type-surface="canvas-screen-tools" offset={gap} className="nodrag nopan nowheel" style={{
    transform: `translate(${barX / uiScale()}px, ${barY / uiScale()}px)`, visibility: size.width ? undefined : 'hidden',
  }}>
    <div ref={measure} role="group" aria-label={zh ? '主题操作' : 'Topic actions'}
      data-mindmap-toolbar data-export-omit="edit" data-selection-menu
      className="canvas-toolbar mindmap-toolbar" style={{ maxWidth: Math.max(0, width - inset * 2) / uiScale() }}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
      <button type="button" className="canvas-toolbar-button" data-topic-action="child"
        {...hint(zh ? '添加子主题' : 'Add child topic')} onClick={onAddChild}>
        <GitBranchPlus size={20} aria-hidden="true" />
      </button>
      {onAddSibling && <button type="button" className="canvas-toolbar-button" data-topic-action="sibling"
        {...hint(zh ? '添加同级主题' : 'Add sibling topic')} onClick={onAddSibling}>
        <ListPlus size={20} aria-hidden="true" />
      </button>}
      <button type="button" className="canvas-toolbar-button" data-topic-action="rename"
        {...hint(zh ? '重命名主题' : 'Rename topic')} onClick={onRename}>
        <PencilLine size={20} aria-hidden="true" />
      </button>
      {onToggleFold && <button type="button" className="canvas-toolbar-button" data-topic-action="fold"
        aria-pressed={folded} {...hint(folded ? (zh ? '展开分支' : 'Expand branch') : (zh ? '收起分支' : 'Collapse branch'))}
        onClick={onToggleFold}>
        {folded ? <UnfoldVertical size={20} aria-hidden="true" /> : <FoldVertical size={20} aria-hidden="true" />}
      </button>}
      <span className="mindmap-toolbar-divider" aria-hidden="true" />
      <button type="button" className="canvas-toolbar-button" data-topic-action="color"
        {...hint(zh ? '切换分支颜色' : 'Cycle branch color')} onClick={() => onColor(nextColor)}>
        <span className="mindmap-toolbar-swatch" style={{ backgroundColor: color }} />
      </button>
      {onLayout && layouts.map(direction => <button key={direction} type="button" className="canvas-toolbar-button"
        data-topic-layout={direction} aria-pressed={layout === direction}
        {...hint(labels[direction])} onClick={() => onLayout(direction)}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <g transform={direction === 'left' ? 'translate(24 0) scale(-1 1)' : undefined}>
            {direction === 'both'
              ? <path d="M9 12h6m-6 0c-4 0-1-7-6-7m6 7c-4 0-1 7-6 7m12-7c4 0 1-7 6-7m-6 7c4 0 1 7 6 7" />
              : <path d="M3 12h7m0 0c4 0 1-7 6-7h5M10 12c4 0 1 7 6 7h5" />}
          </g>
        </svg>
      </button>)}
      {onDetach && <button type="button" className="canvas-toolbar-button" data-topic-action="detach"
        {...hint(zh ? '分离为独立主题' : 'Detach as a new root')} onClick={onDetach}>
        <Unlink2 size={19} aria-hidden="true" />
      </button>}
    </div>
  </NodeToolbar>;
}
