import { useId, useRef, useState, type ReactNode } from 'react';
import { PanelsTopLeft, RefreshCw } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { recheckAgents } from '../../lib/use-models';
import { useUiStore } from '../../lib/ui-store';
import type { ConnectionSettingsState } from '../../lib/use-connection-settings';
import { toolOrder } from '../../lib/model-connections';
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
import AgentToolSettings from './AgentToolSettings';
import type { OpenSource } from './AnswerModelSettings';
import './AgentConnectionSection.css';

/** Discovery is independent of the canvas. It never starts a turn or changes access. */
export default function AgentConnectionSection({ state, add, children, initialTool }: {
  state: ConnectionSettingsState; add: OpenSource; children?: ReactNode; initialTool?: AgentRuntime;
}) {
  const t = useT();
  const { data } = state;
  const entry = useUiStore(s => s.connectionEntry);
  const canvas = useProjects(state => state.projects.find(project => project.id === state.activeId));
  const rules = useStore(state => rulesNode(canvas, state.nodes));
  const rulesFile = rules?.data.stepKind === 'file' ? rules.data.attachments[0] : undefined;
  const rulesHint = !rules && canvas?.agentRulesNodeId ? 'agent.rulesInactive'
    : rules && !(rulesFile?.content ?? rules.data.question).trim() ? 'agent.rulesEmpty' : 'agent.rulesHint';
  const rulesId = useId();
  const groups = agentEffortGroups(data);
  const [scope, setScope] = useState<'tools' | 'canvas'>(entry?.canvasFolders ? 'canvas' : 'tools');
  const [expanded, setExpanded] = useState<AgentRuntime | null>(() => initialTool ?? runtimeOf(entry?.model));
  const permissionId = useId();
  const page = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = !data || !!data.agentsPending;
  const connected = groups.length > 0;
  const hasWorkspace = diskStorageNamespace() !== 'browser' || !!window.desktopAgents?.canvasWorkspace;

  useDismissableLayer({
    open: !!expanded, refs: [page], restoreFocusRef: trigger,
    onDismiss: () => setExpanded(null),
  });
  const toggle = (key: AgentRuntime, button: HTMLButtonElement) => {
    trigger.current = button;
    setExpanded(previous => previous === key ? null : key);
  };
  const onCanvas = scope === 'canvas';
  return <div ref={page} className="agent-connection text-control" data-agent-connection-page>
    <div className="agent-context" data-agent-connection-status={pending ? 'pending' : connected ? 'connected' : 'disconnected'}>
      <div className="agent-context-name">
        <div className="connection-segments" role="group" aria-label={t('settings.agents')}>
          {(['tools', 'canvas'] as const).map(key => <button key={key} type="button" aria-pressed={key === scope}
            data-agent-scope={key} onClick={() => {
              if (key !== scope) { setExpanded(null); setScope(key); }
            }}>{t(key === 'tools' ? 'connections.activeTool' : 'settings.agentCanvas')}</button>)}
        </div>
        {onCanvas && canvas && <span className="agent-canvas-name" data-tooltip={canvas.name} data-tooltip-overflow>
          <PanelsTopLeft size={15} aria-hidden /><span className="truncate">{canvas.name}</span>
        </span>}
      </div>
      {!onCanvas && <button type="button" disabled={!canRetryAgentHost() || pending}
        onClick={() => void recheckAgents()} data-agent-connect className="settings-add-button">
        <RefreshCw size={14} className={pending ? 'animate-spin' : ''} aria-hidden />{t('model.recheck')}
      </button>}
    </div>
    {!onCanvas ? <>
      <div className="agent-connection-fields" data-agent-default-settings>
        {!pending && !window.desktopAgents && <p className="text-ink-muted" role="status">
          {t(canRetryAgentHost() ? 'connection.agentHostUnavailable' : 'connection.agentHostRequired')}</p>}
        {toolOrder.map(runtime => <AgentToolSettings key={runtime} runtime={runtime}
          group={groups.find(group => group.runtime === runtime)} state={state} add={add}
          open={expanded === runtime} onToggle={button => toggle(runtime, button)} />)}
      </div>
      {children}
    </> : !canvas ? <p className="text-ink-muted">{t('connections.noCanvas')}</p>
      : <div className="agent-connection-fields" data-agent-connection-settings>
      {canvas && <AgentCwdChip key={canvas.id + String(hasWorkspace)} canvas={canvas} />}
      {canvas && <section className="agent-group" aria-labelledby={rulesId} data-agent-rules>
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
    </div>}
  </div>;
}
