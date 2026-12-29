import { useId, type ReactNode } from 'react';
import { FileText, MessageSquareText, Minus, Plus } from 'lucide-react';
import { useT } from '../i18n';
import { useAppZoom } from '../lib/app-zoom';
import { NODE_SHADOWS, SELECTION_SHADOWS, type Lighting, type Paper, type NodeShadow, type SelectionShadow } from '../lib/appearance';
import type { NodeDetailLevel } from '../types';
import { useUiStore } from '../lib/ui-store';
import { DETAIL_LEVELS } from '../lib/node-detail';
import { OVERVIEW_RULER_STYLES, RULER_TRACK_WIDTH, setRulerAppearance, useRulerAppearance, type RulerAppearance } from '../lib/overview-ruler-style';
import { rulerSelection, withRulerDesign, withRulerPreset } from '../lib/ruler-design';
import { RulerPresetStrip } from './ui/RulerPresetStrip';
import { RulerSample } from './RulerSample';
import CanvasLayoutChoices from './CanvasLayoutChoices';
import CanvasSettingSwitch from './CanvasSettingSwitch';
import ConnectionLayoutControls from './ConnectionLayoutControls';
import CanvasTypographySettings from './ui/CanvasTypographySettings';
import LangSwitch from './ui/LangSwitch';
import ProjectReadme from './ui/ProjectReadme';
import './CanvasLayoutPanel.css';
import './ui/SettingsFields.css';

export function NodePreferences() {
  const detail = useUiStore(state => state.canvasDetail);
  const setDetail = useUiStore(state => state.setCanvasDetail);
  const ruler = useRulerAppearance();
  return <div className="min-w-0" data-node-preferences>
    <CanvasTypographySettings><div className="settings-field-section">
      <NodeDetailChoices detail={detail} setDetail={setDetail} />
      <ConnectionLayoutControls compact />
      <RulerPresetChoices ruler={ruler} onRuler={setRulerAppearance} />
    </div></CanvasTypographySettings>
  </div>;
}

type Detail = 'auto' | NodeDetailLevel;

export function NodeDetailChoices({ detail, setDetail }: {
  detail: Detail;
  setDetail: (detail: Detail) => void;
}) {
  const t = useT();
  return <div className="settings-node-detail settings-inline-choices">
    <CanvasLayoutChoices label={t('detail.global')} value={detail} optionMarker="data-canvas-detail"
      choices={(['auto', ...DETAIL_LEVELS] as const).map(value => ({ value, label: t(`detail.${value}`) }))}
      onChange={setDetail} />
  </div>;
}

export function RulerPresetChoices({ ruler, onRuler, preview }: {
  ruler: RulerAppearance;
  onRuler: (next: RulerAppearance) => void;
  preview?: boolean;
}) {
  const t = useT();
  const { builtin: matched, name, quickWidth } = rulerSelection(ruler);
  const title = preview ? t('overviewRuler.catalog') : t('overviewRuler.title') + (!matched ? ' · ' + (name || t('overviewRuler.custom')) : '');
  const edit = <button type="button" data-ruler-customize data-button="secondary"
    onClick={() => useUiStore.getState().setVisualPreview({ section: 'nodes' })}>{t('overviewRuler.edit')}</button>;
  return <>
    <div data-ruler-appearance>
      {preview || ruler.saved?.length ? <RulerPresetStrip title={title} action={preview ? undefined : edit}
        ruler={ruler} onRuler={onRuler} /> : <AppearanceChoices title={title} action={edit}
        value={matched}
        options={OVERVIEW_RULER_STYLES.map(key => [key, t(`overviewRuler.${key}`)] as const)}
        preview={choice => <RulerSample style={choice} width={RULER_TRACK_WIDTH.initial} />}
        onChange={choice => onRuler(withRulerPreset(ruler, choice))} />}
    </div>
    {quickWidth && !preview && <label className="settings-field-row" data-ruler-width>
      <span className="settings-field-title">{t('overviewRuler.trackWidth')}</span>
      <select className="settings-field-control" data-editor="field" value={ruler.trackWidth}
        onChange={event => onRuler(withRulerDesign(ruler, { width: Number(event.target.value) }))}>
        {Array.from({ length: RULER_TRACK_WIDTH.max - RULER_TRACK_WIDTH.min + 1 }, (_, i) =>
          RULER_TRACK_WIDTH.min + i).map(n => <option key={n} value={n}>{n} px</option>)}
      </select>
    </label>}
  </>;
}

