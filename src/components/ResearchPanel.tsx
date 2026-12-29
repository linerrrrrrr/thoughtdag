import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Crosshair, Download, FlaskConical, Focus, Loader2, Pause, Play, Square, Upload, X } from 'lucide-react';
import { localCodexModelId, planModelId } from '../../runtime/api-model-sources.mjs';
import { fmt, useT } from '../i18n';
import { useStore } from '../store';
import type { ThoughtNode } from '../types';
import { handleCanvasPanelKeyDown } from '../lib/canvas-shortcuts';
import { directWithoutSearch } from '../lib/direct-llm';
import { useTopicEdit } from '../lib/mind-map';
import { mindMapIndex } from '../lib/mind-map-layout';
import { researchLabel } from '../lib/research/label';
import { researchHistory, researchPlan } from '../lib/research/lineage';
import type { Mark, Seat } from '../lib/research/round';
import { authorizeResearch, closeResearch, isExploring, markTopic, pauseResearch, questionKey, revealTopic, setFollowUp, showResearch, startResearch,
  stopResearch, useResearch, type ResearchJob, type ResearchSuggestion } from '../lib/research/session';
import { useUiStore } from '../lib/ui-store';
import { inVisualFrame } from '../lib/visual-frame';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useCanvasToolCard } from '../lib/use-canvas-tool-card';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { availableExecutionModels, describeModel, ensureAgentsFresh, useModels } from '../lib/use-models';
import CanvasLayoutChoices from './CanvasLayoutChoices';
import { Markdown } from './Markdown';
import './ResearchPanel.css';

const seats: Seat[] = ['A', 'B', 'C', 'D'];
const phases = ['propose', 'review', 'respond', 'decide'] as const;

export default function ResearchPanel({ canvasId }: { canvasId: string }) {
  const panel = useResearch(state => state.panel);
  const topic = useStore(state => panel?.canvasId === canvasId
    ? state.nodes.find(node => node.id === panel.id && node.data.mindMap && !node.data.archived) : undefined);
  const visible = useCanvasToolCard('topic-research', !!topic, closeResearch);
  useEffect(() => { if (panel && !topic) closeResearch(); }, [panel, topic]);
  if (!visible || !topic || !panel) return null;
  return <ResearchCard key={canvasId + ':' + topic.id + ':' + !!panel.compose}
    canvasId={canvasId} topic={topic} suggestion={panel.suggestion} compose={panel.compose} />;
}

type CardProps = { canvasId: string; topic: ThoughtNode; suggestion?: ResearchSuggestion; compose?: boolean };

