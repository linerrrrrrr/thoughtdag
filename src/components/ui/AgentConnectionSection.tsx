import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, PanelsTopLeft, Plug, RefreshCw } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { ensureAgentsFresh, recheckAgents, useModels } from '../../lib/use-models';
import { canRetryAgentHost } from '../../lib/agents/host';
import { runtimeOf } from '../../lib/agents/agent-runtime';
import { diskStorageNamespace } from '../../lib/disk-storage';
import { agentEffortGroups } from '../../lib/model-sources';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useProjects } from '../../store/projects';
import { useStore } from '../../store';
import { AGENT_RULES_FILE, disableCanvasRules, openCanvasRules } from '../../lib/agents/canvas-rules';
import { rulesNode } from '../../lib/agents/canvas-rule-source';
import { nodeKindIcons } from '../../lib/content-icons';
import type { AgentRuntime } from '../../types';
import AgentCwdChip from './AgentCwdChip';
import AgentPermissionChip from './AgentPermissionChip';
import AgentEffortSettings from './AgentEffortSettings';
import './AgentConnectionSection.css';

/** Discovery is independent of the canvas. It never starts a turn or changes access. */
export default function AgentConnectionSection() {
  const t = useT();
  const data = useModels();
  const canvas = useProjects(state => state.projects.find(project => project.id === state.activeId));
  const rules = useStore(state => rulesNode(canvas, state.nodes));
  const rulesFile = rules?.data.stepKind === 'file' ? rules.data.attachments[0] : undefined;
  const rulesHint = !rules && canvas?.agentRulesNodeId ? 'agent.rulesInactive'
    : rules && !(rulesFile?.content ?? rules.data.question).trim() ? 'agent.rulesEmpty' : 'agent.rulesHint';
  const rulesId = useId();
  const groups = agentEffortGroups(data);
  const [checking, setChecking] = useState(true);
  const [expanded, setExpanded] = useState<AgentRuntime | 'connection' | null>(null);
  const connectionId = useId();
  const permissionId = useId();
  const page = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = checking || !!data?.agentsPending;
  const connected = groups.length > 0;
  const showDetails = expanded === 'connection' || !connected;
  const hasWorkspace = diskStorageNamespace() !== 'browser' || !!window.desktopAgents?.canvasWorkspace;

  useEffect(() => {
    let active = true;
    void ensureAgentsFresh().finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);
  useDismissableLayer({
    open: !!expanded && connected, refs: [page], restoreFocusRef: trigger,
    onDismiss: () => setExpanded(null),
  });
  const toggle = (key: AgentRuntime | 'connection', button: HTMLButtonElement) => {
    trigger.current = button;
    setExpanded(previous => previous === key ? null : key);
  };
  const reconnect = () => {
    setChecking(true);
    void recheckAgents().finally(() => setChecking(false));
  };

  return <div ref={page} className="agent-connection text-control" data-agent-connection-page>
    <div data-agent-connection-status={pending ? 'pending' : connected ? 'connected' : 'disconnected'}>
      <div className="agent-context">
        <div className="agent-context-name">
          <span className="font-medium">{t('settings.agentCanvas')}</span>
          <span className="agent-canvas-name" data-tooltip={canvas?.name}>
            <PanelsTopLeft size={15} aria-hidden="true" /><span className="truncate">{canvas?.name}</span>
          </span>
        </div>
        <button type="button" className="settings-add-button" data-agent-connection-toggle
          aria-expanded={showDetails} aria-controls={connectionId} disabled={!connected}
          onClick={event => toggle('connection', event.currentTarget)}>
          {pending ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Plug size={15} aria-hidden="true" />}
          {t('settings.agentConnection')}
          {showDetails ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        </button>
      </div>
      {showDetails && <div className="agent-connection-overview" id={connectionId}>
        <div className="min-w-0" role="status">
          {groups.map(({ runtime, label }) => <div key={runtime} className="agent-connection-runtime">
            <span className="font-medium">{label}</span>
            <span className="agent-connection-model-count text-ink-muted">{fmt(t('connection.modelCount'), {
              n: data?.models.filter(model => runtimeOf(model.id) === runtime).length ?? 0,
            })}</span>
          </div>)}
          {!connected && <p className="agent-connection-message text-ink-muted">
            {pending ? t('connection.checking') : !window.desktopAgents
              ? t(canRetryAgentHost() ? 'connection.agentHostUnavailable' : 'connection.agentHostRequired')
              : Object.values(data?.runtimes ?? {}).find(status => status.error)?.error || t('connection.agentUnavailable')}
          </p>}
        </div>
        <button type="button" disabled={!canRetryAgentHost() || pending} onClick={reconnect} data-agent-connect className="settings-add-button">
          <RefreshCw size={14} aria-hidden="true" />{t(connected ? 'model.recheck' : 'connection.connect')}
        </button>
      </div>}
    </div>
    <div className="agent-connection-fields" data-agent-connection-settings>
      {canvas && <AgentCwdChip key={canvas.id + String(hasWorkspace)} canvas={canvas} />}
      {canvas && canvas.kind !== 'paradigm' && <section className="agent-group" aria-labelledby={rulesId} data-agent-rules>
        <header className="agent-group-heading">
          <h4 id={rulesId} className="text-title font-semibold">{t('agent.rules')}</h4>
          {canvas.agentRulesNodeId && <button type="button" className="agent-inline-action text-ink-muted"
            data-disable-agent-rules onClick={() => void disableCanvasRules(canvas)}>{t('agent.rulesDisable')}</button>}
        </header>
        <div className="agent-row agent-directory-form">
          <div className="agent-copy">
            <span className="flex items-center gap-related font-medium">
              <nodeKindIcons.rules size={16} aria-hidden />{rulesFile?.name ?? rules?.data.displayName ?? AGENT_RULES_FILE}
            </span>
            <span className="text-ink-muted">{t(rulesHint)}</span>
          </div>
          <button type="button" className="agent-inline-action text-accent" data-open-agent-rules
            onClick={() => void openCanvasRules(canvas.id)}>
            {rules ? fmt(t('agent.rulesLocate'), { n: rules.data.nodeNumber ?? '–' }) : t('agent.rulesCreate')}
          </button>
        </div>
      </section>}
      <section className="agent-group" aria-labelledby={permissionId}>
        <header className="agent-group-heading">
          <h4 id={permissionId} className="text-title font-semibold">{t('agent.permissions')}</h4>
        </header>
        {canvas && groups.map(({ runtime, label }) => <AgentPermissionChip key={runtime} runtime={runtime} label={label}
          canvas={canvas} open={expanded === runtime} onToggle={button => toggle(runtime, button)} />)}
        {!connected && <p className="agent-empty text-ink-muted">{t(pending ? 'connection.checking' : 'agent.permDisconnected')}</p>}
      </section>
      <AgentEffortSettings groups={groups} />
    </div>
  </div>;
}
