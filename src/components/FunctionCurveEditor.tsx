import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { ChevronDown, LocateFixed, Pause, Play, RotateCcw } from 'lucide-react';
import './FunctionCurveEditor.css';

export interface FunctionCurvePoint {
  x: number;
  y: number;
}

export interface FunctionCurveControlPoint extends FunctionCurvePoint {
  id: string;
  label: string;
  axis: 'x' | 'y' | 'xy';
  xMin: number;
  xMax: number;
  xStep: number;
  yMin: number;
  yMax: number;
  yStep: number;
  parameter?: { kind: 'exponent' | 'threshold'; value: number; min: number; max: number };
}

export interface FunctionCurveDomain {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export type FunctionCurveNudgeCommand =
  | { axis: 'x' | 'y'; direction: -1 | 1; steps: number }
  | { boundary: 'min' | 'max' };

export interface FunctionCurveEditorView {
  expressionText: string;
  error: string | null;
  previewError: string | null;
  previewValue: number;
  formulaOpen: boolean;
  controlPoints: FunctionCurveControlPoint[];
  samples: FunctionCurvePoint[];
  domain: FunctionCurveDomain;
  /** Uses the same units as domain.xMin/xMax and controlPoints[].x. */
  zoom: number;
  dirty: boolean;
  canApply: boolean;
  canRevert: boolean;
  status?: string;
}

export interface FunctionCurveEditorLabels {
  curveTitle: string;
  previewTitle: string;
  graphHint: string;
  pointKeyboardHint: string;
  editFormula: string;
  formulaLabel: string;
  formulaHelp: string;
  emptyExpression: string;
  showingLastValid: string;
  showingDefault: string;
  zoomLabel: string;
  playZoom: string;
  pauseZoom: string;
  resetZoom: string;
  resetFunction: string;
  resetPreview: string;
  revert: string;
  apply: string;
  unsavedChanges: string;
  noChanges: string;
  xAxis: string;
  yAxis: string;
  formatX: (value: number) => string;
  formatY: (value: number) => string;
  formatPoint: (point: FunctionCurvePoint) => string;
}

export interface FunctionCurveEditing {
  onTextChange: (text: string) => void;
  onHandleChange: (id: string, point: FunctionCurvePoint) => void;
  /** Native function parameters (for example exponents) are nudged by the adapter. */
  onHandleNudge: (id: string, command: FunctionCurveNudgeCommand) => void;
  onGestureStart: (id: string) => void;
  onGestureEnd: () => void;
  onGestureCancel: () => void;
  onReset: () => void;
  onRevert: () => void;
  onApply: () => void;
}

export interface PropertyRuleExplanation {
  defaultLabel: string;
  sourceLabel: string;
  expression: string;
}

interface PropertyWorkbenchProps {
  id?: string;
  propertyId: string;
  title: string;
  selector?: ReactNode;
  controls?: ReactNode;
  measurement?: ReactNode;
  view: FunctionCurveEditorView;
  labels: FunctionCurveEditorLabels;
  preview: ReactNode;
  ruleExplanation?: PropertyRuleExplanation;
  footerAction?: ReactNode;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  onRecenterPreview: () => void;
  onResetPreview: () => void;
  canResetPreview: boolean;
  onFormulaOpen: (open: boolean) => void;
  onZoomChange: (zoom: number) => void;
  onPlaybackZoom: (zoom: number) => void;
}

/** Every property uses one workbench. Only source properties own edit commands. */
export type FunctionCurveEditorProps = PropertyWorkbenchProps & (
  | { capability: 'source'; editing: FunctionCurveEditing }
  | { capability: 'derived' | 'rule'; editing?: never }
);

interface PlotGeometry extends FunctionCurveDomain {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface PointerGesture {
  kind: 'point' | 'zoom';
  pointerId: number;
  owner: HTMLElement;
  point?: FunctionCurveControlPoint;
  geometry: PlotGeometry;
  rect: { left: number; top: number; width: number; height: number };
  offsetX: number;
  offsetY: number;
  beforeZoom: number;
  callbacks: {
    editing?: Pick<FunctionCurveEditing, 'onHandleChange' | 'onGestureEnd' | 'onGestureCancel'>;
    onZoomChange: (zoom: number) => void;
  };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const isFinitePoint = (point: FunctionCurvePoint) => Number.isFinite(point.x) && Number.isFinite(point.y);
const plotX = (value: number, plot: PlotGeometry) => plot.left
  + (value - plot.xMin) / (plot.xMax - plot.xMin) * (plot.right - plot.left);
const plotY = (value: number, plot: PlotGeometry) => plot.bottom
  - (value - plot.yMin) / (plot.yMax - plot.yMin) * (plot.bottom - plot.top);

function axisTicks(min: number, max: number) {
  const rough = (max - min) / 4;
  if (!Number.isFinite(rough) || rough <= 0) return [min];
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find(n => n * power >= rough) ?? 10) * power;
  const values = [min];
  for (let value = Math.ceil(min / step) * step; value < max; value += step) {
    if (value > min && values.length < 12) values.push(Number(value.toPrecision(12)));
    else if (values.length >= 12) break;
  }
  values.push(max);
  return [...new Set(values)];
}

/** Keep the domain endpoints without letting a nearby rounded tick cover them. */
function spacedTicks(values: number[], position: (value: number) => number, minimumDistance: number) {
  if (values.length < 2) return values;
  const first = values[0], last = values[values.length - 1];
  const visible = [first];
  for (const value of values.slice(1, -1)) {
    if (Math.abs(position(value) - position(visible[visible.length - 1])) >= minimumDistance
      && Math.abs(position(last) - position(value)) >= minimumDistance) visible.push(value);
  }
  if (Math.abs(position(last) - position(first)) >= minimumDistance) visible.push(last);
  return visible;
}

function composing(event: KeyboardEvent<HTMLElement>, compositionActive: boolean) {
  return compositionActive || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

/**
 * Controlled settings surface: the host owns parsing, the last-valid evaluator,
 * gesture snapshots, draft history, Apply, and persistence. A point gesture
 * emits Start -> Change* -> End, or exactly one Cancel. Preview scrubbing never
 * opens a function-edit transaction. No blur or keyboard shortcut submits.
 *
 * Mount this inside the settings layer's existing useDismissableLayer boundary.
 * The host must keep this complete region (including its action buttons) inside
 * that boundary, and preserve its session when an outside click hides settings.
 * During a pointer gesture this component consumes Escape; other Escape events
 * are left to the shared dismissal stack. It installs no document listeners.
 */
export default function FunctionCurveEditor({
  id,
  propertyId,
  capability,
  title,
  selector,
  controls,
  measurement,
  view,
  labels,
  preview,
  ruleExplanation,
  footerAction,
  editing,
  playing,
  onPlayingChange,
  onRecenterPreview,
  onResetPreview,
  canResetPreview,
  onFormulaOpen,
  onZoomChange,
  onPlaybackZoom,
}: FunctionCurveEditorProps) {
  const generatedId = useId();
  const baseId = id ?? `function-curve-${generatedId}`;
  const headingId = `${baseId}-title`;
  const chartTitleId = `${baseId}-chart-title`;
  const chartHintId = `${baseId}-chart-hint`;
  const keyHintId = `${baseId}-keyboard-hint`;
  const formulaPanelId = `${baseId}-formula-panel`;
  const formulaId = `${baseId}-formula`;
  const formulaHelpId = `${baseId}-formula-help`;
  const errorId = `${baseId}-error`;
  const statusId = `${baseId}-status`;
  const zoomId = `${baseId}-zoom`;
  const clipId = `${baseId}-plot-clip`;
  const chart = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const gesture = useRef<PointerGesture | null>(null);
  const compositionActive = useRef(false);
  const [activePoint, setActivePoint] = useState<string | null>(null);
  const [focusedPoint, setFocusedPoint] = useState<string | null>(null);
  const [hoveredPoint, setHoveredPoint] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 1, height: 1, font: 1 });

