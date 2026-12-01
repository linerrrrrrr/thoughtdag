import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { fmt, useI18n, useT } from '../../i18n';
import { designRuleValue, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';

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
  const value = rule.evaluate(context);
  const density = context.tokens.density;
  const isNodeDimension = id === 'width' || id === 'height';
  const port = id.toLowerCase().includes('port') && (sample === 'hit' || sample === 'size' || id === 'portRadius');
  const boxWidth = (sample === 'width' ? value : designRuleValue('width', context)) / density;
  const boxHeight = (sample === 'height' ? value : designRuleValue('height', context)) / density;
  // Only object bounds are drawn to fit. Text and smaller dimensional samples
  // are measured in screen pixels even inside a density-scaled settings panel.
  const largest = { ...context, zoom: 2 };
  const fit = isNodeDimension && area.width > 0 ? Math.min(1,
    Math.max(1, area.width - 64) * density / Math.max(1, designRuleValue('width', largest)),
    Math.max(1, area.height - 84) * density / Math.max(1, designRuleValue('height', largest))) : 1;
  const style = {
    '--sample-value': value / density + 'px',
    '--sample-body': designRuleValue(sample === 'lineHeight' && id.endsWith('Line') ? id.slice(0, -4) : 'body', context) / density + 'px',
    '--sample-mark': designRuleValue('handleMark', context) / density + 'px',
    '--sample-port': port ? designRuleValue(id === 'overviewPortHit' || id === 'overviewPort' ? 'overviewPort' : 'port', context) / density + 'px' : undefined,
    '--sample-port-radius': port ? designRuleValue('portRadius', context) / density + 'px' : undefined,
    '--sample-width': boxWidth * fit + 'px',
    '--sample-height': boxHeight * fit + 'px',
    '--sample-pan-x': pan.x + 'px', '--sample-pan-y': pan.y + 'px',
  } as CSSProperties;
  const inset = sample === 'insetX' || sample === 'insetY' || sample === 'positionX' || sample === 'positionY';
  const hit = sample === 'hit' || sample === 'handle';
  return <div className="rule-effect-world" data-type-surface="rule-effect" data-rule-effect={id} ref={host} style={style}>
    <div className="rule-effect-figure" data-effect-kind={sample} role="img"
      aria-label={fmt(t('canvasType.measured'), { label: rule.label[lang], value: Number(value.toFixed(2)) })}>
      {isNodeDimension && <div className="effect-bounds" data-rule-sample={id}>
        <span className={sample === 'width' ? 'effect-ruler-x' : 'effect-ruler-y'} />
      </div>}
      {!isNodeDimension && (sample === 'width' || sample === 'height') && <div className="effect-ruler-track"><i data-rule-sample={id} /></div>}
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
      {id === 'rulerGap' && <div className="effect-ruler-gap" data-rule-sample={id}><i /><span /></div>}
      {sample === 'gap' && !id.startsWith('grid-') && id !== 'rulerGap' && <div className="effect-gap"
        data-horizontal={id === 'interface-controlGap' || undefined} data-rule-sample={id}>
        <span>{t('canvasType.sampleFirst')}</span><span>{t('canvasType.sampleNext')}</span>
      </div>}
      {sample === 'stroke' && <div className="effect-stroke" data-rule-sample={id} />}
      {hit && <div className="effect-handle-box" data-port-hit={port || undefined} data-edge-hit={id === 'edgeHit' || undefined}>
        <span className="effect-target" data-rule-sample={id}><i /></span>
      </div>}
      {sample === 'size' && <div className="effect-square" data-port={port || undefined} data-rule-sample={id} />}
      {sample === 'baseline' && <div className="effect-baseline" data-rule-sample={id}>
        <span className="text-title font-semibold">{t('canvasType.curveBody')}<i /></span>
        <span className="text-meta">{t('canvasType.currentValue')}<i /></span>
      </div>}
    </div>
    {fit < 1 && <span className="effect-scale text-meta">{fmt(t('canvasType.sampleScale'), { percent: Number((fit * 100).toPrecision(2)) })}</span>}
    {sample === 'hit' && <span className="effect-scale text-meta">{t('canvasType.hitHint')}</span>}
  </div>;
}
