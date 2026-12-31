import { useStore } from './index';
import { getCanvasStore, holdCanvas } from './canvas-sessions';
import { useProjects, projectStorageKey } from './projects';
import type { StoreState } from './types';
import { buildQuestionDraft } from '../lib/question-draft';
import { flushPendingWrites } from '../lib/persistence';
import { processFile } from '../lib/attachments';
import { sendPromptGuidance } from '../lib/agents/agent-runtime';
import { createQueueCoordinator, type QueueScope, type QueueTransaction } from '../lib/prompt-queue/coordinator';
import { addItem, bindRun, createQueue, editItem, lockedPromptIds, observeRun, pauseQueue, placeItem, reorderItems } from '../lib/prompt-queue/model';
import { latestQueueRun, subscribeQueueRuns } from '../lib/prompt-queue/run-events';
import { rememberQueueOpening } from '../lib/prompt-queue/motion';
import { makeQueueAttachment, queueAttachment, queueOwnerBounds, sameQueueRun, type PromptGuidance, type PromptQueueEntry } from '../lib/prompt-queue/canvas-data';
import { resolveQueueOrigin, suggestedQueueOrigin, type QueueAnchor, type QueuePoint, type QueueRect } from '../lib/prompt-queue/geometry';
import type { Ack, AttachmentRef, DispatchCommand, GuidanceReceipt, PromptItem, QueueState, RunObservation } from '../lib/prompt-queue/types';
import type { Attachment, ThoughtNode } from '../types';
import { isViewerMode } from '../lib/viewer';
import { condenseGuard } from '../lib/condense-guard';
import { toast } from '../lib/ui-store';
import { t } from '../i18n';

const newId = () => crypto.randomUUID();
const blankItem = (): PromptItem => ({ id: newId(), mode: 'queue', text: '', attachments: [], revision: 0 });
const coordinators = new Map<string, ReturnType<typeof createQueueCoordinator>>();
const report = (error: unknown) => {
  console.warn('[thoughtdag] prompt queue:', error);
  toast('error', t('promptQueue.operationFailed'));
};

function loaded(projectId: string) {
  return useProjects.getState().activeId === projectId && useStore.persist.getOptions().name === projectStorageKey(projectId);
}

function active(scope: QueueScope) {
  return !isViewerMode && !useProjects.getState().switching && loaded(scope.projectId);
}

export function supportsPromptQueue(node: ThoughtNode | undefined): node is ThoughtNode {
  return !!node && node.type === 'thought' && !node.data.stepKind && !node.data.digestOf && node.connectable !== false;
}

function read(scope: QueueScope) {
  const entry = getCanvasStore(scope.projectId)?.getState().queueEntries[scope.queueId];
  return entry?.state.document.projectId === scope.projectId ? entry.state : null;
}

const owner = (projectId: string, nodeId: string) => getCanvasStore(projectId)?.getState().nodes.find(node => node.id === nodeId);
const updatedEntry = (entry: PromptQueueEntry, state: QueueState) => ({ ...entry, state });

function makeChild(store: StoreState, item: PromptItem, parentId: string, nodeId: string, position: QueuePoint) {
  const draft = buildQuestionDraft(store, { parentId, position }, nodeId);
  if (!draft?.edge) throw new Error('Cannot reserve a prompt without its context node.');
  const node: ThoughtNode = { ...draft.node,
    data: { ...draft.node.data, initialDraftText: item.text, attachments: item.attachments.map(ref => queueAttachment(ref, store.queueResources)) } };
  return { node, edge: draft.edge };
}

/** Admissions update the owning canvas and its history in one write, even
 * when another project has since become the foreground editor. */
