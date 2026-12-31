import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { fmt, useT } from '../../i18n';
import { officeReviewSnapshot, subscribeOfficeReview } from '../../lib/agents/office-review';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';

export default function OfficeReviewDialog() {
  const review = useSyncExternalStore(subscribeOfficeReview, officeReviewSnapshot);
  return review && <OfficeReview review={review} />;
}

function OfficeReview({ review }: { review: NonNullable<ReturnType<typeof officeReviewSnapshot>> }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const title = useId();
  const [selected, setSelected] = useState(() => review.rows.map(() => true));
  const cancel = () => review.resolve([]);
  useDismissableLayer({ open: true, refs: [ref], modal: true, priority: 110, dismissOnOutside: false, onDismiss: cancel });
  const count = selected.filter(Boolean).length;
  return <div data-scrim="viewport" className="fixed inset-0 z-[170] grid place-items-center p-4" data-cursor="neutral" data-office-review>
    <div ref={ref} role="dialog" aria-modal="true" data-dialog-layout="split" aria-labelledby={title} tabIndex={-1}
      className="w-full max-w-2xl rounded-panel border border-line shadow-lg bg-card p-5 text-control text-ink">
      <h2 id={title} className="text-heading font-semibold">{t('officeReview.title')}</h2>
      <div data-dialog-body className="my-3 divide-y divide-line">
        {review.rows.map((row, index) => <label key={index} className="flex items-start gap-related py-3">
          <input type="checkbox" className="mt-1 shrink-0" checked={selected[index]}
            onChange={event => setSelected(current => current.map((value, i) => i === index ? event.target.checked : value))} />
          <span className="block min-w-0 [overflow-wrap:anywhere]">
            <span className="block text-title font-semibold">#{row.nodeNumber} · {row.name}</span>
            <span className="block text-ink-muted">{row.location} · {t(row.card ? 'officeReview.card' : row.draft ? 'officeReview.draft' : 'officeReview.file')}</span>
            <span className="block mt-2 whitespace-pre-wrap text-body text-ink-muted"><del>{row.before}</del></span>
            {row.result !== undefined && <span className="block text-ink-muted">{t('officeReview.cached')} {row.result}</span>}
            <span className="block whitespace-pre-wrap text-body text-accent-strong">{row.after || t('officeReview.empty')}</span>
            {row.type === 'formula' && <span className="block text-ink-muted">{t('officeReview.formula')}</span>}
          </span>
        </label>)}
      </div>
      <div data-action-group="form">
        <button type="button" autoFocus data-button="quiet" onClick={cancel}>{t('common.cancel')}</button>
        <button type="button" data-office-apply data-button="primary"
          disabled={!count} onClick={() => review.resolve(selected.flatMap((value, index) => value ? [index] : []))}>
          {fmt(t('officeReview.apply'), { n: count })}
        </button>
      </div>
    </div>
  </div>;
}