function ResearchCard({ canvasId, topic, suggestion, compose: requested }: CardProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const position = useCanvasPanelPosition();
  const job = useResearch(state => state.job?.canvasId === canvasId ? state.job : undefined);
  const permission = useResearch(state => state.permission?.canvasId === canvasId ? state.permission : undefined);
  const pending = permission?.id === topic.id ? permission : undefined;
  const own = job?.id === topic.id ? job : undefined;
  const active = isExploring(job);
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const history = researchHistory({ nodes, edges }, topic.id);
  const [compose, setCompose] = useState(!history.length || !!requested || !!pending);
  const running = isExploring(own);
  const setup = !active && !permission && compose && !own;
  useDismissableLayer({ open: true, refs: [ref], onDismiss: closeResearch, dismissOnOutside: !active,
    ignoreOutside: event => !!useUiStore.getState().confirmRequest
      || !!(event.target as Element)?.closest('[data-topic-action="research"]') });
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const job = useResearch.getState().job;
    if (job?.canvasId === canvasId && job.id === topic.id) {
      useTopicEdit.setState({ fitRoot: { id: topic.id, enlarge: false } });
    }
  }, [canvasId, topic.id]);
  const newRun = () => {
    if (own) useResearch.setState({ job: undefined });
    setCompose(true);
    ref.current?.querySelector('[data-research-scroll]')?.scrollTo(0, 0);
  };
  return <div ref={ref} tabIndex={-1} id="topic-research" data-research-panel role="dialog" aria-labelledby="research-heading"
    className="canvas-tool-panel research-panel nodrag nopan nowheel" style={position} onKeyDown={handleCanvasPanelKeyDown}>
    <header className="flex items-center gap-2 px-4 py-3 border-b border-line">
      <FlaskConical size={18} className="text-accent" aria-hidden />
      <h2 id="research-heading" className="text-title font-semibold">{t('research.title')}</h2>
      <button type="button" className="canvas-toolbar-button ml-auto" aria-label={t('research.results')}
        data-tooltip={t('research.results')} data-research-fit onClick={() => revealTopic(topic.id)}><Focus size={16} /></button>
      <button type="button" className="canvas-toolbar-button -mr-1" aria-label={t('common.close')}
        data-research-close onClick={closeResearch}><X size={16} /></button>
    </header>
    <div className="research-scroll" data-research-scroll>
      <div className="research-seed">
        <span className="text-meta text-ink-muted">#{topic.data.nodeNumber}</span>
        <strong className="text-control font-medium">{topic.data.question}</strong>
        {!pending && <BranchMark node={topic} />}
      </div>
      {active && !own && job && <div className="research-line">
        <p>{t('research.other')}</p>
        <button type="button" data-button="quiet" onClick={() => showResearch(job.id)}>{t('research.reopen')}</button>
      </div>}
      {permission && !pending && <div className="research-line">
        <p>{t('research.otherPermission')}</p>
        <button type="button" data-button="quiet" onClick={() => showResearch(permission.id)}>{t('research.viewPermission')}</button>
      </div>}
      {pending && <div className="research-progress" data-research-permission>
        <strong className="font-medium" role="status">{t('research.allowed')}</strong>
        <p>{t('research.allowHint')}</p>
        <p>{pending.config.goal}</p>
        <p>{fmt(t('research.budget'), { seats: pending.config.models.length, rounds: pending.config.rounds,
          n: (pending.config.models.length * 3 + 1) * pending.config.rounds })}</p>
        <p className="text-ink-muted">{pending.config.models.map((model, i) => seats[i] + ' · ' + describeModel(model)).join(' / ')}</p>
        {pending.config.search && <p>{t('research.search')} · {t('research.charge')}</p>}
        <p className="text-ink-muted">{fmt(t('research.expires'), { time: new Date(pending.expires).toLocaleTimeString() })}</p>
        <button type="button" data-button="quiet" data-research-revoke onClick={pending.revoke}>{t('research.revoke')}</button>
      </div>}
      {setup && <ResearchSetup canvasId={canvasId} topic={topic} suggestion={suggestion} />}
      {own && <ResearchProgress job={own} />}
      {!active && !permission && <details className="research-exchange">
        <summary data-research-exchange><ChevronRight size={15} />{t('research.exchange')}</summary>
        <p className="text-ink-muted">{t('research.exchangeHint')}</p>
        <input ref={files} type="file" hidden accept=".json" multiple data-research-files onChange={event => {
          const picked = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (picked.length) void import('../lib/research/exchange-actions').then(module =>
            module.attachLineageFiles(canvasId, topic.id, picked));
        }} />
        <div className="research-line" data-action-group="tool">
          <button type="button" data-button="quiet" onClick={() => files.current?.click()}>
            <Upload size={15} />{t('research.import')}
          </button>
          <button type="button" data-button="quiet" data-research-download onClick={() =>
            void import('../lib/research/exchange-actions').then(module => module.downloadLineage(canvasId, topic.id))}>
            <Download size={15} />{t('research.download')}
          </button>
        </div>
      </details>}
      {!!history.length && <section className="research-history" aria-label={t('research.history')}>
        <h3 className="text-control font-medium">{t('research.history')} <span className="text-meta text-ink-muted">{history.length}</span></h3>
        {(own?.status === 'paused' || setup) && <p className="text-ink-muted">{t('research.priorityHint')}</p>}
        {own?.status === 'paused' && <p className="text-ink-muted">{t('research.askHint')}</p>}
        {history.slice().reverse().map(node => <ResearchRecord key={node.id} node={node} active={active}
          checkpoint={job?.status === 'paused' && job.pausedIds?.includes(node.id) ? job : undefined}
          seed={topic.id} history={history} />)}
      </section>}
    </div>
    {running && own ? <footer data-action-group="tool">
      {own.round < own.config.rounds && <button type="button" data-button="quiet" data-research-pause
        onClick={() => pauseResearch(!own.pause)}>{own.pause ? <Play size={15} /> : <Pause size={15} />}
        {t(own.status === 'paused' ? 'research.resume' : own.pause ? 'research.auto' : 'research.pause')}
      </button>}
      <button type="button" data-button="quiet" data-research-stop onClick={stopResearch}><Square size={14} />{t('research.stop')}</button>
    </footer> : !active && !permission && !setup && <footer data-action-group="tool">
      <button type="button" data-button="primary" data-research-new onClick={newRun}>
        <FlaskConical size={16} />{t('research.again')}
      </button>
    </footer>}
  </div>;
}

