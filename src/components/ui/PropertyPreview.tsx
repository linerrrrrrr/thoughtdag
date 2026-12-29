import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BookOpen, MoreHorizontal } from 'lucide-react';
import { Position } from '@xyflow/react';
import { fmt, useI18n, useT } from '../../i18n';
import { compactGeometry, designRuleValue, markdownPairGeometry, projectionFactor, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';
import { fitPropertyPreview, propertyPreviewDescriptor, rejectPropertyPreview, type PropertyPreviewDescriptor } from '../../lib/property-preview-model';
import { canvasTypeVariables } from '../../lib/canvas-typography';
import { nodeShellMetrics } from '../../lib/node-shell-metrics';
import { rulerGeometry, sideAnchorOffset } from '../../lib/canvas-dimensions';
import { DEFAULT_RULER_STYLE, rulerColumns, rulerDesign, rulerPreset, rulerNumberScale } from '../../lib/ruler-design';
import { rulerGlyph } from '../../lib/ruler-glyph';
import { screenToUi } from '../../lib/ui-scale';
import { DEFAULT_EDGE_ROUTING_SETTINGS, nativeBezier } from '../../lib/edge-path-geometry';
import { edgeAdornments } from '../../lib/edge-adornments';
import { NodeOverviewBody } from '../NodeOverview';
import './PropertyPreview.css';

type Point = { x: number; y: number };
interface Props {
  rule: DesignRule;
  context: RuleContext;
  zoom: number;
  onZoom: (percent: number) => void;
  onSelectRule: (id: string) => void;
  pan: Point;
  onPan: (position: Point) => void;
}
interface SceneProps {
  rule: DesignRule;
  context: RuleContext;
  descriptor: PropertyPreviewDescriptor;
  fit: number;
  onSelectRule: Props['onSelectRule'];
}

/** Coordinates below are UI-local pixels. Only this conversion removes interface density. */
const pixels = (id: string, context: RuleContext) => designRuleValue(id, context) / context.tokens.density;
const lengthStyle = (width: number, height: number): CSSProperties => ({ width, height });
const typeStyle = (size: number, line = size * 1.5): CSSProperties => ({ '--preview-font': `${size}px`, '--preview-line': `${line}px` } as CSSProperties);

function nodeGeometry(context: RuleContext) {
  const border = context.zoom / context.tokens.density;
  const paddingX = pixels('insetX', context), paddingY = pixels('insetY', context);
  const control = pixels('nodeActionSize', context);
  return { width: pixels('width', context), height: pixels('height', context), border, paddingX, paddingY,
    contentX: border + paddingX, bodyTop: border + control + paddingY,
    outer: pixels('outerRadius', context), inner: pixels('innerRadius', context), control };
}

function sceneBounds(descriptor: PropertyPreviewDescriptor, context: RuleContext) {
  const { width, height } = nodeGeometry(context);
  switch (descriptor.kind) {
    case 'shell': case 'bodyInsets': case 'reading': case 'handles': case 'frame':
      return { width: width + 48, height: height + 48 };
    case 'ports':
      return { width: width + 48 + pixels('overviewPortHit', context), height: height + 48 };
    case 'ruler':
      return { width: width + 48 + pixels('rulerGap', context) + pixels('rulerTick', context), height: height + 48 };
    case 'overview': {
      const compact = descriptor.part === 'compact';
      const font = pixels(compact ? 'compact' : 'summary', context);
      return { width: Math.max(width, font * 9) + 48, height: font * (compact ? 4 : 9) + 48 };
    }
    case 'compact': {
      const g = compactGeometry(context);
      const scale = g.scale * context.zoom / context.tokens.density;
      const identity = descriptor.part === 'identity' && !g.inlineIdentity ? context.tokens.type.meta.line + g.identityGap : 0;
      return { width: width + 48, height: (2 * g.paddingY + Math.max(context.tokens.type.control.line, g.headingMin, g.action) + identity) * scale + 2 * g.stroke * context.zoom / context.tokens.density + 48 };
    }
    case 'clearance': {
      const axis = descriptor.part === 'x' ? 'x' : 'y';
      const pair = markdownPairGeometry(axis, context), camera = context.zoom / context.tokens.density;
      return { width: (context.width + (axis === 'x' ? Math.abs(pair.nextStart) : 0)) * camera + 48,
        height: (pair.compactHeight + (axis === 'y' ? Math.abs(pair.nextStart) : 0)) * camera + 48 };
    }
    case 'coordinates': {
      if (descriptor.part === 'x' || descriptor.part === 'y') return { width: Math.max(220, pixels('worldX', context) + 100), height: Math.max(160, pixels('worldY', context) + 100) };
      const gap = pixels('grid-' + descriptor.part, context);
      return { width: gap * 3 + 48, height: gap * 2 + 48 };
    }
    case 'edges': return { width: 380, height: 220 };
    case 'interface': return { width: 340, height: 220 };
    default: return rejectPropertyPreview(descriptor);
  }
}

/** The stage owns only the camera gesture. Playback and all editing belong to the workbench. */
export default function PropertyPreview({ rule, context, zoom, onZoom, onSelectRule, pan, onPan }: Props) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const descriptor = propertyPreviewDescriptor(rule.id);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: Point; origin: Point } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [area, setArea] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = stage.current!;
    const measure = () => setArea({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.deltaY) return;
    const unit = event.deltaMode === 1 ? .05 : event.deltaMode === 2 ? 1 : .002;
    const next = zoom * 2 ** (-event.deltaY * unit);
    onZoom(Math.max(4, Math.min(200, next > zoom ? Math.ceil(next) : Math.floor(next))));
  });
  useEffect(() => {
    const element = stage.current!;
    const listener = (event: WheelEvent) => wheel(event);
    element.addEventListener('wheel', listener, { passive: false });
    return () => element.removeEventListener('wheel', listener);
  }, []);
  const bounds = sceneBounds(descriptor, context);
  const fit = fitPropertyPreview(bounds.width, bounds.height, area, descriptor.kind === 'compact' ? 2 : 1);
  function finishGesture(cancel: boolean) {
    const gesture = drag.current;
    if (!gesture) return;
    drag.current = null;
    setDragging(false);
    if (cancel) onPan(gesture.origin);
    if (stage.current?.hasPointerCapture(gesture.id)) stage.current.releasePointerCapture(gesture.id);
  }
  return <div ref={stage} className="property-preview" data-property-preview={rule.id}
    data-preview-kind={descriptor.kind} data-preview-part={descriptor.part} data-preview-fit={fit}
    data-canvas-typography-stage data-type-surface="property-preview"
    data-dragging={dragging || undefined} data-cursor={dragging ? 'dragging' : 'draggable'}
    tabIndex={0} role="group" aria-label={fmt(t('canvasType.measured'), { label: rule.label[lang], value: Number(designRuleValue(rule.id, context).toFixed(2)) })}
    aria-description={t('canvasType.previewPanHint')}
    style={{ backgroundPosition: `calc(50% + ${pan.x}px) calc(50% + ${pan.y}px)` }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button, [role="button"]')) return;
      drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: pan };
      setDragging(true);
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const gesture = drag.current;
      if (!gesture || gesture.id !== event.pointerId) return;
      onPan({ x: gesture.origin.x + screenToUi(event.clientX - gesture.start.x), y: gesture.origin.y + screenToUi(event.clientY - gesture.start.y) });
    }}
    onPointerUp={() => finishGesture(false)} onPointerCancel={() => finishGesture(true)}
    onLostPointerCapture={() => finishGesture(true)}
    onKeyDown={event => {
      if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); finishGesture(true); return; }
      if (event.target !== event.currentTarget) return;
      const delta = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
      if (!delta) return;
      event.preventDefault();
      onPan({ x: pan.x + delta[0], y: pan.y + delta[1] });
    }}>
    <div className="property-preview-world" data-property-preview-camera style={{ ...lengthStyle(bounds.width, bounds.height),
      '--preview-pan-x': `${pan.x}px`, '--preview-pan-y': `${pan.y}px`, '--preview-fit': fit } as CSSProperties}>
      <PropertyPreviewScene rule={rule} context={context} descriptor={descriptor} fit={fit} onSelectRule={onSelectRule} />
    </div>
    {Math.abs(fit - 1) > .001 && <span className="property-preview-fit text-meta">{fmt(t('canvasType.sampleScale'), { percent: Number((fit * 100).toPrecision(3)) })}</span>}
  </div>;
}

