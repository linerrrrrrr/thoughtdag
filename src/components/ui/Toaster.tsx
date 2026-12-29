import { useLayoutEffect, useRef } from 'react';
import { followFeedback } from '../../lib/feedback-placement';
import LadderJobCard from './LadderJobCard';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useT } from '../../i18n';
import { useUiStore, type ToastItem } from '../../lib/ui-store';

const KIND_STYLES: Record<ToastItem['kind'], string> = {
  error: 'border-danger/25 bg-danger-wash text-danger',
  success: 'border-success/25 bg-success-wash text-success',
  info: 'border-line bg-card text-ink-muted',
};

const KIND_ICONS: Record<ToastItem['kind'], typeof Info> = {
  error: AlertCircle,
  success: CheckCircle2,
  info: Info,
};

export default function Toaster() {
  const translate = useT();
  const jobShowing = useUiStore((s) => !!s.ladderJob);
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);
  const readingNode = useUiStore((s) => s.panelOpen && !s.attachmentTarget ? s.panelNodeId : null);

  const stack = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (stack.current) return followFeedback(stack.current);
  }, [toasts, jobShowing, readingNode]);
  if (!toasts.length && !jobShowing) return null;

  return (
    <div ref={stack} data-feedback-stack>
      {toasts.length > 0 && <div data-toaster>
        {toasts.map((t) => {
          const Icon = KIND_ICONS[t.kind];
          return (
            <div
              key={t.id} role={t.kind === 'error' ? 'alert' : 'status'}
              className={`flex items-start gap-2.5 border rounded-overlay shadow-lg px-4 py-3 animate-fade-in ${KIND_STYLES[t.kind]}`}
            >
              <Icon size={16} strokeWidth={1.75} className="shrink-0 mt-0.5" />
              {/* message owns the full row; the action drops below it — a long
                  action label once crushed the message to two chars a line */}
              <div className="flex-1 min-w-0">
                <p className="text-control break-words">{t.message}</p>
                {t.action && (
                  <button
                    onClick={() => { t.action!.run(); dismissToast(t.id); }}
                    data-button="secondary" className="mt-2"
                  >
                    {t.action.label}
                  </button>
                )}
              </div>
              <button
                aria-label={translate('toast.dismiss')}
                onClick={() => dismissToast(t.id)}
                data-button="quiet" data-icon-only className="-my-1 -me-2"
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            </div>
          );
        })}
      </div>}
      <LadderJobCard />
    </div>
  );
}