function BranchMark({ node }: { node: ThoughtNode }) {
  const t = useT();
  const value = node.data.mindMap?.researchMark || '';
  return <select data-editor="field" className="research-mark" data-research-mark={node.id}
    value={value} aria-label={t('research.mark') + ' · ' + node.data.question}
    onChange={event => markTopic(node.id, event.target.value as Mark || undefined)}>
    <option value="">{t('research.clear')}</option>
    {(['focus', 'verify', 'park'] as const).map(key => <option key={key} value={key}>{t(`research.${key}`)}</option>)}
  </select>;
}

type Draft = { goal: string; count: number; rounds: number; model: string; overrides: string[]; search: boolean; distribute?: boolean };

function ResearchSetup({ canvasId, topic, suggestion }: CardProps) {
  const t = useT();
  const data = useModels();
  // The first action on a fresh canvas can be research. Discover paired
  // chat connections even if nobody has opened the global model picker.
  useEffect(() => { void ensureAgentsFresh(); }, []);
  const models = availableExecutionModels(data, 'api');
  const global = useUiStore(state => state.selectedModel);
  const explicit = useUiStore(state => state.explicitContextOnly);
  const key = `topic-research:${canvasId}:${topic.id}`;
  const [draft, setDraft] = useState<Draft>(() => {
    const saved = useUiStore.getState().drafts[key];
    if (saved) return JSON.parse(saved);
    return { goal: suggestion?.goal ?? topic.data.question, count: suggestion?.windows ?? 3, rounds: suggestion?.rounds ?? 1,
      model: '', overrides: [], search: false, distribute: suggestion?.distribute };
  });
  const change = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    useUiStore.getState().setDraft(key, JSON.stringify(next));
  };
  const paired = localCodexModelId(global, 'api') ?? planModelId(global, 'api');
  const base = draft.model || [global, paired, data?.default, models[0]?.id].find(id => models.some(model => model.id === id)) || '';
  const selected = seats.slice(0, draft.count).map((_, i) => draft.overrides[i] || base);
  const missing = [base, ...selected].some(id => !models.some(item => item.id === id));
  const canSearch = !explicit && !selected.some(directWithoutSearch)
    && (data?.capabilities?.webSearch !== false || data?.capabilities?.scholarSearch !== false);
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const childIds = mindMapIndex(edges).children.get(topic.id) ?? [];
  const index = new Map(nodes.map(node => [node.id, node]));
  const children = childIds.filter(id => {
    const item = index.get(id);
    return item?.data.mindMap && !item.data.archived && item.data.mindMap.research?.seat !== 'chair'
      && item.data.mindMap.researchMark !== 'park';
  });
  const distribute = !!draft.distribute && !!children.length;
  const { priority, subjects } = researchPlan({ nodes, edges }, topic.id, draft.count,
    undefined, distribute ? draft.rounds * draft.count : 0);
  const options = models.map(model => <option key={model.id} value={model.id}>
    {[model.connectionName || model.sourceLabel, model.name || model.id].filter(Boolean).join(' · ')}
  </option>);
  const unavailable = (value?: string) => value && !models.some(model => model.id === value)
    ? <option value={value} disabled>{t('research.unavailable')}</option> : null;
  const costs = draft.rounds * (draft.count * 3 + 1);
  const disabled = !draft.goal.trim() || draft.goal.length > 4000 || missing || !subjects.length || priority.length > draft.count;
  const config = { goal: draft.goal.trim(), rounds: draft.rounds, models: selected, chair: base,
    search: canSearch && draft.search, distribute: distribute && !priority.length };
  const suggested = suggestion && { goal: suggestion.goal, count: suggestion.windows ?? draft.count,
    rounds: suggestion.rounds ?? draft.rounds, distribute: suggestion.distribute ?? draft.distribute };
  return <>
    <label className="research-field">{t('research.goal')}
      <textarea rows={3} data-editor="body" data-research-goal value={draft.goal} maxLength={4000}
        placeholder={t('research.placeholder')} onChange={event => change({ goal: event.target.value })} />
    </label>
    {suggested && (suggested.goal !== draft.goal || suggested.count !== draft.count || suggested.rounds !== draft.rounds
      || !!suggested.distribute !== !!draft.distribute)
      && <button type="button" data-button="quiet" onClick={() => change(suggested)}>{t('research.suggestion')}</button>}
    <div className="research-counts">
      <CanvasLayoutChoices label={t('research.seats')} value={String(draft.count)} optionMarker="data-research-count"
        choices={['2', '3', '4'].map(value => ({ value, label: value }))} onChange={value => change({ count: Number(value) })} />
      <CanvasLayoutChoices label={t('research.rounds')} value={String(draft.rounds)} optionMarker="data-research-rounds"
        choices={['1', '2', '3', '4', '5'].map(value => ({ value, label: value }))} onChange={value => change({ rounds: Number(value) })} />
    </div>
    {models.length ? <>
      <label className="research-field">{t('research.model')}
        <select data-editor="field" data-research-model value={base} onChange={event => change({ model: event.target.value })}>
          {unavailable(base)}{options}
        </select>
      </label>
      <details className="research-models">
        <summary><ChevronRight size={15} />{t('research.customize')}</summary>
        {seats.slice(0, draft.count).map((seat, i) => <label key={seat}>
          <span>{seat} · {t(`research.${seat}`)}</span>
          <select data-editor="field" data-research-seat={seat} value={draft.overrides[i] || ''} onChange={event => {
            const overrides = [...draft.overrides];
            overrides[i] = event.target.value;
            change({ overrides });
          }}>
            <option value="">{t('research.inherited')}</option>{unavailable(draft.overrides[i])}{options}
          </select>
        </label>)}
        <p className="text-ink-muted">{t('research.chair')} · {models.find(model => model.id === base)?.name}</p>
      </details>
      <label className="research-search">
        <input type="checkbox" checked={draft.search && canSearch} disabled={!canSearch} data-research-search
          onChange={event => change({ search: event.target.checked })} />
        {t('research.search')}
      </label>
      {!canSearch && <p className="text-ink-muted">{t('research.searchOff')}</p>}
      {missing && <p role="alert" className="text-danger">{t('research.modelMissing')}</p>}
    </> : data?.agentsPending ? <p role="status" className="text-ink-muted">{t('connection.checking')}</p> : <div className="research-line">
      <p>{t('research.missing')}</p>
      {!inVisualFrame() && <button type="button" data-button="quiet" data-research-connect
        onClick={() => useUiStore.getState().setApiKeyModalOpen(true, 'providers')}>{t('research.connect')}</button>}
    </div>}
    {!!children.length && !priority.length && <label className="research-search">
      <input type="checkbox" data-research-distribute checked={distribute}
        onChange={event => change({ distribute: event.target.checked })} />
      {t('research.distribute')}
    </label>}
    {(priority.length > 0 || distribute) && !!subjects.length && <div className="research-progress" data-research-priority>
      <p className="text-accent">{priority.length ? fmt(t('research.marked'), { n: priority.length })
        : fmt(t('research.assignment'), { n: subjects.length, total: children.length })}</p>
      {subjects.filter(id => id !== topic.id).map(id => index.get(id)!).map(node =>
        <div className="research-seed" key={node.id}>
          <strong className="font-medium">{node.data.question}</strong>
          <BranchMark node={node} />
        </div>)}
    </div>}
    {(!subjects.length || priority.length > draft.count) &&
      <p className="text-danger" role="alert">{t(!subjects.length ? 'research.parked' : 'research.tooMany')}</p>}
    <p className="text-ink-muted">{t('research.scope')} {draft.search && canSearch && t('research.charge')}</p>
    <div className="research-line research-launch" data-action-group="tool">
      <span className="text-ink-muted">{fmt(t('research.cost'), { n: costs })}</span>
      <button type="button" data-button="quiet" data-research-authorize disabled={disabled}
        data-tooltip={t('research.allowHint')} onClick={() => {
          change({});
          authorizeResearch(canvasId, topic.id, config);
        }}>{t('research.allow')}</button>
      <button type="button" data-button="primary" data-research-start disabled={disabled}
        onClick={() => void startResearch(canvasId, topic.id, config)}>
        <Play size={15} />{t('research.start')}
      </button>
    </div>
  </>;
}

