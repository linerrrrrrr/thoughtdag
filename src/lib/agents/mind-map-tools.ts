import { z } from 'zod';
import { useI18n } from '../../i18n';
import type { CanvasStore } from '../../store/canvas-sessions';
import type { ThoughtNode } from '../../types';
import { foldTopicBody } from '../mind-map';
import { isMindMapAnchor, mindMapReferenceBlocks } from '../mind-map-context';
import { mindMapIndex } from '../mind-map-layout';
import { applyTopicOperations, currentTopic, locateTopic, requireEditableMap, type TopicOperation } from '../research/graph';
import { isExploring, pauseResearch, setFollowUp, showResearch, startAuthorizedResearch, stopResearch, useResearch,
  type ResearchJob } from '../research/session';

const number = z.number().int().positive();
const title = z.string().trim().min(1).max(160).regex(/^[^\r\n]+$/);
const content = { title, body: z.string().trim().min(1).max(16384).optional() };
const read = z.strictObject({ rootNumber: number, format: z.literal('lineage').optional() });
const scope = { rootNumber: number, revision: z.string().min(1).max(100) };
const target = { ...scope, nodeNumber: number };
const edit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), ...content }),
  z.strictObject({ action: z.literal('import'), ...target, graph: z.string().max(1048576), marks: z.string().max(1048576).optional() }),
  z.strictObject({ action: z.literal('add'), ...target, ...content, label: z.string().trim().min(1).max(60).optional() }),
  z.strictObject({ action: z.literal('rename'), ...target, title }),
  z.strictObject({ action: z.literal('mark'), ...target, mark: z.enum(['focus', 'verify', 'park', 'clear']) }),
  z.strictObject({ action: z.enum(['fold', 'fold_body']), ...target, folded: z.boolean() }),
  z.strictObject({ action: z.literal('arrange'), ...scope, layout: z.enum(['left', 'right', 'both']) }),
  z.strictObject({ action: z.enum(['associate', 'reparent']), ...target, targetNumber: number }),
]);
const control = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('ask'), ...target, question: z.string().trim().min(1).max(1000) }),
  z.strictObject({ action: z.literal('withdraw'), ...target }),
  z.strictObject({ action: z.literal('wait'), ...target, afterRound: z.number().int().min(0).max(5) }),
  z.strictObject({ action: z.literal('prepare'), ...target, goal: z.string().trim().min(1).max(4000),
    windows: z.number().int().min(2).max(4).optional(), rounds: z.number().int().min(1).max(5).optional(),
    distribute: z.boolean().optional() }),
  z.strictObject({ action: z.enum(['start', 'status', 'pause', 'resume', 'stop', 'locate', 'result']), ...target }),
]);
const unavailable = () => new Error('No available map. Reference its current root explicitly in this turn.');
const stale = () => new Error('Read the current map with canvas_read_mindmap and supply its returned revision.');

const progress = (job: ResearchJob) => ({ status: job.status, phase: job.phase, round: job.round,
  savedRounds: job.saved, pauseAfterRound: job.pause });

