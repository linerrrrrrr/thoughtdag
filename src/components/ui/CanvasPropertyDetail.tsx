import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { fmt, useI18n, useT, type MessageKey } from '../../i18n';
import { canvasFunctionAdapter } from '../../lib/canvas-function-styles';
import {
  defaultRulePreview, designRuleById, designRuleKnots, designRuleValue, type DesignRule, type RuleContext,
} from '../../lib/design-rule-catalog';
import { ruleFamilies } from '../../lib/design-rule-families';
import { createFunctionCommitHandler } from '../../lib/function-commit';
import { FUNCTION_DRAFT_KEY, functionSourceStamp, type CanvasFunctionDocument } from '../../lib/function-preferences';
import { appliedFunctionForProfile } from '../../lib/function-profiles';
import { functionSource, type FunctionRuleProfile } from '../../lib/function-editor-model';
import { useCanvasTypographyPreferences } from '../../lib/canvas-typography-preferences';
import { useUiStore } from '../../lib/ui-store';
import FunctionCurveEditor from '../FunctionCurveEditor';
import type { FunctionCurveEditorLabels, FunctionCurveEditorView, PropertyRuleExplanation } from '../FunctionCurveEditor';
import FunctionEditorController from '../FunctionEditorController';
import type { FunctionEditorControllerCopy } from '../FunctionEditorController';
import PropertyPreview from './PropertyPreview';

export interface CanvasPropertyDetailProps {
  rule: DesignRule;
  capability: 'source' | 'derived' | 'rule';
  profile?: FunctionRuleProfile;
  sourceId?: string;
  document: CanvasFunctionDocument;
  context: RuleContext;
  selector: ReactNode;
  controls?: ReactNode;
  renderMeasurement?: (context: RuleContext) => ReactNode;
  pan: typeof defaultRulePreview.pan;
  onPan: (position: typeof defaultRulePreview.pan) => void;
  /** Route preview zoom is stored as a percentage; the workbench uses z. */
  zoom: number;
  onZoom: (percent: number) => void;
  formulaOpen: boolean;
  onFormulaOpen: (open: boolean) => void;
  onResetPreview: () => void;
  canResetPreview: boolean;
  onSelectRule: (id: string) => void;
}

/**
 * One entry and one visual workbench for the entire catalog. Capabilities only
 * select the owner of the state: a source editing session or a read-only sample.
 * A missing source profile is an integration error, never a legacy UI fallback.
 */
