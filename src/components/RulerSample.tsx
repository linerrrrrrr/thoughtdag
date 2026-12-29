import { useId, useMemo } from 'react';
import { rulerPreset, rulerNumberScale, type OverviewRulerStyle, type RulerDesign } from '../lib/ruler-design';
import { bandTones, readingCut, readingInk, referenceReadingBand } from '../lib/ruler-gradient';
import { rulerGlyph, rulerMapSize, rulerRail } from '../lib/ruler-glyph';

/** Both settings diagrams use the canvas geometry. The compact version includes a card for scale. */
export function RulerSample({ style, width, sampleId, tall = false, strip = false, design = rulerPreset(style, width) }: {
  style: OverviewRulerStyle; width: number; sampleId?: string; tall?: boolean; strip?: boolean; design?: RulerDesign;
}) {
  const gradient = useId();
  const band = useMemo(() => design.reading ? referenceReadingBand(design) : undefined, [design]);
  const height = strip ? 78 : tall ? 128 : 56;
  const inset = tall ? 8 : 3;
  const { columns, outer: end } = rulerRail(design);
  const main = columns[0];
  const map = rulerMapSize(design, main.width);
  const span = Math.max(38, end + 3);
  const tone = 'rgb(' + bandTones[design.tone].join(' ') + ')';
  const yOf = (i: number) => strip ? 11 + i * 18 : tall ? 18 + i * 30 : 10 + i * 12;
  return <svg aria-hidden="true" className="settings-ruler-sample text-meta" data-ruler-sample={sampleId ?? style}
    width={strip ? 46 : tall ? 40 : 72} height={strip ? 78 : tall ? 128 : 48} viewBox={`0 0 ${span + (tall || strip ? 2 : 44)} ${height}`}>
    {!tall && !strip && <>
      <rect x="1" y="1" width="43" height="54" rx="6" fill="var(--color-card)" stroke="var(--color-line-strong)" />
      <path d="M2 12h41 M8 21h28 M8 27h22 M8 36h28 M8 42h18" stroke="var(--color-line-strong)" strokeWidth="2" />
    </>}
    <g transform={strip ? `translate(${(span + 2 - end - main.left) / 2})` : tall ? undefined : 'translate(44)'}>
      {design.spans && <path d={`M${main.left - 2} ${yOf(0)}V${yOf(3) - 4} M${main.left - 2} ${yOf(3)}V${height - inset}`}
        stroke="var(--ruler-chapter-color)" strokeOpacity=".45" strokeWidth="2" />}
      {design.solid && columns.map((col, i) => <rect key={i} x={col.left} y={inset} width={col.width}
        height={height - 2 * inset} rx={Math.min(3, col.width / 2)}
        fill={i && i === columns.length - 1 ? 'var(--ruler-highlight-track)' : 'var(--ruler-chapter-track)'} />)}
      {band && <>
        <defs><linearGradient id={gradient} x2="0" y2="1">
          {Array.from({ length: 25 }, (_, i) => <stop key={i} offset={i / 24} stopColor={tone}
            stopOpacity={band.gain * band.depth(i / 24)} />)}
        </linearGradient></defs>
        <rect x={main.left} y={height * .14} width={main.width} height={height * .52} fill={`url(#${gradient})`} />
      </>}
      {design.lines && <path stroke="var(--ruler-section-color)" strokeOpacity=".56" strokeWidth={map.weight}
        d={Array.from({ length: Math.floor((height - 2 * inset) / design.step) }, (_,i) => {
          const y = inset + 2 + i * design.step;
          if ([0,1,2,3].some(j => Math.abs(y - yOf(j)) < (design.mark !== 'ticks' && j % 3 === 0 ? design.numberSize / 2 + 1 : 2))) return '';
          return `M${main.left + map.left} ${y}h${map.length * [.72,.53,.92,.65,.42][i % 5]}`;
        }).join('')} />}
      {(['chapter', 'section', 'highlight', 'chapter'] as const).map((kind, i) => {
        const glyph = rulerGlyph(style, kind, width, 2, design);
        const base = 'var(--ruler-' + kind + '-color)';
        const depth = band?.depth((yOf(i) / height - .14) / .52) ?? 0;
        const ink = !band || i === 2 && design.lanes === 'separate' ? base : design.method === 'slant'
          ? readingCut(design, depth, band.gain, band.crossing, false) > .5 ? 'white' : base
          : readingInk(design, depth, band.maxWhite, kind === 'highlight', false).replace('var(--ruler-base-ink)', base) || base;
        return <g key={i} transform={`translate(0 ${yOf(i)})`}
          fill={ink}>
          {glyph.labelX != null && <text transform={`translate(${glyph.labelX}) scale(${rulerNumberScale(design)})`} textAnchor="middle" dominantBaseline="central">{i === 0 ? '01' : '02'}</text>}
          {design.point && kind === 'highlight'
            ? <circle cx={glyph.end - glyph.height / 2} r={glyph.height / 2} />
            : !(design.mark === 'number' && kind === 'chapter') && <rect x={glyph.left} y={-glyph.height / 2}
                width={glyph.width} height={glyph.height} rx={Math.min(2, glyph.height / 2)} />}
        </g>;
      })}
    </g>
  </svg>;
}
