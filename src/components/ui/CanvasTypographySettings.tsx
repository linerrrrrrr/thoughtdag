import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { defaultRulePreview, designRuleValue, designRuleById, designRules, markdownPairGeometry, projectionFactor, readDesignRuleTokens, type DesignRule, type DesignRuleTokens, type NodePairInputs, type RuleContext } from '../../lib/design-rule-catalog';
import { ruleFamilies, ruleScene, type RuleFamily, type RuleScene } from '../../lib/design-rule-families';
import { typeRoles } from '../../lib/design-rule-tokens';
import { readCanvasLayoutOptions } from '../../lib/canvas-layout-preferences';
import { overviewLayoutScale } from '../../lib/canvas-typography';
import { useCanvasTypographyPreferences } from '../../lib/canvas-typography-preferences';
import { observeDesignRuleTokens } from '../../lib/design-rule-tokens';
import { canvasFunctionAdapter } from '../../lib/canvas-function-styles';
import { NODE_DISPLAY_SESSION_KEY, editNumericDraft, newRuleView, numericDraft, restoreDisplayRoute, selectDisplayRule,
  updateRuleView, type NodeDisplayRoute, type RuleView } from '../../lib/node-display-route';
import { useUiStore } from '../../lib/ui-store';
import CanvasFunctionDetail from './CanvasFunctionDetail';
import CanvasTypographyCurve from './CanvasTypographyCurve';
import CanvasLayoutChoices from '../CanvasLayoutChoices';
import CanvasTypographyPreview from './CanvasTypographyPreview';
import DesignRuleOverview from './DesignRuleOverview';

const dimensions = ['width', 'height'] as const;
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
  if (members.length === 1) return null;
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
  const result = displayNumber(designRuleValue(rule.id, context));
  const sign = displayNumber(base * factor) === result ? '=' : '≈';
  return <div className="rule-projection" role="group" aria-label={t('canvasType.formula')} data-rule-projection={model.space}>
    <dl><dt>{t('canvasType.sourceLength')}</dt><dd>{base} px</dd></dl>
    <span aria-hidden="true">×</span>
    <dl data-factor><dt>{t(`canvasType.factor.${model.space}`)}</dt><dd>{factor}</dd></dl>
    <span aria-hidden="true">{sign}</span>
    <dl><dt>{t('canvasType.screenLength')}</dt><dd>{result} px</dd></dl>
  </div>;
}