function PropertyPreviewScene(props: SceneProps) {
  switch (props.descriptor.kind) {
    case 'shell': case 'bodyInsets': case 'reading': case 'handles': case 'ports': case 'ruler': return <NodePropertyScene {...props} />;
    case 'overview': return <OverviewPropertyScene {...props} />;
    case 'compact': case 'clearance': return <CompactPropertyScene {...props} />;
    case 'coordinates': return <CoordinatePropertyScene {...props} />;
    case 'edges': return <EdgePropertyScene {...props} />;
    case 'frame': return <FramePropertyScene {...props} />;
    case 'interface': return <InterfacePropertyScene {...props} />;
    default: return rejectPropertyPreview(props.descriptor);
  }
}

function PreviewMeasure({ axis, x, y, value, id, overlap = false }: { axis: 'x' | 'y'; x: number; y: number; value: number; id?: string; overlap?: boolean }) {
  return <span className="property-preview-measure" data-axis={axis} data-rule-sample={id} data-overlap={overlap || undefined}
    style={{ left: x, top: y, width: axis === 'x' ? Math.abs(value) : 8, height: axis === 'y' ? Math.abs(value) : 8 }} aria-hidden="true"><i /><b /><b /></span>;
}

/** Shell, padding, content origin, ports and reading ruler all use this exact same body specimen. */
function PreviewNode({ rule, context, children }: Pick<SceneProps, 'rule' | 'context'> & { children?: ReactNode }) {
  const t = useT();
  const g = nodeGeometry(context);
  const selectedRole = rule.typeMetric?.role;
  const sample = (role: string) => selectedRole === role ? rule.id : undefined;
  const type = (size: string, line: string) => typeStyle(pixels(size, context), pixels(line, context));
  const shellSample = rule.id === 'width' || rule.id === 'height' || rule.id === 'outerRadius' ? rule.id : undefined;
  return <div className="property-preview-node" data-preview-node data-rule-sample={shellSample}
    data-preview-selected={shellSample ? 'shell' : undefined}
    style={{ ...lengthStyle(g.width, g.height), borderRadius: g.outer, '--preview-border': `${g.border}px`,
      '--preview-head-height': `${g.bodyTop - g.border}px` } as CSSProperties}>
    <div className="property-preview-inner" data-rule-sample={rule.id === 'innerRadius' ? rule.id : undefined}
      data-preview-selected={rule.id === 'innerRadius' ? 'inner' : undefined} style={{ inset: g.border, borderRadius: g.inner }} />
    <div className="property-preview-node-content" style={{ borderRadius: g.inner }}>
      <div className="property-preview-node-header" style={{ left: g.contentX, right: g.contentX, top: g.border + g.paddingY / 2, height: g.control }}>
        <strong data-preview-type data-rule-sample={sample('title')} data-preview-selected={sample('title') ? 'text' : undefined}
          style={type('nodeTitle', 'nodeTitleLine')}>{t('canvasType.previewQuestion')}</strong>
        <button type="button" tabIndex={-1} inert aria-label={t('ctx.openPanel')} className="property-preview-node-action"
          data-rule-sample={rule.id === 'nodeActionSize' ? rule.id : undefined} data-preview-selected={rule.id === 'nodeActionSize' ? 'target' : undefined}
          style={lengthStyle(g.control, g.control)}><MoreHorizontal style={lengthStyle(g.control / 2, g.control / 2)} /></button>
      </div>
      <div className="property-preview-body-boundary" style={{ left: g.border, right: g.border, top: g.bodyTop }} />
      <div className="property-preview-body" data-preview-body style={{ left: g.contentX, right: g.contentX, top: g.bodyTop + g.paddingY }}>
        <p data-preview-type data-preview-first-line data-canvas-typography-sample="body" data-rule-sample={sample('body')}
          data-preview-selected={sample('body') ? 'text' : undefined} style={type('body', 'bodyLineHeight')}>{t('canvasType.previewAnswer')}</p>
        <p data-preview-type className="property-preview-meta" data-rule-sample={sample('meta')} data-preview-selected={sample('meta') ? 'text' : undefined}
          style={{ ...type('nodeMeta', 'nodeMetaLine'), marginTop: g.paddingY }}>{t('canvasType.sampleFile')}</p>
        <span data-preview-type className="property-preview-control-text" data-rule-sample={sample('control')} data-preview-selected={sample('control') ? 'text' : undefined}
          style={{ ...type('nodeControl', 'nodeControlLine'), marginTop: g.paddingY }}>{t('canvasType.sampleConnection')}</span>
      </div>
    </div>
    {children}
  </div>;
}

