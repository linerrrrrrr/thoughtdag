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
      // At extreme zoom even one line plus the footer may exceed the window.
      const focused = panel.querySelector('button:focus');
      if (focused && panel.scrollHeight > panel.clientHeight) {
        panel.scrollTop = panel.scrollHeight;
        focused.scrollIntoView({ block: 'nearest' });
      }
    });
    observer.observe(panel);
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
      className="fixed inset-0 z-[100] bg-black/25 flex items-center justify-center p-surface-inset animate-fade-in"
    >
      <div
        ref={ref} role="alertdialog" aria-modal="true" aria-labelledby={request.title ? titleId : undefined}
        aria-describedby={request.excerpt ? `${messageId} ${excerptId}` : messageId} tabIndex={-1}
        className="bg-card border border-line rounded-panel shadow-lg w-full max-w-[380px] max-h-full p-5 flex flex-col overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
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
        <div className="flex shrink-0 flex-wrap justify-end gap-2 mt-5">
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
              request.danger ? 'bg-danger-action hover:bg-danger-action-strong' : 'bg-action hover:bg-action-strong'
            }`}
          >
            {request.confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
