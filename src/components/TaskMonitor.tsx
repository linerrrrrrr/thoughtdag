import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Clock3, RefreshCw, X } from 'lucide-react';
import { fmt, useDateLocale, useT } from '../i18n';
import { AGENT_RUNTIMES } from '../lib/agents/agent-runtime';
import { readCodexUsage, type CodexUsage } from '../lib/agents/codex-usage';
import { displayModelName } from '../lib/model-sources';
import { NodePulseIcon } from '../lib/ui-icons';
import { useUiStore } from '../lib/ui-store';
import { planAccountLabel } from '../../runtime/api-model-sources.mjs';
import { planUsage } from '../lib/plan-chat';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useCanvasToolCard } from '../lib/use-canvas-tool-card';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useProjects } from '../store/projects';
import { useRunningTasks, type RunningTask } from '../store/running-tasks';
import './TaskMonitor.css';

function windowLabel(minutes: number, locale: string) {
  const unit = minutes % 1440 === 0 ? 'day' : minutes % 60 === 0 ? 'hour' : 'minute';
  const size = { day: 1440, hour: 60, minute: 1 }[unit];
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(minutes / size);
}

/** Mounted only while the monitor is open. Keep the last reading visible during refresh. */
export function SubscriptionUsage() {
  const t = useT();
  const selected = useUiStore(state => state.selectedModel);
  const account = planAccountLabel(selected);
  const locale = useDateLocale();
  const [request, setRequest] = useState({ retry: false });
  const [reading, setReading] = useState<{ request: typeof request; usage: CodexUsage | null }>();
  const pending = request !== reading?.request;
  useEffect(() => {
    if (account) return;
    let disposed = false;
    // Cancel a discarded mount before it starts a local runtime probe.
    let timer = window.setTimeout(async () => {
      const usage = await readCodexUsage(request.retry);
      if (disposed) return;
      setReading({ request, usage });
      timer = window.setTimeout(() => setRequest({ retry: false }), 60_000);
    }, 0);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [request, account]);

  if (account) return <section className="border-t border-line px-4 pt-2 pb-4" data-task-usage>
    <a className="text-control text-accent hover:underline" href={planUsage(selected)} target="_blank" rel="noreferrer">
      {account} · {t('plan.usage')}
    </a>
  </section>;

  const usage = reading?.usage;
  const credits = usage?.credits;
  const plan = usage?.planType;
  const title = fmt(t('taskMonitor.usage'), { source: AGENT_RUNTIMES.codex.label });
  return <section className="border-t border-line px-4 pt-2 pb-4" aria-label={title} data-task-usage>
    <div className="flex items-center gap-2 -mr-2">
      <h3 className="text-control font-medium">{title}</h3>
      {plan && <span className="text-meta text-ink-muted capitalize [overflow-wrap:anywhere]">{plan}</span>}
      <button type="button" className="canvas-toolbar-button ml-auto" aria-label={t('taskMonitor.refresh')}
        disabled={pending} onClick={() => setRequest({ retry: true })} data-task-usage-refresh>
        <RefreshCw size={14} strokeWidth={1.75} aria-hidden className={pending ? 'activity-spinner' : undefined} />
      </button>
    </div>
    {!usage && <p role="status" className="mt-1 text-control text-ink-muted">
      {t(pending ? 'taskMonitor.loading' : 'taskMonitor.unavailable')}
    </p>}
    {usage?.windows.map(({ windowMinutes, remainingPercent, resetsAt }, i) => {
      const label = windowMinutes === 10080 ? t('taskMonitor.weekly')
        : windowMinutes ? windowLabel(windowMinutes, locale) : t('taskMonitor.period');
      const reset = resetsAt && new Date(resetsAt * 1000).toLocaleString(locale,
        { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      return <div key={i} className="mt-2" data-task-usage-window>
        <div className="flex items-baseline flex-wrap gap-x-2 text-control">
          <span>{label}</span>
          {reset && <span className="text-meta text-ink-faint">{fmt(t('taskMonitor.reset'), { time: reset })}</span>}
          <span className="ml-auto font-medium tabular-nums">{fmt(t('taskMonitor.remaining'), { n: remainingPercent.toLocaleString(locale) })}</span>
        </div>
        <div className="mt-1 h-1 rounded-content bg-wash overflow-hidden" aria-hidden>
          <div className="h-full rounded-content bg-accent" style={{ width: remainingPercent + '%' }} />
        </div>
      </div>;
    })}
    {credits && <div className="flex justify-between gap-2 mt-3 text-control">
      <span>{t('taskMonitor.credits')}</span>
      <span className="font-medium tabular-nums">{credits.unlimited ? t('taskMonitor.unlimited') : credits.balance}</span>
    </div>}
  </section>;
}

export default function TaskMonitor({ onLocate }: { onLocate: (task: RunningTask) => void }) {
  const t = useT();
  const locale = useDateLocale();
  const tasks = useRunningTasks();
  const projects = useProjects(state => state.projects);
  const switching = useProjects(state => state.switching);
  const [requested, setOpen] = useState(false);
  const open = useCanvasToolCard('task-monitor', requested, () => setOpen(false), { placement: 'left' });
  const position = useCanvasPanelPosition(open, 'left');
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismissableLayer({ open, refs: [trigger, panel], dismissOnFocusOutside: true, restoreFocusRef: trigger,
    onDismiss: () => setOpen(false) });
  useEffect(() => { if (open) panel.current?.focus({ preventScroll: true }); }, [open]);

  const entry = fmt(t('taskMonitor.entry'), { n: tasks.length });
  return <>
    <button ref={trigger} type="button" className="canvas-toolbar-button" data-task-monitor-trigger
      aria-label={entry} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      data-tooltip={entry} data-tooltip-icon-only onClick={() => setOpen(value => !value)}>
      <NodePulseIcon size={16} strokeWidth={1.75} aria-hidden />
      {tasks.length > 0 && <span className="text-meta font-medium tabular-nums" aria-hidden
        data-awaiting={tasks.some(task => task.awaitingApproval) || undefined}>{tasks.length}</span>}
    </button>
    {open && <div ref={panel} id={id} role="dialog" tabIndex={-1} aria-label={entry}
      className="canvas-tool-panel canvas-tool-menu" style={position} data-task-monitor-panel>
      <header className="flex items-center gap-2 pl-4 pr-2">
        <h2 className="text-title font-semibold">{t('taskMonitor.title')}</h2>
        <span className="text-meta text-ink-muted tabular-nums">{tasks.length}</span>
        <button type="button" className="canvas-toolbar-button ml-auto" aria-label={t('common.close')} onClick={() => setOpen(false)}>
          <X size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </header>
      {!tasks.length ? <p className="px-4 pt-1 pb-4 text-control text-ink-muted">{t('taskMonitor.empty')}</p>
        : <ul className="task-monitor-list">
          {tasks.map(task => {
            const name = projects.find(project => project.id === task.projectId)?.name || t('library.untitledCanvas');
            const question = task.question.trim() || t('ctx.unnamedNode');
            const model = displayModelName(task.model);
            const details = [name, model].filter(Boolean).join(' · ');
            const label = question + ' · ' + details;
            const time = new Date(task.startedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
            const status = task.awaitingApproval ? t('taskMonitor.awaiting') : fmt(t('taskMonitor.started'), { time });
            return <li key={task.key}>
              <button type="button" className="task-monitor-row" disabled={switching}
                data-running-task={task.key} data-project-id={task.projectId} data-node-id={task.nodeId}
                aria-label={fmt(t('taskMonitor.locate'), { task: label }) + ' · ' + status}
                data-tooltip={label} data-tooltip-overflow onClick={() => { setOpen(false); onLocate(task); }}>
                <span className="flex-1 min-w-0">
                  <span className="block truncate font-medium">{question}</span>
                  <span className="flex items-center gap-2 mt-0.5 text-meta text-ink-muted">
                    <span className="truncate">{details}</span>
                    <span className="shrink-0 ml-auto flex items-center gap-1" data-awaiting={task.awaitingApproval || undefined}>
                      {task.awaitingApproval && <Clock3 size={12} aria-hidden />}{status}
                    </span>
                  </span>
                </span>
                <ChevronRight size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-ink-faint" />
              </button>
            </li>;
          })}
        </ul>}
      <SubscriptionUsage />
    </div>}
  </>;
}
