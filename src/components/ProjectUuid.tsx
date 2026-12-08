import { Copy } from 'lucide-react';
import { useT } from '../i18n';
import { copyText } from '../lib/export';
import { toast } from '../lib/ui-store';

export default function ProjectUuid({ id, compact = false }: { id: string; compact?: boolean }) {
  const t = useT();
  const label = t('switcher.copyUuid');
  return (
    <button type="button" data-project-uuid data-project-uuid-compact={compact || undefined}
      className="flex min-w-0 basis-full items-baseline gap-1 text-left text-meta text-ink-muted hover:text-accent focus-visible:text-accent"
      data-tooltip={compact ? `${label} · ${id}` : label} aria-label={`${label} ${id}`}
      onClick={event => {
        event.stopPropagation();
        void copyText(id).catch(() => toast('error', t('local.copyFailed')));
      }}>
      <Copy size={13} strokeWidth={1.75} className="shrink-0 self-center" aria-hidden />
      <span className="shrink-0">UUID</span>
      <code className="min-w-0 select-all [overflow-wrap:anywhere]">{compact ? id.slice(0, 8) : id}</code>
    </button>
  );
}