function transact<R>(scope: QueueScope, update: (state: QueueState) => QueueTransaction<AttachmentRef, R>): R | undefined {
  const canvas = getCanvasStore(scope.projectId);
  const before = read(scope);
  if (!canvas || !before) return;
  const transaction = update(before);
  const next = transaction.state;
  if (next === before) return transaction.result;
  const store = canvas.getState();
  const entry = store.queueEntries[scope.queueId];
  let dock = entry.dock;
  let { nodes, edges, history } = store;
  for (const attempt of Object.values(next.document.attempts)) {
    const previous = before.document.attempts[attempt.attemptId];
    if (!attempt.childNodeId) continue;
    if (!previous && attempt.phase === 'prepared') {
      const target = nodes.find(node => node.id === attempt.target.nodeId);
      if (!target) throw new Error('Prompt queue context node was removed.');
      const position = resolveQueueOrigin(queueOwnerBounds(target), dock);
      const { node, edge } = makeChild(store, attempt.payload, target.id, attempt.childNodeId, position);
      nodes = [...nodes, { ...node, hidden: true, selected: false,
        data: { ...node.data, promptReservation: attempt.attemptId, isEditing: false, questionEditor: undefined } }];
      edges = [...edges, { ...edge, hidden: true }];
    }
    if (previous?.phase === 'prepared' && attempt.phase === 'cancelled') {
      const node = nodes.find(item => item.id === attempt.childNodeId);
      if (!node || node.data.question || node.data.isLoading || node.data.isEditing || node.data.initialDraftText !== attempt.payload.text
        || node.data.attachments?.some((file, index) => file.id !== attempt.payload.attachments[index]?.id)
        || edges.some(edge => edge.source === node.id || (edge.target === node.id && edge.source !== attempt.target.nodeId))) continue;
      nodes = nodes.filter(item => item !== node);
      edges = edges.filter(edge => edge.target !== node.id);
    }
  }
  const admitted = transaction.admitted;
  const guidance: PromptGuidance | undefined = admitted?.payload.mode === 'guide'
    ? { id: admitted.attemptId, target: admitted.target, text: admitted.payload.text,
      attachments: admitted.payload.attachments.map(ref => queueAttachment(ref, store.queueResources)),
      receivedAt: admitted.receivedAt ?? new Date().toISOString() } : undefined;
  const withGuidance = (node: ThoughtNode) => guidance && node.id === guidance.target.nodeId
    && !node.data.promptGuidance?.some(item => item.id === guidance.id)
    ? { ...node, data: { ...node.data, promptGuidance: [...(node.data.promptGuidance ?? []), guidance] } } : node;
  if (guidance) nodes = nodes.map(withGuidance);
  if (admitted?.childNodeId) {
    const row = loaded(scope.projectId) && document.querySelector<HTMLElement>(`[data-prompt-row="${CSS.escape(admitted.payload.id)}"]`);
    if (row) rememberQueueOpening(admitted.childNodeId, row);
    nodes = nodes.map(node => node.id === admitted.childNodeId && node.data.promptReservation === admitted.attemptId
      ? { ...node, hidden: false, data: { ...node.data, promptReservation: undefined } } : node);
    edges = edges.map(edge => edge.target === admitted.childNodeId && edge.source === admitted.target.nodeId ? { ...edge, hidden: false } : edge);
  }
  if (next.document.ownerNodeId !== before.document.ownerNodeId) {
    const child = nodes.find(node => node.id === next.document.ownerNodeId);
    if (child) {
      const anchor = { ...dock.anchor, nodeId: child.id };
      const rowOrigin = suggestedQueueOrigin(queueOwnerBounds(child), anchor);
      dock = { ...dock, anchor, rowOrigin };
    }
  }
  if (admitted) {
    const child = nodes.find(node => node.id === admitted.childNodeId);
    const edge = edges.find(wire => wire.target === admitted.childNodeId && wire.source === admitted.target.nodeId);
    history = history.map(snapshot => {
      const saved = snapshot.queueEntries?.[scope.queueId];
      const savedState = saved?.state;
      let queueEntries = snapshot.queueEntries;
      if (savedState) {
        const draft = savedState.document.items[admitted.payload.id];
        const consumed = draft && draft.revision <= admitted.payload.revision;
        const savedItems = { ...savedState.document.items };
        const savedDetached = { ...savedState.document.detached };
        if (consumed) { delete savedItems[draft.id]; delete savedDetached[draft.id]; }
        queueEntries = { ...queueEntries, [scope.queueId]: { dock: dock.anchor.nodeId === saved.dock.anchor.nodeId ? saved.dock : dock,
          state: { ...savedState, document: { ...savedState.document, items: savedItems, detached: savedDetached,
            order: consumed ? savedState.document.order.filter(id => id !== draft.id) : savedState.document.order,
            ownerNodeId: next.document.ownerNodeId, cursor: next.document.cursor, attempts: next.document.attempts } } } };
      }
      let snapshotNodes = guidance ? snapshot.nodes.map(withGuidance) : snapshot.nodes;
      if (child && snapshotNodes.some(node => node.id === admitted.target.nodeId)) {
        snapshotNodes = snapshotNodes.some(node => node.id === child.id)
          ? snapshotNodes.map(node => node.id === child.id ? child : node) : [...snapshotNodes, child];
      }
      return { ...snapshot, queueEntries, nodes: snapshotNodes,
        edges: edge && !snapshot.edges.some(wire => wire.id === edge.id) && snapshot.nodes.some(node => node.id === edge.source)
          ? [...snapshot.edges, edge] : snapshot.edges };
    });
  }
  canvas.setState({ nodes, edges, history, queueEntries: { ...store.queueEntries, [scope.queueId]: { dock, state: next } } });
  return transaction.result;
}

