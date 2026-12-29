import { CircleHelp } from 'lucide-react';
import { fmt, useT } from '../../i18n';

export default function SettingsHelp({ id, label, hint, above }: { id: string; label: string; hint: string; above?: boolean }) {
  const t = useT();
  return <>
    <button type="button" data-tooltip={hint} data-tooltip-toggle data-tooltip-above={above || undefined} aria-expanded="false"
      aria-label={fmt(t('common.helpFor'), { name: label })} aria-describedby={id}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-wash hover:text-ink focus-visible:outline-accent focus-visible:-outline-offset-2 aria-expanded:text-accent">
      <CircleHelp size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
    <span id={id} hidden>{hint}</span>
  </>;
}
