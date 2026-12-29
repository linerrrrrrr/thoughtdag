import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { defaultRulePreview, designRuleById, designRules, readDesignRuleTokens,
  type DesignRuleTokens, type NodePairInputs, type RuleContext } from '../../lib/design-rule-catalog';
import { ruleFamilies, ruleScene, type RuleFamily, type RuleScene } from '../../lib/design-rule-families';
import { readCanvasLayoutOptions } from '../../lib/canvas-layout-preferences';
import { useCanvasTypographyPreferences } from '../../lib/canvas-typography-preferences';
import { observeDesignRuleTokens } from '../../lib/design-rule-tokens';
import { canvasFunctionAdapter } from '../../lib/canvas-function-styles';
import { propertyDetailById } from '../../lib/property-detail-registry';
import { NODE_DISPLAY_SESSION_KEY, newRuleView, restoreDisplayRoute, selectDisplayRule,
  updateRuleView, type NodeDisplayRoute, type RuleView } from '../../lib/node-display-route';
import { useUiStore } from '../../lib/ui-store';
import { rulerDesign } from '../../lib/ruler-design';
import { useRulerAppearance } from '../../lib/overview-ruler-style';
import CanvasPropertyDetail from './CanvasPropertyDetail';
import { PropertyMeasurement, PropertySampleFields, RulePropertyFields } from './PropertySettingsFields';
import DesignRuleOverview from './DesignRuleOverview';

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
  const initialView = useMemo(() => newRuleView(defaultPair), [defaultPair]);
  const view = (ruleId ? route.views[ruleId] : undefined) ?? initialView;
  const { width, height, pair, coordinates, zoom, pan, formulaOpen } = view;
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
  const document = useCanvasTypographyPreferences(state => state.document);
  const ruler = useRulerAppearance();
  const design = rulerDesign(ruler);
  const adapter = useMemo(() => tokens && canvasFunctionAdapter(document, {
    width: width.value, height: height.value, tokens, pair, ruler,
  }), [document, tokens, width.value, height.value, pair, ruler]);
  const context: RuleContext | null = tokens && adapter && { width: width.value, height: height.value,
    settings: document.settings, tokens, pair, ruler, zoom: zoom / 100, resolve: adapter.resolve };
  const entry = rule ? propertyDetailById(rule.id) : null;
  const capability = (design.mark === 'ticks' || design.lanes !== 'shared') && !design.point && rule?.id === 'rulerHighlightThickness'
    ? { kind: 'rule' as const } : entry?.capability;
  const axis = entry?.pairAxis;
  const coordinate = axis === 'x' ? 'nextX' : 'nextY';
  const dimensions = (['width', 'height'] as const).filter(key => rule?.inputs === 'size' || rule?.inputs === key);
  const pairChanged = axis && (pair.placement !== defaultPair.placement || pair.density !== defaultPair.density ||
    pair.direction !== defaultPair.direction || coordinates[coordinate] !== undefined);
  const canResetPreview = zoom !== defaultRulePreview.zoomPercent || pan.x !== 0 || pan.y !== 0 ||
    Boolean(pairChanged) || dimensions.some(key => view[key].text !== initialView[key].text);
  const selectRule = (id: string) => changeRoute(current => selectDisplayRule(current, id, defaultPair));
  const openFamily = (family: RuleFamily) => {
    nextFocus.current = 'heading';
    const remembered = route.lastRuleByFamily?.[family];
    selectRule(remembered ?? designRules.find(item => item.family === family)!.id);
  };
  const backToOverview = () => {
    if (!rule) return;
    nextFocus.current = rule.family;
    changeRoute(current => ({ ...current, scene: ruleScene(rule.family), ruleId: null }));
  };
  return <>{!rule && children}<section ref={section} className="settings-field-section" aria-label={t('canvasType.title')} data-canvas-typography-settings>
    {!rule ? <DesignRuleOverview scene={scene} onScene={(scene: RuleScene) => changeRoute(current => ({ ...current, scene }))} onOpen={openFamily} /> : <>
      <div className="rule-detail-heading">
        <h4 id={titleId} ref={detailHeading} tabIndex={-1} className="text-title font-semibold" data-rule-detail={rule.family}>
          {ruleFamilies[rule.family].label[lang]}
        </h4>
        <button type="button" className="rule-detail-back" data-rule-back onClick={backToOverview}>
          <ArrowLeft size={15} aria-hidden="true" />{fmt(t('canvasType.backToScene'), { scene: t(`canvasType.scene.${ruleScene(rule.family)}`) })}
        </button>
      </div>
      {context && capability && <CanvasPropertyDetail key={rule.id} rule={rule} profile={adapter?.profiles[rule.id]}
        capability={capability.kind} sourceId={capability.kind === 'derived' ? capability.sourceId : undefined}
        document={document} context={context} onSelectRule={selectRule}
        selector={<RulePropertyFields rule={rule} onSelect={selectRule} />}
        controls={<PropertySampleFields rule={rule} view={view} context={context} onChange={changeView} />}
        renderMeasurement={resolvedContext => <PropertyMeasurement rule={rule} context={resolvedContext} />}
        pan={pan} onPan={pan => changeView({ pan })} zoom={zoom} onZoom={zoom => changeView({ zoom })}
        formulaOpen={formulaOpen} onFormulaOpen={formulaOpen => changeView({ formulaOpen })}
        onResetPreview={() => changeView({ ...newRuleView(defaultPair), formulaOpen })} canResetPreview={canResetPreview} />}
    </>}
    <span ref={rootMeasure} className="rule-root-measure" aria-hidden="true" />
  </section></>;
}