function commandAck(command: DispatchCommand, outcome: Ack['outcome'], acceptedRun?: RunObservation): Ack {
  return { projectId: command.projectId, queueId: command.queueId, attemptId: command.attemptId,
    epoch: command.epoch, target: command.target, outcome, ...(acceptedRun && { acceptedRun }) };
}

function guideAck(command: DispatchCommand, receipt: GuidanceReceipt): Ack {
  if (receipt?.version !== 1 || receipt.requestId !== command.attemptId || !sameQueueRun(receipt.target, command.target)
    || !['accepted', 'not-accepted', 'unknown'].includes(receipt.outcome)) return commandAck(command, 'unknown');
  return { ...commandAck(command, receipt.outcome), receivedAt: receipt.receivedAt };
}

function currentReceipt(command: DispatchCommand): RunObservation | undefined {
  const saved = owner(command.projectId, command.childNodeId ?? '')?.data.queuedGeneration;
  return saved?.requestId === command.attemptId && saved.run.projectId === command.projectId ? saved.run : undefined;
}

function beforeSend(scope: QueueScope, command: DispatchCommand) {
  const state = read(scope), attempt = state?.document.attempts[command.attemptId];
  const run = state?.runtime.run;
  const target = owner(scope.projectId, command.target.nodeId)?.data;
  const guiding = command.payload.mode === 'guide';
  const version = guiding ? target?.livePromptVersion : target?.promptVersions?.[target.responseIndex];
  return !isViewerMode && state?.runtime.enabled === true && state.runtime.epoch === command.epoch
    && attempt?.phase === 'dispatching' && sameQueueRun(run, command.target)
    && run?.status === (guiding ? 'running' : 'completed') && version === command.target.versionKey;
}

function limitReceipt<T>(pending: Promise<T>, late?: (result: T) => void) {
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error('Prompt receipt timed out.')); }, 20_000);
    void pending.then(result => {
      clearTimeout(timer);
      if (expired) late?.(result);
      else resolve(result);
    }, error => { clearTimeout(timer); reject(error); });
  });
}

