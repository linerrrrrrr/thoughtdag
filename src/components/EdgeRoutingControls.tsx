import { useId, useLayoutEffect, useState } from 'react';
import { fmt, useT } from '../i18n';
import { useUiStore } from '../lib/ui-store';
import { useEdgeRoutingPreferences } from '../lib/edge-routing-preferences';
import { DEFAULT_EDGE_ROUTING_SETTINGS, EDGE_ROUTING_LIMITS, type EdgeRoutingSettings } from '../lib/edge-path-geometry';
import CanvasLayoutChoices from './CanvasLayoutChoices';
import CanvasSettingSwitch from './CanvasSettingSwitch';
import EdgeAvoidancePreview from './EdgeAvoidancePreview';
import EdgeCurvePreview from './EdgeCurvePreview';
import SettingsHelp from './ui/SettingsHelp';

const DRAFT_KEY = 'canvas-edge-routing-inputs';
const names = {
  curvature: 'curvature', endpointPerpendicularity: 'endpoint-perpendicularity', leadLength: 'lead-length',
  cornerRadius: 'corner-radius', clearance: 'clearance',
} as const;
type Field = keyof typeof names;
type RoutingInputs = Record<Field, string>;
const fields = Object.keys(names) as Field[];
const property = (field: Field) => field === 'clearance' ? 'obstacleClearance' : field;
const scale = (field: Field) => field === 'curvature' || field === 'endpointPerpendicularity' ? 100 : 1;
const displayed = (field: Field, settings: EdgeRoutingSettings) =>
  Number((settings[property(field)] * scale(field)).toFixed(4));
const limits = (field: Field) => EDGE_ROUTING_LIMITS[property(field)].map(value => value * scale(field));
// Display units only. Numeric input and stored preferences keep the full limits.
const fineRanges: Partial<Record<Field, [number, number]>> = {
  curvature: [25, 75],
  endpointPerpendicularity: [50, 100],
  leadLength: [0, 8],
};

function validInput(field: Field, text: string) {
  const [min, max] = limits(field);
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) && value >= min && value <= max;
}

function inputsFor(settings: EdgeRoutingSettings, drafts: Partial<RoutingInputs> = {}) {
  const inputs = {} as RoutingInputs;
  for (const field of fields) {
    const draft = drafts[field];
    inputs[field] = typeof draft === 'string' && !validInput(field, draft) ? draft : String(displayed(field, settings));
  }
  return inputs;
}

function RoutingValue({ field, value, settings, onChange }: {
  field: Field; value: string; settings: EdgeRoutingSettings; onChange: (key: Field, value: string) => void;
}) {
  const id = useId(), t = useT();
  const [min, max] = limits(field);
  const valid = validInput(field, value), applied = displayed(field, settings);
  const [fineMin, fineMax] = fineRanges[field] ?? [min, max];
  // Keep the scale stable while a drag or key sequence crosses into the fine range.
  const [holdFullRange, setHoldFullRange] = useState(false);
  const fullRange = holdFullRange || applied < fineMin || applied > fineMax;
  const unit = scale(field) === 100 ? '%' : 'px';
  const label = t(`edgeRouting.${field}`);
  const descriptionId = valid ? `${id}-hint` : `${id}-error`;
  return <div className="canvas-routing-value" role="group" aria-labelledby={`${id}-label`} {...{ [`data-routing-${names[field]}`]: '' }}>
    <label id={`${id}-label`} htmlFor={`${id}-value`} className="text-control font-medium">{label}</label>
    <SettingsHelp id={`${id}-hint`} label={label} hint={t(`edgeRouting.${field}Hint`)} />
    <label data-editor-frame="field" className="canvas-routing-number" data-cursor="text">
      <input data-editor="embedded" id={`${id}-value`} type="number" min={min} max={max} step="any" value={value}
        aria-invalid={!valid || undefined} aria-describedby={descriptionId} onChange={event => onChange(field, event.target.value)} />
      <span aria-hidden="true">{unit}</span>
    </label>
    <input type="range" min={fullRange ? min : fineMin} max={fullRange ? max : fineMax} step="0.1" value={valid ? Number(value) : applied}
      aria-labelledby={`${id}-label`} aria-describedby={descriptionId} aria-valuetext={`${applied} ${unit}`}
      onFocus={() => setHoldFullRange(fullRange)} onBlur={() => setHoldFullRange(false)}
      onChange={event => onChange(field, event.target.value)} />
    {!valid && <p id={`${id}-error`} className="settings-field-hint" data-invalid>
      {fmt(t('edgeRouting.invalid'), { min, max, applied, unit })}
    </p>}
  </div>;
}

interface RoutingPreview {
  settings: EdgeRoutingSettings;
  onChange: (settings: EdgeRoutingSettings) => void;
  onValidityChange?: (valid: boolean) => void;
}

