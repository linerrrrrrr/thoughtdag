import { LoaderCircle } from 'lucide-react';
import { useId } from 'react';
import { useT } from '../i18n';
import type { CanvasLibraryPreview as Preview } from '../lib/canvas-library-preview';

interface Props { preview: Preview | null | undefined; active?: boolean; large?: boolean }

export default function CanvasLibraryPreview({ preview, active = false, large = false }: Props) {
  const t = useT();
  const arrowId = useId();
  return <span className={`canvas-library-preview${large ? ' is-large' : ''}`}>
    {preview === undefined ? <LoaderCircle size={17} className="canvas-library-loading" />
      : !preview?.cards.length ? <span className="text-meta">{t(preview?.count === 0 ? 'library.emptyCanvas' : 'library.previewFailed')}</span>
        : <svg viewBox="0 0 220 112" preserveAspectRatio="xMidYMid meet" focusable="false" role="img" aria-label={t('library.previewPanorama')}>
          <defs><marker id={arrowId} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="3" markerHeight="3" orient="auto-start-reverse">
            <path d="M0 0 6 3 0 6z" className="canvas-library-map-arrow" />
          </marker></defs>
          {preview.cards.filter(card => card.kind === 'frame').map(card => (
            <rect key={card.id} className="canvas-library-map-frame" x={card.x} y={card.y} width={card.width} height={card.height} rx="2.5" />
          ))}
          {preview.wires.map(wire => <path key={wire.id} className="canvas-library-map-edge" d={wire.path}
            data-relation={wire.relation} markerStart={wire.relation === 'bidirectional' ? `url(#${arrowId})` : undefined}
            markerEnd={wire.relation === 'association' ? undefined : `url(#${arrowId})`} />)}
          {preview.cards.filter(card => card.kind !== 'frame').map(card => {
            const { width, height } = card;
            return <g key={card.id} className={`canvas-library-map-node is-${card.kind}`} transform={`translate(${card.x} ${card.y})`}>
              <rect className="canvas-library-map-shell" width={width} height={height} rx={Math.min(2.6, width / 6, height / 6)} />
              {width > 8 && height > 6 && <>
                <path className="canvas-library-map-title" d={`M${width * .09} ${height * .2}h${width * .55}`} />
                <path className="canvas-library-map-rule" d={`M0 ${height * .34}h${width}`} />
                {card.question && <rect className="canvas-library-map-question" x={width * .29} y={height * .45} width={width * .62} height={height * .13} rx=".7" />}
                {card.answer && <path className="canvas-library-map-answer" d={`M${width * .09} ${height * .73}h${width * .7}m-${width * .7} ${height * .12}h${width * .43}`} />}
              </>}
            </g>;
          })}
        </svg>}
    {active && <span className="canvas-library-card-flag text-meta">{t('library.currentCanvas')}</span>}
  </span>;
}
