import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { defaultRulePreview, designRuleById, designRules, edgePlateau, markdownPairGeometry, projectionFactor, readDesignRuleTokens, type DesignRule, type DesignRuleTokens, type NodePairInputs, type RuleContext } from '../../lib/design-rule-catalog';
import { ruleFamilies, ruleScene, type RuleFamily, type RuleScene } from '../../lib/design-rule-families';
import { typeRoles } from '../../lib/design-rule-tokens';
import { readCanvasLayoutOptions } from '../../lib/canvas-layout-preferences';
import { DEFAULT_CANVAS_TYPOGRAPHY, normalizeCanvasTypography, overviewLayoutScale, type CanvasTypography } from '../../lib/canvas-typography';
import { canvasTypographyDraftKey, useCanvasTypographyPreferences } from '../../lib/canvas-typography-preferences';
import { useUiStore } from '../../lib/ui-store';
import CanvasTypographyCurve from './CanvasTypographyCurve';
import CanvasLayoutChoices from '../CanvasLayoutChoices';
import CanvasTypographyPreview from './CanvasTypographyPreview';
import DesignRuleOverview from './DesignRuleOverview';

const clearDraft = () => useUiStore.getState().setDraft(canvasTypographyDraftKey, '');
const sameCurve = (a: CanvasTypography, b: CanvasTypography) =>
  a.bodySize === b.bodySize && a.bodyExponent === b.bodyExponent && a.summaryExponent === b.summaryExponent;
const isDimension = (number: number) => number > 0 && number <= Number.MAX_SAFE_INTEGER;
const dimensions = ['width', 'height'] as const;
const dimensionInput = (value: number) => ({ text: String(value), value });
const defaultSize = { width: dimensionInput(defaultRulePreview.width), height: dimensionInput(defaultRulePreview.height) };
const preferenceFields = { reading: ['bodySize', 'bodyExponent'], summary: ['summaryExponent'], preview: [] } as const;

function writeDraft(draft: CanvasTypography, applied: CanvasTypography) {
  useUiStore.getState().setDraft(canvasTypographyDraftKey, sameCurve(draft, applied) ? '' : JSON.stringify(draft));
}

function readDraft(raw: string | undefined, applied: CanvasTypography) {
  try { return raw ? normalizeCanvasTypography(JSON.parse(raw)) : applied; }
  catch { return applied; }
}

function RulePropertyFields({ rule, onSelect }: { rule: DesignRule; onSelect: (id: string) => void }) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const members = designRules.filter(item => item.family === rule.family);
  const selected = rule.typeMetric;
  if (selected) return <>
    <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.typeRole')}</span>
      <select value={rule.id} data-rule-role onChange={event => onSelect(event.currentTarget.value)}>
        {members.map(item => item.typeMetric?.metric === selected.metric && <option key={item.id} value={item.id}
          data-role={item.typeMetric.role}>{typeRoles[item.typeMetric.role][lang === 'zh' ? 0 : 1]}</option>)}
      </select>
    </label>
    <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.measure')}</span>
      <select value={rule.id} data-rule-metric onChange={event => onSelect(event.currentTarget.value)}>
        {members.map(item => item.typeMetric?.role === selected.role && <option key={item.id} value={item.id}>
          {t(`canvasType.metric.${item.typeMetric.metric}`)}</option>)}
      </select>
    </label>
  </>;
  if (members.length === 1 || rule.family === 'edges') return null;
  if (members.length <= 3) return <CanvasLayoutChoices data-rule-choices="" label={t('canvasType.property')} value={rule.id}
    choices={members.map(item => ({ value: item.id, label: item.label[lang] }))} onChange={onSelect} />;
  const onlyField = !rule.inputs && !rule.projection && rule.sample !== 'rowGap' && rule.sample !== 'columnGap';
  return <label className={onlyField ? 'settings-field-row rule-settings-row' : 'rule-settings-choice'}><span className="settings-field-title">{t('canvasType.property')}</span>
    <select value={rule.id} data-rule-property onChange={event => onSelect(event.currentTarget.value)}>
      {members.map(item => <option key={item.id} value={item.id}>{item.label[lang]}</option>)}
    </select>
  </label>;
}

const displayNumber = (n: number) => Number(n.toFixed(4));