async function sendQueuedChild(scope: QueueScope, command: DispatchCommand): Promise<Ack> {
  const canvas = getCanvasStore(scope.projectId);
  const reserved = owner(scope.projectId, command.childNodeId ?? '');
  if (!canvas || !reserved || reserved.data.promptReservation !== command.attemptId || !beforeSend(scope, command) || reserved.data.isLoading || reserved.data.question
    || reserved.data.initialDraftText !== command.payload.text || condenseGuard()) return commandAck(command, 'not-accepted');
  const prior = currentReceipt(command);
  if (prior) return commandAck(command, 'accepted', prior);
  return new Promise(resolve => {
    let started = false;
    const request = canvas.getState().editQuestion(reserved.id, command.payload.text, undefined, {
      requestId: command.attemptId, projectId: scope.projectId,
      onStarted: run => {
        started = true;
        const receipt = commandAck(command, 'accepted', run);
        void flushPendingWrites().then(() => resolve(receipt), error => { report(error); resolve(commandAck(command, 'unknown')); });
      },
    });
    void Promise.resolve(request).catch(report).finally(() => {
      if (!started) resolve(commandAck(command, 'unknown'));
    });
  });
}

function controller(scope: QueueScope) {
  const key = JSON.stringify([scope.projectId, scope.queueId]);
  const existing = coordinators.get(key);
  if (existing) return existing;
  const coordinator = createQueueCoordinator(scope, {
    read, transact, isActive: scope => !isViewerMode && !!getCanvasStore(scope.projectId), latestRun: latestQueueRun,
    newAttemptId: newId, newNodeId: newId,
    captureAttachment: ref => { queueAttachment(ref, getCanvasStore(scope.projectId)!.getState().queueResources); return ref; },
    flush: flushPendingWrites,
    reportError: report,
    dispatch: async command => {
      const admissible = () => beforeSend(scope, command);
      if (!admissible()) return commandAck(command, 'not-accepted');
      const work = command.payload.mode === 'queue' ? sendQueuedChild(scope, command) : sendPromptGuidance(
        { requestId: command.attemptId, target: command.target }, command.payload.text,
        command.payload.attachments.map(ref => ({ ref, attachment: queueAttachment(ref, getCanvasStore(scope.projectId)!.getState().queueResources) })),
        admissible,
      ).then(receipt => guideAck(command, receipt));
      return limitReceipt(work, ack => { void coordinator.receive(ack).catch(report); });
    },
    queryReceipt: async command => {
      if (command.payload.mode === 'queue') {
        const receipt = currentReceipt(command);
        return commandAck(command, receipt ? 'accepted' : 'unknown', receipt);
      }
      const query = window.desktopAgents?.guidanceReceipt;
      if (!query) return commandAck(command, 'unknown');
      const result = await limitReceipt(query({ requestId: command.attemptId, target: command.target }));
      return guideAck(command, result);
    },
  });
  coordinators.set(key, coordinator);
  return coordinator;
}

export function queueScope(entry: PromptQueueEntry): QueueScope {
  return { projectId: entry.state.document.projectId, queueId: entry.state.document.id };
}

/** The details panel submits to the same queue as the node's output port.
 * Appending must not start someone else's paused drafts or interrupt a pending receipt. */
export function enqueuePanelPrompt(projectId: string, nodeId: string, raw: string) {
  const text = raw.trim(), node = owner(projectId, nodeId);
  if (!text || !active({ projectId, queueId: '' }) || !supportsPromptQueue(node)
    || node.hidden || node.data.archived || condenseGuard()) return false;
  const store = useStore.getState();
  const existing = Object.values(store.queueEntries).find(entry => entry.state.document.ownerNodeId === nodeId);
  const queueId = existing?.state.document.id ?? newId();
  const anchor = { nodeId, side: 'bottom' as const, offsetY: 0 };
  const dock = existing?.dock ?? { schema: 1 as const, queueId, anchor, collapsed: false,
    rowOrigin: suggestedQueueOrigin(queueOwnerBounds(node), anchor) };
  const previous = existing?.state ?? createQueue({ id: queueId, projectId, ownerNodeId: nodeId, epoch: newId() });
  const { document, runtime } = previous;
  const item = { ...blankItem(), text };
  const hasMessages = selectNonempty(previous);
  const state = {
    document: { ...document, order: [...document.order, item.id], items: { ...document.items, [item.id]: item } },
    runtime: runtime.enabled ? { ...runtime, plan: [...runtime.plan, item] } : runtime,
  };
  store.pushHistory();
  useStore.setState({ queueEntries: { ...store.queueEntries, [queueId]: { state, dock } } });
  useStore.getState().pushHistory();
  if (!hasMessages && !runtime.enabled) setQueueEnabled({ projectId, queueId }, true);
  return true;
}