function NodePropertyScene({ rule, context, descriptor }: SceneProps) {
  const g = nodeGeometry(context), id = rule.id, kind = descriptor.kind;
  const selected = pixels(id, context);
  const overview = descriptor.part === 'overview' || descriptor.part === 'overviewHit';
  const visiblePort = pixels(overview ? 'overviewPort' : 'port', context);
  const hitPort = pixels(overview ? 'overviewPortHit' : 'portHit', context);
  const rulerStyle = descriptor.part === 'track' ? 'dual-track' : context.ruler?.style ?? DEFAULT_RULER_STYLE;
  const design = context.ruler && descriptor.part !== 'track' ? rulerDesign(context.ruler)
    : rulerPreset(rulerStyle, context.ruler?.trackWidth);
  const unit = context.zoom / context.tokens.density;
  return <div className="property-preview-origin">
    <PreviewNode rule={rule} context={context}>
      {kind === 'shell' && (descriptor.part === 'width' || descriptor.part === 'height') && <PreviewMeasure axis={descriptor.part === 'width' ? 'x' : 'y'} x={descriptor.part === 'width' ? 0 : -16} y={descriptor.part === 'width' ? g.height + 12 : 0} value={selected} />}
      {kind === 'shell' && (descriptor.part === 'outer' || descriptor.part === 'inner') && <span className="property-preview-corner" style={{ left: descriptor.part === 'inner' ? g.border : 0, top: descriptor.part === 'inner' ? g.border : 0, width: selected, height: selected, borderTopLeftRadius: selected }} />}
      {kind === 'bodyInsets' && <>
        <div className="property-preview-content-guide" style={{ left: g.contentX, top: g.bodyTop, height: Math.max(0, g.height - g.bodyTop) }} />
        <PreviewMeasure id={id} axis={descriptor.part === 'paddingY' ? 'y' : 'x'}
          x={descriptor.part === 'contentX' ? 0 : descriptor.part === 'paddingX' ? g.border : g.contentX - 4}
          y={descriptor.part === 'paddingY' ? g.bodyTop : g.bodyTop + g.paddingY - 4} value={selected} />
      </>}
      {kind === 'handles' && descriptor.part !== 'action' && <span className="property-preview-target" data-rule-sample={id}
        style={descriptor.part === 'corner' ? { right: -selected / 2, bottom: -selected / 2, width: selected, height: selected } : { right: -selected / 2, top: g.height * .3, width: selected, height: g.height * .4 }} />}
    </PreviewNode>
    {kind === 'ports' && <div className="property-preview-port-context" style={{ left: g.width, top: sideAnchorOffset(context.height) * context.zoom / context.tokens.density }}>
      <span className="property-preview-route" style={{ width: 20 + hitPort }} />
      <span className="property-preview-port-hit" data-rule-sample={descriptor.part === 'fullHit' || descriptor.part === 'overviewHit' ? id : undefined}
        data-preview-selected={descriptor.part === 'fullHit' || descriptor.part === 'overviewHit' ? 'target' : undefined} style={lengthStyle(hitPort, hitPort)} />
      <span className="property-preview-port" data-rule-sample={descriptor.part === 'full' || descriptor.part === 'overview' || descriptor.part === 'radius' ? id : undefined}
        data-preview-selected={descriptor.part === 'full' || descriptor.part === 'overview' || descriptor.part === 'radius' ? 'port' : undefined}
        style={{ ...lengthStyle(visiblePort, visiblePort), borderRadius: pixels('portRadius', context), '--preview-port-border': `${2 * context.zoom / context.tokens.density}px` } as CSSProperties} />
    </div>}
    {kind === 'ruler' && <>
      <div className="property-preview-ruler" data-ruler-style={rulerStyle} data-ruler-label={design.mark}
        style={{ left: g.width, top: rulerGeometry.inset * unit,
          height: Math.max(0, context.height - 2 * rulerGeometry.inset) * unit }}>
        {design.solid && rulerColumns(design).map((col, i) =>
          <i key={i} data-rule-sample={!i && descriptor.part === 'track' ? id : undefined}
            data-preview-selected={!i && descriptor.part === 'track' ? 'track' : undefined}
            style={{ left: col.left * unit, width: col.width * unit }} />)}
        {(['chapter', 'section', 'highlight'] as const).map((part, i) => {
          const glyph = rulerGlyph(rulerStyle, part, context.ruler?.trackWidth, 2, design);
          const measured = part === 'section' && (descriptor.part === 'tick' || descriptor.part === 'thickness')
            || part === 'highlight' && descriptor.part === 'highlight';
          const height = part === 'highlight' && descriptor.part !== 'track'
            ? pixels('rulerHighlightThickness', context) : glyph.height * unit;
          return <span key={part} data-ruler-kind={part}
            data-rule-sample={measured ? id : undefined} data-preview-selected={measured ? 'tick' : undefined}
            style={{ left: glyph.left * unit, top: `${20 + i * 30}%`, width: glyph.width * unit, height }}>
            {glyph.labelX !== undefined && <svg className="text-meta" aria-hidden="true" viewBox="0 0 20 20"
              width={20 * unit} height={20 * unit} style={{ left: (glyph.labelX - glyph.left - 10) * unit,
                top: (height - 20 * unit) / 2 }}>
              <text transform={`translate(10 10) scale(${rulerNumberScale(design)})`} textAnchor="middle" dominantBaseline="central" fill="currentColor">01</text>
            </svg>}
          </span>;
        })}
      </div>
      {descriptor.part === 'gap' && <PreviewMeasure id={id} axis="x" x={g.width} y={g.height + 12} value={pixels('rulerGap', context)} />}
    </>}
  </div>;
}

