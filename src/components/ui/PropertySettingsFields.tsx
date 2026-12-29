import { fmt, useI18n, useT } from '../../i18n';
import { designRules, designRuleValue, markdownPairGeometry, projectionFactor,
  type DesignRule, type NodePairInputs, type RuleContext } from '../../lib/design-rule-catalog';
import { typeRoles } from '../../lib/design-rule-tokens';
import { editNumericDraft, numericDraft, type RuleView } from '../../lib/node-display-route';
import CanvasLayoutChoices from '../CanvasLayoutChoices';
import './PropertySettingsFields.css';

export function RulePropertyFields({ rule, onSelect }: { rule: DesignRule; onSelect: (id: string) => void }) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const members = designRules.filter(item => item.family === rule.family);
  const selected = rule.typeMetric;
  if (selected) return <div className="rule-settings-fields">
    <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.typeRole')}</span>
      <select data-editor="field" value={rule.id} data-rule-role onChange={event => onSelect(event.currentTarget.value)}>
        {members.map(item => item.typeMetric?.metric === selected.metric && <option key={item.id} value={item.id}
          data-role={item.typeMetric.role}>{typeRoles[item.typeMetric.role][lang === 'zh' ? 0 : 1]}</option>)}
      </select>
    </label>
    <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.measure')}</span>
      <select data-editor="field" value={rule.id} data-rule-metric onChange={event => onSelect(event.currentTarget.value)}>
        {members.map(item => item.typeMetric?.role === selected.role && <option key={item.id} value={item.id}>
          {t(`canvasType.metric.${item.typeMetric.metric}`)}</option>)}
      </select>
    </label>
  </div>;
  if (members.length === 1) return null;
  return <div className="rule-settings-fields">{members.length <= 3
    ? <CanvasLayoutChoices data-rule-choices="" label={t('canvasType.property')} value={rule.id}
      choices={members.map(item => ({ value: item.id, label: item.label[lang] }))} onChange={onSelect} />
    : <label className="rule-settings-choice"><span className="settings-field-title">{t('canvasType.property')}</span>
      <select data-editor="field" value={rule.id} data-rule-property onChange={event => onSelect(event.currentTarget.value)}>
        {members.map(item => <option key={item.id} value={item.id}>{item.label[lang]}</option>)}
      </select>
    </label>}</div>;
}

export function PropertySampleFields({ rule, view, context, onChange }: {
  rule: DesignRule; view: RuleView; context: RuleContext; onChange: (change: Partial<RuleView>) => void;
}) {
  const t = useT();
  const { pair, coordinates } = view;
  const dimensions = (['width', 'height'] as const).filter(key => rule.inputs === 'size' || rule.inputs === key);
  const axis = rule.sample === 'rowGap' ? 'y' : rule.sample === 'columnGap' ? 'x' : undefined;
  const coordinate = axis === 'x' ? 'nextX' : 'nextY';
  const geometry = axis ? markdownPairGeometry(axis, context) : null;
  if (!dimensions.length && !axis) return null;
  return <div className="rule-settings-fields" data-property-sample-fields>
    {dimensions.map(dimension => {
      const field = view[dimension];
      return <label key={dimension} className="rule-settings-dimension">
        <span className="settings-field-title">{t(`canvasType.example.${dimension}`)}</span>
        <span className="rule-number-input" data-editor-frame="field"><input data-editor="embedded" type="text" inputMode="decimal" value={field.text}
          data-rule-input={dimension} aria-invalid={field.invalid}
          onChange={event => onChange({ [dimension]: editNumericDraft(field, event.currentTarget.value, true) })} />
          <span>{t('canvasType.canvasPx')}</span></span>
        {field.invalid && <span className="text-control text-danger" role="status">{t('canvasType.sizeInvalid')}</span>}
      </label>;
    })}
    {axis && <>
      <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasType.placement')}</span>
        <select data-editor="field" value={pair.placement} data-rule-placement onChange={event => onChange({ pair: {
          ...pair, placement: event.currentTarget.value as NodePairInputs['placement'],
        } })}>
          <option value="auto">{t('canvasType.autoPlacement')}</option>
          <option value="manual">{t('canvasType.manualPlacement')}</option>
        </select>
      </label>
      {pair.placement === 'auto' ? <>
        <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasLayout.direction')}</span>
          <select data-editor="field" value={pair.direction} data-rule-direction onChange={event => onChange({ pair: {
            ...pair, direction: event.currentTarget.value as NodePairInputs['direction'],
          } })}>
            {(['vertical', 'horizontal'] as const).map(key => <option key={key} value={key}>{t(`canvasLayout.${key}`)}</option>)}
          </select>
        </label>
        <label className="rule-settings-dimension"><span className="settings-field-title">{t('canvasLayout.density')}</span>
          <select data-editor="field" value={pair.density} data-rule-layout-density onChange={event => onChange({ pair: {
            ...pair, density: event.currentTarget.value as NodePairInputs['density'],
          } })}>
            {(['compact', 'standard', 'relaxed'] as const).map(key => <option key={key} value={key}>{t(`canvasLayout.${key}`)}</option>)}
          </select>
        </label>
      </> : geometry && <label className="rule-settings-dimension">
        <span className="settings-field-title">{t(axis === 'x' ? 'canvasType.startX' : 'canvasType.startY')}</span>
        <span className="rule-number-input" data-editor-frame="field"><input data-editor="embedded" type="text" inputMode="decimal"
          value={coordinates[coordinate]?.text ?? geometry.nextStart} data-rule-coordinate={axis}
          aria-invalid={coordinates[coordinate]?.invalid ?? false}
          onChange={event => {
            const entry = editNumericDraft(coordinates[coordinate] ?? numericDraft(geometry.nextStart),
              event.currentTarget.value, false);
            onChange({ coordinates: { ...coordinates, [coordinate]: entry }, pair: { ...pair, [coordinate]: entry.value } });
          }} /><span>{t('canvasType.canvasPx')}</span></span>
        {coordinates[coordinate]?.invalid && <span className="text-control text-danger" role="status">{t('canvasProperty.coordinateInvalid')}</span>}
      </label>}
    </>}
  </div>;
}