/** The floating preview owns its settings and never shares the settings page's drafts. */
export default function EdgeRoutingControls({ preview }: { preview?: RoutingPreview }) {
  const t = useT();
  const avoidanceId = useId();
  const settings = useEdgeRoutingPreferences(state => preview?.settings ?? state.settings);
  const [inputs, setInputs] = useState(() => {
    if (preview) return inputsFor(settings);
    let pending: Partial<RoutingInputs> = {};
    try { pending = JSON.parse(useUiStore.getState().drafts[DRAFT_KEY] ?? '{}') ?? {}; }
    catch { /* Ignore obsolete session drafts. */ }
    return inputsFor(settings, pending);
  });
  const change = (patch: Partial<EdgeRoutingSettings>) => {
    if (preview) return preview.onChange({ ...settings, ...patch });
    const preferences = useEdgeRoutingPreferences.getState();
    preferences.setSettings({ ...preferences.settings, ...patch });
  };
  const valueFor = (field: Field) => {
    const input = inputs[field];
    if (!preview || !validInput(field, input) || Number(input) / scale(field) === settings[property(field)]) return input;
    return String(displayed(field, settings));
  };
  const changeValue = (key: Field, value: string) => {
    const next = { ...inputs, [key]: value };
    setInputs(next);
    if (!preview) {
      const pending: Partial<RoutingInputs> = {};
      for (const field of fields) {
        if (!validInput(field, next[field])) pending[field] = next[field];
      }
      useUiStore.getState().setDraft(DRAFT_KEY, Object.keys(pending).length ? JSON.stringify(pending) : '');
    }
    if (validInput(key, value)) change({ [property(key)]: Number(value) / scale(key) });
  };
  const reset = () => {
    useUiStore.getState().setDraft(DRAFT_KEY, '');
    setInputs(inputsFor(DEFAULT_EDGE_ROUTING_SETTINGS));
    change(DEFAULT_EDGE_ROUTING_SETTINGS);
  };
  const canReset = fields.some(field => !validInput(field, inputs[field]))
    || (Object.keys(DEFAULT_EDGE_ROUTING_SETTINGS) as (keyof EdgeRoutingSettings)[])
      .some(key => settings[key] !== DEFAULT_EDGE_ROUTING_SETTINGS[key]);
  const visibleFields: Field[] = settings.defaultRoute === 'curve'
    ? ['curvature', 'endpointPerpendicularity', 'leadLength'] : ['cornerRadius', 'leadLength'];
  const reportValidity = preview?.onValidityChange;
  const valid = visibleFields.every(field => validInput(field, inputs[field]))
    && (!settings.avoidObstacles || validInput('clearance', inputs.clearance));
  useLayoutEffect(() => { reportValidity?.(valid); }, [reportValidity, valid]);

  return <div className="canvas-layout-fields canvas-routing-fields" data-routing-settings>
    <section className="canvas-routing-group settings-route-controls routing-shape" aria-label={t('edgeRouting.defaultRoute')}>
      {!preview && <div className="routing-intro">
        <p className="text-control text-ink-muted">{t('edgeRouting.scope')}</p>
        <button type="button" data-routing-reset className="settings-add-button text-control" disabled={!canReset}
          onClick={reset}>{t('edgeRouting.reset')}</button>
      </div>}
      <CanvasLayoutChoices data-routing-mode="" label={t('edgeRouting.defaultRoute')} value={settings.defaultRoute}
        choices={[{ value: 'curve', label: t('edgeEditor.routeCurve') }, { value: 'orthogonal', label: t('edgeEditor.routeOrthogonal') }]}
        onChange={defaultRoute => change({ defaultRoute })} />
      {!preview && <EdgeCurvePreview settings={settings} />}
      <div className="settings-route-controls routing-parameters">
        {visibleFields.map(field => <RoutingValue key={field} field={field} value={valueFor(field)}
          settings={settings} onChange={changeValue} />)}
      </div>
    </section>
    <section className="canvas-routing-group settings-route-controls settings-section-divider" aria-label={t('edgeRouting.avoid')}>
      <div className="settings-route-controls">
        <div data-routing-avoid>
          <CanvasSettingSwitch label={t('edgeRouting.avoid')} checked={settings.avoidObstacles}
            labelAction={<SettingsHelp id={`${avoidanceId}-hint`} label={t('edgeRouting.avoid')}
              hint={t(settings.avoidObstacles ? 'edgeRouting.avoidOn' : 'edgeRouting.avoidOff')} />}
            aria-describedby={`${avoidanceId}-hint`}
            aria-controls={settings.avoidObstacles ? avoidanceId : undefined}
            onChange={() => change({ avoidObstacles: !settings.avoidObstacles })} />
        </div>
        {settings.avoidObstacles && <div id={avoidanceId}>
          <RoutingValue field="clearance" value={valueFor('clearance')} settings={settings} onChange={changeValue} />
        </div>}
      </div>
      {!preview && settings.avoidObstacles && <EdgeAvoidancePreview routeMode={settings.defaultRoute} obstacleClearance={settings.obstacleClearance} settings={settings} />}
    </section>
  </div>;
}
