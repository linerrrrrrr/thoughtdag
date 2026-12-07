import { useEffect, useEffectEvent, useId, useRef, type CSSProperties } from 'react';
import { LocateFixed, Pause, Play } from 'lucide-react';
import { useI18n, useT } from '../../i18n';
import { defaultRulePreview, designRuleValue, isEdgeRule, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';
import { ruleScene } from '../../lib/design-rule-families';
import DesignRuleEffect from './DesignRuleEffect';
import EdgeRuleDiagram from './EdgeRuleDiagram';
import { screenToUi } from '../../lib/ui-scale';
import './CanvasTypographyPreview.css';

interface Props {
  rule: DesignRule;
  context: RuleContext;
  zoom: number;
  onZoom: (percent: number) => void;
  onSelectRule: (id: string) => void;
  pan: typeof defaultRulePreview.pan;
  onPan: (position: typeof defaultRulePreview.pan) => void;
  playing: boolean;
  onPlayingChange: (value: boolean) => void;
  embedded?: boolean;
}

const minZoom = 4;
const maxZoom = 200;

export default function CanvasTypographyPreview({ rule, context, zoom, onZoom, onSelectRule, pan, onPan, playing, onPlayingChange,
  embedded = false }: Props) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const edge = isEdgeRule(rule.id) ? rule.id : null;
  const zoomId = useId();
  const titleId = useId();
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; origin: typeof pan } | null>(null);
  const factor = zoom / 100;
  const nodeType = ['body', 'summary', 'summaryTitle', 'compact'].includes(rule.id);
  const canvasSpace = ruleScene(rule.family) !== 'interface';
  const gridStep = designRuleValue('grid-dots', context) / context.tokens.density;
  const localSize = (id: string) => designRuleValue(id, context) / (context.tokens.density * factor) + 'px';
  const manualZoom = (percent: number) => {
    onPlayingChange(false);
    onZoom(Math.max(minZoom, Math.min(maxZoom, percent)));
  };
  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.deltaY) return;
    const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.002;
    const next = zoom * 2 ** (-event.deltaY * unit);
    manualZoom(next > zoom ? Math.ceil(next) : Math.floor(next));
  });
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const listener = (event: WheelEvent) => wheel(event);
    element.addEventListener('wheel', listener, { passive: false });
    return () => element.removeEventListener('wheel', listener);
  }, []);

  const currentZoom = useEffectEvent(() => zoom);
  const advance = useEffectEvent((value: number) => onZoom(value));
  useEffect(() => {
    if (!playing) return;
    const start = currentZoom() - minZoom;
    const span = maxZoom - minZoom;
    const startedAt = performance.now();
    let last = currentZoom();
    let frame = requestAnimationFrame(tick);
    function tick(time: number) {
      const phase = (start + (time - startedAt) * 0.04) % (2 * span);
      const value = Math.round(maxZoom - Math.abs(span - phase));
      if (value !== last) advance(value);
      last = value;
      frame = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const playbackLabel = t(playing ? 'canvasType.pause' : 'canvasType.play');
  const previewTitle = t(nodeType ? 'canvasType.previewTitle' : 'canvasType.effectTitle');
  return <section className="type-demo" aria-labelledby={embedded ? undefined : titleId}
    aria-label={embedded ? previewTitle : undefined} data-canvas-typography-preview data-embedded={embedded || undefined}>
    {!embedded && (edge ? <header className="edge-rule-heading">
      <h5 id={titleId} className="text-control font-medium">{rule.label[lang]}</h5>
      <output className="text-title font-semibold" data-edge-reading aria-labelledby={titleId} htmlFor={zoomId} aria-live="off">
        {Number(designRuleValue(rule.id, context).toFixed(2))} px
      </output>
    </header> : <h5 id={titleId} className="text-control font-medium">{previewTitle}</h5>)}
    <div className="type-demo-frame">
      <div ref={stage} className="type-demo-stage" data-canvas-typography-stage data-edge-stage={edge || undefined} data-screen-sample={!canvasSpace || undefined} role="group" tabIndex={0}
        aria-labelledby={embedded ? undefined : titleId} aria-label={embedded ? previewTitle : undefined}
        aria-description={t('canvasType.previewPanHint')}
        style={{ backgroundPosition: `calc(50% + ${pan.x}px) calc(50% + ${pan.y}px)`,
          backgroundSize: `${gridStep}px ${gridStep}px`, '--preview-dot-radius': factor / (2 * context.tokens.density) + 'px' } as CSSProperties}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button, label')) return;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: pan };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          onPan({ x: start.origin.x + screenToUi(event.clientX - start.x), y: start.origin.y + screenToUi(event.clientY - start.y) });
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={event => {
          if (event.target !== event.currentTarget) return;
          const delta = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
          if (!delta) return;
          event.preventDefault();
          onPan({ x: pan.x + delta[0], y: pan.y + delta[1] });
        }}>
        {edge ? <EdgeRuleDiagram selected={edge} context={context} pan={pan} onSelect={onSelectRule} /> : nodeType ? <div className="type-demo-world" data-type-surface="type-preview-camera" style={{
          '--sample-body': localSize('body'),
          '--sample-summary': localSize('summary'),
          '--sample-summary-title': localSize('summaryTitle'),
          '--sample-compact': localSize('compact'),
          '--preview-scale': factor,
          '--preview-pan-x': `${pan.x}px`,
          '--preview-pan-y': `${pan.y}px`,
        } as CSSProperties} data-compact-only={rule.id === 'compact' || undefined}>
          {rule.id === 'compact' ? <div className="type-demo-node" data-canvas-typography-node="compact" data-type-surface="type-preview">
            <span className="type-demo-node-level">{t('detail.compact')}</span>
            <strong data-canvas-typography-sample="compact" data-rule-sample="compact">{t('canvasType.previewQuestion')}</strong>
          </div> : (['body', 'summary'] as const).map(role => <div key={role} className="type-demo-node"
            data-canvas-typography-node={role === 'body' ? 'full' : 'summary'} data-type-surface="type-preview">
            <span className="type-demo-node-level">{t(role === 'body' ? 'detail.full' : 'detail.summary')}</span>
            <strong data-canvas-typography-heading={role} data-rule-sample={role === 'summary' && rule.id === 'summaryTitle' ? rule.id : undefined}>{t('canvasType.previewQuestion')}</strong>
            <p data-canvas-typography-sample={role} data-rule-sample={role === rule.id ? rule.id : undefined}>{t('canvasType.previewAnswer')}</p>
          </div>)}
        </div> : <DesignRuleEffect rule={rule} context={context} pan={pan} />}
      </div>
      {!embedded && <div className="type-demo-controls">
        <button type="button" aria-label={playbackLabel}
          aria-pressed={playing} data-canvas-type-play onClick={() => onPlayingChange(!playing)}>
          {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
        </button>
        <input id={zoomId} type="range" min={minZoom} max={maxZoom} step={1} value={zoom}
          aria-label={t('canvasType.previewZoom')} aria-valuetext={`${zoom}%`} data-canvas-typography-preview-zoom
          onChange={event => manualZoom(event.currentTarget.valueAsNumber)} />
        <output className="text-control font-medium tabular-nums" htmlFor={zoomId} aria-live="off">{zoom}%</output>
        <button type="button" aria-label={t('canvasType.recenter')}
          onClick={() => onPan(defaultRulePreview.pan)}>
          <LocateFixed size={16} aria-hidden="true" />
        </button>
      </div>}
    </div>
  </section>;
}