function OverviewPropertyScene({ rule, context, descriptor }: SceneProps) {
  const t = useT();
  const compact = descriptor.part === 'compact';
  const size = pixels(compact ? 'compact' : 'summary', context), title = pixels('summaryTitle', context);
  const width = Math.max(pixels('width', context), size * 9);
  return <div className="property-preview-origin"><div className="property-preview-node property-preview-overview"
    style={{ width, '--preview-inset': `${size}px`, borderRadius: pixels('outerRadius', context), '--preview-border': `${context.zoom / context.tokens.density}px` } as CSSProperties}>
    <strong data-preview-type style={typeStyle(compact ? size : title)} data-rule-sample={compact || descriptor.part === 'title' ? rule.id : undefined}
      data-canvas-typography-sample={compact ? 'compact' : undefined} data-canvas-typography-heading={compact ? undefined : 'summary'}
      data-preview-selected={compact || descriptor.part === 'title' ? 'text' : undefined}>{t('canvasType.previewQuestion')}</strong>
    {!compact && <p data-preview-type data-rule-sample={descriptor.part === 'summary' ? rule.id : undefined} data-canvas-typography-sample="summary"
      data-preview-selected={descriptor.part === 'summary' ? 'text' : undefined} style={typeStyle(size)}>{t('canvasType.previewAnswer')}</p>}
  </div></div>;
}