function RuleProjectionReadout({ rule, context }: { rule: DesignRule; context: RuleContext }) {
  const t = useT();
  const model = rule.projection;
  if (!model) return null;
  const base = displayNumber(model.base(context));
  const factor = displayNumber(projectionFactor(model.space, context));
  const result = displayNumber(rule.evaluate(context));
  const sign = displayNumber(base * factor) === result ? '=' : '≈';
  return <div className="rule-projection" role="group" aria-label={t('canvasType.formula')} data-rule-projection={model.space}>
    <dl><dt>{t('canvasType.sourceLength')}</dt><dd>{base} px</dd></dl>
    <span aria-hidden="true">×</span>
    <dl data-factor><dt>{t(`canvasType.factor.${model.space}`)}</dt><dd>{factor}</dd></dl>
    <span aria-hidden="true">{sign}</span>
    <dl><dt>{t('canvasType.screenLength')}</dt><dd>{result} px</dd></dl>
  </div>;
}

export default function CanvasTypographySettings() {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const titleId = useId();
  const [scene, setScene] = useState<RuleScene>('node');
  const [rule, setRule] = useState<DesignRule | null>(null);
  const nextFocus = useRef<'heading' | RuleFamily | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const [example, setExample] = useState(defaultSize);
  const [defaultPair] = useState<NodePairInputs>(() => {
    const { density, direction, method } = readCanvasLayoutOptions();
    return { placement: method === 'manual' ? 'manual' : 'auto', density, direction };
  });
  const [pair, setPair] = useState(defaultPair);
  const [manualCoordinate, setManualCoordinate] = useState<{ nextX?: string; nextY?: string }>({});
  const section = useRef<HTMLElement>(null);
  const rootMeasure = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = nextFocus.current;
    if (!target) return;
    const element = target === 'heading' ? detailHeading.current : section.current?.querySelector<HTMLElement>(`[data-rule-family="${target}"]`);
    element?.focus();
    nextFocus.current = null;
  }, [rule?.family]);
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
  const [previewZoom, setPreviewZoom] = useState(defaultRulePreview.zoomPercent);
  const [pan, setPan] = useState(defaultRulePreview.pan);
  const [playing, setPlaying] = useState(false);
  const settings = useCanvasTypographyPreferences(state => state.settings);
  const savedDraft = useUiStore(state => state.drafts[canvasTypographyDraftKey]);
  const draft = useMemo(() => readDraft(savedDraft, settings), [savedDraft, settings]);
  const context: RuleContext | null = tokens && { width: example.width.value, height: example.height.value, settings: draft, tokens, pair, zoom: previewZoom / 100 };
  const plateau = rule && context && edgePlateau(rule, context);
  const axis = rule?.sample === 'rowGap' ? 'y' : rule?.sample === 'columnGap' ? 'x' : undefined;
  const coordinate = axis === 'x' ? 'nextX' : 'nextY';
  const pairGeometry = context && axis ? markdownPairGeometry(axis, context) : null;
  const dirty = !sameCurve(draft, settings);
  const canReset = dirty || !sameCurve(settings, DEFAULT_CANVAS_TYPOGRAPHY);
  const scope = rule?.typographySource ?? 'preview';
  const resetHint = rule ? fmt(t(`canvasType.resetHint.${scope}`), { property: rule.label[lang] }) : undefined;
  const fields = preferenceFields[scope];
  const sampleDimensions = dimensions.filter(key => rule?.inputs === 'size' || rule?.inputs === key);
  const pairChanged = axis && (pair.placement !== defaultPair.placement || pair.density !== defaultPair.density ||
    pair.direction !== defaultPair.direction || manualCoordinate[coordinate] !== undefined);
  const canResetRule = playing || previewZoom !== defaultRulePreview.zoomPercent || pan.x !== 0 || pan.y !== 0 || pairChanged ||
    sampleDimensions.some(key => example[key].text !== defaultSize[key].text) ||
    fields.some(key => settings[key] !== DEFAULT_CANVAS_TYPOGRAPHY[key] || draft[key] !== DEFAULT_CANVAS_TYPOGRAPHY[key]);
  const reading = rule && ['body', 'summary', 'compact'].includes(rule.id);
  const selectRule = (id: string) => { setRule(designRuleById(id)); setPlaying(false); };
  const openFamily = (family: RuleFamily) => {
    nextFocus.current = 'heading';
    selectRule(designRules.find(item => item.family === family)!.id);
  };
  const backToOverview = () => {
    if (!rule) return;
    nextFocus.current = rule.family;
    setScene(ruleScene(rule.family));
    setPlaying(false);
    setPan(defaultRulePreview.pan);
    setRule(null);
  };
  const change = (field: keyof CanvasTypography, value: number) => {
    writeDraft({ ...draft, [field]: value }, settings);
  };
  const restoreRule = () => {
    setPlaying(false);
    setPreviewZoom(defaultRulePreview.zoomPercent);
    setPan(defaultRulePreview.pan);
    if (sampleDimensions.length) {
      const next = { ...example };
      for (const key of sampleDimensions) next[key] = defaultSize[key];
      setExample(next);
    }
    if (axis) {
      setPair({ ...pair, ...defaultPair, [coordinate]: undefined });
      setManualCoordinate({ ...manualCoordinate, [coordinate]: undefined });
    }
    if (fields.length) {
      const applied = { ...settings };
      const pending = { ...draft };
      for (const key of fields) {
        applied[key] = DEFAULT_CANVAS_TYPOGRAPHY[key];
        pending[key] = DEFAULT_CANVAS_TYPOGRAPHY[key];
      }
      if (!sameCurve(applied, settings)) useCanvasTypographyPreferences.getState().setSettings(applied);
      writeDraft(pending, applied);
    }
  };
  return <section ref={section} className="settings-field-section" aria-labelledby={titleId} data-canvas-typography-settings>
    {!rule ? <>
    <h4 id={titleId} className="text-title font-semibold">{t('canvasType.title')}</h4>
    <DesignRuleOverview scene={scene} onScene={setScene} onOpen={openFamily} />
    </> : <>
    <div className="rule-detail-heading">
      <h4 id={titleId} ref={detailHeading} tabIndex={-1} className="text-title font-semibold" data-rule-detail={rule.family}>
        {ruleFamilies[rule.family].label[lang]}
      </h4>
      <button type="button" className="rule-detail-back" data-rule-back onClick={backToOverview}>
        <ArrowLeft size={15} aria-hidden="true" />{fmt(t('canvasType.backToScene'), { scene: t(`canvasType.scene.${ruleScene(rule.family)}`) })}
      </button>
      <button type="button" data-rule-reset={rule.id} disabled={!canResetRule} aria-describedby={titleId + '-reset'}
        aria-label={t('canvasType.resetProperty')} data-tooltip={t('canvasType.resetProperty')} data-tooltip-icon-only
        className="ms-auto flex min-h-8 items-center gap-1.5 rounded-control border border-line px-2 py-1 text-control text-ink-muted enabled:hover:bg-wash focus-visible:outline-accent disabled:opacity-70"
        onClick={restoreRule}>
        <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" /><span>{t('canvasType.resetProperty')}</span>
      </button>
    </div>
    <p id={titleId + '-reset'} className="settings-field-hint">{resetHint}</p>
    <div className="canvas-type-workspace" data-edge-workspace={rule.family === 'edges' || undefined}>
      <div className="rule-settings-fields">
        <RulePropertyFields rule={rule} onSelect={selectRule} />
        {sampleDimensions.map(axis => {
          const valid = isDimension(Number(example[axis].text));
          return <label key={axis} className="rule-settings-dimension">
            <span className="settings-field-title">{t(`canvasType.example.${axis}`)}</span>
            <span className="rule-number-input"><input type="number" step="any" min="0" max={Number.MAX_SAFE_INTEGER} value={example[axis].text}
              data-rule-input={axis} aria-invalid={!valid} onChange={event => {
                const { value, valueAsNumber } = event.currentTarget;
                setExample(previous => ({ ...previous, [axis]: { text: value, value: isDimension(valueAsNumber) ? valueAsNumber : previous[axis].value } }));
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
        {context && <RuleProjectionReadout rule={rule} context={context} />}
      </div>
      {context && <>
        <CanvasTypographyPreview rule={rule} context={context} zoom={previewZoom} onZoom={setPreviewZoom} onSelectRule={selectRule}
          pan={pan} onPan={setPan} playing={playing} onPlayingChange={setPlaying} />
        <CanvasTypographyCurve rule={rule} context={context} zoom={previewZoom} onChange={change} onSelectRule={selectRule}
          onZoom={percent => { setPlaying(false); setPreviewZoom(percent); }} />
      </>}
      <div className="rule-function" data-design-rule-function={rule.id}>
        <span className="text-meta text-ink-muted">{t('canvasType.formula')}</span>
        <p>{rule.formula[lang]}</p>
        {rule.family === 'compactLayout' && context && <span className="rule-formula-values text-control text-ink-muted">
          {fmt(t('canvasType.compactSpacing'), { value: displayNumber(overviewLayoutScale(context.zoom)) })}
        </span>}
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
        <details key={rule.family} className="rule-proof">
          <summary>{t('canvasType.derivation')}</summary>
          {plateau && <p><code dir="ltr">s(z) = {displayNumber(plateau.size)} × {plateau.side === 'below' ? 'max' : 'min'}(1, z / {plateau.zoom}) px</code></p>}
          {rule.projection && <p>{t(`canvasType.law.${rule.projection.space}`)}</p>}
          <p>{ruleFamilies[rule.family].proof[lang]}</p>
        </details>
      </div>
    </div>
    </>}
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
    <span ref={rootMeasure} className="rule-root-measure" aria-hidden="true" />
  </section>;
}