export function NodeShadowChoices({ nodeShadow, selectionShadow, onNodeShadow, onSelectionShadow }: {
  nodeShadow: NodeShadow;
  selectionShadow: SelectionShadow;
  onNodeShadow: (value: NodeShadow) => void;
  onSelectionShadow: (value: SelectionShadow) => void;
}) {
  const t = useT();
  return <>
    <div data-node-shadow-options>
      <AppearanceChoices title={t('nodeShadow.title')} value={nodeShadow}
        options={NODE_SHADOWS.map(key => [key, t(`nodeShadow.${key}`)] as const)}
        preview={choice => <span aria-hidden="true" className="settings-shadow-sample" data-node-shadow={choice}>
          <span data-shadow-face="chat"><MessageSquareText size={14} /></span>
          <span data-shadow-face="file"><FileText size={14} /></span>
        </span>}
        onChange={onNodeShadow} />
    </div>
    <div data-selection-shadow-options>
      <AppearanceChoices title={t('nodeShadow.selection')} value={selectionShadow}
        options={SELECTION_SHADOWS.map(key => [key, t(`nodeShadow.${key}`)] as const)}
        preview={choice => <span aria-hidden="true" className="settings-shadow-sample" data-selection-shadow={choice}>
          <span data-shadow-face="selected"><FileText size={14} /></span>
        </span>}
        onChange={onSelectionShadow} />
    </div>
  </>;
}

function AppearanceChoices<T extends string>({ title, action, value, options, preview, onChange }: {
  title: string;
  action?: ReactNode;
  value: T | undefined;
  options: ReadonlyArray<readonly [T, string]>;
  preview: (value: T) => ReactNode;
  onChange: (value: T) => void;
}) {
  const id = useId();
  const label = <span id={id} className="settings-field-title">{title}</span>;
  return <div className="settings-field-row">
    {action ? <div className="settings-choice-title">{label}{action}</div> : label}
    <div role="group" aria-labelledby={id} className="settings-appearance-choice flex overflow-hidden rounded-control border border-line text-control">
      {options.map(([choice, label]) => <button type="button" key={choice} aria-pressed={choice === value}
        onClick={() => onChange(choice)}
        className="flex min-h-8 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1.5 py-2 text-ink-muted transition-colors hover:bg-wash not-first:border-l not-first:border-line aria-pressed:bg-accent/10 aria-pressed:font-medium aria-pressed:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        {preview(choice)}{label}
      </button>)}
    </div>
  </div>;
}

export function CanvasAppearanceChoices({ lighting, paper, onLighting, onPaper }: {
  lighting: Lighting;
  paper: Paper;
  onLighting: (value: Lighting) => void;
  onPaper: (value: Paper) => void;
}) {
  const t = useT();
  return <>
    <div data-appearance-lighting>
      <AppearanceChoices title={t('settingsCanvas.theme')} value={lighting}
        options={[['light', t('appearance.light')], ['dark', t('appearance.dark')], ['system', t('appearance.system')]]}
        preview={choice => <span aria-hidden="true" className="settings-theme-sample" data-lighting={choice}>
          <span />{choice === 'system' && <span />}
        </span>}
        onChange={onLighting} />
    </div>
    <div data-appearance-paper>
      <AppearanceChoices title={t('settingsCanvas.background')} value={paper}
        options={[['plain', t('appearance.plain')], ['grid', t('appearance.grid')]]}
        preview={choice => <span aria-hidden="true" className="settings-paper-sample" data-paper={choice} />}
        onChange={onPaper} />
    </div>
  </>;
}

export function InterfacePreferences() {
  const t = useT();
  const zoom = useAppZoom();
  const zoomLabel = useId();
  const wheelPans = useUiStore(state => state.wheelPans);
  const annotationsHidden = useUiStore(state => state.annotationsHidden);
  const askInToolbar = useUiStore(state => state.askInToolbar);
  const askOnSelection = useUiStore(state => state.askOnSelection);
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
    </section>
    <section className="settings-field-section">
      <h4 className="text-title font-semibold">{t('settingsCanvas.controls')}</h4>
      <CanvasSettingSwitch label={t('toolbar.menuWheelPans')} checked={wheelPans} data-wheel-pans
        description={t('settingsCanvas.wheelHint')} helpPlacement="above"
        onChange={() => useUiStore.getState().setWheelPans(!wheelPans)} />
      <CanvasSettingSwitch label={t('toolbar.menuAnnotationsShow')} checked={!annotationsHidden} data-show-annotations
        description={t('settingsCanvas.annotationsHint')} helpPlacement="above"
        onChange={() => useUiStore.getState().setAnnotationsHidden(!annotationsHidden)} />
      <CanvasSettingSwitch label={t('settingsCanvas.askInToolbar')} checked={askInToolbar} data-ask-in-toolbar
        description={t('settingsCanvas.askInToolbarHint')} helpPlacement="above"
        onChange={() => useUiStore.getState().setAskInToolbar(!askInToolbar)} />
      <CanvasSettingSwitch label={t('settingsCanvas.askOnSelection')} checked={askOnSelection} data-ask-on-selection
        description={t('settingsCanvas.askOnSelectionHint')} helpPlacement="below"
        onChange={() => useUiStore.getState().setAskOnSelection(!askOnSelection)} />
    </section>
    <ProjectReadme />
  </div>;
}