export default function CanvasPropertyDetail(props: CanvasPropertyDetailProps) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const { rule, capability } = props;
  const editable = capability === 'source';
  const status = t(capability === 'derived' ? 'canvasProperty.derived' : 'canvasProperty.readOnly');
  const labels: FunctionCurveEditorLabels = {
    formatX: value => Number((value * 100).toFixed(3)) + '%',
    formatY: value => Number(value.toFixed(3)) + ' px',
    formatPoint: point => Number((point.x * 100).toFixed(3)) + '% · ' + Number(point.y.toFixed(3)) + ' px',
    curveTitle: t('canvasType.functionPlot'), previewTitle: t('canvasFunction.preview'),
    graphHint: t(editable ? 'canvasFunction.dragHint' : 'canvasType.scrubHint'),
    pointKeyboardHint: t(editable ? 'canvasFunction.keyboardHint' : 'canvasType.scrubHint'),
    editFormula: t(editable ? 'canvasFunction.editFormula' : 'canvasProperty.viewFormula'),
    formulaLabel: t('canvasFunction.expression'),
    formulaHelp: editable ? t('canvasFunction.help') : ruleFamilies[rule.family].proof[lang],
    emptyExpression: t('canvasFunction.empty'), showingLastValid: t('canvasFunction.lastValid'),
    showingDefault: t('canvasFunction.previewFallback'), zoomLabel: t('canvasType.previewZoom'),
    resetZoom: t('canvasFunction.resetZoom'), playZoom: t('canvasType.play'), pauseZoom: t('canvasType.pause'),
    resetFunction: t('canvasFunction.restoreDefault'), resetPreview: t('canvasProperty.resetPreview'),
    revert: t('canvasFunction.revert'), apply: t('canvasFunction.apply'),
    unsavedChanges: t('canvasFunction.dirty'), noChanges: t('canvasFunction.clean'),
    xAxis: t('canvasType.axisZoom'), yAxis: t('canvasType.dimensionY'),
  };
  if (capability === 'source') {
    if (!props.profile || props.profile.id !== rule.id) throw new Error('Missing source profile: ' + rule.id);
    const copy: FunctionEditorControllerCopy = {
      applied: t('canvasFunction.applied'), externalChange: t('canvasFunction.externalChange'),
      failed: () => t('canvasFunction.failed'),
      handle: key => key.startsWith('point-') ? fmt(t('canvasFunction.point'), { n: key.slice(6) })
        : t(('canvasFunction.handle.' + key) as MessageKey),
      problem: error => {
        const key = ('canvasFunction.error.' + error.reason) as MessageKey;
        const message = t(key) === key ? t('canvasFunction.error.fallback') : t(key);
        return error.position === undefined ? message
          : message + ' ' + fmt(t('canvasFunction.position'), { n: error.position + 1 });
      },
    };
    return <SourcePropertyDetail key={rule.id} {...props} profile={props.profile} title={rule.label[lang]} labels={labels} copy={copy} />;
  }
  if (capability === 'derived' && !props.sourceId) throw new Error('Missing property source: ' + rule.id);
  let ruleExplanation: PropertyRuleExplanation | undefined;
  if (capability === 'derived' && props.sourceId) {
    const sourceProfile = canvasFunctionAdapter(props.document, props.context).profiles[props.sourceId];
    if (!sourceProfile) throw new Error('Missing dependency profile: ' + props.sourceId);
    const applied = appliedFunctionForProfile(sourceProfile, props.document) ?? sourceProfile.defaultDefinition;
    ruleExplanation = {
      defaultLabel: t('canvasProperty.defaultRule'),
      sourceLabel: fmt(t('canvasProperty.appliedSource'), { source: designRuleById(props.sourceId).label[lang] }),
      expression: `f(z) = ${functionSource(applied)}`,
    };
  }
  return <ReadonlyPropertyDetail key={rule.id} {...props} capability={capability} title={rule.label[lang]}
    expression={rule.formula[lang]} labels={labels} status={status} ruleExplanation={ruleExplanation}
    footerAction={props.sourceId ? <button type="button" className="function-curve-editor__quiet"
      data-property-source={props.sourceId} onClick={() => props.onSelectRule(props.sourceId!)}>
      {fmt(t('canvasFunction.source'), { source: designRuleById(props.sourceId).label[lang] })}
    </button> : undefined} />;
}

function SourcePropertyDetail(props: CanvasPropertyDetailProps & {
  profile: FunctionRuleProfile;
  title: string;
  labels: FunctionCurveEditorLabels;
  copy: FunctionEditorControllerCopy;
}) {
  const { rule, profile, document, context, selector, controls, renderMeasurement, pan, onPan, onSelectRule } = props;
  const draftKey = FUNCTION_DRAFT_KEY + ':' + rule.id;
  const saveDraft = useCallback((raw: string) => useUiStore.getState().setDraft(draftKey, raw), [draftKey]);
  const fallbackDefinition = appliedFunctionForProfile(profile, { ...document, overrides: {} }) ?? profile.defaultDefinition;
  const apply = createFunctionCommitHandler(profile, { transaction: useCanvasTypographyPreferences.getState().commitDocument });
  return <FunctionEditorController profile={{ ...profile, fallbackDefinition }} selector={selector} title={props.title}
    controls={controls} renderMeasurement={renderMeasurement} labels={props.labels} copy={props.copy}
    initialDraft={useUiStore.getState().drafts[draftKey]} onDraftChange={saveDraft}
    applied={appliedFunctionForProfile(profile, document)} baseline={functionSourceStamp(document, rule.id)}
    preview={{ rule, context, document, pan, onPan, onSelectRule }}
    onRecenterPreview={() => onPan(defaultRulePreview.pan)}
    onResetPreview={props.onResetPreview} canResetPreview={props.canResetPreview}
    onApply={(next, baseline, zoom) => {
      apply(next, baseline, zoom);
      return functionSourceStamp(useCanvasTypographyPreferences.getState().document, rule.id);
    }} />;
}

