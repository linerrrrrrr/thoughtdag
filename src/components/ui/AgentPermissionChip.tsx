import { useEffect, useId, useRef } from 'react';
import { Check, ChevronDown, ChevronRight, Hand, Shield, ShieldAlert, ShieldCheck, ShieldEllipsis } from 'lucide-react';
import { useT, type MessageKey } from '../../i18n';
import type { ProjectMeta } from '../../store/projects';
import { setGuardMode } from '../../lib/agents/agent-runtime';
import { agentPermission } from '../../lib/agents/canvas-settings';
import { toast } from '../../lib/ui-store';
import type { AgentPermissionMode, AgentRuntime } from '../../types';

const icons = { native: Shield, ask: ShieldCheck, auto: ShieldEllipsis, allow: ShieldAlert };
const labels: Record<AgentPermissionMode, MessageKey> = {
  native: 'agent.permNative', ask: 'agent.permAsk', auto: 'agent.permAuto', allow: 'agent.permAllow',
};
const askHints: Record<AgentRuntime, MessageKey> = {
  codex: 'agent.permAskCodex', pi: 'agent.permAskPi', 'claude-code': 'agent.permAskClaude',
};

export default function AgentPermissionChip({ runtime, label, canvas, open, onToggle }: {
  runtime: AgentRuntime; label: string; canvas: ProjectMeta;
  open: boolean; onToggle: (button: HTMLButtonElement) => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const mode = agentPermission(canvas, runtime);
  const Icon = icons[mode];
  useEffect(() => {
    if (open) root.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  const choose = (next: AgentPermissionMode) => {
    if (next === 'native') trigger.current?.focus({ preventScroll: true });
    void setGuardMode(next, runtime, canvas.id).catch(() => toast('error', t('storage.writeFailed')));
  };
  const option = (value: Exclude<AgentPermissionMode, 'native'>, hint: MessageKey) => (
    <button type="button" className="agent-permission-option" aria-pressed={mode === value}
      data-agent-permission={value} onClick={() => choose(value)}>
      {value === 'ask' ? <Hand size={16} aria-hidden="true" /> : value === 'auto'
        ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2 21 6v7c0 5-5 8-9 9-4-1-9-4-9-9V6z" /><path d="m8 9 3 3-3 3m5 0h3" />
          </svg> : <ShieldAlert size={16} aria-hidden="true" />}
      <span className="agent-copy">
        <span className="font-semibold text-ink">{t(labels[value])}</span>
        <span className="text-meta text-ink-muted">{t(hint)}</span>
      </span>
      {mode === value && <Check size={16} aria-hidden="true" />}
    </button>
  );
  return <div className="agent-row agent-permission" ref={root} data-agent-permissions={runtime} data-open={open}>
    <div className="agent-permission-anchor">
      <button ref={trigger} type="button" className="agent-permission-trigger"
        data-agent-permission-chip={mode} aria-expanded={open} aria-controls={menuId} onClick={event => onToggle(event.currentTarget)}>
        <span className="agent-tile"><Icon size={18} aria-hidden="true" /></span>
        <span className="agent-copy">
          <span className="font-medium">{label}</span>
          <span className="text-ink-muted" data-agent-permission-summary>{t(labels[mode])}</span>
        </span>
        {open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
      </button>
      {open && mode !== 'native' && <button type="button" className="agent-permission-reset text-ink-muted"
        data-agent-permission-reset onClick={() => choose('native')}>{t('agent.permRestore')}</button>}
    </div>
    {open && <div id={menuId} role="group" aria-label={label} className="agent-permission-choices" data-agent-permission-menu>
      {option('ask', askHints[runtime])}
      {runtime !== 'pi' && option('auto', runtime === 'codex' ? 'agent.permAutoCodex' : 'agent.permAutoClaude')}
      {option('allow', 'agent.permAllowHint')}
    </div>}
  </div>;
}
