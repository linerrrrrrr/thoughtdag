import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { designRules, notePairGeometry, readDesignRuleTokens, type DesignRuleTokens, type NodePairInputs, type RuleContext } from '../../lib/design-rule-catalog';
import { readCanvasLayoutOptions } from '../../lib/canvas-layout-preferences';
import { DEFAULT_CANVAS_TYPOGRAPHY, normalizeCanvasTypography, type CanvasTypography } from '../../lib/canvas-typography';
import { canvasTypographyDraftKey, useCanvasTypographyPreferences } from '../../lib/canvas-typography-preferences';
import { useUiStore } from '../../lib/ui-store';
import CanvasTypographyCurve from './CanvasTypographyCurve';
import CanvasTypographyPreview from './CanvasTypographyPreview';

const clearDraft = () => useUiStore.getState().setDraft(canvasTypographyDraftKey, '');
const sameCurve = (a: CanvasTypography, b: CanvasTypography) =>
  a.bodySize === b.bodySize && a.bodyExponent === b.bodyExponent && a.summaryExponent === b.summaryExponent;
const isDimension = (number: number) => number > 0 && number <= Number.MAX_SAFE_INTEGER;

function readDraft(raw: string | undefined, applied: CanvasTypography) {
  try { return raw ? normalizeCanvasTypography(JSON.parse(raw)) : applied; }
  catch { return applied; }
}