function selectNonempty({ document }: QueueState) {
  return document.order.some(id => document.items[id].text.trim() || document.items[id].attachments.length);
}

export function ensurePromptQueue(projectId: string, nodeId: string, anchor: QueueAnchor, bounds: QueueRect, position?: QueuePoint): string | null {
  const store = useStore.getState();
  if (!active({ projectId, queueId: '' }) || condenseGuard() || !supportsPromptQueue(owner(projectId, nodeId))) return null;
  const existing = Object.values(store.queueEntries).find(entry => entry.state.document.ownerNodeId === nodeId);
  const queueId = existing?.state.document.id ?? newId();
  let state = existing?.state ?? createQueue({ id: queueId, projectId, ownerNodeId: nodeId, epoch: newId(), items: [blankItem()] });
  if (!state.document.order.length) state = addItem(state, blankItem());
  const run = ownerRun(projectId, nodeId);
  if (!existing && run) state = observeRun(state, run);
  const rowOrigin = suggestedQueueOrigin(bounds, anchor, position);
  const dock = { schema: 1 as const, queueId, anchor, rowOrigin, collapsed: false };
  store.pushHistory();
  useStore.setState({ queueEntries: { ...store.queueEntries, [queueId]: { state, dock } } });
  useStore.getState().pushHistory();
  return queueId;
}

function ownerRun(projectId: string, nodeId: string) {
  const node = owner(projectId, nodeId);
  const live = ownerRuns.get(JSON.stringify([projectId, nodeId]));
  if (live?.status === 'running' && node?.data.livePromptVersion === live.versionKey) return live;
  const run = node?.data.promptLatestRun;
  return run?.projectId === projectId && run.nodeId === nodeId
    && node?.data.promptVersions?.[node.data.responseIndex] === run.versionKey ? run : null;
}

function mutate(scope: QueueScope, change: (state: QueueState) => QueueState, history = true) {
  if (!active(scope) || !read(scope) || condenseGuard()) return;
  if (history) useStore.getState().pushHistory();
  const result = transact(scope, state => { const next = change(state); return { state: next, result: next }; });
  if (history) useStore.getState().pushHistory();
  return result;
}

export function beginPromptEdit(scope: QueueScope) {
  if (!active(scope)) return;
  useStore.getState().pushHistory();
  const state = read(scope);
  if (state?.runtime.enabled) mutate(scope, value => pauseQueue(value), false);
}

export function hidePromptQueue(scope: QueueScope) {
  if (!active(scope)) return;
  const store = useStore.getState(), entry = store.queueEntries[scope.queueId];
  if (!entry) return;
  useStore.setState({ queueEntries: { ...store.queueEntries, [scope.queueId]: { ...entry, dock: { ...entry.dock, collapsed: true } } } });
}

export function addPrompt(scope: QueueScope) {
  const item = blankItem();
  return mutate(scope, state => addItem(state, item)) ? item.id : null;
}

export function updatePrompt(scope: QueueScope, id: string, patch: Partial<Pick<PromptItem, 'text' | 'mode' | 'attachments'>>) {
  mutate(scope, state => state.document.order.includes(id) ? editItem(state, id, patch) : state,
    patch.text === undefined);
}

export function deletePrompt(scope: QueueScope, id: string) {
  const next = mutate(scope, state => {
    if (!state.document.order.includes(id) || lockedPromptIds(state).has(id)) return state;
    const paused = pauseQueue(state, 'draft-removed'), items = { ...paused.document.items };
    delete items[id];
    return { ...paused, document: { ...paused.document, items, order: paused.document.order.filter(itemId => itemId !== id) } };
  });
  return next?.document.order.includes(id) === false;
}

