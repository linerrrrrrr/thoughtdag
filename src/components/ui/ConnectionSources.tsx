import { useState, type ReactNode } from 'react';
import { ChevronRight, Eye, EyeOff, MessagesSquare, Pencil, RefreshCw } from 'lucide-react';
import { planTool } from '../../../runtime/api-model-sources.mjs';
import type { AgentRuntime } from '../../types';
import { fmt, useT } from '../../i18n';
import { canRetryAgentHost } from '../../lib/agents/host';
import { apiPreset, hasRegion, storedAccess, usesPlanKey } from '../../lib/api-editor';
import { connectionModels, joinParts, maskEmail, toolName, toolOrder, type ModelConnection } from '../../lib/model-connections';
import { headerModelParts } from '../../lib/model-sources';
import { planMessage } from '../../lib/plan-chat';
import { refreshProvider, type RuntimeProvider } from '../../lib/runtime-providers';
import { confirmDialog, toast } from '../../lib/ui-store';
import { recheckAgents } from '../../lib/use-models';
import { commitProvider, type ConnectionSettingsState } from '../../lib/use-connection-settings';
import ConnectionLogo from './ConnectionLogo';
import ConnectionMenu from './ConnectionMenu';
import PlanChatSettings, { PlanAccountName, PlanLogin, type PlanActions } from './PlanChatSettings';

type Shared = { state: ConnectionSettingsState; actions: PlanActions };
type Identity = { source: ModelConnection; state: ConnectionSettingsState };

function Recheck({ state }: Pick<Shared, 'state'>) {
  const t = useT();
  return <button type="button" className="connection-link" disabled={state.data?.agentsPending || !canRetryAgentHost()}
    onClick={() => void recheckAgents()}>
    <RefreshCw size={14} aria-hidden className={state.data?.agentsPending ? 'animate-spin' : ''} />{t('model.recheck')}
  </button>;
}

function SourceMark({ source, state }: Identity) {
  return <span className="connection-mark">
    <ConnectionLogo source={state.providerFor(source)?.preset ?? source} />
  </span>;
}

function ModelCount({ source, state }: Identity) {
  const t = useT();
  const models = new Map<string, string[]>();
  for (const model of source.models) {
    const id = model.modelId ?? headerModelParts(model.id).name;
    const labels = models.get(id) ?? [];
    if (model.id === state.defaults.chat) labels.push(t('connections.chatDefault'));
    if (model.id === state.defaults.agent) labels.push(t('connections.defaultAgent'));
    models.set(id, labels);
  }
  if (!models.size) return null;
  return <ConnectionMenu compact field="models" label={fmt(t('connections.moreModels'), { name: source.name })}
    value={fmt(t('provider.modelCount'), { n: models.size })}>
    <div className="connection-model-head">
      <span className="font-medium">{source.name}</span>
      <span className="text-meta text-ink-muted">{source.origin}</span>
      <button className="connection-icon" type="button" aria-label={t('common.close')}><span aria-hidden>×</span></button>
    </div>
    {Array.from(models, ([id, labels]) => <div key={id} className="connection-available">
      <code>{id}</code>
      {labels.map(label => <span className="text-meta connection-badge" key={label}>{label}</span>)}
    </div>)}
  </ConnectionMenu>;
}

function SourceSummary({ source, state }: Identity) {
  const t = useT();
  const { account, service } = source;
  if (account?.error || !source.models.length) return <span className="text-meta connection-warning">
    {account?.error ? planMessage(account.error) : t(account && !account.connected ? 'plan.signedOut' : 'connections.noConnections')}
  </span>;
  const chat = !!connectionModels(source, 'chat').length;
  const tools = toolOrder.filter(tool => connectionModels(source, 'agent', tool).length);
  if (source.kind === 'api' && !source.local) {
    const ready = t('connections.usable');
    const pending = toolOrder.filter(tool => !tools.includes(tool) && state.pendingFor(tool, source));
    return <span className="text-meta text-ink-muted">{joinParts(chat && 'Chat ' + ready,
      ...tools.map(tool => toolName(tool) + ' ' + ready), ...pending.map(tool => toolName(tool) + ' ' + t('connections.pending')))}</span>;
  }
  const uses = !chat && tools.length === 1 && source.local === 'claude-code' ? t('connections.agentOnly')
    : [chat && 'Chat', ...tools.map(tool => toolName(tool) + ' Agent')].filter(Boolean).join(' · ');
  return <span className="connection-summary text-meta text-ink-muted">
    {service !== source.name && <span>{service}</span>}<span>{uses}</span>
  </span>;
}

