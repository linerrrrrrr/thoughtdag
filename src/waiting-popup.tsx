import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, MessageCircleQuestion, ShieldAlert, X } from 'lucide-react';
import { ApprovalPrompt } from './components/ui/ApprovalPrompt';
import { fmt, useI18n, useT } from './i18n';
import { handleDismissableLayerKeyDown, useDismissableLayer } from './lib/use-dismissable-layer';

const popup = window.waitingPopup!;

export function WaitingPopup({ notice }: { notice: WaitingNotice }) {
  const { token, request, count } = notice;
  const t = useT();
  const content = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(notice.draft);
  const [sending, setSending] = useState(request.answered);
  const dismiss = () => popup.act({ token, type: 'dismiss' });
  useDismissableLayer({ open: true, refs: [content], dismissOnOutside: false, restoreFocus: false, onDismiss: dismiss });

  // Measure the natural content, even if the display limits the window height.
  useLayoutEffect(() => {
    const body = content.current!;
    const measure = () => popup.resize(token, Math.ceil(body.getBoundingClientRect().height));
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    measure();
    return () => observer.disconnect();
  }, [token]);

  const approval = (request.kind ?? 'confirm') === 'confirm';
  const title = t(approval ? 'approval.noticeConfirm' : request.kind === 'select' ? 'approval.noticeSelect' : 'approval.noticeAsk');
  const Icon = approval ? ShieldAlert : MessageCircleQuestion;
  return (
    <section data-waiting-popup role="dialog" aria-label={title} className="h-full overflow-y-auto bg-card text-ink"
      onKeyDownCapture={e => { if (e.key === 'Escape') handleDismissableLayerKeyDown(e.nativeEvent); }}>
      <div ref={content} className="px-4 pb-4">
        <header className="sticky top-0 z-30 flex items-center gap-2 bg-card py-2.5 text-control">
          <img src="/favicon.svg" alt="" width="20" height="20" />
          <span className="font-semibold">ThoughtDAG</span>
          {count > 1 && <span className="text-ink-muted">{fmt(t('approval.noticeCount'), { n: count })}</span>}
          <button type="button" data-waiting-open onClick={() => popup.act({ token, type: 'open' })}
            className="ml-auto flex items-center gap-1 rounded-control px-2 py-1.5 text-ink-muted hover:bg-wash hover:text-ink">
            {t('approval.noticeOpen')} <ArrowUpRight size={15} aria-hidden />
          </button>
          <button type="button" data-waiting-dismiss onClick={dismiss} aria-label={t('approval.noticeDismiss')}
            className="grid h-control-size w-control-size shrink-0 place-items-center rounded-control text-ink-muted hover:bg-wash hover:text-ink">
            <X size={17} aria-hidden />
          </button>
        </header>
        {/* Show details and decision controls only after deliberate interaction.
            An incoming window must never put Allow under an unrelated click. */}
        {!expanded ? (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Icon aria-hidden size={22} className={approval ? 'text-amber-600' : 'text-accent'} />
            <h1 className="min-w-32 flex-1 text-title font-semibold">{title}</h1>
            <button type="button" data-waiting-review className="rounded-control bg-action px-4 py-2 text-control font-medium text-white hover:bg-action-strong"
              onClick={() => setExpanded(true)}>{t('approval.noticeReview')}</button>
          </div>
        ) : (
          <ApprovalPrompt request={sending ? { ...request, answered: sending } : request} draft={draft}
            onDraft={next => {
              setDraft(next);
              popup.act({ token, type: 'draft', draft: next });
            }}
            onAnswer={(answer, mark, allowDir) => {
              if (sending) return;
              setSending(mark);
              popup.act({ token, type: 'answer', answer, allowDir });
            }} />
        )}
      </div>
    </section>
  );
}

const root = createRoot(document.getElementById('root')!);
window.dispatchEvent(new Event('thoughtdag:appearance-ready'));
const unsubscribe = popup.onRequest(notice => {
  useI18n.setState({ lang: notice.lang });
  document.documentElement.lang = notice.lang === 'zh' ? 'zh-CN' : 'en';
  document.documentElement.dataset.theme = notice.theme;
  root.render(<WaitingPopup key={notice.token} notice={notice} />);
});
import.meta.hot?.dispose(unsubscribe);
