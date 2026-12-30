import { useId, useState, type ReactNode } from 'react';
import { BookOpen, Columns2, Ruler, Scaling, type LucideIcon } from 'lucide-react';
import { useT } from '../../i18n';
import { RULER_LINE_STEPS, rulerCurveDefaults, rulerDesign, rulerNumberWidth, rulerPlan, rulerSizeLimits, type RulerSizeKey, withRulerDesign, type RulerAppearance, type RulerDesign } from '../../lib/ruler-design';
import type { VisualSettings } from '../../lib/visual-settings';
import { bandColor } from '../../lib/ruler-gradient';
import { NodeDetailChoices, RulerPresetChoices } from '../CanvasPreferences';
import CanvasLayoutChoices from '../CanvasLayoutChoices';
import CanvasSettingSwitch from '../CanvasSettingSwitch';
import { RulerSample } from '../RulerSample';
import { RulerReadingCurves } from './RulerReadingCurves';
import './RulerDesignPanel.css';

export function RulerSlider({ label, min, max, step = 1, value, onChange, unit = 'px', divisor = 1, sizeKey }: {
  sizeKey?: RulerSizeKey;
  label: string; min: number; max: number; step?: number; value: number;
  onChange: (n: number) => void; unit?: string; divisor?: number;
}) {
  const id = useId();
  const text = String(value / divisor) + (unit === '%' ? '' : ' ') + unit;
  return <div className="ruler-slider text-control">
    <label htmlFor={id}>{label}</label>
    <input id={id} data-ruler-size={sizeKey} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text}
      onChange={event => onChange(Number(event.target.value))} />
    <output htmlFor={id} className="text-ink-muted">{text}</output>
  </div>;
}

type View = { key: string; label: string; icon: LucideIcon; content: ReactNode };

export function RulerViews({ label, views }: {
  label: string; views: View[];
}) {
  const id = useId();
  const [active, setActive] = useState(views[0].key);
  return <div className="ruler-views">
    <div className="ruler-nav" role="tablist" aria-label={label} aria-orientation="vertical">
      {views.map(({ key, label, icon: Icon }, i) =>
        <button key={key} type="button" role="tab" className="text-control" id={id + '-tab-' + key}
          aria-selected={key === active} aria-controls={id + '-' + key} tabIndex={key === active ? 0 : -1}
          data-ruler-view={key} onClick={() => setActive(key)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const n = views.length;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1
              : event.key === 'ArrowDown' ? (i + 1) % n : event.key === 'ArrowUp' ? (i + n - 1) % n : -1;
            if (next < 0) return;
            event.preventDefault();
            setActive(views[next].key);
            document.getElementById(id + '-tab-' + views[next].key)?.focus();
          }}>
          <Icon size={15} aria-hidden="true" />{label}
        </button>)}
    </div>
    {views.map(({ key, content }) =>
      <div key={key} role="tabpanel" hidden={key !== active} data-ruler-page={key} id={id + '-' + key}
        aria-labelledby={id + '-tab-' + key}>{content}</div>)}
  </div>;
}

