import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import type { Attachment } from '../types';
import { downloadAttachment } from '../lib/attachment-actions';
import { toast } from '../lib/ui-store';
import { useT } from '../i18n';

/** Download a detached copy of the node's current saved file. */
export default function DocumentOriginalButton({ attachment, compact = false, inMenu = false }: {
  attachment: Attachment; compact?: boolean; inMenu?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await downloadAttachment(attachment);
    } catch {
      toast('error', t('document.originalUnavailable'));
    } finally { setBusy(false); }
  };
  return <button type="button" onClick={() => void download()} disabled={busy}
    role={inMenu ? 'menuitem' : undefined} aria-label={inMenu ? undefined : t('document.downloadFile')}
    data-document-original={attachment.id}
    className={inMenu ? undefined : `${compact ? 'w-6 h-6' : 'w-8 h-8'} shrink-0 flex items-center justify-center rounded-control text-ink-muted hover:bg-wash hover:text-ink disabled:opacity-40`}>
    {busy ? <Loader2 size={compact ? 13 : 15} className="animate-spin" /> : <Download size={compact ? 13 : 15} strokeWidth={1.75} />}
    {inMenu && t('document.downloadFile')}
  </button>;
}
