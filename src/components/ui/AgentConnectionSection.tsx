import { useEffect, useId, useRef, useState } from 'react';
import { CircleCheck, CircleDashed, Loader2, RefreshCw } from 'lucide-react';
import { AgentSourceIcon } from '../../lib/ui-icons';
import { useT, fmt } from '../../i18n';
import { availableExecutionModels, ensureAgentsFresh, recheckAgents, useModels } from '../../lib/use-models';
import { canRetryAgentHost } from '../../lib/agents/host';
import { diskStorageNamespace } from '../../lib/disk-storage';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import AgentCwdChip from './AgentCwdChip';
import AgentPermissionChip from './AgentPermissionChip';
import '../ConversationSurface.css';
import './AgentConnectionSection.css';

/** Connection discovery never starts a model turn or changes canvas permissions. */
export default function AgentConnectionSection() {
  const t = useT();
  const data = useModels();
  const available = !!window.desktopAgents;
  const models = availableExecutionModels(data, 'codex');
  const status = data?.runtimes?.codex;
  const [checking, setChecking] = useState(true);
  const pending = checking || !!data?.agentsPending;
  const connected = models.length > 0;
  const hasCanvasWorkspace = diskStorageNamespace() !== 'browser' || !!window.desktopAgents?.canvasWorkspace;
  const [setting, setSetting] = useState<'cwd' | 'approvals'>('cwd');
  const [settingOpen, setSettingOpen] = useState(false);
  const connectionHeadingId = useId();
  const canvasHeadingId = useId();
  const settingsRef = useRef<HTMLDivElement>(null);
  const cwdTriggerRef = useRef<HTMLButtonElement>(null);
  const approvalsTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let open = true;
    void ensureAgentsFresh().finally(() => { if (open) setChecking(false); });
    return () => { open = false; };
  }, []);
  const reconnect = () => {
    setChecking(true);
    void recheckAgents().finally(() => setChecking(false));
  };
  // Keep both triggers inside one boundary so collapsing a menu cannot move
  // the other trigger between pointerdown and click.
  useDismissableLayer({
    open: settingOpen && (setting === 'cwd' ? hasCanvasWorkspace : connected),
    refs: [settingsRef],
    dismissOnFocusOutside: true,
    restoreFocusRef: setting === 'cwd' ? cwdTriggerRef : approvalsTriggerRef,
    onDismiss: () => setSettingOpen(false),
  });
  const showSetting = (next: typeof setting, open: boolean) => {
    setSetting(next);
    setSettingOpen(open);
  };

  return <div className="agent-connection" data-agent-connection-page>
    <section className="agent-connection-overview settings-field-section" aria-labelledby={connectionHeadingId}>
      <h4 id={connectionHeadingId} className="text-title font-semibold">{t('settings.agentConnection')}</h4>
      <div className="agent-connection-runtime">
        <span className="agent-connection-runtime-icon" aria-hidden="true"><AgentSourceIcon size={20} strokeWidth={1.75} /></span>
        <div className="min-w-0">
          <p className="text-control font-medium text-ink">Codex</p>
          <div className="agent-connection-status text-control" role="status"
            data-agent-connection-status={pending ? 'pending' : connected ? 'connected' : 'disconnected'}>
            <span className="agent-connection-state">
              {pending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                : connected ? <CircleCheck size={14} strokeWidth={1.75} aria-hidden="true" />
                  : <CircleDashed size={14} strokeWidth={1.75} aria-hidden="true" />}
              {t(pending ? 'connection.checking' : connected ? 'connection.ready' : 'connection.disconnected')}
            </span>
            {connected && !pending && <span className="agent-connection-model-count">{fmt(t('connection.modelCount'), { n: models.length })}</span>}
          </div>
        </div>
        <button type="button" disabled={!canRetryAgentHost() || pending} onClick={reconnect} data-agent-connect className="agent-connection-action">
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{t(connected ? 'model.recheck' : 'connection.connect')}</span>
        </button>
      </div>
      {!connected && <p className="agent-connection-message text-control text-ink-muted">
        {pending ? t('connection.agentIntro') : !available
          ? t(canRetryAgentHost() ? 'connection.agentHostUnavailable' : 'connection.agentHostRequired')
          : status?.error || t('connection.agentUnavailable')}
      </p>}
    </section>
    {(hasCanvasWorkspace || connected) && <div ref={settingsRef} className="agent-connection-settings settings-field-section settings-section-divider" role="group" aria-labelledby={canvasHeadingId} data-agent-connection-settings>
      <h4 id={canvasHeadingId} className="text-title font-semibold">{t('settings.agentCanvas')}</h4>
      <div className="agent-connection-fields">
        {hasCanvasWorkspace && <AgentCwdChip open={settingOpen && setting === 'cwd'} onOpenChange={open => showSetting('cwd', open)} triggerRef={cwdTriggerRef} />}
        {connected && <AgentPermissionChip open={settingOpen && setting === 'approvals'} onOpenChange={open => showSetting('approvals', open)} triggerRef={approvalsTriggerRef} />}
      </div>
    </div>}
  </div>;
}
