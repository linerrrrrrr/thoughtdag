import { create } from 'zustand';
import { fmt, t, useI18n } from '../../i18n';
import { getCanvasStore } from '../../store/canvas-sessions';
import type { CanvasStore } from '../../store/canvas-sessions';
import { useProjects } from '../../store/projects';
import { beginTask } from '../../store/running-tasks';
import type { Reference } from '../../types';
import { generateId } from '../../utils';
import { llmCallStream } from '../api';
import { directWithoutSearch } from '../direct-llm';
import { useTopicEdit } from '../mind-map';
import { flushPendingWrites } from '../persistence';
import { toast, useUiStore } from '../ui-store';
import { availableExecutionModels, describeModel, getCachedModels } from '../use-models';
import { applyTopicOperations, currentTopic, locateTopic, requireEditableMap } from './graph';
import { nextFrontier, researchPlan, roundTopics, watchTopics, type RoundCheckpoint } from './lineage';
import type { Mark, Phase, ResearchCall, RoundInput, Update } from './round';

export interface ResearchConfig {
  goal: string;
  models: string[];
  chair: string;
  rounds: number;
  search: boolean;
  distribute?: boolean;
}
export type ResearchSuggestion = { goal: string; windows?: number; rounds?: number; distribute?: boolean };
type Panel = { canvasId: string; id: string; suggestion?: ResearchSuggestion; compose?: boolean };
type Permission = {
  canvasId: string;
  id: string;
  config: ResearchConfig;
  expires: number;
  current: () => boolean;
  revoke: () => void;
};
type Published = (records: { id: string; title: string; body: string }[]) => void;
export type ResearchJob = {
  canvasId: string;
  id: string;
  run: string;
  status: 'running' | 'paused' | 'complete' | 'failed' | 'stopped';
  config: ResearchConfig;
  round: number;
  saved: number;
  phase: Phase;
  events: Update[];
  pause: boolean;
  pausedIds?: string[];
  followUps?: { id: string; question: string; by: 'person' | 'agent' }[];
  error?: string;
  converged?: boolean;
};

export const useResearch = create<{ panel?: Panel; job?: ResearchJob; permission?: Permission }>(() => ({}));
export const closeResearch = () => useResearch.setState({ panel: undefined });
export const isExploring = (job?: ResearchJob) => job?.status === 'running' || job?.status === 'paused';

export function showResearch(id: string, suggestion?: ResearchSuggestion, compose = !!suggestion) {
  const { activeId: canvasId, switching } = useProjects.getState();
  if (!canvasId || switching) return;
  useResearch.setState(state => ({ panel: { canvasId, id, suggestion, compose },
    ...(compose && state.job?.id === id && !isExploring(state.job) && { job: undefined }) }));
}

export function markTopic(id: string, mark?: Mark) {
  const canvasId = useProjects.getState().activeId;
  const store = canvasId && getCanvasStore(canvasId);
  if (!store) return;
  try { applyTopicOperations(store, canvasId, [{ action: 'mark', id, mark }]); }
  catch { toast('error', t('research.locked')); }
}

export function revealTopic(id: string) {
  const canvasId = useProjects.getState().activeId;
  const store = canvasId && getCanvasStore(canvasId);
  if (!store) return;
  try { locateTopic(store, canvasId, id); }
  catch { toast('error', t('research.locked')); }
}

// Chat connections issue self-contained calls. An agent runtime would also
// have a workspace and its own session policy, neither part of this grant.
export function researchModels() {
  return availableExecutionModels(getCachedModels(), 'api');
}

const invoke: ResearchCall = async (request, signal) => {
  if (!researchModels().some(model => model.id === request.model)) throw new Error(t('research.modelMissing'));
  if (request.search && (useUiStore.getState().explicitContextOnly || directWithoutSearch(request.model))) {
    throw new Error(t('research.searchOff'));
  }
  let sources: Reference[] | undefined;
  let model = request.model;
  const text = await llmCallStream([
    { role: 'system', content: request.system },
    { role: 'user', content: request.input },
  ], () => {}, AbortSignal.any([signal, AbortSignal.timeout(240_000)]), undefined,
  { onSources: found => { sources = found; }, onModelResolved: resolved => { model = resolved; } },
  { explicitContextOnly: !request.search, web: request.search, scholar: request.search, mcp: false }, request.model);
  // Save the human-readable attribution, never a connection routing ID
  // in a public report or an exported lineage.
  return { text, model: describeModel(model || request.model), sources };
};

let active: { controller: AbortController; resume?: () => void } | undefined;