/** Uses the product's actual compact renderer, including border snapping and its inline identity breakpoint. */
function CompactPropertyScene({ rule, context, descriptor, fit }: SceneProps) {
  const t = useT();
  const pair = descriptor.kind === 'clearance';
  const axis = descriptor.part === 'x' ? 'x' : 'y';
  const geometry = markdownPairGeometry(axis, context);
  const camera = context.zoom / context.tokens.density;
  const file = descriptor.part === 'identity';
  const compact = compactGeometry(context);
  const style = { ...canvasTypeVariables(context.settings, context.zoom,
    projectionFactor('compact', context) / (context.zoom * context.tokens.density)),
    '--preview-camera': context.zoom } as CSSProperties;
  const width = (context.width + (pair && axis === 'x' ? Math.abs(geometry.nextStart) : 0)) * camera;
  const height = (geometry.compactHeight + (pair && axis === 'y' ? Math.abs(geometry.nextStart) : 0)) * camera;
  return <div className="property-preview-origin" data-rule-sample={rule.id} data-pair-fit={pair ? fit : undefined}
    data-compact-fit={!pair ? fit : undefined} style={{ width, height }} data-compact-part={!pair ? descriptor.part : undefined}>
    <div className="property-preview-compact-camera" data-property-preview-compact-camera data-type-surface="property-preview-compact-camera" style={style}>
      {(pair ? ['A', 'B'] : ['']).map(name => {
        const start = name === 'A' ? -Math.min(0, geometry.nextStart) : name === 'B' ? Math.max(0, geometry.nextStart) : 0;
        return <div key={name} className="property-preview-compact-node" data-rule-pair-card={name} data-node-detail-level="compact"
          data-node-overview-surface="compact" data-node-overview-kind={pair ? 'markdown' : file ? 'file' : 'thought'}
          data-type-surface="canvas-geometry" inert style={{ ...nodeShellMetrics(context.width, context.height), width: context.width,
            left: pair && axis === 'x' ? start : 0, top: pair && axis === 'y' ? start : 0 }}>
          <NodeOverviewBody compact variant={pair ? 'markdown' : file ? 'file' : 'thought'}
            name={pair ? name : file ? t('canvasType.sampleFile') : t('canvasType.previewQuestion')}
            fileTypes={file ? ['PDF'] : undefined} action={!pair && !file && <button type="button" tabIndex={-1}
              aria-label={t('ctx.openPanel')} className="property-preview-node-action"><BookOpen strokeWidth={1.75} /></button>} />
          {!pair && descriptor.part === 'heading' && <span className="property-preview-heading-min" style={{
            left: compact.stroke + compact.paddingX * compact.scale, top: compact.stroke + compact.paddingY * compact.scale,
            height: compact.headingMin * compact.scale }} />}
        </div>;
      })}
    </div>
    {pair && <PreviewMeasure axis={axis} x={axis === 'y' ? -16 : Math.min(Math.abs(geometry.nextStart), context.width) * camera}
      y={axis === 'x' ? -16 : Math.min(Math.abs(geometry.nextStart), geometry.compactHeight) * camera}
      value={geometry.visibleGap / context.tokens.density} overlap={geometry.visibleGap < 0} />}
    {pair && (['A', 'B'] as const).map(name => {
      const start = name === 'A' ? -Math.min(0, geometry.nextStart) : Math.max(0, geometry.nextStart);
      return <span key={name} className="property-preview-pair-label" data-preview-annotation data-axis={axis}
        data-side={name === 'A' ? 'before' : 'after'} aria-hidden="true" style={axis === 'y'
          ? { left: name === 'A' ? -8 : context.width * camera + 8, top: (start + geometry.compactHeight / 2) * camera }
          : { left: (start + context.width / 2) * camera, top: name === 'A' ? -8 : geometry.compactHeight * camera + 8 }}>{name}</span>;
    })}
  </div>;
}