function ResearchProgress({ job }: { job: ResearchJob }) {
  const t = useT();
  const active = isExploring(job);
  return <section className="research-progress" data-research-status={job.status}>
    <div className="research-line" role="status">
      <strong className="font-medium">{fmt(t('research.round'), { n: job.round, total: job.config.rounds })}</strong>
      <span className="text-accent">{t(`research.${job.status}`)}</span>
    </div>
    {job.status === 'running' && <>
      <p>{job.config.goal}</p>
      <ol className="research-phases">{phases.map((phase, i) =>
        <li key={phase} aria-current={phase === job.phase ? 'step' : undefined}>
          {i < phases.indexOf(job.phase) ? <Check size={14} /> : i + 1} {t(`research.${phase}`)}
        </li>)}</ol>
      <div className="research-line text-meta text-ink-muted">
        <span>{fmt(t('research.done'), { n: job.events.filter(event => event.done).length,
          total: job.config.models.length * 3 + 1 })}</span>
        <span>{t('research.chair')} · {describeModel(job.config.chair)}</span>
      </div>
    </>}
    {job.error && <p role="alert" className="text-danger">{job.error}</p>}
    {job.converged && <p>{t('research.converged')}</p>}
    {!!job.saved && <p className="text-ink-muted">{fmt(t('research.saved'), { n: job.saved })}</p>}
    {job.round !== job.saved && <div>
      {seats.slice(0, job.config.models.length).map(seat => <ResearchWindow key={seat} job={job} seat={seat} />)}
    </div>}
    {active && <p className="text-ink-muted">{t('research.background')}</p>}
  </section>;
}