// Capture the exact input boundary at the explicit action, before any dynamic
// imports. A newly attached or re-marked branch cannot silently join it.
function watchInput(store: CanvasStore, id: string, config: ResearchConfig) {
  const state = store.getState();
  const count = config.models.length;
  const limit = config.distribute ? count * config.rounds : 0;
  const plan = researchPlan(state, id, count, undefined, limit);
  const valid = watchTopics(state, [id, ...plan.subjects]);
  return () => {
    const graph = store.getState();
    if (!valid(graph)) return false;
    const now = researchPlan(graph, id, count, undefined, limit);
    return now.subjects.length === plan.subjects.length && now.subjects.every((value, i) => plan.subjects[i] === value)
      && now.assignments.every((item, i) =>
      item.parentId === plan.assignments[i]?.parentId && item.verify === plan.assignments[i]?.verify);
  };
}

/** A person can delegate one start, scoped to a topic and a fixed budget.
 * Keep no grant in documents, chat, exports or persistent settings. */
export function authorizeResearch(canvasId: string, id: string, config: ResearchConfig) {
  const store = getCanvasStore(canvasId);
  if (!store || active) return;
  try {
    requireEditableMap(store, canvasId, id);
    currentTopic(store.getState(), id);
  } catch { toast('error', t('research.locked')); return; }
  useResearch.getState().permission?.revoke();
  const valid = watchInput(store, id, config);
  const expires = Date.now() + 600_000;
  const current = () => Date.now() < expires && getCanvasStore(canvasId) === store && valid();
  const revoke = () => {
    clearTimeout(timer);
    offProject();
    offGraph();
    if (useResearch.getState().permission?.revoke === revoke) useResearch.setState({ permission: undefined });
  };
  const timer = window.setTimeout(revoke, 600_000);
  const offProject = useProjects.subscribe(state => {
    if (state.switching || state.activeId !== canvasId) revoke();
  });
  const offGraph = store.subscribe((state, before) => {
    if ((state.nodes !== before.nodes || state.edges !== before.edges) && !current()) revoke();
  });
  useResearch.setState({ permission: { id, canvasId, config: { ...config, models: [...config.models] }, expires, current, revoke } });
}

export function startAuthorizedResearch(canvasId: string, id: string, published: Published) {
  const { permission } = useResearch.getState();
  if (active || !permission || permission.canvasId !== canvasId || permission.id !== id || !permission.current()) {
    throw new Error('No one-time permission for this topic. Ask the person to review the research setup.');
  }
  const store = getCanvasStore(canvasId)!;
  requireEditableMap(store, canvasId, id);
  permission.revoke();
  void startResearch(canvasId, id, permission.config, published);
  const { job } = useResearch.getState();
  if (!job || job.status !== 'running' || job.id !== id) throw new Error('Research could not start.');
  return job;
}

export function stopResearch() {
  active?.controller.abort();
}

export const questionKey = (run: string, id: string) => 'research-follow-up:' + run + ':' + id;

/** The next question may be specified only for a freshly published
 * direction at the current checkpoint. It never expands the input scope. */
export function setFollowUp(id: string, question: string | null, by: 'person' | 'agent') {
  const { job } = useResearch.getState();
  if (!active || !job || job.status !== 'paused' || !job.pause || !job.pausedIds?.includes(id)
    || active.controller.signal.aborted) return false;
  const store = getCanvasStore(job.canvasId);
  const topic = store?.getState().nodes.find(node => node.id === id)?.data.mindMap;
  const record = topic?.research;
  if (!record || record.run !== job.run || record.round !== job.saved || record.seat === 'chair') return false;
  const previous = job.followUps?.find(item => item.id === id);
  if (by === 'agent' && (previous?.by === 'person' || questionKey(job.run, id) in useUiStore.getState().drafts)) return false;
  const followUps = (job.followUps ?? []).filter(item => item.id !== id);
  if (question !== null) {
    if (topic.researchMark === 'park' || !question.trim() || question.length > 1000) return false;
    followUps.push({ id, by, question: question.trim() });
  }
  useResearch.setState({ job: { ...job, followUps } });
  return true;
}

export function pauseResearch(pause: boolean) {
  const { job } = useResearch.getState();
  if (!active || !job || !isExploring(job)) return;
  useResearch.setState({ job: { ...job, pause, status: !pause && job.status === 'paused' ? 'running' : job.status } });
  if (!pause) active.resume?.();
}

function waitForResume(owner: NonNullable<typeof active>) {
  const { signal } = owner.controller;
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    owner.resume = () => {
      signal.removeEventListener('abort', abort);
      owner.resume = undefined;
      resolve();
    };
  });
}

/** The person starts directly or explicitly delegates this exact run once.
 * Nothing persisted on a topic can launch or restart a job. */
