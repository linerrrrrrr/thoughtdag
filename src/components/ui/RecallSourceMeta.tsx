import type { ReactNode } from 'react';
import { fmt, useDateLocale, useT } from '../../i18n';
import { sourceName } from '../../lib/source-navigation';

// Keep the date recorded in the source, even when viewed in a different time zone.
const dates = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'UTC' }),
  'en-US': new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }),
};

export default function RecallSourceMeta({ runner, at, origin, updated, children }: {
  runner: string; at?: string | null; origin?: string; updated?: boolean; children?: ReactNode;
}) {
  const t = useT();
  const locale = useDateLocale();
  const day = at?.slice(0, 10);
  const timestamp = day ? Date.parse(day) : NaN;
  const validDay = Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day;
  const date = !validDay ? '' : locale === 'zh-CN'
    ? dates['zh-CN'].formatToParts(timestamp).map(part => part.value).join(' ')
    : dates['en-US'].format(timestamp);
  const source = fmt(t('panel.sourceFrom'), { name: sourceName(runner) });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-ink-faint" data-recall-source>
      {updated ? (
        date && <time dateTime={day} className="tabular-nums whitespace-nowrap">{fmt(t('mp.updatedAt'), { d: date })}</time>
      ) : (
        <span className="min-w-0 rounded-tag border border-line px-1.5 py-px" data-recall-source-tag
          data-tooltip={origin ? `${source}\n${origin}` : source}>
          <span className="font-mono break-words">{runner}</span>
          {date && <> <span className="whitespace-nowrap">
            <span className="mx-control-gap">·</span> <time dateTime={day}>{date}</time>
          </span></>}
        </span>
      )}
      {children}
    </div>
  );
}