export default function CanvasTypographySettings({ children }: { children?: ReactNode }) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const titleId = useId();
  const nextFocus = useRef<'heading' | RuleFamily | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const [defaultPair] = useState<NodePairInputs>(() => {
    const { density, direction, method } = readCanvasLayoutOptions();
    return { placement: method === 'manual' ? 'manual' : 'auto', density, direction };
  });
  const [route, setRoute] = useState(() => restoreDisplayRoute(useUiStore.getState().drafts[NODE_DISPLAY_SESSION_KEY], defaultPair));
  const currentRoute = useRef(route);
  const changeRoute = (update: (route: NodeDisplayRoute) => NodeDisplayRoute) => {
    const next = update(currentRoute.current);
    currentRoute.current = next;
    useUiStore.getState().setDraft(NODE_DISPLAY_SESSION_KEY, JSON.stringify(next));
    setRoute(next);
  };
  const { scene, ruleId } = route;
  const rule = ruleId ? designRuleById(ruleId) : null;
  const view = ruleId ? route.views[ruleId] : null;
  const initialView = useMemo(() => newRuleView(defaultPair), [defaultPair]);
  const { width, height, pair, coordinates, zoom: previewZoom, pan } = view ?? initialView;
  const changeView = (change: Partial<RuleView>) => {
    if (ruleId) changeRoute(current => updateRuleView(current, ruleId, change));
  };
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
    const stopObservingTokens = observeDesignRuleTokens(element.ownerDocument.documentElement, measure);
    return () => { observer.disconnect(); stopObservingTokens(); };
  }, []);
  const [playing, setPlaying] = useState(false);
  const document = useCanvasTypographyPreferences(state => state.document);
  const adapter = useMemo(() => tokens && canvasFunctionAdapter(document, {
    width: width.value, height: height.value, tokens, pair,
  }), [document, tokens, width.value, height.value, pair]);
  const profile = rule && adapter?.profiles[rule.id];
  const context: RuleContext | null = tokens && adapter && { width: width.value, height: height.value,
    settings: document.settings, tokens, pair, zoom: previewZoom / 100, resolve: adapter.resolve };
  const source = rule?.typographySource === 'reading' ? 'body'
    : rule?.typographySource === 'summary' ? 'summary'
    : rule?.projection?.space === 'compact' || rule?.id === 'nodeRowGap' ? 'compact'
    : rule?.id === 'rulerHighlightThickness' ? 'edgeStroke' : null;
  const axis = rule?.sample === 'rowGap' ? 'y' : rule?.sample === 'columnGap' ? 'x' : undefined;
  const coordinate = axis === 'x' ? 'nextX' : 'nextY';
  const pairGeometry = context && axis ? markdownPairGeometry(axis, context) : null;
  const sampleDimensions = dimensions.filter(key => rule?.inputs === 'size' || rule?.inputs === key);
  const pairChanged = axis && (pair.placement !== defaultPair.placement || pair.density !== defaultPair.density ||
    pair.direction !== defaultPair.direction || coordinates[coordinate] !== undefined);
  const canResetRule = playing || previewZoom !== defaultRulePreview.zoomPercent || pan.x !== 0 || pan.y !== 0 ||
    pairChanged || sampleDimensions.some(key => view?.[key].text !== initialView[key].text);
  const selectRule = (id: string) => {
    changeRoute(current => selectDisplayRule(current, id, defaultPair));
    setPlaying(false);
  };
  const openFamily = (family: RuleFamily) => {
    nextFocus.current = 'heading';
    selectRule(designRules.find(item => item.family === family)!.id);
  };
  const backToOverview = () => {
    if (!rule) return;
    nextFocus.current = rule.family;
    setPlaying(false);
    changeRoute(current => ({ ...current, scene: ruleScene(rule.family), ruleId: null }));
  };
  const restoreRule = () => {
    setPlaying(false);
    changeView(newRuleView(defaultPair));
  };
  return <>{!rule && children}<section ref={section} className="settings-field-section" aria-label={t('canvasType.title')} data-canvas-typography-settings>
    {!rule ? <>
    <DesignRuleOverview scene={scene} onScene={(scene: RuleScene) => changeRoute(current => ({ ...current, scene }))} onOpen={openFamily} />
    </> : <>
    <div className="rule-detail-heading">
      <h4 id={titleId} ref={detailHeading} tabIndex={-1} className="text-title font-semibold" data-rule-detail={rule.family}>
        {ruleFamilies[rule.family].label[lang]}
      </h4>
      <button type="button" className="rule-detail-back" data-rule-back onClick={backToOverview}>
        <ArrowLeft size={15} aria-hidden="true" />{fmt(t('canvasType.backToScene'), { scene: t(`canvasType.scene.${ruleScene(rule.family)}`) })}
      </button>
      {!profile && <button type="button" data-rule-reset={rule.id} disabled={!canResetRule} aria-describedby={titleId + '-reset'}
        aria-label={t('canvasType.resetProperty')} data-tooltip={t('canvasType.resetProperty')} data-tooltip-icon-only
        className="ms-auto flex min-h-8 items-center gap-1.5 rounded-control border border-line px-2 py-1 text-control text-ink-muted enabled:hover:bg-wash focus-visible:outline-accent disabled:opacity-70"
        onClick={restoreRule}>
        <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" /><span>{t('canvasType.resetProperty')}</span>
      </button>}
    </div>
    {profile && context ? <>
      <div data-design-rule-function={rule.id}><CanvasFunctionDetail key={rule.id} rule={rule} profile={profile} document={document} context={context}
        pan={pan} onPan={pan => changeView({ pan })} onSelectRule={selectRule}
        selector={<div className="rule-settings-fields"><RulePropertyFields rule={rule} onSelect={selectRule} /></div>} /></div>
    </> : <>
    <p id={titleId + '-reset'} className="settings-field-hint">{fmt(t('canvasType.resetHint.preview'), { property: rule.label[lang] })}</p>
    <div className="canvas-type-workspace">
      <div className="rule-settings-fields">
        <RulePropertyFields rule={rule} onSelect={selectRule} />
        {source && <button className="rule-detail-back" type="button" onClick={() => selectRule(source)}>
          {fmt(t('canvasFunction.source'), { source: designRuleById(source).label[lang] })}</button>}
        {sampleDimensions.map(axis => {
          const field = axis === 'width' ? width : height;
          return <label key={axis} className="rule-settings-dimension">
            <span className="settings-field-title">{t(`canvasType.example.${axis}`)}</span>
            <span className="rule-number-input"><input type="text" inputMode="decimal" value={field.text}
              data-rule-input={axis} aria-invalid={field.invalid}
              onChange={event => changeView({ [axis]: editNumericDraft(field, event.currentTarget.value, true) })} />
              <span>{t('canvasType.canvasPx')}</span></span>
            {field.invalid && <span className="text-control text-warm" role="status">{t('canvasType.sizeInvalid')}</span>}
          </label>;
        })}
        {axis && <>
          <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.placement')}</span>
            <select value={pair.placement} data-rule-placement onChange={e => changeView({ pair: {
              ...pair, placement: e.currentTarget.value as NodePairInputs['placement'],
            } })}>
              <option value="auto">{t('canvasType.autoPlacement')}</option>
              <option value="manual">{t('canvasType.manualPlacement')}</option>
            </select>
          </label>
          {pair.placement === 'auto' ? <>
            <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasLayout.direction')}</span>
              <select value={pair.direction} data-rule-direction onChange={e => changeView({ pair: {
                ...pair, direction: e.currentTarget.value as NodePairInputs['direction'],
              } })}>
                {(['vertical', 'horizontal'] as const).map(key => <option key={key} value={key}>{t(`canvasLayout.${key}`)}</option>)}
              </select>
            </label>
            <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasLayout.density')}</span>
              <select value={pair.density} data-rule-layout-density onChange={e => changeView({ pair: {
                ...pair, density: e.currentTarget.value as NodePairInputs['density'],
              } })}>
                {(['compact', 'standard', 'relaxed'] as const).map(key => <option key={key} value={key}>{t(`canvasLayout.${key}`)}</option>)}
              </select>
            </label>
          </> : pairGeometry && <label className="rule-settings-dimension">
            <span className="settings-field-title">{t(axis === 'x' ? 'canvasType.startX' : 'canvasType.startY')}</span>
            <span className="rule-number-input"><input type="text" inputMode="decimal"
              value={coordinates[coordinate]?.text ?? pairGeometry.nextStart} data-rule-coordinate={axis}
              aria-invalid={coordinates[coordinate]?.invalid ?? false}
              onChange={event => {
                const entry = editNumericDraft(coordinates[coordinate] ?? numericDraft(pairGeometry.nextStart),
                  event.currentTarget.value, false);
                changeView({ coordinates: { ...coordinates, [coordinate]: entry }, pair: { ...pair, [coordinate]: entry.value } });
              }} /><span>{t('canvasType.canvasPx')}</span></span>
          </label>}
        </>}
        {context && <RuleProjectionReadout rule={rule} context={context} />}
      </div>
      {context && <>
        <CanvasTypographyPreview key={rule.id} rule={rule} context={context} zoom={previewZoom}
          onZoom={zoom => changeView({ zoom })} onSelectRule={selectRule}
          pan={pan} onPan={pan => changeView({ pan })} playing={playing} onPlayingChange={setPlaying} />
        <CanvasTypographyCurve rule={rule} context={context} zoom={previewZoom}
          onZoom={zoom => { setPlaying(false); changeView({ zoom }); }} />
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
        <details key={rule.family} className="rule-proof">
          <summary>{t('canvasType.derivation')}</summary>
          {rule.projection && <p>{t(`canvasType.law.${rule.projection.space}`)}</p>}
          <p>{ruleFamilies[rule.family].proof[lang]}</p>
        </details>
      </div>
    </div>
    </>}
    </>}
    <span ref={rootMeasure} className="rule-root-measure" aria-hidden="true" />
  </section></>;
}
