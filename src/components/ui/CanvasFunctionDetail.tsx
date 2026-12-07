import { useCallback, type ReactNode } from 'react';
import { fmt, useI18n, useT, type MessageKey } from '../../i18n';
import { createFunctionCommitHandler } from '../../lib/function-commit';
import { FUNCTION_DRAFT_KEY, functionSourceStamp, type CanvasFunctionDocument } from '../../lib/function-preferences';
import { appliedFunctionForProfile } from '../../lib/function-profiles';
import type { FunctionRuleProfile } from '../../lib/function-editor-model';
import { defaultRulePreview, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';
import { useCanvasTypographyPreferences } from '../../lib/canvas-typography-preferences';
import { useUiStore } from '../../lib/ui-store';
import FunctionEditorController from '../FunctionEditorController';

export default function CanvasFunctionDetail({ rule, profile, document, context, selector, pan, onPan, onSelectRule }: {
  rule: DesignRule; profile: FunctionRuleProfile; document: CanvasFunctionDocument; context: RuleContext; selector: ReactNode;
  pan: typeof defaultRulePreview.pan;
  onPan: (position: typeof defaultRulePreview.pan) => void;
  onSelectRule: (id: string) => void;
}) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const draftKey = FUNCTION_DRAFT_KEY + ':' + rule.id;
  const saveDraft = useCallback((raw: string) => useUiStore.getState().setDraft(draftKey, raw), [draftKey]);
  const fallbackDefinition = appliedFunctionForProfile(profile, { ...document, overrides: {} }) ?? profile.defaultDefinition;
  const apply = createFunctionCommitHandler(profile, { transaction: useCanvasTypographyPreferences.getState().commitDocument });
  return <FunctionEditorController profile={{ ...profile, fallbackDefinition }} selector={selector} title={rule.label[lang]}
    initialDraft={useUiStore.getState().drafts[draftKey]} onDraftChange={saveDraft}
    applied={appliedFunctionForProfile(profile, document)}
    baseline={functionSourceStamp(document, rule.id)}
    preview={{ rule, context, document, pan, onPan, onSelectRule }}
    onRecenterPreview={() => onPan(defaultRulePreview.pan)}
    onApply={(next, baseline, zoom) => {
      apply(next, baseline, zoom);
      return functionSourceStamp(useCanvasTypographyPreferences.getState().document, rule.id);
    }}
    labels={{ formatX: value => Number((value * 100).toFixed(3)) + '%', formatY: value => Number(value.toFixed(3)) + ' px',
      formatPoint: point => Number((point.x * 100).toFixed(3)) + '% · ' + Number(point.y.toFixed(3)) + ' px',
      curveTitle: t('canvasFunction.title'), previewTitle: t('canvasFunction.preview'), graphHint: t('canvasFunction.dragHint'),
      pointKeyboardHint: t('canvasFunction.keyboardHint'), editFormula: t('canvasFunction.editFormula'),
      formulaLabel: t('canvasFunction.expression'), formulaHelp: t('canvasFunction.help'), emptyExpression: t('canvasFunction.empty'),
      showingLastValid: t('canvasFunction.lastValid'), showingDefault: t('canvasFunction.previewFallback'),
      zoomLabel: t('canvasType.previewZoom'), resetZoom: t('canvasFunction.resetZoom'),
      playZoom: t('canvasType.play'), pauseZoom: t('canvasType.pause'),
      resetFunction: t('canvasFunction.restoreDefault'), revert: t('canvasFunction.revert'), apply: t('canvasFunction.apply'),
      unsavedChanges: t('canvasFunction.dirty'), noChanges: t('canvasFunction.clean'), xAxis: t('canvasType.axisZoom'), yAxis: t('canvasType.dimensionY') }}
    copy={{ applied: t('canvasFunction.applied'), externalChange: t('canvasFunction.externalChange'), failed: () => t('canvasFunction.failed'),
      handle: key => key.startsWith('point-') ? fmt(t('canvasFunction.point'), { n: key.slice(6) }) : t(('canvasFunction.handle.' + key) as MessageKey),
      problem: error => {
        const key = ('canvasFunction.error.' + error.reason) as MessageKey;
        const message = t(key) === key ? t('canvasFunction.error.fallback') : t(key);
        return error.position === undefined ? message : message + ' ' + fmt(t('canvasFunction.position'), { n: error.position + 1 });
      } }}
    />;
}
