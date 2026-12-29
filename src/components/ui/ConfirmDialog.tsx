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
  const excerptId = useId();
  const messageId = useId();
  useDismissableLayer({ open: !!request, refs: [ref], onDismiss: () => resolveConfirm(false), modal: true });
  // A new request can replace an open dialog without remounting its buttons.
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    // Preserve the two-button Tab cycle unless there is text to scroll.
    const observer = new ResizeObserver(entries => {
      for (const { target } of entries) {
        if (target !== panel && target instanceof HTMLElement) target.tabIndex = target.scrollHeight > target.clientHeight ? 0 : -1;
      }
    });
    panel.scrollTop = 0;
    for (const section of panel.querySelectorAll('h3, p')) {
      section.scrollTop = 0;
      observer.observe(section);
    }
    initialButton.current?.focus({ preventScroll: true });
    return () => observer.disconnect();
  }, [request]);

  if (!request) return null;
  const initialFocus = request.initialFocus ?? (request.danger ? 'cancel' : 'confirm');

  return (
    <div
      data-scrim="viewport" data-scrim-light="neutral" className="fixed inset-0 z-[100] flex items-center justify-center p-surface-inset animate-fade-in"
    >
      <div
        ref={ref} role="alertdialog" aria-modal="true" data-dialog-layout="flow" aria-labelledby={request.title ? titleId : messageId}
        aria-describedby={[request.title && messageId, request.excerpt && excerptId].filter(Boolean).join(' ') || undefined} tabIndex={-1}
        className="bg-card border border-line rounded-panel shadow-lg w-full max-w-[380px] p-5 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {request.title && (
          <h3 id={titleId} className="text-title font-semibold text-ink mb-1.5 shrink-0 max-h-[min(3lh,calc(25*var(--ui-dvh)))] overflow-y-auto">
            {request.title}
          </h3>
        )}
        {request.excerpt && (
          <p id={excerptId} className="text-body text-ink-muted whitespace-pre-line min-h-lh max-h-[8lh] overflow-y-auto rounded-content bg-wash px-related mb-related">
            {request.excerpt}
          </p>
        )}
        <p id={messageId} className={`text-body text-ink-muted whitespace-pre-line min-h-lh overflow-y-auto ${request.excerpt ? 'shrink-0 max-h-[calc(40*var(--ui-dvh))]' : ''}`}>
          {request.message}
        </p>
        <div data-action-group="dialog" className="mt-5">
          <button
            onClick={() => resolveConfirm(false)}
            ref={initialFocus === 'cancel' ? initialButton : null}
            data-button="quiet"
          >
            {request.cancelLabel ?? t('common.cancel')}
          </button>
          <button
            onClick={() => resolveConfirm(true)}
            ref={initialFocus === 'confirm' ? initialButton : null}
            data-button={request.danger ? 'danger' : 'primary'}
          >
            {request.confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
