import { useId, type ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useT } from '../i18n';
import { useAppZoom } from '../lib/app-zoom';
import { useAppearance } from '../lib/appearance';
import { useUiStore } from '../lib/ui-store';
import { DETAIL_LEVELS } from '../lib/node-detail';
import CanvasLayoutChoices from './CanvasLayoutChoices';
import CanvasSettingSwitch from './CanvasSettingSwitch';
import ConnectionLayoutControls from './ConnectionLayoutControls';
import CanvasTypographySettings from './ui/CanvasTypographySettings';
import LangSwitch from './ui/LangSwitch';
import './CanvasLayoutPanel.css';
import './ui/SettingsFields.css';

export function NodePreferences() {
  const t = useT();
  const detail = useUiStore(state => state.canvasDetail);
  const setDetail = useUiStore(state => state.setCanvasDetail);
  return <div className="min-w-0" data-node-preferences>
    <CanvasTypographySettings><div className="settings-field-section">
      <div className="settings-node-detail settings-inline-choices">
        <CanvasLayoutChoices label={t('detail.global')} value={detail} optionMarker="data-canvas-detail"
          choices={(['auto', ...DETAIL_LEVELS] as const).map(value => ({ value, label: t(`detail.${value}`) }))}
          onChange={setDetail} />
      </div>
      <ConnectionLayoutControls compact />
    </div></CanvasTypographySettings>
  </div>;
}

function AppearanceChoices<T extends string>({ title, value, options, preview, onChange }: {
  title: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  preview: (value: T) => ReactNode;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return <div className="settings-field-row">
    <span id={id} className="settings-field-title">{title}</span>
    <div role="group" aria-labelledby={id} className="settings-appearance-choice flex overflow-hidden rounded-control border border-line text-control">
      {options.map(([choice, label]) => <button type="button" key={choice} aria-pressed={choice === value}
        onClick={() => onChange(choice)}
        className="flex min-h-8 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1.5 py-2 text-ink-muted transition-colors hover:bg-wash not-first:border-l not-first:border-line aria-pressed:bg-accent/10 aria-pressed:font-medium aria-pressed:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        {preview(choice)}{label}
      </button>)}
    </div>
  </div>;
}

export function InterfacePreferences() {
  const t = useT();
  const zoom = useAppZoom();
  const zoomLabel = useId();
  const lighting = useAppearance(state => state.lighting);
  const paper = useAppearance(state => state.paper);
  const wheelPans = useUiStore(state => state.wheelPans);
  const annotationsHidden = useUiStore(state => state.annotationsHidden);
  return <div className="min-w-0" data-interface-preferences>
    <section className="settings-field-section">
      <h4 className="text-title font-semibold">{t('settingsCanvas.appearance')}</h4>
      <div className="settings-field-row" data-menu-language>
        <span className="settings-field-title">{t('lang.label')}</span>
        <div className="settings-appearance-choice"><LangSwitch variant="menu" /></div>
      </div>
      <div className="settings-field-row" data-appearance-zoom>
        <span id={zoomLabel} className="settings-field-title">{t('settingsCanvas.zoom')}</span>
        <div role="group" aria-labelledby={zoomLabel}
          className="settings-appearance-choice flex flex-wrap items-center gap-control-gap text-control">
          <div className="flex items-center overflow-hidden rounded-control border border-line">
            <button type="button" aria-label={t('settingsCanvas.zoomOut')} disabled={!zoom.canDecrease}
              onClick={() => zoom.step(-1)} className="grid w-10 place-items-center enabled:hover:bg-wash disabled:opacity-40">
              <Minus size={16} aria-hidden="true" />
            </button>
            <output aria-labelledby={zoomLabel} className="grid min-h-control-size w-16 place-items-center border-x border-line font-medium tabular-nums">
              {zoom.percent}%
            </output>
            <button type="button" aria-label={t('settingsCanvas.zoomIn')} disabled={!zoom.canIncrease}
              onClick={() => zoom.step(1)} className="grid w-10 place-items-center enabled:hover:bg-wash disabled:opacity-40">
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <button type="button" disabled={zoom.percent === 100} onClick={() => zoom.step(0)}
            className="min-h-control-size self-stretch rounded-control border border-line px-3 text-ink enabled:hover:bg-wash disabled:text-ink-faint">
            {t('settingsCanvas.zoomReset')}
          </button>
        </div>
      </div>
      <div data-appearance-lighting>
        <AppearanceChoices title={t('settingsCanvas.theme')} value={lighting}
          options={[['light', t('appearance.light')], ['dark', t('appearance.dark')], ['system', t('appearance.system')]]}
          preview={choice => <span aria-hidden="true" className="settings-theme-sample" data-lighting={choice}>
            <span />{choice === 'system' && <span />}
          </span>}
          onChange={useAppearance.getState().setLighting} />
      </div>
      <div data-appearance-paper>
        <AppearanceChoices title={t('settingsCanvas.background')} value={paper}
          options={[['plain', t('appearance.plain')], ['grid', t('appearance.grid')]]}
          preview={choice => <span aria-hidden="true" className="settings-paper-sample" data-paper={choice} />}
          onChange={useAppearance.getState().setPaper} />
      </div>
    </section>
    <section className="settings-field-section">
      <h4 className="text-title font-semibold">{t('settingsCanvas.controls')}</h4>
      <CanvasSettingSwitch label={t('toolbar.menuWheelPans')} checked={wheelPans} data-wheel-pans
        description={t('settingsCanvas.wheelHint')}
        onChange={() => useUiStore.getState().setWheelPans(!wheelPans)} />
      <CanvasSettingSwitch label={t('toolbar.menuAnnotationsShow')} checked={!annotationsHidden}
        description={t('settingsCanvas.annotationsHint')} data-show-annotations
        onChange={() => useUiStore.getState().setAnnotationsHidden(!annotationsHidden)} />
    </section>
  </div>;
}
