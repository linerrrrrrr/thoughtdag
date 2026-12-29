import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import type { agentEffortGroups } from '../../lib/model-sources';
import { agentTarget } from '../../lib/agents/agent-runtime';
import { joinParts, type ModelConnection } from '../../lib/model-connections';
import { confirmDialog, useUiStore } from '../../lib/ui-store';
import type { AgentRuntime } from '../../types';

type Group = ReturnType<typeof agentEffortGroups>[number];

function EffortControl({ runtime, provider, label, levels, inherited, value }: {
  runtime: AgentRuntime; provider?: string; label: string; levels: string[]; inherited: string; value: string;
}) {
  const t = useT();
  const strip = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const setLevel = (level: string) => useUiStore.getState().setAgentEffortDefault(runtime, level, provider);
  const name = label + ' · ' + t('settingsAI.agentEffort');
  const step = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? levels.length
      : event.key === 'ArrowLeft' ? Math.max(0, index - 1)
      : event.key === 'ArrowRight' ? Math.min(levels.length, index + 1) : null;
    if (next === null) return;
    event.preventDefault();
    const target = strip.current?.querySelectorAll('button')[next];
    target?.focus();
    target?.click();
  };
  const stale = !!value && !levels.includes(value);
  // Native level names and custom provider scales can be wider than the segmented control.
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const measure = () => setOverflow(element.scrollWidth > element.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    document.fonts.addEventListener('loadingdone', measure);
    measure();
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', measure);
    };
  }, [levels, inherited]);

  return <div className="agent-effort-control" data-compact={overflow || stale || !levels.length}>
    <div role="group" aria-label={name} ref={strip} className="agent-segments">
      {['', ...levels].map((level, index) => <button type="button" key={level} data-agent-effort-level={level}
        onKeyDown={event => step(event, index)} tabIndex={level === value ? 0 : -1}
        aria-pressed={level === value} onClick={() => setLevel(level)}>{level || inherited}</button>)}
    </div>
    <select data-editor="field" className="agent-effort-select" data-agent-effort-select value={value} aria-label={name}
      disabled={!levels.length && !value} onChange={event => setLevel(event.target.value)}>
      <option value="">{inherited}</option>
      {stale && <option value={value} disabled>{value}</option>}
      {levels.map(level => <option value={level} key={level}>{level}</option>)}
    </select>
  </div>;
}

function AgentEffortRow({ group, connections }: { group: Group; connections: ModelConnection[] }) {
  const t = useT();
  const { runtime, label, sources, levels } = group;
  const defaults = useUiStore(state => state.agentEffortDefaults[runtime]);
  const value = defaults?.level ?? '';
  const count = sources.filter(source => defaults?.sources[source.provider]).length;
  const expandable = sources.length > 1 || count > 0;
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const sourceName = (provider: string) => {
    const item = connections.find(connection => connection.models.some(model => {
      const target = agentTarget(model.id);
      return target?.runtime === runtime && target.provider === provider;
    }));
    return item ? joinParts(item.name, item.origin) : label;
  };
  const contents = <>
    <span className="agent-tile"><Brain size={18} aria-hidden="true" /></span>
    <span className="agent-copy">
      <span className="inline-flex items-center gap-1 font-medium">{t('settingsAI.agentEffort')}
        {expandable && (expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />)}
      </span>
      {expandable && <span className="text-meta text-ink-muted">{fmt(t('settingsAI.sourceCount'), { n: sources.length })}
        {count > 0 && ' · ' + fmt(t('settingsAI.customCount'), { n: count })}</span>}
    </span>
  </>;

  return <div className="agent-row" data-agent-effort data-effort-runtime={runtime}>
    <div className="agent-effort-row">
      {expandable
        ? <button type="button" className="agent-effort-label" aria-expanded={expanded} aria-controls={listId}
            data-agent-sources-toggle onClick={() => setExpanded(!expanded)}>{contents}</button>
        : <div className="agent-effort-label">{contents}</div>}
      <EffortControl runtime={runtime} label={label} levels={levels} inherited={t('settingsAI.runtimeDefault')} value={value} />
    </div>
    {expandable && expanded && <div id={listId} className="agent-sources">
      {sources.map(source => <div key={source.provider} className="agent-effort-row agent-source-row" data-effort-source={source.provider}>
        <span className="agent-provider">{sourceName(source.provider)}</span>
        <EffortControl runtime={runtime} provider={source.provider} label={label + ' · ' + sourceName(source.provider)}
          levels={source.levels} value={defaults?.sources[source.provider] ?? ''}
          inherited={value && source.levels.includes(value)
            ? fmt(t('settingsAI.inheritLevel'), { agent: label, level: value })
            : fmt(t('settingsAI.inheritAgent'), { agent: label })} />
      </div>)}
    </div>}
  </div>;
}

export default function AgentEffortSettings({ group, sources }: { group: Group; sources: ModelConnection[] }) {
  const t = useT();
  const changed = useUiStore(state => !!state.agentEffortDefaults[group.runtime]);
  const reset = async () => {
    if (await confirmDialog({
      title: t('settingsAI.resetTitle'), message: t('settingsAI.resetHint'),
      confirmLabel: t('settingsAI.reset'), initialFocus: 'cancel',
    })) useUiStore.getState().resetAgentEffortDefaults([group.runtime]);
  };

  return <>
    <AgentEffortRow group={group} connections={sources} />
    {changed && <div className="agent-reset-row">
      <button type="button" className="agent-inline-action text-meta text-ink-muted" onClick={() => void reset()} data-agent-effort-reset>
        <RotateCcw size={14} aria-hidden />{t('settingsAI.reset')}
      </button>
    </div>}
  </>;
}