export default function CanvasTypographySettings() {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const titleId = useId();
  const [ruleId, setRuleId] = useState('body');
  const rule = designRules.find(item => item.id === ruleId)!;
  const [example, setExample] = useState({ width: '520', height: '300' });
  const [validSize, setValidSize] = useState({ width: 520, height: 300 });
  const [pair, setPair] = useState<NodePairInputs>(() => {
    const { density, direction, method } = readCanvasLayoutOptions();
    return { placement: method === 'manual' ? 'manual' : 'auto', density, direction };
  });
  const [manualCoordinate, setManualCoordinate] = useState<{ nextX?: string; nextY?: string }>({});
  const section = useRef<HTMLElement>(null);
  const rootMeasure = useRef<HTMLSpanElement>(null);
  const [tokens, setTokens] = useState<DesignRuleTokens | null>(null);
  useLayoutEffect(() => {
    const element = section.current!;
    const measure = () => setTokens(readDesignRuleTokens(element));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element.closest('.settings-page-scroll') ?? element);
    observer.observe(rootMeasure.current!);
    return () => observer.disconnect();
  }, []);
  const [previewZoom, setPreviewZoom] = useState(100);
  const [playing, setPlaying] = useState(false);
  const settings = useCanvasTypographyPreferences(state => state.settings);
  const savedDraft = useUiStore(state => state.drafts[canvasTypographyDraftKey]);
  const draft = useMemo(() => readDraft(savedDraft, settings), [savedDraft, settings]);
  const context: RuleContext | null = tokens && { ...validSize, settings: draft, tokens, pair, zoom: previewZoom / 100 };
  const axis = rule.sample === 'rowGap' ? 'y' : rule.sample === 'columnGap' ? 'x' : undefined;
  const coordinate = axis === 'x' ? 'nextX' : 'nextY';
  const pairGeometry = context && axis ? notePairGeometry(axis, context) : null;
  const dirty = !sameCurve(draft, settings);
  const canReset = dirty || !sameCurve(settings, DEFAULT_CANVAS_TYPOGRAPHY);
  const reading = ['body', 'summary', 'compact'].includes(rule.id);
  const change = (field: keyof CanvasTypography, value: number) => {
    const next = { ...draft, [field]: value };
    useUiStore.getState().setDraft(canvasTypographyDraftKey, sameCurve(next, settings) ? '' : JSON.stringify(next));
  };
  return <section ref={section} className="settings-field-section" aria-labelledby={titleId} data-canvas-typography-settings>
    <h4 id={titleId} className="text-title font-semibold">{t('canvasType.title')}</h4>
    <div className="canvas-type-workspace">
      <div className="rule-settings-fields">
        <span ref={rootMeasure} className="rule-root-measure" aria-hidden="true" />
        <label className="rule-settings-choice">
          <span className="settings-field-title">{t('canvasType.property')}</span>
          <select value={ruleId} data-design-rule-select onChange={event => { setRuleId(event.currentTarget.value); setPlaying(false); }}>
            {(['node', 'world', 'interaction', 'interface', 'settings', 'collection'] as const).map(group => <optgroup key={group} label={t(`canvasType.group.${group}`)}>
              {designRules.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{item.label[lang]}</option>)}
            </optgroup>)}
          </select>
        </label>
        {(['width', 'height'] as const).filter(axis => rule.inputs === 'size' || rule.inputs === axis).map(axis => {
          const valid = isDimension(Number(example[axis]));
          return <label key={axis} className="rule-settings-dimension">
            <span className="settings-field-title">{t(`canvasType.example.${axis}`)}</span>
            <span className="rule-number-input"><input type="number" step="any" min="0" max={Number.MAX_SAFE_INTEGER} value={example[axis]}
              data-rule-input={axis} aria-invalid={!valid} onChange={event => {
                const { value, valueAsNumber } = event.currentTarget;
                setExample(previous => ({ ...previous, [axis]: value }));
                if (isDimension(valueAsNumber)) setValidSize(previous => ({ ...previous, [axis]: valueAsNumber }));
              }} /><span>{t('canvasType.canvasPx')}</span></span>
            {!valid && <span className="text-control text-warm" role="status">{t('canvasType.sizeInvalid')}</span>}
          </label>;
        })}
        {axis && <>
          <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.placement')}</span>
            <select value={pair.placement} data-rule-placement onChange={e => setPair({ ...pair, placement: e.currentTarget.value as NodePairInputs['placement'] })}>
              <option value="auto">{t('canvasType.autoPlacement')}</option>
              <option value="manual">{t('canvasType.manualPlacement')}</option>
            </select>
          </label>
          {pair.placement === 'auto' ? <>
            <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasLayout.direction')}</span>
              <select value={pair.direction} data-rule-direction onChange={e => setPair({ ...pair, direction: e.currentTarget.value as NodePairInputs['direction'] })}>
                {(['vertical', 'horizontal'] as const).map(key => <option key={key} value={key}>{t(`canvasLayout.${key}`)}</option>)}
              </select>
            </label>
            <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasLayout.density')}</span>
              <select value={pair.density} data-rule-layout-density onChange={e => setPair({ ...pair, density: e.currentTarget.value as NodePairInputs['density'] })}>
                {(['compact', 'standard', 'relaxed'] as const).map(key => <option key={key} value={key}>{t(`canvasLayout.${key}`)}</option>)}
              </select>
            </label>
          </> : pairGeometry && <label className="rule-settings-dimension">
            <span className="settings-field-title">{t(axis === 'x' ? 'canvasType.startX' : 'canvasType.startY')}</span>
            <span className="rule-number-input"><input type="number" step="any" min={-Number.MAX_SAFE_INTEGER} max={Number.MAX_SAFE_INTEGER}
              value={manualCoordinate[coordinate] ?? pairGeometry.nextStart} data-rule-coordinate={axis}
              aria-invalid={manualCoordinate[coordinate] === '' || Math.abs(Number(manualCoordinate[coordinate] ?? 0)) > Number.MAX_SAFE_INTEGER}
              onChange={e => {
                const { value, valueAsNumber } = e.currentTarget;
                setManualCoordinate(previous => ({ ...previous, [coordinate]: value }));
                if (Number.isFinite(valueAsNumber) && Math.abs(valueAsNumber) <= Number.MAX_SAFE_INTEGER) {
                  setPair(previous => ({ ...previous, [coordinate]: valueAsNumber }));
                }
              }} /><span>{t('canvasType.canvasPx')}</span></span>
          </label>}
        </>}
      </div>
      {context && <>
        <CanvasTypographyPreview rule={rule} context={context} zoom={previewZoom} onZoom={setPreviewZoom}
          playing={playing} onPlayingChange={setPlaying} />
        <CanvasTypographyCurve rule={rule} context={context} zoom={previewZoom} onChange={change} onSelectRule={setRuleId}
          onZoom={percent => { setPlaying(false); setPreviewZoom(percent); }} />
      </>}
      <div className="rule-function" data-design-rule-function>
        <span className="text-meta text-ink-muted">{t('canvasType.formula')}</span>
        <p>{rule.formula[lang]}</p>
        {pairGeometry && <div className="rule-pair-readout text-control text-ink-muted">
          {pair.placement === 'auto' && <span className="rule-pair-notice">{t('canvasType.layoutGapHint')}</span>}
          <span data-rule-world-gap>{fmt(t('canvasType.savedGap'), { value: Number(pairGeometry.savedGap.toFixed(2)) })}</span>
          <span data-rule-projected-gap>{fmt(t('canvasType.projectedGap'), { value: Number(pairGeometry.projectedGap.toFixed(2)) })}</span>
        </div>}
        {rule.id === 'body' && <span className="rule-formula-values text-control text-ink-muted">
          {fmt(t('canvasType.bodyInputs'), { size: draft.bodySize, exponent: draft.bodyExponent })}
        </span>}
        {(rule.id === 'summary' || rule.id === 'summaryTitle') && <span className="rule-formula-values text-control text-ink-muted">
          {fmt(t('canvasType.summaryInputs'), { exponent: draft.summaryExponent })}
        </span>}
      </div>
    </div>
    {(reading || dirty) && <div className="flex flex-wrap items-center justify-end gap-2">
      <button type="button" disabled={!canReset} data-canvas-typography-reset
        className="flex min-h-8 items-center gap-1.5 rounded-control px-2 py-1 text-control text-ink-muted hover:bg-wash focus-visible:outline-accent disabled:opacity-40"
        onClick={() => { useCanvasTypographyPreferences.getState().reset(); clearDraft(); }}>
        <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />{t('canvasType.reset')}
      </button>
      <button type="button" disabled={!dirty} data-canvas-typography-apply
        className="min-h-8 rounded-control bg-action px-3 py-1 text-control text-white hover:bg-action-strong focus-visible:outline-accent disabled:opacity-40"
        onClick={() => { useCanvasTypographyPreferences.getState().setSettings(draft); clearDraft(); }}>
        {t(reading ? 'format.apply' : 'canvasType.applyReading')}
      </button>
    </div>}
  </section>;
}
