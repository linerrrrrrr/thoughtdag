import { useRef, useId, useLayoutEffect } from 'react';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useUiStore } from '../../lib/ui-store';
import { useT } from '../../i18n';

export default function ConfirmDialog() {
  const request = useUiStore((s) => s.confirmRequest);
  const resolveConfirm = useUiStore((s) => s.resolveConfirm);
  const t = useT();

  const ref = useRef<HTMLDivElement>(null);
  const initialButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();
  useDismissableLayer({ open: !!request, refs: [ref], onDismiss: () => resolveConfirm(false), modal: true });
  // A new request can replace an open dialog without remounting its buttons.
  useLayoutEffect(() => {
    initialButton.current?.focus({ preventScroll: true });
  }, [request]);

  if (!request) return null;
  const initialFocus = request.initialFocus ?? (request.danger ? 'cancel' : 'confirm');

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/25 flex items-center justify-center animate-fade-in"
    >
      <div
        ref={ref} role="alertdialog" aria-modal="true" aria-labelledby={request.title ? titleId : undefined} aria-describedby={messageId} tabIndex={-1}
        className="bg-card border border-line rounded-panel shadow-lg w-[380px] p-5"
        onClick={(e) => e.stopPropagation()}
      >
        {request.title && (
          <h3 id={titleId} className="text-title font-semibold text-ink mb-1.5">{request.title}</h3>
        )}
        <p id={messageId} className="text-body text-ink-muted whitespace-pre-line [overflow-wrap:anywhere]">{request.message}</p>
        <div className="flex justify-end gap-2 mt-5">
          <button
            onClick={() => resolveConfirm(false)}
            ref={initialFocus === 'cancel' ? initialButton : null}
            className="text-control text-ink-muted hover:text-ink px-4 py-2 rounded-control hover:bg-wash transition-colors"
          >
            {request.cancelLabel ?? t('common.cancel')}
          </button>
          <button
            onClick={() => resolveConfirm(true)}
            ref={initialFocus === 'confirm' ? initialButton : null}
            className={`text-control text-white px-4 py-2 rounded-control transition-colors ${
              request.danger ? 'bg-red-500 hover:bg-red-600' : 'bg-action hover:bg-action-strong'
            }`}
          >
            {request.confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