// Let a tool call wait for a checkpoint without polling the model or
// holding a canvas transaction. A timeout only returns the latest status.
function waitForRound(job: ResearchJob, afterRound: number, signal?: AbortSignal) {
  if (job.status !== 'running' || job.saved > afterRound) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const finish = (timeout: boolean) => {
      window.clearTimeout(timer);
      off();
      signal?.removeEventListener('abort', abort);
      resolve(timeout);
    };
    const abort = () => finish(false);
    const timer = window.setTimeout(() => finish(true), 20_000);
    const off = useResearch.subscribe(({ job: next }) => {
      if (next?.run !== job.run || next.status !== 'running' || next.saved > afterRound) finish(false);
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

/** Capabilities originate in actual compiled root references, never in a
 * nested #number, an earlier turn, a model-written body or an association.
 * Newly merged subtrees are outside the turn even if the root ID survives. */
export function mindMapTools(canvasId: string, store: CanvasStore, signal?: AbortSignal) {
  const grants = new Map<string, Set<string>>();
  const versions = new Map<string, { signature: string; revision: string }>();
  const published = new Map<string, { title: string; body: string }>();

  function membership(id: string, allowed?: Set<string>) {
    const { nodes, edges } = store.getState();
    const byId = new Map(nodes.map(node => [node.id, node]));
    const { children } = mindMapIndex(edges);
    const ids = new Set([id]);
    let partial = false;
    for (const parent of ids) {
      for (const child of children.get(parent) ?? []) {
        const node = byId.get(child);
        if (node?.data.mindMap && !node.data.archived && node.data.stepKind === 'markdown'
          && (!allowed || allowed.has(child))) ids.add(child);
        else partial = true;
      }
    }
    return { ids, partial };
  }

  function grant(id: string, content: string) {
    const { nodes, edges } = store.getState();
    const [block] = mindMapReferenceBlocks([id], nodes, edges);
    if (block && block.content === content) grants.set(id, membership(id).ids);
  }

  function list() {
    const { nodes, edges } = store.getState();
    return nodes.filter(node => grants.has(node.id) && isMindMapAnchor(node, edges))
      .map(node => ({ nodeNumber: node.data.nodeNumber, kind: 'mindmap', displayName: '', preview: node.data.question.slice(0, 120) }));
  }

  function inspect(rootNumber: number) {
    const { nodes, edges } = store.getState();
    const root = nodes.find(node => node.data.nodeNumber === rootNumber);
    if (!root || !isMindMapAnchor(root, edges)) throw unavailable();
    const allowed = grants.get(root.id);
    if (!allowed) throw unavailable();
    const { ids, partial } = membership(root.id, allowed);
    const members = nodes.filter(node => ids.has(node.id));
    const byNumber = new Map(members.map(node => [node.data.nodeNumber, node.id]));
    const numbers = new Map(members.map(node => [node.id, node.data.nodeNumber]));
    const { parent } = mindMapIndex(edges);
    const labels = new Map(edges.filter(e => e.data?.mindMap && ids.has(e.target)).map(e => [e.target, e.data?.label]));
    const topics = members.map(node => ({
      nodeNumber: node.data.nodeNumber, title: node.data.question,
      parentNumber: numbers.get(parent.get(node.id) ?? ''), label: labels.get(node.id),
      folded: !!node.data.mindMap!.folded, mark: node.data.mindMap!.researchMark,
      bodyFolded: node.data.mindMap!.body ? !!node.data.mindMap!.bodyFolded : undefined,
      research: node.data.mindMap!.research,
    }));
    const associations = edges.filter(e => e.data?.isAssociation && ids.has(e.source) && ids.has(e.target))
      .map(e => [numbers.get(e.source), numbers.get(e.target)]);
    const layout = root.data.mindMap!.layout ?? 'right';
    const signature = JSON.stringify([topics, associations, layout, [...ids], partial]);
    let version = versions.get(root.id);
    if (version?.signature !== signature) {
      version = { signature, revision: 'map-' + crypto.randomUUID() };
      versions.set(root.id, version);
    }
    const resolve = (value: number) => {
      const id = byNumber.get(value);
      if (!id) throw unavailable();
      return id;
    };
    return { root, resolve, result: { rootNumber, revision: version.revision, layout, topics, associations, partial } };
  }

  function execute(name: string, args: unknown, owner: ThoughtNode, guard: () => void) {
    if (name === 'canvas_read_mindmap') {
      const input = read.safeParse(args);
      if (!input.success) throw unavailable();
      const { result, root } = inspect(input.data.rootNumber);
      if (input.data.format === 'lineage') {
        if (result.partial) throw unavailable();
        return import('../research/interchange').then(({ lineageSnapshot }) => {
          guard();
          if (inspect(result.rootNumber).result.revision !== result.revision) throw stale();
          return { rootNumber: result.rootNumber, revision: result.revision,
            ...lineageSnapshot(store.getState(), root.id, useI18n.getState().lang, false) };
        });
      }
      return result;
    }
    if (name === 'canvas_research') {
      const input = control.safeParse(args);
      if (!input.success) throw new Error('Supply a valid research action, rootNumber, nodeNumber and revision.');
      const command = input.data;
      const map = inspect(command.rootNumber);
      if (map.result.revision !== command.revision) throw stale();
      const id = map.resolve(command.nodeNumber);
      const { job, permission } = useResearch.getState();
      if (command.action === 'result' || command.action === 'ask' || command.action === 'withdraw') {
        const record = published.get(id);
        const live = store.getState().nodes.find(node => node.id === id);
        if (!record || !live || live.data.question !== record.title || live.data.mindMap?.body !== record.body) {
          throw new Error('Only an unchanged result from a discussion started by this turn can be read.');
        }
        if (command.action === 'result') return { nodeNumber: command.nodeNumber, ...record };
        const question = command.action === 'ask' ? command.question : null;
        if (job?.canvasId !== canvasId || !setFollowUp(id, question, 'agent')) {
          throw new Error('Use a current non-skipped direction at a paused checkpoint. Do not replace a person’s question.');
        }
        return { nodeNumber: command.nodeNumber, status: question ? 'queued' : 'withdrawn' };
      }
      if (command.action === 'locate') {
        if (map.result.partial) throw unavailable();
        locateTopic(store, canvasId, id);
        return { status: 'located', nodeNumber: command.nodeNumber, revision: inspect(command.rootNumber).result.revision };
      }
      if (command.action === 'prepare') {
        if (map.result.partial) throw unavailable();
        if (isExploring(job) || permission) throw new Error('A research discussion is active or already authorized.');
        showResearch(id, { goal: command.goal, windows: command.windows, rounds: command.rounds, distribute: command.distribute });
        return { status: 'awaiting-user-start', nodeNumber: command.nodeNumber };
      }
      if (command.action === 'start') {
        if (map.result.partial) throw unavailable();
        const launched = startAuthorizedResearch(canvasId, id, records => {
          for (const record of records) {
            grants.get(map.root.id)?.add(record.id);
            published.set(record.id, { title: record.title, body: record.body });
          }
        });
        return { status: launched.status, round: launched.round, rounds: launched.config.rounds, windows: launched.config.models.length };
      }
      if (command.action === 'status' && permission?.canvasId === canvasId && permission.id === id) {
        return { status: 'authorized-once', rounds: permission.config.rounds, windows: permission.config.models.length };
      }
      if (!job || job.canvasId !== canvasId || job.id !== id) {
        if (command.action === 'status') return { status: 'idle' };
        throw new Error('No matching research discussion.');
      }
      if (command.action === 'wait') {
        return waitForRound(job, command.afterRound, signal).then(timedOut => {
          guard();
          const now = useResearch.getState().job;
          if (now?.run !== job.run || inspect(command.rootNumber).resolve(command.nodeNumber) !== id) throw unavailable();
          return { ...progress(now), timedOut };
        });
      }
      if (command.action !== 'status' && !isExploring(job)) throw new Error('Research has ended.');
      if (command.action === 'stop') stopResearch();
      if (command.action === 'pause' || command.action === 'resume') pauseResearch(command.action === 'pause');
      const now = useResearch.getState().job!;
      return { ...progress(now), status: command.action === 'stop' ? 'stopping' : now.status };
    }
    const input = edit.safeParse(args);
    if (!input.success) throw new Error('Invalid mind map operation. Use only the fields declared for this action.');
    const command = input.data;
    if (command.action === 'create') {
      const [id] = applyTopicOperations(store, canvasId, [{ ...command, at: owner.position }]);
      grants.set(id, new Set([id]));
      const nodeNumber = store.getState().nodes.find(node => node.id === id)!.data.nodeNumber!;
      return { ...inspect(nodeNumber).result, nodeNumber };
    }
    const map = inspect(command.rootNumber);
    if (map.result.partial) throw unavailable();
    if (map.result.revision !== command.revision) throw stale();
    const id = command.action === 'arrange' ? map.root.id : map.resolve(command.nodeNumber);
    let operation: TopicOperation;
    switch (command.action) {
      case 'import': return import('../research/exchange-actions').then(async ({ confirmLineage }) => {
        const ids = await confirmLineage(store, canvasId, id, command.graph, command.marks, () => {
          guard();
          if (inspect(command.rootNumber).result.revision !== command.revision) throw stale();
        });
        const allowed = grants.get(map.root.id)!;
        for (const child of ids) allowed.add(child);
        return { ...inspect(command.rootNumber).result, added: ids.length, cancelled: !ids.length };
      });
      case 'add': operation = { action: 'add', parent: id, title: command.title, label: command.label, body: command.body }; break;
      case 'rename': operation = { action: 'rename', id, title: command.title }; break;
      case 'fold': operation = { action: 'fold', id, folded: command.folded }; break;
      case 'fold_body': {
        requireEditableMap(store, canvasId, id);
        if (!currentTopic(store.getState(), id).data.mindMap!.body) throw new Error('This topic has no saved body.');
        // The native action measures the rendered text and updates automatic
        // spacing in the same undo step. Never return that text to the tool.
        if (!foldTopicBody(id, command.folded)) throw new Error('Topic display is currently locked.');
        return { ...inspect(command.rootNumber).result, nodeNumber: command.nodeNumber };
      }
      case 'mark': operation = { action: 'mark', id, mark: command.mark === 'clear' ? undefined : command.mark }; break;
      case 'arrange': operation = { action: 'arrange', id, layout: command.layout }; break;
      case 'associate':
      case 'reparent': operation = { action: command.action, id, target: map.resolve(command.targetNumber) }; break;
    }
    const [created] = applyTopicOperations(store, canvasId, [operation]);
    if (created) grants.get(map.root.id)!.add(created);
    const nodeNumber = store.getState().nodes.find(node => node.id === (created ?? id))!.data.nodeNumber!;
    return { ...inspect(command.rootNumber).result, nodeNumber };
  }
  return { grant, list, execute };
}