export function RulerDesignPanel({ value, onChange, detail, setDetail, dark }: {
  dark: boolean;
  value: RulerAppearance; onChange: (next: RulerAppearance) => void;
  detail: VisualSettings['detail']; setDetail: (detail: VisualSettings['detail']) => void;
}) {
  const t = useT();
  const d = rulerDesign(value);
  const patch = (changes: Partial<RulerDesign>) => onChange(withRulerDesign(value, changes));
  const plan = rulerPlan(d);
  const numbered = plan.chapter.number;
  const canResize = plan.layout.width !== undefined;
  const minWidth = numbered && d.lanes === 'shared' ? Math.ceil(rulerNumberWidth(d)) : 4;
  const sizeSlider = (key: RulerSizeKey, label = t(`overviewRuler.${key}`)) =>
    <RulerSlider sizeKey={key} label={label} {...rulerSizeLimits(key)} value={d[key]} onChange={n => patch({ [key]: n })} />;
  const variation = (change: Partial<RulerDesign>) =>
    <RulerSample strip style={value.style} width={d.width} design={{ ...d, ...change }} />;
  const views: View[] = [
    { key: 'ticks', label: t('overviewRuler.tick'), icon: Ruler, content: <>
        <CanvasLayoutChoices label={t('overviewRuler.range')} value={d.fillRange ? 'fill' : 'content'} optionMarker="data-ruler-range"
          choices={(['content', 'fill'] as const).map(value => ({ value, label: t(`overviewRuler.${value}`) }))}
          onChange={v => patch({ fillRange: v === 'fill' })} />
        <CanvasLayoutChoices label={t('overviewRuler.mark')} value={d.mark} optionMarker="data-ruler-mark"
          choices={(['dash', 'number', 'ticks'] as const).map(value => ({ value,
            label: t(`overviewRuler.${value === 'number' ? 'digits' : value}`) }))}
          onChange={mark => patch({ mark })} />
        <CanvasSettingSwitch data-ruler-spans label={t('overviewRuler.spans')} checked={d.spans}
          onChange={() => patch({ spans: !d.spans })} />
        <CanvasLayoutChoices label={t('overviewRuler.sectionMark')} value={d.section} optionMarker="data-ruler-section"
          choices={(['short', 'long', 'point'] as const).map(value => ({ value,
            label: t(value === 'short' ? 'overviewRuler.bar' : value === 'long' ? 'overviewRuler.long' : 'overviewRuler.dot') }))}
          onChange={section => patch({ section })} />
      </> },
    { key: 'sizes', label: t('overviewRuler.sizes'), icon: Scaling, content: <>
        {sizeSlider('nodeGap')}
        {numbered && sizeSlider('numberSize')}
        {plan.chapter.tick && sizeSlider('chapterLength')}
        {plan.chapter.tick && sizeSlider('chapterWeight')}
        {d.section !== 'point' && sizeSlider('sectionLength')}
        {sizeSlider('sectionWeight', d.section === 'point' ? t('overviewRuler.sectionSize') : undefined)}
        {sizeSlider('highlightLength', d.point ? t('overviewRuler.linkedLength') : undefined)}
        {sizeSlider('highlightWeight', d.point ? t('overviewRuler.highlightSize') : undefined)}
        {d.lines && sizeSlider('mapWidth')}
        {d.lines && sizeSlider('mapWeight')}
        {d.lines && <CanvasLayoutChoices label={t('overviewRuler.step')} value={String(d.step)} optionMarker="data-ruler-step"
          choices={RULER_LINE_STEPS.map(step => ({ value: String(step), label: step + ' px' }))}
          onChange={v => patch({ step: Number(v) })} />}
      </> },
    { key: 'window', label: t('overviewRuler.progressLabel'), icon: BookOpen, content: <>
        <CanvasSettingSwitch data-ruler-layer="reading" label={t('overviewRuler.readCue')} checked={d.reading}
          onChange={() => patch({ reading: !d.reading })} />
        {d.reading && <>
          <RulerReadingCurves design={d} dark={dark} onChange={patch} />
          <RulerSlider label={t('overviewRuler.maxLength')} min={36} max={120} step={4} value={d.maxLength} onChange={maxLength => patch({ maxLength })} />
          <RulerSlider label={t('overviewRuler.tail')} min={0} max={70} value={d.tail} unit="%" divisor={10} onChange={tail => patch({ tail })} />
          <RulerSlider label={t('overviewRuler.power')} min={25} max={100} value={d.power} unit="%" onChange={power => patch({ power })} />
          <CanvasLayoutChoices label={t('overviewRuler.tone')} value={String(d.tone)} optionMarker="data-ruler-tone"
            choices={(dark ? ['iceBlue', 'mistViolet', 'mistSilver'] as const : ['skyBlue', 'celadon', 'blueGray'] as const).map((key, i) => ({
              value: String(i), label: t(`overviewRuler.${key}`),
              preview: <span aria-hidden="true" className="ruler-tone" style={{ backgroundColor: bandColor(i, dark) }} />,
            }))}
            onChange={v => patch({ tone: Number(v) })} />
          <CanvasLayoutChoices label={t('overviewRuler.method')} value={d.method} optionMarker="data-ruler-method"
            choices={(['slant', 'luminance', 'complement'] as const).map(value => ({ value, label: t(`overviewRuler.${value}`) }))}
            onChange={method => {
              const { inkStart, inkEnd } = rulerCurveDefaults(method);
              patch({ method, inkStart, inkEnd });
            }} />
        </>}
      </> },
    { key: 'fine', label: t('overviewRuler.track'), icon: Columns2, content: <>
        <CanvasLayoutChoices label={t('overviewRuler.lanes')} value={d.lanes} optionMarker="data-ruler-lanes"
          choices={(['shared', 'separate'] as const).map(value => ({ value, preview: variation({ lanes: value }),
            label: t(`overviewRuler.${value}`) }))}
          onChange={lanes => patch({ lanes })} />
        <CanvasSettingSwitch data-ruler-layer="solid" label={t('overviewRuler.solid')} checked={d.solid}
          onChange={() => patch({ solid: !d.solid })} />
        <CanvasSettingSwitch data-ruler-layer="trackContent" label={t('overviewRuler.trackContent')} checked={d.trackContent}
          onChange={() => patch({ trackContent: !d.trackContent })} />
        {canResize && <RulerSlider label={t('overviewRuler.width')} min={minWidth} max={24}
          value={Math.max(minWidth, d.width)} onChange={width => patch({ width })} />}
        {(!numbered || d.lanes !== 'shared') && <CanvasLayoutChoices label={t('overviewRuler.align')} value={d.align}
          choices={(['center', 'end', 'out'] as const).map(value => ({ value, label: t(`overviewRuler.${value}`) }))}
          onChange={align => patch({ align })} />}
        <CanvasSettingSwitch data-ruler-layer="lines" label={t('overviewRuler.bodyRows')} checked={d.lines}
          onChange={() => patch({ lines: !d.lines })} />
      </> },
  ];
  return <section className="ruler-designer" data-ruler-designer data-ruler-theme={dark ? 'dark' : 'light'}>
    <NodeDetailChoices detail={detail} setDetail={setDetail} />
    <RulerPresetChoices preview ruler={value} onRuler={onChange} />
    <RulerViews label={t('visual.parameters')} views={views} />
  </section>;
}
