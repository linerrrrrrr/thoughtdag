import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useRef, useState } from 'react';
import { Loader2, MessageSquare, X } from 'lucide-react';
import type { ImportableConversation } from '../lib/import-chat';
import { importChatConversations } from '../lib/export';
import { useT, fmt } from '../i18n';

// Conversation picker for ChatGPT/Claude exports: each checked conversation
// becomes its own canvas.
export default function ImportChatModal({
  conversations,
  onClose,
  onDone,
}: {
  conversations: ImportableConversation[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  const layerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: true, refs: [layerRef], onDismiss: onClose, modal: true, dismissOnOutside: !busy, dismissOnEscape: !busy });

  const toggle = (i: number) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };

  const allSelected = checked.size === conversations.length;

  const doImport = async () => {
    if (checked.size === 0 || busy) return;
    setBusy(true);
    await importChatConversations([...checked].sort((a, b) => a - b).map((i) => conversations[i]));
    setBusy(false);
    onDone();
  };

  return (
    <div data-scrim="viewport" className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <div
        ref={layerRef} role="dialog" aria-modal="true" aria-label={t('import.title')} tabIndex={-1} data-import-chat-dialog data-dialog-layout="split"
        className="bg-card border border-line rounded-panel shadow-lg w-full max-w-lg max-h-[min(100%,calc(80*var(--ui-dvh)))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-line flex items-start justify-between gap-4">
          <div>
            <h2 className="text-section font-semibold text-ink">{t('import.title')}</h2>
            <p className="text-control text-ink-muted mt-1">{t('import.subtitle')}</p>
          </div>
          <button disabled={busy} onClick={onClose} aria-label={fmt(t('common.closeNamed'), { name: t('import.title') })} data-button="quiet" data-icon-only>
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        <div className="px-6 py-2 border-b border-line/60">
          <label data-cursor="action" className="flex items-center gap-2 text-control text-ink-muted select-none py-1">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => setChecked(allSelected ? new Set() : new Set(conversations.map((_, i) => i)))}
              className="rounded-control border-line text-accent focus:ring-accent w-3.5 h-3.5"
            />
            {t('import.selectAll')}
            <span className="ml-auto text-meta text-ink-faint uppercase tracking-wider">{conversations[0]?.source}</span>
          </label>
        </div>

        <ul data-dialog-body className="py-1">
          {conversations.map((c, i) => (
            <li key={i}>
              <label data-cursor="action" data-tooltip={c.title} data-tooltip-overflow
                className="flex items-center gap-3 px-6 py-2 hover:bg-wash transition-colors select-none">
                <input
                  type="checkbox"
                  checked={checked.has(i)}
                  onChange={() => toggle(i)}
                  className="rounded-control border-line text-accent focus:ring-accent w-3.5 h-3.5 shrink-0"
                />
                <MessageSquare size={14} strokeWidth={1.75} className="text-ink-faint shrink-0" />
                <span className="text-control text-ink truncate flex-1">{c.title}</span>
                <span className="text-meta text-ink-faint shrink-0">{fmt(t('import.messages'), { n: c.messageCount })}</span>
              </label>
            </li>
          ))}
        </ul>

        <div data-action-group="dialog" className="px-6 py-4 border-t border-line">
          <button disabled={busy} onClick={onClose} data-button="quiet">
            {t('common.cancel')}
          </button>
          <button
            onClick={() => void doImport()}
            aria-busy={busy || undefined} disabled={checked.size === 0 || busy}
            data-button="primary"
          >
            <span data-button-label>{fmt(t('import.confirm'), { n: checked.size })}</span>
            {busy && <Loader2 size={16} aria-hidden data-button-progress className="motion-safe:animate-spin" />}
          </button>
        </div>
      </div>
    </div>
  );
}