function ResearchWindow({ job, seat }: { job: ResearchJob; seat: Seat }) {
  const t = useT();
  const mine = job.events.filter(event => event.seat === seat);
  const { proposal } = mine.find(event => event.proposal) ?? {};
  const { response } = mine.find(event => event.response) ?? {};
  const sent = mine.find(event => event.reviews)?.reviews ?? [];
  const assigned = mine.find(event => event.topic)?.topic;
  const received = job.events.flatMap(event => event.reviews?.filter(review => review.target === seat) ?? []);
  const latest = mine.at(-1);
  const live = job.status === 'running' && latest && !latest.done;
  return <details data-research-window={seat}>
    <summary>
      <ChevronRight size={15} />
      <span>{seat} · {t(`research.${seat}`)}</span>
      <span className="research-window-state text-meta text-ink-muted">
        {live && <Loader2 size={14} className="animate-spin" />}
        {t(latest?.error ? 'research.failed' : latest?.done ? 'research.ready' : live ? `research.${latest.phase}` : 'research.waiting')}
      </span>
    </summary>
    <div className="research-speech text-body">
      <p className="text-meta text-ink-muted">{describeModel(job.config.models[seats.indexOf(seat)])}
        {assigned && ' · ' + assigned}</p>
      {proposal && <>
      <strong className="font-medium">{proposal.title}</strong><p>{proposal.claim}</p>
      <p>{t('research.test')} · {proposal.test}</p>
      <p>{t('research.limitation')} · {proposal.limitation}</p>
      <p className="text-meta text-ink-muted">{fmt(t('research.sources'), { n: proposal.sources.length })}</p>
      {!!sent.length && <p className="text-meta text-ink-muted">{t('research.sent')} · {sent.map(review =>
        review.target + ' ' + t(`research.${review.stance}`)).join(' / ')}</p>}
      {!!received.length && <strong className="font-medium">{t('research.votes')}</strong>}
      {received.map(review => <p key={review.reviewer}><strong className="font-medium">{review.reviewer} · {t(`research.${review.stance}`)}</strong> {review.reason}</p>)}
      {response && <><p>{t('research.reply')} · {response.reply}</p><p>{t('research.revision')} · {response.revision}</p>
        <p>{t('research.next')} · {response.next}</p></>}
      </>}
    </div>
  </details>;
}