const displayNumber = (value: number) => Number(value.toFixed(4));

/** Every capability gets this measurement row; only the mathematical relation varies. */
export function PropertyMeasurement({ rule, context }: { rule: DesignRule; context: RuleContext }) {
  const t = useT();
  const result = displayNumber(designRuleValue(rule.id, context));
  const projection = rule.projection;
  const axis = rule.sample === 'rowGap' ? 'y' : rule.sample === 'columnGap' ? 'x' : undefined;
  const pair = axis ? markdownPairGeometry(axis, context) : null;
  let cells: [string, string | number][];
  let operators: [string, string] | undefined;
  if (projection) {
    const base = displayNumber(projection.base(context));
    const factor = displayNumber(projectionFactor(projection.space, context));
    cells = [[t('canvasType.sourceLength'), `${base} px`],
      [t(`canvasType.factor.${projection.space}`), factor], [t('canvasType.screenLength'), `${result} px`]];
    operators = ['×', displayNumber(base * factor) === result ? '=' : '≈'];
  } else if (rule.id === 'contentX') {
    cells = [[t('canvasProperty.projectedBorder'), `${displayNumber(context.zoom)} px`],
      [t('canvasProperty.projectedPadding'), `${displayNumber(designRuleValue('insetX', context))} px`],
      [t('canvasType.screenLength'), `${result} px`]];
    operators = ['+', '='];
  } else {
    cells = [[t('canvasProperty.referenceValue'), `${displayNumber(designRuleValue(rule.id, { ...context, zoom: 1 }))} px`],
      [t('canvasType.factor.canvas'), `${displayNumber(context.zoom * 100)}%`],
      [t('canvasType.currentValue'), `${result} px`]];
  }
  return <div className="property-measurement" data-property-measurement={rule.id}>
    <div className="property-measurement__values" data-rule-projection={projection?.space}
      data-measurement-relation={projection ? 'product' : rule.id === 'contentX' ? 'sum' : 'reference'}>
      {cells.map(([label, value], index) => <div className="property-measurement__cell" key={index}>
        {index > 0 && operators && <span className="property-measurement__operator" aria-hidden="true">{operators[index - 1]}</span>}
        <dl data-factor={index === 1 ? '' : undefined}><dt>{label}</dt><dd>{value}</dd></dl>
      </div>)}
    </div>
    {pair && <div className="property-measurement__notes">
      {context.pair?.placement === 'auto' && <span>{t('canvasType.layoutGapHint')}</span>}
      <span data-rule-world-gap>{fmt(t('canvasType.savedGap'), { value: displayNumber(pair.savedGap) })}</span>
      <span data-rule-projected-gap>{fmt(t('canvasType.projectedGap'), { value: displayNumber(pair.projectedGap) })}</span>
    </div>}
  </div>;
}