export default function ConnectionSources({ state, actions, kind, runtime, details, onConnected, children }: Shared & {
  kind: ModelConnection['kind']; runtime?: AgentRuntime; details: (source: ModelConnection) => void;
  onConnected?: (id: string) => void; children?: ReactNode;
}) {
  const t = useT();
  const accounts = kind === 'account';
  const plan = state.data?.planChat;
  const items = state.sources.filter(item => item.kind === kind && (!runtime || (item.local ?? planTool(item.id)) === runtime));
  const group = (local: boolean) => {
    const list = items.filter(item => !!item.local === local);
    if (!local && !accounts && !list.length) return null;
    if (local && !list.length && !window.desktopAgents && !state.data?.agentsPending) return null;
    return <section className="connection-section" data-source-group={local ? 'native' : 'thought'}
      data-plan-chat={!local && accounts || undefined}>
      <div className="connection-heading">
        <h4 className="text-title font-semibold">{t(local ? 'connections.native' : 'connections.thought')}</h4>
        {local ? <Recheck state={state} /> : accounts && plan && <PlanLogin actions={actions} onConnected={onConnected}
          allowCopilot={plan.copilot} runtime={runtime} />}
      </div>
      {list.length > 0 ? <div className="connection-list">
        {list.map(source => <div key={source.id} data-connection-id={source.id} data-plan-account={source.account?.id}
          className="connection-record">
          <button type="button" className="connection-record-open" onClick={() => details(source)}>
            <SourceMark source={source} state={state} />
            <span className="connection-identity">
              <span className="connection-name">
                <span className="font-semibold text-title">{source.name}</span>
                <span className="connection-badge text-meta">{local ? source.origin : t(accounts ? 'connections.account' : 'connections.api')}</span>
              </span>
              <SourceSummary state={state} source={source} />
            </span>
            <ChevronRight size={16} aria-hidden className="text-ink-muted" />
          </button>
          <ModelCount source={source} state={state} />
        </div>)}
      </div> : <p className="connection-empty">{t(!state.data || (local && state.data.agentsPending) ? 'connection.checking'
        : local ? 'connections.emptyTools' : !plan ? 'connections.localOnly' : 'connections.emptyAccounts')}</p>}
      {!local && plan?.error && accounts && <p role="alert" className="connection-warning">{planMessage(plan.error)}</p>}
    </section>;
  };
  return <div className="connection-stack text-control">{group(false)}{group(true)}{children}</div>;
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return <div className="connection-line"><span>{label}</span><div>{children}</div></div>;
}

function Usage({ source, state }: Identity) {
  const t = useT();
  const { data, defaults } = state;
  const chat = connectionModels(source, 'chat');
  const provider = state.providerFor(source);
  const tools = toolOrder.filter(tool => source.local ? source.local === tool
    : source.account ? tool === planTool(source.account.id) : provider && (tool === 'codex' || tool === 'pi'));
  return <section className="connection-section">
    <h4 className="text-title font-semibold">{t('connections.usage')}</h4>
    <div className="connection-sheet">
      {!!chat.length && <div className="connection-usage">
        <MessagesSquare size={16} aria-hidden /><span>Chat</span>
        {chat.some(m => m.id === defaults.chat) && <span className="connection-badge text-meta">{t('connections.chatDefault')}</span>}
        <span className="ms-auto connection-ready text-meta">{t('connections.usable')}</span>
      </div>}
      {tools.map(tool => {
        const models = connectionModels(source, 'agent', tool);
        const check = state.pendingFor(tool, source);
        const runtime = data?.runtimes?.[tool];
        return <div key={tool} className="connection-usage">
          <ConnectionLogo source={tool} size={17} />
          <span>{toolName(tool)}{tool !== 'claude-code' && ' Agent'}</span>
          {models.some(m => m.id === defaults.agent) && <span className="connection-badge text-meta">{t('connections.defaultAgent')}</span>}
          <div className="connection-actions ms-auto">
            {!!models.length && <span className="connection-ready text-meta">{t('connections.usable')}</span>}
            {check ? <button type="button" className="settings-add-button" data-check-connection={tool}
              onClick={() => state.setChecking(check)}>{t('connections.check')}</button>
              : !models.length && <span className="text-ink-muted text-meta">{t(data?.agentsPending ? 'connection.checking'
                : !runtime?.installed ? 'connections.notInstalled'
                : provider && tool === 'codex' && provider.protocol !== 'responses' ? 'connections.needsResponses'
                : 'connections.noConnections')}</span>}
          </div>
        </div>;
      })}
    </div>
  </section>;
}