function ResearchFollowUp({ job, node }: { job: ResearchJob; node: ThoughtNode }) {
  const t = useT();
  const key = questionKey(job.run, node.id);
  const queued = job.followUps?.find(item => item.id === node.id);
  const value = useUiStore(state => state.drafts[key]) ?? queued?.question ?? '';
  const draft = useUiStore.getState().setDraft;
  const parked = node.data.mindMap?.researchMark === 'park';
  const apply = (question: string | null) => {
    if (setFollowUp(node.id, question, 'person')) draft(key, '');
  };
  return <div className="research-field">
    <label className="research-field">{t('research.ask')}
      <textarea rows={2} maxLength={1000} data-editor="body" data-research-follow-up={node.id}
        value={value} onChange={event => draft(key, event.target.value, true)} />
    </label>
    <p className="text-meta text-ink-muted">{t(parked ? 'research.skipQuestion' : 'research.askScope')}</p>
    <div className="research-line" data-action-group="tool">
      {queued && <button type="button" data-button="quiet" data-research-withdraw
        onClick={() => apply(null)}>{t('research.withdraw')}</button>}
      <button type="button" data-button="quiet" data-research-ask disabled={parked || !value.trim() || value.trim() === queued?.question}
        onClick={() => apply(value)}>{t(queued ? 'research.reviseQuestion' : 'research.queueQuestion')}</button>
    </div>
  </div>;
}

function ResearchRecord({ node, active, seed, history, checkpoint }: {
  node: ThoughtNode; active: boolean; seed: string; history: ThoughtNode[]; checkpoint?: ResearchJob;
}) {
  const t = useT();
  const topic = node.data.mindMap!;
  const record = topic.research!;
  const queued = checkpoint?.followUps?.find(item => item.id === node.id);
  const [open, setOpen] = useState(false);
  const peers = open && record.seat === 'chair' ? history.filter(item => {
    const other = item.data.mindMap?.research;
    return other?.run === record.run && other.round === record.round && !!other.votes;
  }).slice(0, seats.length) : [];
  const reviewers = seats.filter(seat => peers.some(item => item.data.mindMap?.research?.votes?.[seat]));
  return <div data-research-record={node.id} className="research-record">
    <div className="research-line">
      <span className="text-meta text-ink-muted">{researchLabel(record)}</span>
      {seed !== node.id && record.seat !== 'chair' && <BranchMark node={node} />}
      <button type="button" className="canvas-toolbar-button" data-tooltip={t('research.locate')}
        aria-label={t('research.locate')} onClick={() => revealTopic(node.id)}><Crosshair size={16} /></button>
    </div>
    <button type="button" className="research-read" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronRight size={15} /><span>{node.data.question}</span>
    </button>
    {queued && <p className="text-accent" data-research-queued={node.id}>
      {t(topic.researchMark === 'park' ? 'research.skipQuestion' : queued.by === 'person' ? 'research.queued' : 'research.agentQueued')}
      {' · '}{queued.question}
    </p>}
    {open && <div className="research-speech">
      {checkpoint && <ResearchFollowUp job={checkpoint} node={node} />}
      {!!peers.length && <table className="research-votes text-meta" data-research-votes>
        <caption>{t('research.peerTable')}</caption>
        <thead><tr><th scope="col">{t('research.direction')}</th>
          {reviewers.map(seat => <th key={seat} scope="col">{seat}</th>)}
        </tr></thead>
        <tbody>{peers.map(item => {
          const peer = item.data.mindMap!.research!;
          return <tr key={item.id}>
            <th scope="row"><button type="button" className="canvas-toolbar-button" data-tooltip={item.data.question}
              aria-label={t('research.locate') + ' · ' + item.data.question} onClick={() => revealTopic(item.id)}>
              {peer.seat}<Crosshair size={13} />
            </button></th>
            {reviewers.map(seat => {
              const vote = peer.votes?.[seat];
              return <td key={seat} data-vote={vote}>{vote ? t(`research.${vote}`) : '—'}</td>;
            })}
          </tr>;
        })}</tbody>
      </table>}
      {topic.body && <div className="markdown-body text-body"><Markdown>{topic.body}</Markdown></div>}
      {!active && node.id !== seed && <button type="button" data-button="quiet" onClick={() => {
        revealTopic(node.id);
        showResearch(node.id, undefined, true);
      }}>{t('research.branch')}<ChevronRight size={15} /></button>}
    </div>}
  </div>;
}