function ReadonlyPropertyDetail(props: CanvasPropertyDetailProps & {
  capability: 'derived' | 'rule';
  title: string;
  expression: string;
  labels: FunctionCurveEditorLabels;
  status: string;
  ruleExplanation?: PropertyRuleExplanation;
  footerAction?: ReactNode;
}) {
  const { rule, context, document, zoom, onZoom } = props;
  const [playing, setPlaying] = useState(false);
  const { width, height, settings, tokens } = context;
  const pairDensity = context.pair?.density, pairDirection = context.pair?.direction;
  const placement = context.pair?.placement, nextX = context.pair?.nextX, nextY = context.pair?.nextY;
  // Rebuild only when actual inputs change. Camera playback must not resample
  // every recursive breakpoint search on every animation frame.
  const sampleContext = useMemo(() => {
    const pair = placement === undefined || pairDensity === undefined || pairDirection === undefined ? undefined
      : { density: pairDensity, direction: pairDirection, placement, nextX, nextY };
    const inputs = { width, height, settings, tokens, pair, ruler: context.ruler, zoom: 1 };
    return { ...inputs, resolve: canvasFunctionAdapter(document, inputs).resolve };
  }, [document, width, height, settings, tokens, pairDensity, pairDirection, placement, nextX, nextY, context.ruler]);
  const curve = useMemo(() => {
    const stops = new Set(designRuleKnots(rule, sampleContext));
    for (let percent = 4; percent <= 200; percent += 2) stops.add(percent / 100);
    const samples = [...stops].filter(value => Number.isFinite(value) && value >= .04 && value <= 2)
      .sort((a, b) => a - b).map(value => ({ x: value, y: designRuleValue(rule.id, { ...sampleContext, zoom: value }) }));
    const values = samples.map(point => point.y).filter(Number.isFinite);
    const low = Math.min(0, ...values), high = Math.max(1, ...values);
    const span = high - low;
    return { samples, domain: { xMin: .04, xMax: 2, yMin: low < 0 ? low - span * .05 : 0, yMax: high + span * .08 } };
  }, [rule, sampleContext]);
  const previewContext = { ...sampleContext, zoom: zoom / 100 };
  const view: FunctionCurveEditorView = {
    expressionText: props.expression, error: null, previewError: null,
    previewValue: designRuleValue(rule.id, previewContext), formulaOpen: props.formulaOpen,
    controlPoints: [], samples: curve.samples, domain: curve.domain, zoom: zoom / 100,
    dirty: false, canApply: false, canRevert: false, status: props.status,
  };
  const manualZoom = (percent: number) => { setPlaying(false); onZoom(percent); };
  return <FunctionCurveEditor propertyId={rule.id} capability={props.capability} title={props.title}
    selector={props.selector} controls={props.controls} measurement={props.renderMeasurement?.(previewContext)}
    view={view} labels={props.labels} footerAction={props.footerAction} ruleExplanation={props.ruleExplanation}
    preview={<PropertyPreview rule={rule} context={previewContext} zoom={zoom} onZoom={manualZoom}
      pan={props.pan} onPan={props.onPan} onSelectRule={props.onSelectRule} />}
    playing={playing} onPlayingChange={setPlaying} onRecenterPreview={() => props.onPan(defaultRulePreview.pan)}
    onResetPreview={props.onResetPreview} canResetPreview={props.canResetPreview}
    onFormulaOpen={props.onFormulaOpen} onZoomChange={value => manualZoom(value * 100)}
    onPlaybackZoom={value => onZoom(value * 100)} />;
}
