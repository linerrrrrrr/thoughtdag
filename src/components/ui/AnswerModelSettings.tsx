import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Check, Cpu, Plus, RefreshCw } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { runtimeOf } from '../../lib/agents/agent-runtime';
import { headerModelParts } from '../../lib/model-sources';
import { compactModel, connectionFor, connectionModels, laneLabel, toolName, toolOrder, type ModelConnection } from '../../lib/model-connections';
import { toast, useUiStore, type AnswerLane } from '../../lib/ui-store';
import { recheckAgents } from '../../lib/use-models';
import type { ConnectionSettingsState } from '../../lib/use-connection-settings';
import type { AgentRuntime } from '../../types';
import ConnectionLogo from './ConnectionLogo';
import ConnectionMenu from './ConnectionMenu';

export type OpenSource = (page: 'accounts' | 'apis', lane: AnswerLane, runtime?: AgentRuntime) => void;

function SourceValue({ source }: { source: ModelConnection }) {
  return <>
    <ConnectionLogo source={source} size={16} />
    <span className="connection-value"><span>{source.name}</span>
      {source.service !== source.name && <span className="text-ink-muted">{source.service}</span>}
      <span className="connection-badge text-meta">{source.origin}</span>
    </span>
  </>;
}

function Option({ onPick, selected, children, id }: {
  onPick: () => void; selected?: boolean; children: ReactNode; id: string;
}) {
  return <button type="button" className="connection-option" data-connection-option={id}
    aria-pressed={selected} onClick={onPick}>
    {children}{selected && <Check className="ms-auto" size={16} aria-hidden />}
  </button>;
}

function DefaultGroup({ state, lane, add }: { state: ConnectionSettingsState; lane: AnswerLane; add: OpenSource }) {
  const t = useT();
  const { defaults, sources, draft, data, apply, pendingFor } = state;
  const agent = lane === 'agent';
  const id = draft[lane] === undefined ? defaults[lane] : draft[lane];
  const runtime = agent ? draft.runtime ?? runtimeOf(id) ?? toolOrder.find(rt => data?.runtimes?.[rt]?.installed) : undefined;
  const source = connectionFor(sources, id);
  const choices = sources.filter(item => connectionModels(item, lane, runtime).length > 0);
  const models = connectionModels(source, lane, runtime);
  const model = models.find(item => item.id === id);
  const pending = runtime ? sources.flatMap(s => {
    const request = pendingFor(runtime, s);
    return request && !choices.includes(s) ? [request] : [];
  }) : [];
  const missing = !!id && !models.length;
  const missingTool = !!runtime && !data?.runtimes?.[runtime]?.installed;
  const possible = !agent || !!runtime;
  const canAdd = !agent || ((runtime === 'codex' || runtime === 'pi') && data?.runtimes?.[runtime]?.apiConnections);
  const canSignIn = !!data?.planChat && (!agent || runtime === 'codex' || runtime === 'copilot' && data.planChat.copilot);
  const choose = (item: ModelConnection, tool = runtime) => {
    const available = connectionModels(item, lane, tool);
    const selected = available.find(m => m.id === id || (id && headerModelParts(m.id).modelKey === headerModelParts(id).modelKey))
      ?? available.find(m => m.sourceDefault) ?? available[0];
    if (selected) apply(lane, selected.id);
  };
  const changeTool = (tool: AgentRuntime) => {
    if (runtime === tool) return;
    const list = sources.filter(item => connectionModels(item, lane, tool).length);
    const original = runtimeOf(defaults.agent) === tool ? connectionFor(list, defaults.agent) : undefined;
    if (original && defaults.agent) apply(lane, defaults.agent);
    else if (list.length === 1) choose(list[0], tool);
    else apply(lane, null, tool);
  };
  const userActions = <>
    {canSignIn && <button type="button" className="connection-link" onClick={() => add('accounts', lane, runtime)}>
      <Plus size={15} aria-hidden />{t('connections.signIn')}</button>}
    {canAdd && <button type="button" className="connection-link" onClick={() => add('apis', lane, runtime)}>
      <Plus size={15} aria-hidden />{t('connections.apiAdd')}</button>}
  </>;
  const retry = <button type="button" className="connection-link" disabled={data?.agentsPending} onClick={() => void recheckAgents()}>
    <RefreshCw size={15} aria-hidden />{t('model.recheck')}</button>;
  const empty = !choices.length && !pending.length && !id;
  const alsoAvailable = runtime && source && missing && pendingFor(runtime, source);
  const title = laneLabel(lane);
  return <section data-pref={lane} className="connection-section">
    <div className="connection-heading">
      <h4 className="text-title font-semibold">{fmt(t('connections.defaultFor'), { lane: title })}</h4>
      <span className={`shrink-0 text-meta text-ink-muted${draft[lane] === undefined ? ' invisible' : ''}`}>
        {t('connections.unsaved')}
      </span>
    </div>
    <div className="connection-sheet">
      {agent && <div className="connection-line">
        <span>{t('connections.tool')}</span>
        <ConnectionMenu field="agent-tool" label={t('connections.chooseTool')}
          value={runtime ? <><ConnectionLogo source={runtime} size={17} /><span>{toolName(runtime)}</span></> : t('connections.chooseTool')}>
          {toolOrder.map(tool => <button type="button" key={tool} className="connection-option" data-tool={tool}
            aria-pressed={runtime === tool} onClick={() => changeTool(tool)}>
            <ConnectionLogo source={tool} size={17} /><span>{toolName(tool)}</span>
            {!data?.runtimes?.[tool]?.installed && <span className="text-meta text-ink-muted">{t(data?.agentsPending ? 'connection.checking' : 'connections.notInstalled')}</span>}
            {runtime === tool && <Check size={16} className="ms-auto" aria-hidden />}
          </button>)}
        </ConnectionMenu>
      </div>}
      {possible && <div className="connection-line">
        <span>{t('connections.source')}</span>
        {missingTool || empty ? <div className="connection-actions">
          {missingTool ? <><span className="text-ink-muted">{t(data?.agentsPending ? 'connection.checking' : 'connections.notInstalled')}</span>{retry}</>
            : canAdd || canSignIn ? userActions : retry}
        </div> : <ConnectionMenu field={lane + '-source'} invalid={missing} label={title + ' · ' + t('connections.chooseSource')}
          value={missing ? t('connections.missing') : source ? <SourceValue source={source} /> : t('connections.chooseSource')}>
          {choices.map(item => <Option key={item.id} selected={item === source} id={item.id} onPick={() => choose(item)}>
            <SourceValue source={item} />
          </Option>)}
          {pending.map(req => <Option key={req.source.id} id={req.source.id} onPick={() => state.setChecking({ ...req, select: true })}>
            <ConnectionLogo source={req.source} size={16} /><span>{req.source.name}</span>
            <span className="text-meta text-ink-muted">{t('connections.checkToUse')}</span>
          </Option>)}
          {(canSignIn || canAdd) && <div className="connection-menu-actions">{userActions}</div>}
        </ConnectionMenu>}
      </div>}
      {alsoAvailable && <div className="connection-actions">
        <button className="connection-link" type="button" onClick={() => state.setChecking({ ...alsoAvailable, select: true })}>
          {t('connections.check')}</button>
      </div>}
      {possible && !empty && !missingTool && <div className="connection-line">
        <span>{t('connections.model')}</span>
        <ConnectionMenu field={lane + '-model'} label={title + ' · ' + t('connections.model')}
          invalid={!!id && !model} disabled={!models.length} value={model || (missing && id)
            ? <><Cpu size={16} aria-hidden /><code>{compactModel(id!)}</code></>
            : id ? t('connections.missingModel') : t('connections.selectFirst')}>
          {models.map(entry => <Option key={entry.id} id={entry.id} selected={entry === model} onPick={() => apply(lane, entry.id)}>
            <Cpu size={16} aria-hidden /><code>{compactModel(entry.id)}</code>
          </Option>)}
        </ConnectionMenu>
      </div>}
    </div>
  </section>;
}

