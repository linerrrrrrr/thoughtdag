import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import type { agentEffortGroups } from '../../lib/model-sources';
import { planAccountLabel } from '../../../runtime/api-model-sources.mjs';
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
    <select className="agent-effort-select" data-agent-effort-select value={value} aria-label={name}
      disabled={!levels.length && !value} onChange={event => setLevel(event.target.value)}>
      <option value="">{inherited}</option>
      {stale && <option value={value} disabled>{value}</option>}
      {levels.map(level => <option value={level} key={level}>{level}</option>)}
    </select>
  </div>;
}

function AgentEffortRow({ group }: { group: Group }) {
  const t = useT();
  const { runtime, label, sources, levels } = group;
  const defaults = useUiStore(state => state.agentEffortDefaults[runtime]);
  const value = defaults?.level ?? '';
  const count = sources.filter(source => defaults?.sources[source.provider]).length;
  const expandable = sources.length > 1 || count > 0;
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const contents = <>
    <span className="agent-tile"><Brain size={18} aria-hidden="true" /></span>
    <span className="agent-copy">
      <span className="inline-flex items-center gap-1 font-medium">{label}
        {expandable && (expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />)}
      </span>
      {expandable && <span className="text-meta text-ink-muted">{fmt(t('settingsAI.sourceCount'), { n: sources.length })}
        {count > 0 && ' · ' + fmt(t('settingsAI.customCount'), { n: count })}</span>}
    </span>
  </>;

  return <div className="agent-row" data-effort-runtime={runtime}>
    <div className="agent-effort-row">
      {expandable
        ? <button type="button" className="agent-effort-label" aria-expanded={expanded} aria-controls={listId}
            data-agent-sources-toggle onClick={() => setExpanded(!expanded)}>{contents}</button>
        : <div className="agent-effort-label">{contents}</div>}
      <EffortControl runtime={runtime} label={label} levels={levels} inherited={t('settingsAI.runtimeDefault')} value={value} />
    </div>
    {expandable && expanded && <div id={listId} className="agent-sources">
      {sources.map(source => <div key={source.provider} className="agent-effort-row agent-source-row" data-effort-source={source.provider}>
        <span className="agent-provider">{planAccountLabel(source.provider) ?? source.provider}</span>
        <EffortControl runtime={runtime} provider={source.provider} label={label + ' · ' + (planAccountLabel(source.provider) ?? source.provider)}
          levels={source.levels} value={defaults?.sources[source.provider] ?? ''}
          inherited={value && source.levels.includes(value)
            ? fmt(t('settingsAI.inheritLevel'), { agent: label, level: value })
            : fmt(t('settingsAI.inheritAgent'), { agent: label })} />
      </div>)}
    </div>}
  </div>;
}

export default function AgentEffortSettings({ groups }: { groups: Group[] }) {
  const t = useT();
  const titleId = useId();
  const changed = useUiStore(state => groups.some(({ runtime }) => !!state.agentEffortDefaults[runtime]));
  const reset = async () => {
    if (await confirmDialog({
      title: t('settingsAI.resetTitle'), message: t('settingsAI.resetHint'),
      confirmLabel: t('settingsAI.reset'), initialFocus: 'cancel',
    })) useUiStore.getState().resetAgentEffortDefaults(groups.map(({ runtime }) => runtime));
  };

  return <section aria-labelledby={titleId} data-agent-default-settings>
    <div className="agent-group" data-agent-effort>
      <header className="agent-group-heading">
        <div className="agent-heading-copy">
          <h4 id={titleId} className="text-title font-semibold">{t('settingsAI.agentEffort')}</h4>
          <span className="text-meta text-ink-muted">{t('settingsAI.effortScope')}</span>
        </div>
        {changed && <button type="button" className="agent-inline-action text-ink-muted" onClick={() => void reset()} data-agent-effort-reset>
          <RotateCcw size={15} aria-hidden="true" />{t('settingsAI.reset')}
        </button>}
      </header>
      {groups.map(group => <AgentEffortRow key={group.runtime} group={group} />)}
      {!groups.length && <p className="agent-empty text-ink-muted">{t('settingsAI.effortUnavailable')}</p>}
    </div>
    {groups.length > 0 && <p className="agent-effort-note text-meta text-ink-muted">{t(groups.some(group => group.levels.length)
      ? 'settingsAI.effortHint' : 'settingsAI.effortUnavailable')}</p>}
  </section>;
}
