import { useId, useLayoutEffect, useRef } from 'react';
import { Cable, ChevronRight, Plus } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { runtimeOf } from '../../lib/agents/agent-runtime';
import { connectionFor, connectionModels, joinParts, toolName } from '../../lib/model-connections';
import type { agentEffortGroups } from '../../lib/model-sources';
import type { ConnectionSettingsState } from '../../lib/use-connection-settings';
import { useUiStore } from '../../lib/ui-store';
import type { AgentRuntime } from '../../types';
import AgentEffortSettings from './AgentEffortSettings';
import type { OpenSource } from './AnswerModelSettings';
import ConnectionLogo from './ConnectionLogo';

interface Props {
  runtime: AgentRuntime;
  group?: ReturnType<typeof agentEffortGroups>[number];
  state: ConnectionSettingsState;
  add: OpenSource;
  open: boolean;
  onToggle: (button: HTMLButtonElement) => void;
}

export default function AgentToolSettings({ runtime, group, state, add, open, onToggle }: Props) {
  const t = useT();
  const { data, defaults, sources, pendingFor } = state;
  const entry = useUiStore(s => s.connectionEntry);
  const current = runtimeOf(entry?.model) === runtime && connectionFor(sources, entry?.model);
  const preferred = runtimeOf(defaults.agent) === runtime && connectionFor(sources, defaults.agent);
  const linked = sources.filter(s => connectionModels(s, 'agent', runtime).length > 0)
    .sort((a, b) => Number(b === preferred) - Number(a === preferred));
  const pending = sources.flatMap(source => pendingFor(runtime, source) ?? []);
  const rows = [...linked, ...pending.map(req => req.source).filter(source => !linked.includes(source))];
  const canAdd = !!data?.runtimes?.[runtime]?.apiConnections && (runtime === 'codex' || runtime === 'pi');
  const canSignIn = !!data?.planChat && (runtime === 'codex' || runtime === 'copilot' && data.planChat.copilot);
  const root = useRef<HTMLElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const element = root.current;
    if (!open || !element) return;
    const viewport = element.closest('.settings-page-scroll');
    const focus = viewport && element.clientHeight > viewport.clientHeight ? element.firstElementChild : element;
    focus?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  return <section className="agent-group agent-tool" ref={root} data-runtime={runtime}>
    <button type="button" className="agent-group-heading agent-tool-toggle" aria-expanded={open}
      aria-controls={open ? id : undefined} data-agent-connection-toggle onClick={e => onToggle(e.currentTarget)}>
      <ConnectionLogo source={runtime} size={21} />
      <span className="agent-heading-copy">
        <span className="text-title font-semibold">{toolName(runtime)}</span>
        {data?.runtimes?.[runtime]?.bundled && <span className="connection-badge text-meta">{t('connections.bundled')}</span>}
        {linked.some(item => item === preferred) && <span className="connection-badge text-meta">{t('connections.defaultAgent')}</span>}
        {linked.length ? <span className="text-meta text-ink-muted">{fmt(t('connections.readyCount'), { n: linked.length })}</span>
          : !pending.length && <span className="text-meta text-ink-muted">{t(data?.agentsPending ? 'connection.checking'
            : !group ? 'connections.notInstalled' : 'connections.noConnections')}</span>}
        {!!pending.length && <span className="text-meta connection-warning">{fmt(t('connections.pendingCount'), { n: pending.length })}</span>}
      </span>
      <ChevronRight data-disclosure-indicator size={15} aria-hidden />
    </button>
    {open && <div id={id} data-agent-connection-details>
      {!!rows.length && <div className="agent-row agent-links">
        <h4 className="agent-effort-label font-medium">
          <span className="agent-tile"><Cable size={17} aria-hidden /></span>{t('connections.source')}
        </h4>
        <div className="agent-sources">
          {rows.map(source => {
            const request = pending.find(req => req.source === source);
            return <div className="agent-source-row agent-link-row" data-connection-id={source.id} key={source.id}>
              <span className="agent-provider">
                <span className="font-medium">{source.name}</span>
                <span className="text-meta text-ink-muted">{joinParts(source.service !== source.name && source.service, source.origin)}</span>
              </span>
              <span className="connection-actions">
                {source === current && <span className="connection-badge text-meta">{t('connections.current')}</span>}
                {linked.includes(source) && (source === preferred
                  ? <span className="connection-badge text-meta">{t('connections.defaultConnection')}</span>
                  : <span className="connection-ready text-meta">{t('connections.usable')}</span>)}
                {request && <button type="button" className="settings-add-button" data-check-connection
                  onClick={() => state.setChecking(request)}>{t('connections.check')}</button>}
              </span>
            </div>;
          })}
        </div>
      </div>}
      {!linked.length && <div className="agent-empty connection-actions text-ink-muted">
        {!group || (!canSignIn && !canAdd)
          ? <span>{data?.runtimes?.[runtime]?.error || t(!group ? 'connections.notInstalled' : 'connections.noConnections')}</span>
          : <>
            {canSignIn && <button className="connection-link" type="button" onClick={() => add('accounts', 'agent', runtime)}>
              <Plus size={14} aria-hidden />{t('connections.signIn')}</button>}
            {canAdd && <button className="connection-link" type="button" onClick={() => add('apis', 'agent', runtime)}>
              <Plus size={14} aria-hidden />{t('connections.apiAdd')}</button>}
          </>}
      </div>}
      {group && group.levels.length > 0 && <AgentEffortSettings group={group} sources={linked} />}
    </div>}
  </section>;
}