export default function AnswerModelSettings({ state, add }: { state: ConnectionSettingsState; add: OpenSource }) {
  const t = useT();
  const { draft, defaults, setDraft, models } = state;
  const entry = useUiStore(s => s.connectionEntry);
  const root = useRef<HTMLDivElement>(null);
  const mode = draft.mode ?? defaults.mode;
  const next = { chat: defaults.chat, agent: defaults.agent, mode, ...draft };
  const lanes = ['chat', 'agent'] as const;
  const invalid = lanes.filter(key => (key === mode || draft[key] !== undefined) && !models.some(m => m.id === next[key]));
  const dirty = lanes.some(key => draft[key] !== undefined) || mode !== defaults.mode;
  useLayoutEffect(() => {
    if (entry?.from !== 'toolbar') return;
    const target = root.current?.querySelector<HTMLElement>(`[data-pref="${entry.lane}"]`);
    target?.scrollIntoView({ block: 'nearest' });
    target?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [entry]);
  const save = () => {
    if (invalid.length || !dirty) return;
    try {
      useUiStore.getState().setAnswerDefaults({ mode, chat: next.chat, agent: next.agent });
      setDraft({});
      toast('success', t('connections.saved'));
    } catch { toast('error', t('storage.writeFailed')); }
  };
  return <>
    <div className="settings-page-scroll" ref={root}>
      <div className="connection-stack text-control" data-default-model-settings>
        <div className="connection-mode">
          <h4 className="text-title font-semibold">{t('connections.start')}</h4>
          <div role="group" aria-label={t('connections.start')} className="connection-segments">
            {lanes.map(key => <button key={key} type="button" aria-pressed={mode === key}
              onClick={() => setDraft({ ...draft, mode: key })}>{laneLabel(key)}</button>)}
          </div>
        </div>
        {lanes.map(key => <DefaultGroup key={key} lane={key} state={state} add={add} />)}
      </div>
    </div>
    {dirty && <div data-action-group="form" className="settings-page-footer connection-footer text-control">
      <span>{invalid.length > 0 && fmt(t('connections.complete'), { lane: invalid.map(laneLabel).join(' / ') })}</span>
      <div data-action-pair>
        <button type="button" data-button="quiet" onClick={() => setDraft({})}>{t('common.cancel')}</button>
        <button type="button" data-default-save data-button="primary" onClick={save} disabled={invalid.length > 0}>{t('connections.save')}</button>
      </div>
    </div>}
  </>;
}