export function reorderPrompts(scope: QueueScope, ids: readonly string[]) {
  const state = read(scope);
  if (!state || [...lockedPromptIds(state)].some(id => state.document.order.indexOf(id) !== ids.indexOf(id))) return;
  mutate(scope, live => reorderItems(live, ids));
}

export function detachPrompt(scope: QueueScope, id: string, position: QueuePoint) {
  const state = read(scope);
  if (!active(scope) || !state?.document.order.includes(id) || lockedPromptIds(state).has(id) || condenseGuard()) return;
  const store = useStore.getState(), parentId = state.document.ownerNodeId, nodeId = newId();
  const entry = store.queueEntries[scope.queueId];
  const { node, edge } = makeChild(store, state.document.items[id], parentId, nodeId, position);
  const next = placeItem(state, { type: 'detach', id, nodeId, position });
  store.pushHistory();
  useStore.setState({ nodes: [...store.nodes.map(n => n.selected ? { ...n, selected: false } : n), node],
    edges: [...store.edges, edge], selectedNodeId: nodeId, selectedNodeIds: [nodeId],
    queueEntries: { ...store.queueEntries, [scope.queueId]: updatedEntry(entry, next) } });
  useStore.getState().pushHistory();
}

function attachRevision(scope: QueueScope, id: string, file: Attachment, replace: boolean) {
  const state = read(scope);
  const item = state?.document.items[id];
  if (!item || !state?.document.order.includes(id) || !loaded(scope.projectId)
    || replace !== item.attachments.some(ref => ref.id === file.id)) return false;
  const revision = newId();
  const ref = makeQueueAttachment(file, revision);
  const next = editItem(state, id, { attachments: replace
    ? item.attachments.map(current => current.id === ref.id ? ref : current) : [...item.attachments, ref] });
  const store = useStore.getState();
  const entry = store.queueEntries[scope.queueId];
  useStore.setState({ queueEntries: { ...store.queueEntries, [scope.queueId]: updatedEntry(entry, next) },
    queueResources: { ...store.queueResources, [revision]: file } });
  return true;
}

const pendingImports = new Map<Promise<unknown>, QueueScope>();

export async function drainPromptImports(projectId: string) {
  await Promise.allSettled([...pendingImports].filter(([, scope]) => scope.projectId === projectId).map(([work]) => work));
}

export async function importPromptFiles(scope: QueueScope, id: string, files: readonly File[]) {
  const queue = read(scope);
  if (!active(scope) || !queue?.document.order.includes(id)) return;
  beginPromptEdit(scope);
  const work = Promise.allSettled(files.map(file => processFile(file, {
    add: attachment => { if (!attachRevision(scope, id, attachment, false)) return false; },
    update: (attachmentId, patch) => {
      const reference = read(scope)?.document.items[id]?.attachments.find(ref => ref.id === attachmentId);
      if (reference) attachRevision(scope, id, { ...queueAttachment(reference, useStore.getState().queueResources), ...patch }, true);
    },
  })));
  pendingImports.set(work, scope);
  const results = await work;
  pendingImports.delete(work);
  if (loaded(scope.projectId)) useStore.getState().pushHistory();
  for (const result of results) if (result.status === 'rejected') report(result.reason);
}