  useLayoutEffect(() => {
    const element = chart.current;
    if (!element) return;
    const measure = () => {
      const next = {
        width: Math.max(1, element.clientWidth),
        height: Math.max(1, element.clientHeight),
        font: Number.parseFloat(getComputedStyle(element).fontSize) || 1,
      };
      setSize(previous => previous.width === next.width && previous.height === next.height
        && previous.font === next.font ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Releasing capture can synchronously dispatch lostpointercapture. Clear the
  // ref first so an already ended/cancelled transaction cannot settle twice.
  const settleGesture = useCallback((cancel: boolean, updateUi = true) => {
    const active = gesture.current;
    if (!active) return;
    gesture.current = null;
    if (updateUi) setActivePoint(null);
    try {
      if (active.owner.hasPointerCapture(active.pointerId)) active.owner.releasePointerCapture(active.pointerId);
    } catch { /* The owner may already be detached during host dismissal. */ }
    if (active.kind === 'point') {
      if (cancel) active.callbacks.editing?.onGestureCancel();
      else active.callbacks.editing?.onGestureEnd();
    } else if (cancel) {
      active.callbacks.onZoomChange(active.beforeZoom);
    }
  }, []);

  // The captured callbacks belong to the gesture's original property/session.
  // The host should key this component by rule id when switching properties.
  useEffect(() => () => settleGesture(true, false), [settleGesture]);
  useLayoutEffect(() => {
    const active = gesture.current;
    if (active?.kind === 'point' && !view.controlPoints.some(point => point.id === active.point?.id)) {
      queueMicrotask(() => { if (gesture.current === active) settleGesture(true); });
    }
  }, [view.controlPoints, settleGesture]);

  const validDomain = Number.isFinite(view.domain.xMin) && Number.isFinite(view.domain.xMax)
    && Number.isFinite(view.domain.yMin) && Number.isFinite(view.domain.yMax)
    && view.domain.xMax > view.domain.xMin && view.domain.yMax > view.domain.yMin;
  const domain: FunctionCurveDomain = validDomain ? view.domain
    : { xMin: 0, xMax: 1, yMin: 0, yMax: 1 };
  const candidateYTicks = useMemo(() => axisTicks(domain.yMin, domain.yMax), [domain.yMin, domain.yMax]);
  const maxLabelLength = Math.max(...candidateYTicks.map(value => labels.formatY(value).length));
  const plot: PlotGeometry = {
    ...domain,
    width: size.width,
    height: size.height,
    left: Math.min(size.width * .38, Math.max(size.font * 2.8, maxLabelLength * size.font * .55)),
    right: Math.max(size.width * .62, size.width - size.font * 1.5),
    top: size.font * 1.8,
    bottom: Math.max(size.font * 2.8, size.height - size.font * 2.8),
  };
  const yTicks = spacedTicks(candidateYTicks, value => plotY(value, plot), size.font * 1.4);
  const xTicks = axisTicks(domain.xMin, domain.xMax).filter((value, index, values) => index === 0
    || index === values.length - 1 || plotX(value, plot) - plotX(values[index - 1], plot) > size.font * 2.5);
  const points = editing ? view.controlPoints.filter(isFinitePoint) : [];
  const path = view.samples.map((point, index, points) => isFinitePoint(point)
    ? `${index && isFinitePoint(points[index - 1]) ? 'L' : 'M'}${plotX(point.x, plot)} ${plotY(point.y, plot)}`
    : '').join(' ');
  const canInteract = validDomain && size.width > size.font * 10 && size.height > size.font * 6;
  const chartZoom = Number.isFinite(view.zoom) ? clamp(view.zoom, domain.xMin, domain.xMax) : domain.xMin;
  const zoomStep = (domain.xMax - domain.xMin) / 196;

  // Playback belongs to this shared workbench, never to a preview specimen.
  // Effect events keep the active property/session current without restarting
  // the animation whenever its zoom causes a render.
  const currentZoom = useEffectEvent(() => chartZoom);
  const advancePlayback = useEffectEvent((zoom: number) => onPlaybackZoom(zoom));
  useEffect(() => {
    if (!playing || !validDomain) return;
    const span = domain.xMax - domain.xMin;
    const start = currentZoom() - domain.xMin;
    const startedAt = performance.now();
    let last = currentZoom();
    let frame = requestAnimationFrame(tick);
    function tick(time: number) {
      const phase = (start + (time - startedAt) * span / 4900) % (2 * span);
      const next = clamp(Math.round((domain.xMax - Math.abs(span - phase)) / zoomStep) * zoomStep,
        domain.xMin, domain.xMax);
      if (next !== last) advancePlayback(next);
      last = next;
      frame = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(frame);
  }, [playing, validDomain, domain.xMin, domain.xMax, zoomStep]);

  function relativePosition(event: PointerEvent<HTMLElement>, active: PointerGesture) {
    return {
      x: (event.clientX - active.rect.left) * active.geometry.width / active.rect.width,
      y: (event.clientY - active.rect.top) * active.geometry.height / active.rect.height,
    };
  }

  function movePointer(event: PointerEvent<HTMLElement>) {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const position = relativePosition(event, active);
    const frozen = active.geometry;
    const x = frozen.xMin + (position.x - active.offsetX - frozen.left)
      / (frozen.right - frozen.left) * (frozen.xMax - frozen.xMin);
    if (active.kind === 'zoom') {
      active.callbacks.onZoomChange(clamp(x, frozen.xMin, frozen.xMax));
      return;
    }
    const point = active.point!;
    const y = frozen.yMin + (frozen.bottom - position.y + active.offsetY)
      / (frozen.bottom - frozen.top) * (frozen.yMax - frozen.yMin);
    const next = {
      x: point.axis === 'y' ? point.x : clamp(x, point.xMin, point.xMax),
      y: point.axis === 'x' ? point.y : clamp(y, point.yMin, point.yMax),
    };
    active.callbacks.editing?.onHandleChange(point.id, next);
  }

  function startPointer(event: PointerEvent<HTMLElement>, point?: FunctionCurveControlPoint) {
    if (event.button !== 0 || !event.isPrimary || gesture.current || !canInteract) return;
    if (point && !editing) return;
    if (point && view.error) {
      event.preventDefault();
      event.stopPropagation();
      onFormulaOpen(true);
      queueMicrotask(() => textarea.current?.focus({ preventScroll: true }));
      return;
    }
    const element = chart.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    event.stopPropagation();
    const owner = event.currentTarget;
    owner.focus({ preventScroll: true });
    const active: PointerGesture = {
      kind: point ? 'point' : 'zoom',
      pointerId: event.pointerId,
      owner,
      point: point ? { ...point } : undefined,
      geometry: { ...plot },
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      offsetX: 0,
      offsetY: 0,
      beforeZoom: view.zoom,
      callbacks: { editing, onZoomChange },
    };
    const position = relativePosition(event, active);
    if (point) {
      active.offsetX = position.x - plotX(point.x, plot);
      active.offsetY = position.y - plotY(point.y, plot);
    }
    gesture.current = active;
    try {
      owner.setPointerCapture(event.pointerId);
    } catch {
      gesture.current = null;
      return;
    }
    if (point) {
      setActivePoint(point.id);
      editing?.onGestureStart(point.id);
      onZoomChange(point.x);
    } else {
      setActivePoint('preview-zoom');
      movePointer(event);
    }
  }

  function finishPointer(event: PointerEvent<HTMLElement>, cancel: boolean) {
    if (gesture.current?.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    if (!cancel) movePointer(event);
    settleGesture(cancel);
  }

  function cancelLostCapture(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.pointerId === event.pointerId) settleGesture(true);
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>, point: FunctionCurveControlPoint) {
    if (!editing || composing(event, compositionActive.current) || gesture.current || !canInteract) return;
    const key = event.key;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (view.error) {
      onFormulaOpen(true);
      queueMicrotask(() => textarea.current?.focus({ preventScroll: true }));
      return;
    }
    const axis = key === 'ArrowLeft' || key === 'ArrowRight' ? 'x' : 'y';
    const multiplier = !event.shiftKey ? 1 : point.parameter?.kind === 'exponent' ? 2 : point.axis === 'x' ? 5 : 10;
    const positive = key === 'ArrowUp' || key === 'ArrowRight';
    const bound = key === 'Home' ? 'min' : key === 'End' ? 'max' : null;
    if (!bound && point.axis !== 'xy' && point.axis !== axis) return;
    const command: FunctionCurveNudgeCommand = bound ? { boundary: bound } : { axis, direction: positive ? 1 : -1, steps: multiplier };
    editing.onGestureStart(point.id);
    editing.onHandleNudge(point.id, command);
    editing.onGestureEnd();
  }

  function editorKey(event: KeyboardEvent<HTMLElement>) {
    if (composing(event, compositionActive.current)) {
      if (event.key === 'Enter' || event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && gesture.current) {
      event.preventDefault();
      event.stopPropagation();
      settleGesture(true);
    }
  }

  const focusOrHover = activePoint ?? focusedPoint ?? hoveredPoint;
  const status = view.status || (view.dirty ? labels.unsavedChanges : labels.noChanges);
  const formulaOpen = view.formulaOpen;
  const error = view.error || view.previewError;

  return <section id={baseId} className="function-curve-editor" aria-labelledby={headingId}
    data-property-detail={propertyId} data-property-capability={capability}
    data-function-curve-editor={editing ? '' : undefined} data-editing={!!activePoint || undefined} onKeyDownCapture={editorKey}>
    <header className="function-curve-editor__heading" data-property-part="header">
      <h3 id={headingId} className={selector ? 'function-curve-editor__visually-hidden' : undefined}>{title}</h3>
      {selector}
      <button type="button" className="function-curve-editor__quiet" data-rule-reset={propertyId}
        disabled={(!canResetPreview && !playing) || !!activePoint} onClick={() => { onPlayingChange(false); onResetPreview(); }}>
        <RotateCcw aria-hidden="true" />{labels.resetPreview}
      </button>
    </header>

    <div className="function-curve-editor__context" data-property-part="context-fields">
      {controls}
      {measurement}
    </div>

    <div className="function-curve-editor__workbench" data-property-part="workbench">
        <h4 className="function-curve-editor__preview-heading">
          {labels.previewTitle}
          <output className="function-preview-value" data-property-value data-function-value={editing ? '' : undefined}
            aria-live="off">{labels.formatY(view.previewValue)}</output>
        </h4>
        <div className="function-curve-editor__preview" data-property-part="preview">{preview}</div>
      <div className="function-curve-editor__chart-heading">
        <h4 id={chartTitleId}>{labels.curveTitle}</h4>
        <p id={chartHintId}>{labels.graphHint}</p>
      </div>
      <div ref={chart} className="function-curve-editor__plot" role="group" aria-labelledby={chartTitleId}
        aria-describedby={`${chartHintId} ${keyHintId}`} tabIndex={0} data-cursor="resize-width"
        aria-keyshortcuts="ArrowLeft ArrowRight Home End"
        data-property-part="chart"
        onPointerDown={event => startPointer(event)} onPointerMove={movePointer}
        onPointerUp={event => finishPointer(event, false)} onPointerCancel={event => finishPointer(event, true)}
        onLostPointerCapture={cancelLostCapture}
        onKeyDown={event => {
          if (event.target !== event.currentTarget || composing(event, compositionActive.current)
            || gesture.current || !canInteract) return;
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          const amount = zoomStep * (event.shiftKey ? 10 : 1);
          onZoomChange(event.key === 'Home' ? domain.xMin : event.key === 'End' ? domain.xMax
            : clamp(chartZoom + (event.key === 'ArrowRight' ? amount : -amount), domain.xMin, domain.xMax));
        }}>
        <svg width="100%" height="100%" viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true">
          <defs><clipPath id={clipId}>
            <rect x={plot.left} y={plot.top} width={Math.max(0, plot.right - plot.left)} height={Math.max(0, plot.bottom - plot.top)} />
          </clipPath></defs>
          <g className="function-curve-editor__grid">
            {yTicks.map(value => <g key={value}>
              <line x1={plot.left} x2={plot.right} y1={plotY(value, plot)} y2={plotY(value, plot)} />
              <text x={plot.left - size.font * .5} y={plotY(value, plot)} textAnchor="end" dominantBaseline="central"
                data-property-y-label>{labels.formatY(value)}</text>
            </g>)}
            {xTicks.map((value, index) => <text key={value} x={plotX(value, plot)} y={plot.bottom + size.font * 1.35}
              textAnchor={index === 0 ? 'start' : index === xTicks.length - 1 ? 'end' : 'middle'}>{labels.formatX(value)}</text>)}
            <text x={plot.left} y={size.font}>{labels.yAxis}</text>
            <text x={plot.right} y={size.height - size.font * .35} textAnchor="end">{labels.xAxis}</text>
          </g>
          <g clipPath={`url(#${clipId})`}>
            <line className="function-curve-editor__guide" x1={plotX(chartZoom, plot)} x2={plotX(chartZoom, plot)} y1={plot.top} y2={plot.bottom} />
            <path className="function-curve-editor__line" d={path} />
          </g>
        </svg>
        {canInteract && points.map(point => {
          const horizontal = point.axis === 'x';
          const twoAxes = point.axis === 'xy';
          const showValue = focusOrHover === point.id || (!focusOrHover && points.length <= 3);
          const parameterText = point.parameter ? String(Number(point.parameter.value.toFixed(3)))
            : horizontal ? labels.formatX(point.x) : labels.formatPoint(point);
          const px = plotX(point.x, plot), py = plotY(point.y, plot);
          const style: CSSProperties = { left: px, top: py };
          return <div className="function-curve-editor__point-group" key={point.id}>
            <button type="button" className="function-curve-editor__point" style={style}
              role={twoAxes ? undefined : 'slider'}
              aria-label={twoAxes ? `${point.label}: ${labels.formatPoint(point)}` : point.label}
              aria-orientation={twoAxes ? undefined : horizontal ? 'horizontal' : 'vertical'}
              aria-valuemin={twoAxes ? undefined : point.parameter?.min ?? (horizontal ? point.xMin : point.yMin)}
              aria-valuemax={twoAxes ? undefined : point.parameter?.max ?? (horizontal ? point.xMax : point.yMax)}
              aria-valuenow={twoAxes ? undefined : point.parameter?.value ?? (horizontal ? point.x : point.y)}
              aria-valuetext={twoAxes ? undefined : parameterText}
              aria-describedby={`${keyHintId}${view.error ? ` ${errorId}` : ''}`}
              aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End"
              aria-disabled={!!view.error || undefined}
              data-function-point={point.id} data-active={activePoint === point.id || undefined}
              data-cursor={view.error ? 'neutral' : activePoint === point.id && twoAxes ? 'dragging'
                : horizontal ? 'resize-width' : twoAxes ? 'draggable' : 'resize-height'}
              onPointerDown={event => startPointer(event, point)} onKeyDown={event => handleKey(event, point)}
              onFocus={() => setFocusedPoint(point.id)} onBlur={() => setFocusedPoint(null)}
              onPointerEnter={() => setHoveredPoint(point.id)} onPointerLeave={() => setHoveredPoint(null)} />
            {showValue && <span className="function-curve-editor__point-value" aria-hidden="true"
              style={{ left: clamp(px, size.font * 4, size.width - size.font * 4), top: py < size.font * 3.4 ? py + size.font * 1.4 : py - size.font * 2.3 }}>
              {parameterText}
            </span>}
          </div>;
        })}
      </div>

      <div className="function-curve-editor__zoom" data-property-part="zoom">
        <label htmlFor={zoomId}>{labels.zoomLabel}</label>
        <div>
          <button type="button" className="function-curve-editor__quiet function-curve-editor__icon"
            aria-label={playing ? labels.pauseZoom : labels.playZoom} aria-pressed={playing}
            data-property-play data-function-play={editing ? '' : undefined}
            disabled={!!activePoint} onClick={() => onPlayingChange(!playing)}>
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          </button>
          <input id={zoomId} type="range" min={domain.xMin} max={domain.xMax} step={zoomStep}
            value={chartZoom} data-property-zoom disabled={!validDomain || !!activePoint} aria-valuetext={labels.formatX(chartZoom)}
            onChange={event => onZoomChange(event.currentTarget.valueAsNumber)} />
          <output htmlFor={zoomId}>{labels.formatX(chartZoom)}</output>
          <button type="button" className="function-curve-editor__quiet function-curve-editor__icon"
            aria-label={labels.resetZoom} disabled={!!activePoint || !validDomain}
            onClick={() => { onRecenterPreview(); onZoomChange(clamp(1, domain.xMin, domain.xMax)); }}>
            <LocateFixed aria-hidden="true" />
          </button>
        </div>
      </div>

      <button type="button" className="function-curve-editor__formula-toggle" aria-expanded={formulaOpen}
        data-property-part="formula-toggle" aria-controls={formulaPanelId}
        disabled={!!activePoint} onClick={() => onFormulaOpen(!formulaOpen)}>
        <span><strong>{labels.editFormula}</strong>
          {!formulaOpen && <code>{ruleExplanation
            ? `${ruleExplanation.sourceLabel}: ${ruleExplanation.expression}` : view.expressionText || labels.emptyExpression}</code>}
        </span>
        <ChevronDown aria-hidden="true" />
      </button>

      <div id={formulaPanelId} className="function-curve-editor__formula-panel" data-property-part="formula" hidden={!formulaOpen}>
        {ruleExplanation && <p className="editor-hint" data-property-default-rule>{ruleExplanation.defaultLabel}</p>}
        {editing ? <>
          <label htmlFor={formulaId} className="function-curve-editor__visually-hidden">{labels.formulaLabel}</label>
          <textarea ref={textarea} id={formulaId} rows={2} value={view.expressionText}
          data-editor="body" data-editor-border="line" spellCheck={false} autoCapitalize="off" autoComplete="off"
          aria-invalid={!!view.error} aria-errormessage={view.error ? errorId : undefined}
          aria-describedby={`${formulaHelpId}${view.error ? ` ${errorId}` : ''}`} disabled={!!activePoint}
          onChange={event => editing.onTextChange(event.currentTarget.value)}
          onCompositionStart={() => { compositionActive.current = true; }}
          onCompositionEnd={() => { compositionActive.current = false; }}
          onKeyDown={event => {
            if (composing(event, compositionActive.current)) {
              if (event.key === 'Enter' || event.key === 'Escape') event.stopPropagation();
              return;
            }
            // Enter, including Ctrl/Cmd+Enter, stays inside the text editor.
            // The sole commit path is the explicitly focused Apply button.
            if (event.key === 'Enter') event.stopPropagation();
          }} />
        </> : <p className="function-curve-editor__rule-description" data-property-rule-description>{view.expressionText}</p>}
        <p id={formulaHelpId} className="editor-hint">{labels.formulaHelp}</p>
        {ruleExplanation && <>
          <p className="editor-hint">{ruleExplanation.sourceLabel}</p>
          <code className="function-curve-editor__source-expression" data-property-source-expression>{ruleExplanation.expression}</code>
        </>}
      </div>
    </div>

    <p id={keyHintId} className="function-curve-editor__visually-hidden">{labels.pointKeyboardHint}</p>
    <footer className="function-curve-editor__footer" data-property-part="footer">
      <div className="function-curve-editor__feedback">
        <p id={errorId} className="editor-error" role="alert" hidden={!error}>
          {error}{error && ` ${view.previewError ? labels.showingDefault : labels.showingLastValid}`}
        </p>
        <p id={statusId} className="editor-hint" role="status" aria-live="polite">{status}</p>
      </div>
      <div className="editor-actions">
        {editing ? <>
          <button type="button" className="function-curve-editor__quiet" onClick={editing.onReset}
            data-function-reset disabled={!!activePoint}>{labels.resetFunction}</button>
          <div data-action-pair>
            <button type="button" data-editor-action="cancel" disabled={!view.canRevert || !!activePoint} onClick={editing.onRevert}>{labels.revert}</button>
            <button type="button" data-editor-action="save" disabled={!view.canApply || !!activePoint} onClick={editing.onApply}>{labels.apply}</button>
          </div>
        </> : footerAction}
      </div>
    </footer>
  </section>;
}