function CoordinatePropertyScene({ rule, context, descriptor }: SceneProps) {
  const coordinate = descriptor.part === 'x' || descriptor.part === 'y';
  const x = pixels('worldX', context), y = pixels('worldY', context), value = pixels(rule.id, context);
  if (!coordinate) return <div className="property-preview-origin property-preview-grid" data-rule-sample={rule.id}
    data-grid-kind={descriptor.part} style={{ width: value * 3, height: value * 2, backgroundSize: `${value}px ${value}px` }}>
    <PreviewMeasure axis="x" x={0} y={-16} value={value} />
  </div>;
  return <div className="property-preview-origin property-preview-coordinates">
    <span className="property-preview-coordinate-axis" data-axis="x" style={{ width: Math.max(180, x + 60) }} />
    <span className="property-preview-coordinate-axis" data-axis="y" style={{ height: Math.max(100, y + 60) }} />
    <span className="property-preview-point" style={{ left: x, top: y }} />
    <span className="property-preview-projection" style={{ width: x, height: y }} />
    <PreviewMeasure id={rule.id} axis={descriptor.part as 'x' | 'y'} x={descriptor.part === 'x' ? 0 : x + 12} y={descriptor.part === 'x' ? y + 12 : 0} value={value} />
  </div>;
}

function EdgePropertyScene({ rule, context, onSelectRule }: SceneProps) {
  const t = useT();
  const upper = nativeBezier({ x: 80, y: 78 }, { x: 300, y: 106 }, Position.Right, Position.Left, DEFAULT_EDGE_ROUTING_SETTINGS);
  const lower = nativeBezier({ x: 80, y: 142 }, { x: 300, y: 106 }, Position.Right, Position.Left, DEFAULT_EDGE_ROUTING_SETTINGS);
  const adornments = edgeAdornments(upper.route.path, { index: 0, count: 2 });
  const badge = edgeAdornments(lower.route.path, { index: 1, count: 2 })?.badge;
  const order = badge ? { x: badge.x + badge.normalX * 14, y: badge.y + badge.normalY * 14 } : { x: 260, y: 130 };
  const selected = (id: string) => rule.id === id ? id : undefined;
  return <div className="property-preview-edge">
    <svg width="380" height="220" aria-hidden="true">
      <path className="property-preview-edge-secondary" d={lower.route.path} />
      <path className="property-preview-edge-hit" d={upper.route.path} strokeWidth={pixels('edgeHit', context)}
        data-rule-sample={selected('edgeHit')} data-preview-selected={selected('edgeHit') ? 'hit' : undefined} />
      <path className="property-preview-edge-stroke" d={upper.route.path} strokeWidth={pixels('edgeStroke', context)}
        data-rule-sample={selected('edgeStroke')} data-preview-selected={selected('edgeStroke') ? 'stroke' : undefined} />
      {adornments?.arrow && <path className="property-preview-edge-arrow" d="M-4 -3.5L3 0l-7 3.5z"
        transform={`translate(${adornments.arrow.x} ${adornments.arrow.y}) rotate(${adornments.arrow.angle})`} />}
      {[{ x: 24, y: 64, label: 'A' }, { x: 24, y: 128, label: 'B' }, { x: 300, y: 92, label: t('canvasType.edgeMerge') }].map(node => <g key={node.label}>
        <rect className="property-preview-edge-node" x={node.x} y={node.y} width="56" height="28" rx="6" />
        <text className="property-preview-edge-node-label" x={node.x + 28} y={node.y + 14}>{node.label}</text>
      </g>)}
    </svg>
    <span data-preview-type className="property-preview-edge-label" data-rule-sample={selected('edgeLabel')} data-preview-selected={selected('edgeLabel') ? 'text' : undefined}
      style={{ left: upper.route.labelX, top: upper.route.labelY - 14, ...typeStyle(pixels('edgeLabel', context)) }}>{t('canvasType.sampleConnection')}</span>
    <span data-preview-type className="property-preview-edge-label" data-rule-sample={selected('edgeOrder')} data-preview-selected={selected('edgeOrder') ? 'text' : undefined}
      style={{ left: order.x, top: order.y, ...typeStyle(pixels('edgeOrder', context)) }}>2</span>
    <div className="property-preview-parts">{(['edgeStroke', 'edgeHit', 'edgeLabel', 'edgeOrder'] as const).map(id => <button key={id} type="button"
      data-edge-rule={id} aria-pressed={id === rule.id} onClick={() => onSelectRule(id)}>{t(`canvasType.part.${id}`)}</button>)}</div>
  </div>;
}