export async function startResearch(canvasId: string, id: string, config: ResearchConfig,
  published?: Published) {
  const store = getCanvasStore(canvasId);
  if (!store || active || !config.goal.trim() || config.goal.length > 4000
    || !Number.isInteger(config.rounds) || config.rounds < 1 || config.rounds > 5
    || config.models.length < 2 || config.models.length > 4) return;
  try {
    requireEditableMap(store, canvasId, id);
    currentTopic(store.getState(), id);
  } catch { toast('error', t('research.locked')); return; }

  useResearch.getState().permission?.revoke();
  const initial = watchInput(store, id, config);
  const run = generateId();
  const language = useI18n.getState().lang;
  const task = beginTask(store.getState, canvasId, id, t('research.title') + ' · ' + config.goal);
  const owner = { controller: task.controller };
  const { signal } = owner.controller;
  active = owner;
  task.update({ model: config.chair });
  const patch = (values: Partial<ResearchJob>) => useResearch.setState(state =>
    state.job?.run === run ? { job: { ...state.job, ...values } } : {});
  useResearch.setState({ job: { run, canvasId, id, status: 'running', config, round: 1, saved: 0,
    events: [], pause: false, phase: 'propose' } });
  let valid = watchTopics(store.getState(), [id]);
  let changed = false;
  let saving = false;
  let previous: RoundCheckpoint | undefined;
  const check = () => {
    signal.throwIfAborted();
    if (!task.isCurrent() || !valid(store.getState())) throw new Error(t('research.changed'));
  };
  const unsubscribe = store.subscribe((state, before) => {
    if ((state.nodes !== before.nodes || state.edges !== before.edges) && !valid(state)) {
      changed = true;
      owner.controller.abort();
    }
  });
  const switching = useProjects.subscribe(project => {
    if (project.switching || project.activeId !== canvasId) owner.controller.abort();
  });
  try {
    const { runRound, InvalidResearchOutput } = await import('./round');
    if (!initial()) throw new Error(t('research.changed'));
    for (let round = 1; round <= config.rounds; round++) {
      check();
      const state = store.getState();
      const questions = new Map(useResearch.getState().job?.followUps?.map(({ id, question }) => [id, question]));
      const frontier = previous && [...previous.waiting, ...nextFrontier(state, id, previous.directions, previous.ids, questions)];
      const plan = researchPlan(state, id, config.models.length, frontier, config.distribute ? config.models.length * config.rounds : 0);
      if (plan.priority.length > config.models.length) throw new Error(t('research.tooMany'));
      if (!plan.assignments.length) {
        patch({ status: 'complete', converged: true });
        return;
      }
      const waiting = plan.waiting.map(item => item.id);
      valid = watchTopics(state, [id, ...plan.subjects, ...waiting]);
      const input: RoundInput = { ...config, language, round, assignments: plan.assignments };
      patch({ round, status: 'running', phase: 'propose', events: [], followUps: undefined, pausedIds: undefined });
      const events: Update[] = [];
      const result = await runRound(input, invoke, event => {
        if (signal.aborted) return;
        events.push(event);
        patch({ phase: event.phase, events: [...events] });
      }, signal).catch(error => {
        if (error instanceof InvalidResearchOutput) throw new Error(t('research.invalid'));
        throw error;
      });
      await flushPendingWrites();
      check();
      const additions = roundTopics(result, id, run, round, language, config.goal, questions);
      let ids: string[];
      try { ids = applyTopicOperations(store, canvasId, additions); }
      catch { throw new Error(t('research.locked')); }
      valid = watchTopics(store.getState(), [id, ...ids, ...waiting]);
      saving = true;
      await flushPendingWrites();
      saving = false;
      previous = { directions: result.directions, ids, waiting: plan.waiting };
      patch({ saved: round });
      // Keep the generated text, never a potentially edited live body
      // fetched after an asynchronous save.
      published?.(additions.map(({ title, body }, i) => ({ id: ids[i], title, body })));
      if (useResearch.getState().panel?.id === id && !signal.aborted) {
        useTopicEdit.setState({ fitRoot: { id, enlarge: false } });
      }
      check();
      if (round < config.rounds && useResearch.getState().job?.pause) {
        patch({ status: 'paused', pausedIds: ids.slice(0, result.directions.length) });
        await waitForResume(owner);
      }
    }
    patch({ status: 'complete' });
  } catch (error) {
    const stopped = signal.aborted && !changed && !saving;
    const reason = saving ? t('research.unsaved') : changed ? t('research.changed')
      : error instanceof Error ? error.message : t('research.failed');
    patch({ status: stopped ? 'stopped' : 'failed', error: stopped ? undefined : reason });
  } finally {
    switching();
    unsubscribe();
    task.finish();
    if (active === owner) active = undefined;
    const { job, panel } = useResearch.getState();
    if (job?.run === run && panel?.id !== id && useProjects.getState().activeId === canvasId) {
      toast(job.status === 'failed' ? 'error' : 'info', fmt(t('research.notice'), { status: t(`research.${job.status}`), n: job.saved }));
    }
  }
}
