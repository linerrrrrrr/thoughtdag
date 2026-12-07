import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { BookOpen } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { designRuleValue, markdownPairGeometry, projectionFactor, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';
import { nodeShellMetrics } from '../../lib/node-shell-metrics';
import { canvasTypeVariables } from '../../lib/canvas-typography';
import { NodeOverviewBody } from '../NodeOverview';

interface Props {
  rule: DesignRule;
  context: RuleContext;
  pan: { x: number; y: number };
}

export default function DesignRuleEffect({ rule, context, pan }: Props) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const host = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = host.current!;
    const measure = () => setArea({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const { sample, id } = rule;
  const value = designRuleValue(rule.id, context);
  const density = context.tokens.density;
  const isNodeDimension = id === 'width' || id === 'height';
  const isRuler = id.startsWith('ruler');
  const pairAxis = sample === 'rowGap' ? 'y' : sample === 'columnGap' ? 'x' : undefined;
  const pair = pairAxis && markdownPairGeometry(pairAxis, context);
  const compactInterior = sample === 'compactInterior';
  const fileIdentity = id === 'compactIdentityGap';
  const pairWidth = pair ? (context.width + (pairAxis === 'x' ? Math.abs(pair.nextStart) : 0)) * context.zoom : 0;
  const pairHeight = pair ? (pair.compactHeight + (pairAxis === 'y' ? Math.abs(pair.nextStart) : 0)) * context.zoom : 0;
  const port = id.toLowerCase().includes('port') && (sample === 'hit' || sample === 'size' || id === 'portRadius');
  const boxWidth = (sample === 'width' ? value : designRuleValue('width', context)) / density;
  const boxHeight = (sample === 'height' ? value : designRuleValue('height', context)) / density;
  // Whole-node examples may need a view scale. Standalone rulers and text
  // retain their screen pixel size inside the density-scaled settings panel.
  const largest = { ...context, zoom: 2 };
  // The compact interior is a detail view. Enlarge very small cards enough
  // to see the highlighted part, with the view magnification shown separately.
  const detailMagnification = Math.min(3, Math.max(1, area.width / (2 * boxWidth)));
  const fit = pair && area.width > 0 ? Math.min(1, Math.max(1, area.width - 40) * density / Math.max(1, pairWidth),
    Math.max(1, area.height - 58) * density / Math.max(1, pairHeight)) : compactInterior && area.width > 0 ?
    Math.min(detailMagnification, Math.max(1, area.width - 40) / boxWidth) : isNodeDimension && area.width > 0 ? Math.min(1,
    Math.max(1, area.width - 64) * density / Math.max(1, designRuleValue('width', largest)),
    Math.max(1, area.height - 84) * density / Math.max(1, designRuleValue('height', largest))) : 1;
  const cameraStyle = pair || compactInterior ? { ...canvasTypeVariables(context.settings, context.zoom,
    projectionFactor('compact', context) / (context.zoom * density)),
    '--pair-scale': context.zoom * fit } as CSSProperties : undefined;
  const style = {
    '--sample-value': value / density + 'px',
    '--sample-body': designRuleValue(sample === 'lineHeight' && id.endsWith('Line') ? id.slice(0, -4) : 'body', context) / density + 'px',
    '--sample-port': port ? designRuleValue(id === 'overviewPortHit' || id === 'overviewPort' ? 'overviewPort' : 'port', context) / density + 'px' : undefined,
    '--sample-port-radius': port ? designRuleValue('portRadius', context) / density + 'px' : undefined,
    '--sample-width': boxWidth * fit + 'px',
    '--sample-height': boxHeight * fit + 'px',
    ...(isRuler && {
      '--sample-ruler-offset': designRuleValue('rulerGap', context) / density + 'px',
      '--sample-ruler-length': designRuleValue('rulerTick', context) / density + 'px',
      '--sample-ruler-heading-thickness': designRuleValue('rulerThickness', context) / density + 'px',
      '--sample-ruler-highlight-thickness': designRuleValue('rulerHighlightThickness', context) / density + 'px',
      '--sample-ruler-track': designRuleValue('rulerTrack', context) / density + 'px',
    }),
    '--pair-width': pairWidth * fit / density + 'px',
    '--pair-height': pairHeight * fit / density + 'px',
    '--pair-gap': pair && Math.abs(pair.visibleGap) * fit / density + 'px',
    '--pair-gap-start': pair && Math.min(Math.abs(pair.nextStart), pairAxis === 'x' ? context.width : pair.compactHeight) * context.zoom * fit / density + 'px',
    '--sample-pan-x': pan.x + 'px', '--sample-pan-y': pan.y + 'px',
  } as CSSProperties;
  const inset = sample === 'insetX' || sample === 'insetY' || sample === 'positionX' || sample === 'positionY';
  const hit = sample === 'hit' || sample === 'handle';
  return <div className="rule-effect-world" data-type-surface="rule-effect" data-rule-effect={id} ref={host} style={style}>
    <div className="rule-effect-figure" data-effect-kind={sample} role="img"
      aria-label={fmt(t('canvasType.measured'), { label: rule.label[lang], value: Number(value.toFixed(2)) })}>
      {pair && <div className="rule-pair-bounds" data-rule-sample={id} data-pair-fit={fit}>
        <div className="rule-pair-world" data-type-surface="rule-pair-camera" style={cameraStyle}>
          {(['A', 'B'] as const).map(name => {
            const start = name === 'A' ? -Math.min(0, pair.nextStart) : Math.max(0, pair.nextStart);
            return <div key={name} className="rule-pair-card" data-rule-pair-card={name} data-node-detail-level="compact"
              data-node-overview-surface="compact" data-node-overview-kind="markdown" data-type-surface="canvas-geometry"
              style={{ ...nodeShellMetrics(context.width, context.height), width: context.width,
                left: pairAxis === 'x' ? start : 0, top: pairAxis === 'y' ? start : 0 }}>
              <NodeOverviewBody name={name} compact variant="markdown" showPreview={false} />
            </div>;
          })}
        </div>
        <span aria-hidden="true" className="rule-pair-ruler" data-axis={pairAxis} data-overlap={pair.visibleGap < 0 || undefined} />
      </div>}
      {compactInterior && <div className="rule-compact-bounds" data-rule-sample={id} data-compact-fit={fit}>
        <div className="rule-pair-world" data-type-surface="rule-pair-camera" style={cameraStyle}>
          <div className="rule-compact-card" data-rule-pair-card="" data-node-detail-level="compact"
            data-node-overview-surface="compact" data-node-overview-kind={fileIdentity ? 'file' : 'thought'}
            data-type-surface="canvas-geometry" inert
            style={{ ...nodeShellMetrics(context.width, context.height), width: context.width }}>
            <NodeOverviewBody compact showPreview={false} variant={fileIdentity ? 'file' : 'thought'}
              name={fileIdentity ? t('canvasType.sampleFile') : t('canvasType.previewQuestion')}
              fileTypes={fileIdentity ? ['PDF'] : undefined}
              action={!fileIdentity && <button type="button" tabIndex={-1} className="inline-flex items-center justify-center rounded-control text-ink-muted" aria-label={t('ctx.openPanel')}>
                <BookOpen strokeWidth={1.75} />
              </button>} />
          </div>
        </div>
      </div>}
      {isNodeDimension && <div className="effect-bounds" data-rule-sample={id}>
        <span className={sample === 'width' ? 'effect-ruler-x' : 'effect-ruler-y'} />
      </div>}
      {!isNodeDimension && !isRuler && (sample === 'width' || sample === 'height') && <div className="effect-ruler-track"><i data-rule-sample={id} /></div>}
      {id === 'portRadius' && <div className="effect-square" data-selected-corner data-rule-sample={id} />}
      {sample === 'radius' && id !== 'portRadius' && <div className="effect-corner-box" data-inner={id === 'innerRadius' || undefined}>
        <div className="effect-corner" data-rule-sample={id}><i /></div>
      </div>}
      {inset && <div className="effect-inset" data-coordinate={id.startsWith('world') || undefined}>
        <span className="effect-inset-distance" data-rule-sample={id} /><span className="effect-inset-start" />
      </div>}
      {sample === 'text' && <span className="effect-text" data-rule-sample={id}>{
        id === 'edgeOrder' ? '2' : id === 'edgeLabel' ? t('canvasType.sampleConnection') :
        id === 'frameLabel' ? t('canvasType.sampleFrame') : t('canvasType.previewQuestion')
      }</span>}
      {sample === 'lineHeight' && <div className="effect-lines" data-rule-sample={id}>
        <span>{t('canvasType.previewQuestion')}</span><span>{t('canvasType.sampleAnswerShort')}</span>
      </div>}
      {id.startsWith('grid-') && <div className="effect-grid" data-dotted={id === 'grid-dots' || undefined} data-rule-sample={id} />}
      {isRuler && <div className="effect-ruler-card">
        <div className="effect-ruler-offset" data-rule-sample={id === 'rulerGap' ? id : undefined}>
          <div className="effect-ruler-axis" data-rule-sample={id === 'rulerTrack' ? id : undefined}>
            <i data-ruler-kind="chapter" data-rule-sample={id === 'rulerTick' || id === 'rulerThickness' ? id : undefined} />
            <i data-ruler-kind="section" />
            <i data-ruler-kind="highlight" data-rule-sample={id === 'rulerHighlightThickness' ? id : undefined} />
          </div>
        </div>
      </div>}
      {sample === 'gap' && !id.startsWith('grid-') && id !== 'rulerGap' && <div className="effect-gap"
        data-horizontal={id === 'interface-controlGap' || undefined} data-rule-sample={id}>
        <span>{t('canvasType.sampleFirst')}</span><span>{t('canvasType.sampleNext')}</span>
      </div>}
      {sample === 'stroke' && !isRuler && <div className="effect-stroke" data-rule-sample={id} />}
      {hit && <div className="effect-handle-box" data-port-hit={port || undefined} data-edge-hit={id === 'edgeHit' || undefined}
        data-shape-side-hit={id === 'handleHit' || undefined}>
        <span className="effect-target" data-rule-sample={id}><i /></span>
      </div>}
      {sample === 'size' && <div className="effect-square" data-port={port || undefined} data-rule-sample={id} />}
      {sample === 'baseline' && <div className="effect-baseline" data-rule-sample={id}>
        <span className="text-title font-semibold">{t('canvasType.curveBody')}<i /></span>
        <span className="text-meta">{t('canvasType.currentValue')}<i /></span>
      </div>}
    </div>
    {compactInterior && <span className="effect-scale effect-tier text-meta">{t(fileIdentity ? 'canvasType.compactFileSample' : 'canvasType.compactThoughtSample')}</span>}
    {fit !== 1 && <span className="effect-scale text-meta">{fmt(t('canvasType.sampleScale'), { percent: Number((fit * 100).toPrecision(3)) })}</span>}
    {sample === 'hit' && <span className="effect-scale text-meta">{t('canvasType.hitHint')}</span>}
  </div>;
}