function FramePropertyScene({ rule, context }: SceneProps) {
  const t = useT();
  return <div className="property-preview-origin property-preview-frame" style={lengthStyle(pixels('width', context), pixels('height', context))}>
    <strong data-preview-type data-rule-sample={rule.id} data-preview-selected="text" style={typeStyle(pixels(rule.id, context))}>{t('canvasType.sampleFrame')}</strong>
  </div>;
}

function InterfacePropertyScene({ rule, context, descriptor }: SceneProps) {
  const t = useT();
  if (descriptor.kind !== 'interface') throw new Error('Interface specimen received ' + descriptor.kind);
  const part = descriptor.part, value = pixels(rule.id, context);
  const control = context.tokens.length.controlSize, inset = context.tokens.length.surfaceInset;
  const font = rule.typeMetric ? context.tokens.type[rule.typeMetric.role] : context.tokens.type.body;
  switch (part) {
  case 'type': return <div className="property-preview-origin property-preview-interface-panel">
    <span className="property-preview-interface-context text-meta">{t('canvasType.sampleFile')}</span>
    <div data-preview-type data-rule-sample={rule.id} data-preview-selected="text" className="property-preview-type-lines"
      style={typeStyle(rule.typeMetric?.metric === 'size' ? value : font.size, rule.typeMetric?.metric === 'line' ? value : font.line)}>
      <span>{t('canvasType.previewQuestion')}</span><span>{t('canvasType.sampleAnswerShort')}</span>
    </div>
  </div>;
  case 'baseline': return <div className="property-preview-origin property-preview-interface-panel">
    <div className="property-preview-baseline" data-rule-sample={rule.id}>
      <span className="text-title">{t('canvasType.sampleFile')}<i /></span><span className="text-meta">{t('canvasType.currentValue')}<i /></span>
    </div>
  </div>;
  case 'canvasInset': case 'control': case 'controlGap': case 'toolbarInset': case 'toolbarRadius': case 'controlRadius': {
    const toolbarInset = part === 'toolbarInset' ? value : context.tokens.length.toolbarInset;
    const toolbarGap = part === 'controlGap' ? value : context.tokens.length.controlGap;
    const controlSize = part === 'control' ? value : control;
    const left = part === 'canvasInset' ? value : 20;
    return <div className="property-preview-origin property-preview-interface-viewport">
      <div className="property-preview-interface-toolbar" style={{ left, top: 32, padding: toolbarInset, gap: toolbarGap,
        borderRadius: part === 'toolbarRadius' ? value : context.tokens.length.toolbarRadius }}
        data-rule-sample={part === 'toolbarRadius' ? rule.id : undefined} data-preview-selected={part === 'toolbarRadius' ? 'shell' : undefined}>
        {[BookOpen, MoreHorizontal].map((Icon, i) => <span key={i} className="property-preview-interface-button"
          data-rule-sample={i === 0 && (part === 'control' || part === 'controlRadius') ? rule.id : undefined}
          data-preview-selected={i === 0 && (part === 'control' || part === 'controlRadius') ? 'target' : undefined}
          style={{ width: controlSize, height: controlSize, borderRadius: part === 'controlRadius' ? value : context.tokens.length.controlRadius }}><Icon size={16} /></span>)}
        {part === 'controlGap' && <PreviewMeasure id={rule.id} axis="x" x={toolbarInset + controlSize} y={toolbarInset + controlSize / 2 - 4} value={value} />}
        {part === 'toolbarInset' && <PreviewMeasure id={rule.id} axis="y" x={toolbarInset + controlSize / 2 - 4} y={0} value={value} />}
      </div>
      {part === 'canvasInset' && <PreviewMeasure id={rule.id} axis="x" x={0} y={24} value={value} />}
    </div>;
  }
  case 'panelRadius': case 'overlayRadius': case 'contentRadius': case 'tagRadius': {
    const small = part === 'tagRadius';
    return <div className="property-preview-origin property-preview-interface-viewport">
      <div className="property-preview-interface-object" data-rule-sample={rule.id} data-preview-selected="shell"
        data-interface-object={part} style={{ width: small ? 100 : 240, height: small ? 32 : 132, borderRadius: value }}>
        <strong className={small ? 'text-control' : 'text-title'}>{t('canvasType.sampleFile')}</strong>
        {!small && <p className="text-control">{t('canvasType.previewAnswer')}</p>}
      </div>
    </div>;
  }
  case 'surfaceInset': case 'pageInset': case 'sectionGap': case 'related': case 'collectionGroup': case 'collectionHeading':
  case 'collectionDetail': case 'hint': case 'headingGap': case 'rowGap': case 'settingsSection': {
  const gap = part !== 'surfaceInset' && part !== 'pageInset';
  const padding = gap ? inset : value;
  return <div className="property-preview-origin property-preview-interface-panel" style={{ padding, width: 292 }}>
    <div className="property-preview-interface-stack" style={{ gap: gap ? value : undefined, '--preview-gap': gap ? `${value}px` : '0px' } as CSSProperties} data-rule-sample={gap ? rule.id : undefined}>
      <div className="property-preview-interface-entry" data-entry-role={part === 'hint' ? 'field' : 'heading'}>
        <strong className={part === 'collectionDetail' || part === 'hint' || part === 'rowGap' ? 'text-control' : 'text-title'}>{t('canvasType.sampleFile')}</strong>
        {['collectionGroup', 'settingsSection', 'sectionGap', 'rowGap'].includes(part) && <span className="text-control">{t('canvasType.sampleFirst')}</span>}
      </div>
      <div className="property-preview-interface-entry" data-entry-role={part === 'hint' || part === 'collectionDetail' ? 'hint' : 'item'}>
        <span className={part === 'collectionDetail' ? 'text-meta' : 'text-control'}>{t('canvasType.sampleAnswerShort')}</span>
        {['collectionGroup', 'settingsSection', 'sectionGap'].includes(part) && <span className="text-control">{t('canvasType.sampleNext')}</span>}
      </div>
    </div>
    {(part === 'surfaceInset' || part === 'pageInset') && <PreviewMeasure id={rule.id} axis="x" x={0} y={padding + 6} value={value} />}
  </div>;
  }
  default: return rejectPropertyPreview(part);
  }
}