export function setQueueEnabled(scope: QueueScope, enabled: boolean) {
  if (!active(scope)) return;
  const queue = read(scope);
  if (!queue) return;
  const engine = controller(scope);
  if (!enabled) { void engine.pause().catch(report); return; }
  if ([...pendingImports.values()].some(pending => pending.projectId === scope.projectId && pending.queueId === scope.queueId)) {
    toast('info', t('promptQueue.attachmentsPending'));
    return;
  }
  const pending = Object.values(queue.document.attempts).find(attempt => attempt.phase === 'uncertain');
  if (pending) {
    void engine.reconcile(pending.attemptId).then(() => {
      if (read(scope)?.document.attempts[pending.attemptId]?.phase === 'uncertain') toast('info', t('promptQueue.receiptUnknown'));
    }).catch(report);
    return;
  }
  const run = ownerRun(scope.projectId, queue.document.ownerNodeId);
  if (!run) {
    void engine.pause().catch(report);
    toast('info', t('promptQueue.runUnavailable'));
    return;
  }
  transact(scope, state => ({ result: undefined, state: sameQueueRun(state.document.cursor, run)
    ? observeRun(state, run) : bindRun(state, run, newId()) }));
  const release = holdCanvas(getCanvasStore(scope.projectId)!.getState);
  void engine.start().then(() => {
    const reason = read(scope)?.runtime.reason;
    if (reason === 'steer-unsupported' || reason === 'steer-attachments-unsupported' || reason === 'guide-requires-running-target') toast('info', t('promptQueue.guidanceUnavailable'));
    else if (reason === 'not-accepted-draft-kept') toast('info', t(queue.document.items[queue.document.order[0]]?.mode === 'guide'
      ? 'sideChat.guideFailed' : 'promptQueue.operationFailed'));
    else if (reason === 'admission-unknown-no-retry') toast('info', t('promptQueue.receiptUnknown'));
    else if (reason === 'run-unavailable' || reason === 'parent-did-not-complete') toast('info', t('promptQueue.runUnavailable'));
  }).catch(report).finally(release);
}

export function pauseOwnerQueues(nodeId: string, projectId = useProjects.getState().activeId) {
  if (!projectId) return;
  for (const entry of Object.values(getCanvasStore(projectId)?.getState().queueEntries ?? {})) {
    if (entry.state.document.ownerNodeId === nodeId) void controller(queueScope(entry)).pause().catch(report);
  }
}

export function reviewPromptReceipts(projectId: string) {
  if (!loaded(projectId)) return;
  for (const entry of Object.values(useStore.getState().queueEntries)) {
    if (entry.state.document.projectId !== projectId) continue;
    const engine = controller(queueScope(entry));
    for (const attempt of Object.values(entry.state.document.attempts)) {
      if (attempt.phase === 'uncertain') void engine.reconcile(attempt.attemptId).catch(error => console.warn('[thoughtdag] prompt receipt unavailable:', error));
    }
  }
}

const ownerRuns = new Map<string, RunObservation>();
let initialized = false;
export function watchPromptRuns() {
  if (initialized) return;
  initialized = true;
  if (typeof window !== 'undefined') window.addEventListener('thoughtdag:agent-host-ready', () => {
    const project = useProjects.getState();
    if (project.activeId && !project.switching) reviewPromptReceipts(project.activeId);
  });
  subscribeQueueRuns((run, bindsOwner) => {
    const key = JSON.stringify([run.projectId, run.nodeId]);
    if (bindsOwner || sameQueueRun(ownerRuns.get(key), run)) {
      if (run.status === 'running') ownerRuns.set(key, run);
      else ownerRuns.delete(key);
    }
    const canvas = getCanvasStore(run.projectId);
    if (!canvas) return;
    for (const entry of Object.values(canvas.getState().queueEntries)) {
      const { state } = entry, scope = queueScope(entry);
      if (scope.projectId !== run.projectId) continue;
      if (bindsOwner && state.document.ownerNodeId === run.nodeId) {
        transact(scope, live => ({ state: bindRun(live, run, newId()), result: undefined }));
      } else if (state.document.ownerNodeId === run.nodeId || Object.values(state.document.attempts).some(attempt => attempt.childNodeId === run.nodeId)) {
        // The coordinator may still be saving its claim when the parent
        // generation releases the graph. Hold it until child admission.
        const release = holdCanvas(canvas.getState);
        void controller(scope).observe(run).catch(report).finally(release);
      }
    }
  });
}