export function ConnectionDetails({ source, state, actions, edit, onRemove }: Shared & Identity & {
  edit: (provider: RuntimeProvider) => void; onRemove: () => void;
}) {
  const t = useT();
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const provider = state.providerFor(source);
  const preset = provider && apiPreset(provider.preset);
  const { account, local, email } = source;
  const signIn = account && (!account.connected || account.error === 'reauthorize' || account.error === 'permission');
  const connected = !signIn && !!source.models.length;
  const commit = async (remove: boolean) => {
    if (busy || !provider) return;
    if (remove && !await confirmDialog({
      title: fmt(t('connections.removeTitle'), { name: source.name }), message: t('connections.removeMessage'),
      confirmLabel: t('connections.remove'), initialFocus: 'cancel',
    })) return;
    setBusy(true);
    try {
      await commitProvider(remove ? null : await refreshProvider(provider), provider);
      if (remove) onRemove();
      else toast('success', fmt(t('provider.refreshed'), { n: provider.models.length }));
    } catch (err) { toast('error', err instanceof Error ? err.message : t('storage.writeFailed')); }
    finally { setBusy(false); }
  };
  return <div className="connection-stack text-control" data-info-id={source.id} data-plan-account={account?.id}>
    <div className="connection-banner">
      <SourceMark source={source} state={state} />
      <div className="connection-identity">
        <div className="connection-name">
          <span className="text-title font-semibold">{source.name}</span>
          <span className={connected ? 'connection-ready text-meta' : 'connection-warning text-meta'}>
            {t(connected ? 'connections.connected' : 'connections.emptyStatus')}</span>
        </div>
        <span className="text-ink-muted">{joinParts(source.service !== source.name && source.service, source.origin)}</span>
      </div>
      {local ? <Recheck state={state} /> : account && (signIn || actions.attempt)
        ? <PlanLogin actions={actions} accountId={account.id} />
        : provider && <button type="button" className="connection-link" disabled={busy} data-provider-edit onClick={() => edit(provider)}>
          <Pencil size={14} aria-hidden />{t('connections.edit')}</button>}
    </div>
    {account?.error && <p className="connection-warning" role="alert">{planMessage(account.error)}</p>}
    <section className="connection-section">
      <h4 className="text-title font-semibold">{t(source.kind === 'account' ? 'connections.accountInfo' : 'connections.apiInfo')}</h4>
      <div className="connection-sheet">
        {account && <Info label={t('connections.mark')}><PlanAccountName account={account} name={source.name} /></Info>}
        {email && <Info label={t(account?.handle ? 'connections.handle' : 'connections.email')}>
          <div className="connection-actions">
            {revealed ? email : maskEmail(email)}
            <button type="button" className="connection-icon" aria-label={t(account?.handle
              ? revealed ? 'connections.maskHandle' : 'connections.revealHandle'
              : revealed ? 'connections.mask' : 'connections.reveal')}
              aria-pressed={revealed} onClick={() => setRevealed(!revealed)}>
              {revealed ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
            </button>
          </div>
        </Info>}
        {(account || local) && <Info label={t(source.kind === 'account' ? 'connections.loginAt' : 'connections.configAt')}>
          {local ? toolName(local) : 'ThoughtDAG'}
        </Info>}
        {provider && preset && <>
          <Info label={t('connections.apiAccess')}>
            {t(storedAccess(provider) === 'none' ? 'connections.apiNoKey' : storedAccess(provider) === 'oauth'
              ? 'connections.apiOAuth' : usesPlanKey(preset) ? 'connections.subscriptionKey' : 'connections.apiKey')}
          </Info>
          {hasRegion(preset) && <Info label={t('connections.region')}>{t(preset.region === 'en' ? 'connections.global' : 'connections.china')}</Info>}
          <Info label={t('connections.protocol')}>{provider.protocol === 'responses' ? 'Responses' : 'Chat Completions'}</Info>
        </>}
        {!!source.models.length && <Info label={t('connections.models')}><ModelCount source={source} state={state} /></Info>}
        {account && <PlanChatSettings account={account} actions={actions} />}
        {provider && <div className="connection-actions connection-sensitive">
          <button type="button" className="connection-link" disabled={busy} onClick={() => void commit(false)}>
            <RefreshCw size={14} aria-hidden />{t('plan.refresh')}</button>
          <button type="button" disabled={busy} className="connection-link text-danger" data-provider-remove onClick={() => void commit(true)}>
            {t('connections.remove')}</button>
        </div>}
      </div>
    </section>
    {connected && <Usage source={source} state={state} />}
  </div>;
}
