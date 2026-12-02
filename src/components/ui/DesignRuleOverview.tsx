import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useI18n, useT } from '../../i18n';
import { ruleFamilies, ruleScenes, type RuleFamily, type RuleScene } from '../../lib/design-rule-families';
import CanvasLayoutChoices from '../CanvasLayoutChoices';
import './SettingsFields.css';
import './DesignRuleOverview.css';

// The point is on the actual part. The third coordinate routes the callout around the specimen.
const targets: Record<RuleFamily, readonly [number, number, number]> = {
  shell: [139, 39, 16], reading: [189, 70, 12], handles: [356, 45, 17],
  bodyInsets: [151, 107, 163], overviewType: [311, 144, 169], compactLayout: [390, 134, 162],
  coordinates: [126, 51, 20], edges: [268, 82, 13], frames: [355, 39, 14],
  ports: [218, 95, 155], clearance: [268, 125, 166], ruler: [402, 99, 160],
  toolbar: [168, 47, 15], interfaceType: [266, 81, 12], corners: [395, 34, 17],
  settings: [194, 132, 162], rhythm: [248, 112, 168], collection: [352, 130, 161],
};

function RuleSpecimen({ scene }: { scene: RuleScene }) {
  const t = useT();
  if (scene === 'node') return <g>
    <rect className="map-paper" x="138" y="29" width="239" height="120" rx="12" />
    <path className="map-stroke" d="M138 60H377" />
    <circle className="map-accent" cx="156" cy="45" r="3" />
    <path className="map-ink-line" d="M167 45h44" />
    <rect className="map-soft" x="345" y="36" width="22" height="18" rx="4" />
    <path className="map-icon" d="M351 45h10m-5-5v10" />
    <text className="map-title" x="159" y="83">{t('paradigm.addHuman')}</text>
    <rect className="map-tint" x="247" y="88" width="110" height="17" rx="6" />
    <path className="map-text-line" d="M159 111h77m-77 12h54" />
    <path className="map-dimension" d="M139 101v12m12-12v12m-12-6h12" />
    <rect className="map-paper" x="262" y="119" width="143" height="36" rx="8" />
    <rect className="map-tint" x="272" y="127" width="18" height="20" rx="4" />
    <path className="map-icon" d="M278 133h6m-6 4h6m-6 4h4" />
    <text className="map-label" x="299" y="141">{t('canvasType.sampleFile')}</text>
    <path className="map-dimension" d="M387 124h6m-3 0v21m-3 0h6" />
  </g>;
  if (scene === 'canvas') return <g>
    <rect className="map-frame" x="106" y="30" width="313" height="118" rx="10" />
    <text className="map-label" x="318" y="48">{t('canvasType.sampleFrame')}</text>
    <path className="map-dimension" d="M118 53h19m-12-10v17" />
    <path className="map-edge" d="M216 95C270 95 262 71 321 71m-7-4 7 4-7 4" />
    <rect className="map-paper" x="137" y="72" width="81" height="45" rx="7" />
    <rect className="map-paper" x="320" y="55" width="68" height="54" rx="7" />
    <text className="map-title" x="147" y="92">A</text><text className="map-title" x="331" y="76">B</text>
    <path className="map-text-line" d="M148 103h44m140-14h41m-41 8h27" />
    <rect className="map-paper" x="214" y="91" width="8" height="8" rx="2" />
    <rect className="map-paper" x="316" y="67" width="8" height="8" rx="2" />
    <path className="map-dimension" d="M218 121v8m102-8v8m-102-4h102" />
    <path className="map-icon" d="M402 64v46m-5-37h10m-8 12h6m-8 14h10" />
  </g>;
  return <g>
    <rect className="map-paper" x="130" y="29" width="270" height="123" rx="11" />
    <rect className="map-soft" x="140" y="38" width="92" height="18" rx="5" />
    <path className="map-icon" d="M147 47h8m-4-4v8m12-4h13m9 0h5m9 0h9" />
    <path className="map-stroke" d="M130 63h270m-178 0v89" />
    <rect className="map-tint" x="142" y="76" width="67" height="15" rx="4" />
    <path className="map-text-line" d="M149 84h36m-36 21h45m-45 16h32m-32 13h40" />
    <text className="map-title" x="239" y="87">{t('library.title')}</text>
    <path className="map-ink-line" d="M240 102h52" />
    <path className="map-dimension" d="M244 107h8m-4 0v10m-4 0h8" />
    <rect className="map-soft" x="238" y="117" width="66" height="26" rx="4" />
    <rect className="map-soft" x="311" y="117" width="73" height="26" rx="4" />
    <path className="map-text-line" d="M246 127h34m-34 7h23m67-7h36m-36 7h24" />
  </g>;
}

interface Props {
  scene: RuleScene;
  onScene: (scene: RuleScene) => void;
  onOpen: (family: RuleFamily) => void;
}

export default function DesignRuleOverview({ scene, onScene, onOpen }: Props) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const id = useId();
  const [hot, setHot] = useState<RuleFamily | null>(null);
  const parts = ruleScenes[scene];
  return <div className="rule-overview" data-rule-overview={scene}>
    <div className="settings-inline-choices">
      <CanvasLayoutChoices label={t('canvasType.overview')} value={scene} optionMarker="data-rule-scene"
        choices={(['node', 'canvas', 'interface'] as const).map(value => ({ value, label: t(`canvasType.scene.${value}`) }))}
        onChange={value => { setHot(null); onScene(value); }} />
    </div>
    <figure className="rule-map">
      <div className="rule-map-layout">
        <div className="rule-map-art">
          <svg viewBox="0 0 540 182" aria-hidden="true">
            <RuleSpecimen scene={scene} />
            {parts.map((part, index) => {
              const [x, y, bend] = targets[part];
              const start = 90 + 180 * (index % 3);
              return <g key={part} className="map-leader" data-hot={part === hot || undefined}>
                <path d={`M${start} ${index < 3 ? 0 : 182} V${bend} H${x} V${y}`} />
                {part === hot && <circle className="map-halo" cx={x} cy={y} r="9" />}
                <circle cx={x} cy={y} r="3" />
              </g>;
            })}
          </svg>
          {parts.map(part => {
            const [x, y] = targets[part];
            // A native label makes the point and its caption one keyboard action.
            return <label key={part} htmlFor={id + part} aria-hidden="true" className="rule-map-point" data-cursor="action"
              style={{ left: x / 540 * 100 + '%', top: y / 182 * 100 + '%' }}
              onPointerEnter={() => setHot(part)} onPointerLeave={() => setHot(null)} />;
          })}
        </div>
        {parts.map((part, index) => <button type="button" key={part} id={id + part} className="rule-map-callout"
          style={{ gridRow: index < 3 ? 1 : 3, gridColumn: index % 3 + 1 }} aria-labelledby={id + '-label-' + part}
          data-rule-family={part} data-hot={part === hot || undefined}
          onFocus={() => setHot(part)} onBlur={() => setHot(null)}
          onPointerEnter={() => setHot(part)} onPointerLeave={() => setHot(null)} onClick={() => onOpen(part)}>
          <span id={id + '-label-' + part}>{ruleFamilies[part].label[lang]}</span><ChevronRight size={13} aria-hidden="true" />
        </button>)}
      </div>
      <figcaption className="text-control text-ink-muted">{t('canvasType.mapHint')}</figcaption>
    </figure>
  </div>;
}
