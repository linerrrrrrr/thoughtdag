import { create } from 'zustand';
import { t } from '../i18n';
import { useStore } from '../store';
import { getCanvasStore, holdCanvas } from '../store/canvas-sessions';
import { useProjects } from '../store/projects';
import { sameGraph } from '../store/slices/history';
import type { Highlight, ThoughtEdge, ThoughtNode } from '../types';
import { generateId } from '../utils';
import { condenseGuard } from './condense-guard';
import { visibleHighlights } from './highlight-match';
import { htmlPassageText, indexHighlightedPassages, insideCodeBlock } from './highlight-navigation';
import { DEFAULT_HIGHLIGHT_PROMPT, readHighlightPrompt } from './highlight-prompt';
import { nodeDraftKey } from './node-draft-key';
import { inheritedNodeExecution, type QuestionExecutionSelection } from './node-execution';
import { linkedHighlight, overviewRulerMarks, type OverviewRulerMark } from './overview-ruler';
import { buildQuestionDraft } from './question-draft';
import { finishBranchDrafts } from './question-highlight-drafts';
import { subscribeQueueRuns } from './prompt-queue/run-events';
import type { PromptMode } from './prompt-queue/types';
import type { CardTurn } from './side-cards/turn';
import { isSideDraft, revealSideTurns, sideGraph, type SideBranch } from './side-chat-graph';
import { toast, useUiStore } from './ui-store';
import { isViewerMode } from './viewer-mode';

export { isSideDraft };
export type { SideTurn } from './side-chat-graph';

export interface SideThread extends SideBranch {
  mark?: OverviewRulerMark;
}

export interface SideSelection extends Pick<Highlight, 'text' | 'attachmentId' | 'source' | 'codeBlock' | 'htmlAnchor' | 'previewAnchor'> {
  occurrence: number;
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const available = (node: ThoughtNode) => !node.data.archived && !node.data.isLoading;
const locked = () => isViewerMode || useProjects.getState().switching || condenseGuard();
const draftKey = (field: string, node: ThoughtNode) => nodeDraftKey(field, useProjects.getState().activeId, node.id);
export const sideDraftKey = (node: ThoughtNode) => draftKey('question-edit', node);

function issue(message: string) {
  toast('info', message);
  return null;
}

export function sideThreads(nodes: ThoughtNode[], edges: ThoughtEdge[]): SideThread[] {
  if (!edges.some(edge => edge.hidden && edge.data?.sideDock === 'root')) return [];
  const { branches, byId } = sideGraph(nodes, edges);
  return branches.map(branch => ({ ...branch, mark: linkedHighlight(byId.get(branch.owner)!.data, branch.edge) }));
}

function current(id: string) {
  const { nodes, edges } = useStore.getState();
  return sideThreads(nodes, edges).find(thread => thread.id === id);
}

/** Count occurrences in the rendered passage, including inline formatting. */
export function sideSelection(area: HTMLElement, range: Range, html = false): SideSelection | undefined {
  if (range.collapsed || !area.contains(range.commonAncestorContainer)) return;
  const text = htmlPassageText(range, area, html);
  if (!text) return;
  let occurrence = 0;
  for (const match of indexHighlightedPassages([area], html)(text)) {
    if (match.compareBoundaryPoints(Range.START_TO_END, range) > 0
      && match.compareBoundaryPoints(Range.END_TO_START, range) < 0) {
      return { text, occurrence, codeBlock: insideCodeBlock(range, area) };
    }
    occurrence++;
  }
}

export function sameSidePassage(mark: OverviewRulerMark, selection: SideSelection) {
  return mark.attachmentId === selection.attachmentId && mark.source === selection.source
    && mark.page === (selection.previewAnchor ?? selection.htmlAnchor)?.page
    && !!mark.htmlAnchor === !!selection.htmlAnchor && !!mark.previewAnchor === !!selection.previewAnchor
    && clean(mark.text) === clean(selection.text) && (mark.occurrence ?? 0) === selection.occurrence;
}

function withPassage(source: ThoughtNode, selection: SideSelection) {
  const text = clean(selection.text);
  if (!text) return;
  const { attachmentId, source: turn, codeBlock, htmlAnchor, previewAnchor } = selection;
  const anchor = previewAnchor ?? htmlAnchor;
  const old = visibleHighlights(source.data).find(mark => {
    const saved = mark.previewAnchor ?? mark.htmlAnchor;
    return !mark.guidanceId && mark.source === turn && mark.attachmentId === attachmentId && clean(mark.text) === text
      && !!mark.codeBlock === !!codeBlock && !!mark.htmlAnchor === !!htmlAnchor && saved?.page === anchor?.page
      && saved?.occurrence === anchor?.occurrence && mark.previewAnchor?.revision === previewAnchor?.revision;
  });
  const highlight = old ?? { id: generateId(), text, at: new Date().toISOString(), codeBlock, source: turn, attachmentId, htmlAnchor, previewAnchor };
  const data = old ? source.data : { ...source.data, highlights: [...(source.data.highlights ?? []), highlight] };
  const handle = overviewRulerMarks(data).find(mark => !mark.chapter && !mark.guidanceId
    && mark.id.split('/').at(-2) === encodeURIComponent(highlight.id) && sameSidePassage(mark, selection))?.id;
  if (handle) return { source: old ? source : { ...source, data }, handle };
}

function hiddenNode(node: ThoughtNode): ThoughtNode {
  return { ...node, hidden: true, selected: false,
    data: { ...node.data, sideChatMember: true, isEditing: false, questionEditor: undefined } };
}

function newTurn(nodes: ThoughtNode[], parent: ThoughtNode, role: 'root' | 'turn', sourceHandle?: string) {
  const draft = buildQuestionDraft({ nodes }, { parentId: parent.id, position: parent.position, sourceHandle }, generateId());
  if (!draft?.edge) return;
  const node = hiddenNode(draft.node);
  node.data.agentOptions = parent.data.agentOptions;
  const edge: ThoughtEdge = {
    ...draft.edge, hidden: true, selected: false,
    data: { ...draft.edge.data, sideDock: role, ...(role === 'root' && !sourceHandle && { sidePlain: true }),
      // Start with just the locked quote unless the user set an instruction.
      ...(sourceHandle && readHighlightPrompt() === DEFAULT_HIGHLIGHT_PROMPT && { highlightPrompt: { before: '', after: '' } }),
    },
  };
  if (sourceHandle && linkedHighlight(parent.data, edge)?.id !== sourceHandle) return;
  return { edge, node };
}

function commit(nodes: ThoughtNode[], edges: ThoughtEdge[]) {
  const state = useStore.getState();
  const visible = new Set(nodes.filter(node => !node.hidden).map(node => node.id));
  state.pushHistory();
  useStore.setState({ nodes, edges,
    selectedNodeIds: state.selectedNodeIds.filter(id => visible.has(id)),
    selectedNodeId: state.selectedNodeId && visible.has(state.selectedNodeId) ? state.selectedNodeId : null,
  });
  state.pushHistory();
}

export function createSide(owner: string, selection?: SideSelection): string | null {
  if (locked()) return null;
  const { nodes, edges } = useStore.getState();
  const source = nodes.find(node => node.id === owner);
  if (!source || !available(source)) return issue(t('sideChat.unavailable'));
  const passage = selection && withPassage(source, selection);
  if (selection && !passage) return issue(t('sideChat.missingQuote'));
  const next = passage ? nodes.map(node => node.id === owner ? passage.source : node) : nodes;
  const turn = newTurn(next, passage?.source ?? source, 'root', passage?.handle);
  if (!turn) return issue(t(selection ? 'sideChat.missingQuote' : 'sideChat.unavailable'));
  turn.edge.data = { ...turn.edge.data, sideOrigin: {
    ownerId: owner, handle: passage?.handle, plain: !selection,
    question: source.data.stepKind ? source.data.displayName ?? '' : source.data.question,
    quote: selection?.text ?? (source.data.stepKind ? '' : source.data.response),
  } };
  commit([...next, turn.node], [...edges, turn.edge]);
  return turn.node.id;
}

/** Use a real draft turn for the shared attachment, model and context controls.
 * Opening the composer must never add an undo step or discard redo history. */
export function ensureSideDraft(id: string): string | null {
  if (isViewerMode || useProjects.getState().switching || useUiStore.getState().condenseRun.status === 'building') return null;
  const last = current(id)?.turns.at(-1)?.node;
  if (!last || last.data.archived) return null;
  if (isSideDraft(last) && !last.data.sideQueued) return last.id;
  const state = useStore.getState();
  const turn = newTurn(state.nodes, last, 'turn');
  if (!turn) return null;
  const nodes = [...state.nodes, turn.node];
  const edges = [...state.edges, turn.edge];
  const snapshot = state.history[state.historyIndex];
  const history = snapshot && sameGraph(snapshot, state)
    ? state.history.map(item => item === snapshot ? { ...item, nodes, edges } : item)
    : state.history;
  useStore.setState({ nodes, edges, history });
  return turn.node.id;
}

export function queuedSideTurns(thread: SideThread) {
  return thread.turns.map(turn => turn.node).filter(node => node.data.sideQueued && isSideDraft(node));
}

// Pending text and attachments live on their own hidden turns. Permission to
// advance automatically is local to the exact live run, never to a saved file.
type PrepareCard = (thread: string, text: string, cardId: string | null) => CardTurn | undefined;
type QueueRun = { id: string; prepare?: PrepareCard; enabled: boolean; guiding?: string };
export const useSideQueueRuns = create<ReadonlyMap<string, QueueRun>>(() => new Map());
// A stop can finish before a pending acknowledgement. Keep the submitted
// message locked until that specific request has settled.
export function sideQueueRun(thread: SideThread, runs = useSideQueueRuns.getState()) {
  const version = thread.turns.find(turn => turn.node.data.isLoading)?.node.data.livePromptVersion;
  if (version && runs.has(version)) return runs.get(version);
  for (const run of runs.values()) {
    if (run.id === thread.id && run.guiding && thread.turns.some(turn => turn.node.id === run.guiding)) return run;
  }
}

function track(version: string, run?: QueueRun) {
  const next = new Map(useSideQueueRuns.getState());
  if (run) next.set(version, run);
  else next.delete(version);
  useSideQueueRuns.setState(next, true);
}

subscribeQueueRuns(run => {
  if (run.status === 'running') return;
  const entry = useSideQueueRuns.getState().get(run.versionKey);
  if (!entry || entry.guiding) return;
  track(run.versionKey);
  if (!entry.enabled || run.status !== 'completed') return;
  const { id, prepare } = entry;
  queueMicrotask(() => {
    if (useProjects.getState().activeId !== run.projectId || locked()) return;
    const parent = current(id)?.turns.find(turn => turn.node.id === run.nodeId)?.node;
    if (parent?.data.promptLatestRun?.versionKey !== run.versionKey) return;
    void resumeSideQueue(id, prepare).catch(() => toast('error', t('promptQueue.operationFailed')));
  });
});

export function enqueueSide(id: string, raw: string, prepare?: PrepareCard, cardId?: string | null) {
  if (locked()) return false;
  const thread = current(id);
  const draft = thread?.turns.at(-1)?.node;
  const running = thread?.turns.find(turn => turn.node.data.isLoading)?.node;
  const text = raw.trim();
  if (!thread || !draft || (!running && !queuedSideTurns(thread).length) || !isSideDraft(draft) || draft.data.sideQueued || !available(draft)
    || (!text && !draft.data.attachments.length) || draft.data.attachments.some(file => file.isExtracting)) return false;
  const state = useStore.getState();
  const next = newTurn(state.nodes, draft, 'turn');
  if (!next) return false;
  const nodes = state.nodes.map(node => node !== draft ? node : {
    ...node, data: { ...node.data, sideQueued: cardId === undefined ? true as const : { cardId }, initialDraftText: text },
  });
  const version = running?.data.livePromptVersion;
  if (version && !queuedSideTurns(thread).length) {
    track(version, { id, prepare, enabled: true });
  }
  commit([...nodes, next.node], [...state.edges, next.edge]);
  useUiStore.getState().setDraft(sideDraftKey(draft), '');
  return true;
}

export function pauseSideQueue(id: string) {
  const version = current(id)?.turns.find(turn => turn.node.data.isLoading)?.node.data.livePromptVersion;
  if (!version) return;
  const entry = useSideQueueRuns.getState().get(version);
  if (!entry?.guiding) track(version, { ...entry, id, enabled: false });
}

export function setSideQueueMode(id: string, nodeId: string, mode: PromptMode) {
  if (locked()) return false;
  const thread = current(id);
  if (!thread || sideQueueRun(thread)?.guiding) return false;
  const item = queuedSideTurns(thread).find(node => node.id === nodeId);
  if (!item || typeof item.data.sideQueued === 'object' || item.data.attachments.length) return false;
  const { nodes, edges } = useStore.getState();
  pauseSideQueue(id);
  commit(nodes.map(node => node !== item ? node : {
    ...node, data: { ...node.data, sideQueued: mode === 'guide' ? 'guide' : true },
  }), edges);
  return true;
}

/** Rewire just the unsent suffix, including the edge to the live editor.
 * Text, files, card targets and execution choices belong to their original turns. */
export function reorderSideQueue(id: string, order: readonly string[]) {
  if (locked()) return false;
  const thread = current(id);
  if (!thread || sideQueueRun(thread)?.guiding) return false;
  const items = queuedSideTurns(thread);
  const keys = new Set(order);
  if (!order.length || keys.size !== order.length || items.length !== order.length || items.some(node => !keys.has(node.id))) return false;
  const start = thread.turns.findIndex(turn => turn.node === items[0]);
  if (start <= 0 || items.some((node, index) => node !== thread.turns[start + index].node)) return false;
  const { nodes, edges } = useStore.getState();
  const chain = [thread.turns[start - 1].node.id, ...order];
  const tail = thread.turns[start + items.length];
  if (tail) chain.push(tail.node.id);
  const sources = new Map(chain.slice(1).map((target, i) => [target, chain[i]]));
  pauseSideQueue(id);
  commit(nodes, edges.map(edge => edge.data?.sideDock === 'turn' && sources.has(edge.target)
    ? { ...edge, source: sources.get(edge.target)! } : edge));
  return true;
}

function withoutTurn<T extends { nodes: ThoughtNode[]; edges: ThoughtEdge[] }>(graph: T, nodeId: string) {
  if (!graph.nodes.some(node => node.id === nodeId && node.data.sideQueued && isSideDraft(node))) return graph;
  const incoming = graph.edges.find(edge => edge.target === nodeId && edge.data?.sideDock === 'turn');
  if (!incoming || graph.edges.some(edge => edge !== incoming &&
    (edge.target === nodeId || (edge.source === nodeId && edge.data?.sideDock !== 'turn')))) return graph;
  return { ...graph, nodes: graph.nodes.filter(node => node.id !== nodeId), edges: graph.edges.filter(edge => edge !== incoming)
    .map(edge => edge.source === nodeId ? { ...edge, source: incoming.source } : edge) };
}

export function removeQueuedSide(id: string, nodeId: string) {
  if (locked()) return false;
  const thread = current(id);
  if (!thread || sideQueueRun(thread)?.guiding || !thread.turns.some(turn => turn.node.id === nodeId)) return false;
  const state = useStore.getState();
  const next = withoutTurn({ nodes: state.nodes, edges: state.edges }, nodeId);
  if (next.nodes === state.nodes) return false;
  pauseSideQueue(id);
  commit(next.nodes, next.edges);
  return true;
}

export async function resumeSideQueue(id: string, prepare?: PrepareCard,
  steer?: (nodeId: string, text: string, projectId: string) => Promise<void>): Promise<boolean> {
  if (locked()) return false;
  const thread = current(id);
  const next = thread && queuedSideTurns(thread)[0];
  if (!thread || !next?.data.sideQueued) return false;
  const text = next.data.initialDraftText ?? '';
  const active = thread.turns.find(turn => turn.node.data.isLoading)?.node;
  const version = active?.data.livePromptVersion;
  if (sideQueueRun(thread)?.guiding) return false;
  if (next.data.sideQueued === 'guide') {
    const projectId = useProjects.getState().activeId;
    const canvas = projectId && getCanvasStore(projectId);
    if (!canvas || !active || !version || !steer || next.data.attachments.length || !text.trim()) {
      issue(t('sideChat.guideFailed'));
      return false;
    }
    const release = holdCanvas(canvas.getState);
    track(version, { id, prepare, enabled: false, guiding: next.id });
    try {
      await steer(active.id, text, projectId);
      // A receipt consumes this one turn even when another canvas is open.
      // Never clear a new editor or let undo enqueue acknowledged instructions.
      canvas.setState(({ nodes, edges, history }) => ({
        ...withoutTurn({ nodes, edges }, next.id), history: history.map(snapshot => withoutTurn(snapshot, next.id)),
      }));
      return true;
    } catch {
      issue(t('sideChat.guideFailed'));
      return false;
    } finally {
      if (useSideQueueRuns.getState().get(version)?.guiding === next.id) {
        const { nodes, edges } = canvas.getState();
        const branch = sideThreads(nodes, edges).find(thread => thread.id === id);
        const live = branch?.turns.some(turn => turn.node.data.isLoading && turn.node.data.livePromptVersion === version);
        const head = branch && queuedSideTurns(branch)[0];
        track(version, live && head ? { id, prepare, enabled: head.data.sideQueued !== 'guide' } : undefined);
      }
      release();
    }
  }
  if (active && version) {
    track(version, { id, prepare, enabled: true });
    return true;
  }
  let card;
  if (next.data.sideQueued !== true) {
    try {
      card = prepare?.(id, text, next.data.sideQueued.cardId);
    } catch {
      // An unavailable editor must leave the request in the queue.
    }
    if (!card) {
      issue(t('cards.unavailable'));
      return false;
    }
  }
  return submitSide(id, text, undefined, card, next.id, prepare);
}

export async function sendSide(id: string, raw: string, execution?: QuestionExecutionSelection, card?: CardTurn): Promise<boolean> {
  return submitSide(id, raw, execution, card);
}

async function submitSide(id: string, raw: string, execution?: QuestionExecutionSelection, card?: CardTurn,
  queuedId?: string, prepare?: PrepareCard): Promise<boolean> {
  if (locked()) return false;
  const thread = current(id);
  if (!thread) return false;
  const queue = queuedSideTurns(thread);
  if (queue[0]?.id !== queuedId) return false;
  const last = queue[0] ?? thread.turns.at(-1)?.node;
  const text = raw.trim();
  if (thread.turns.some(turn => turn.node.data.isLoading)
    || !last || !available(last) || !isSideDraft(last) || (!text && !last.data.attachments.length)) return false;
  if (!thread.edge.data?.sidePlain && !thread.mark && !(thread.edge.data?.sideRevised && thread.edge.data.sideOrigin?.quote)) {
    issue(t('sideChat.missingQuote'));
    return false;
  }
  if (!finishBranchDrafts(id, 'submit').ok) {
    issue(t('sideChat.promptError'));
    return false;
  }
  const ui = useUiStore.getState();
  const key = sideDraftKey(last);
  const options = draftKey('question-execution', last);
  const task = useStore.getState().editQuestion(last.id, text, execution ?? ui.questionExecutionDrafts[options], undefined, card);
  const started = useStore.getState().nodes.find(node => node.id === last.id)?.data;
  const sent = !!started?.askedAt;
  if (sent) {
    if (queue.length > 1 && started.livePromptVersion) {
      track(started.livePromptVersion, { id, prepare, enabled: queue[1].data.sideQueued !== 'guide' });
    }
    ui.setDraft(key, '');
    ui.setQuestionExecutionDraft(options, undefined);
  }
  await task;
  return sent;
}

function disposable(node: ThoughtNode, parent: ThoughtNode, edges: ThoughtEdge[]) {
  if (!isSideDraft(node)) return false;
  const ui = useUiStore.getState();
  const data = node.data;
  const defaults = inheritedNodeExecution(parent.data, ui.selectedModel);
  return !data.attachments.length && !data.excludedAttachmentIds?.length && !data.includedAttachmentIds?.length
    && data.model === defaults.model && data.executionKind === defaults.executionKind
    && data.agentOptions?.effort === parent.data.agentOptions?.effort && data.agentOptions?.fast === parent.data.agentOptions?.fast
    && data.webSearch == null && data.scholarSearch == null && data.recall == null && !data.recallReach && !data.recallScale
    && !(ui.drafts[sideDraftKey(node)] ?? data.initialDraftText)?.trim()
    && !ui.questionExecutionDrafts[draftKey('question-execution', node)]
    && !edges.some(edge => edge.source === node.id || (edge.target === node.id && edge.data?.sideDock !== 'turn'));
}

export function detachSide(id: string): string | null {
  if (locked()) return null;
  const thread = current(id);
  if (!thread || thread.edge.data?.sideDiscussionRoot || thread.turns.some(turn => !available(turn.node))) return issue(t('sideChat.unavailable'));
  const state = useStore.getState();
  const last = thread.turns.at(-1)!;
  const previous = thread.turns.at(-2);
  const skip = previous && disposable(last.node, previous.node, state.edges) ? last : undefined;
  const family = thread.turns.filter(turn => turn !== skip).map(turn => turn.node.id);
  const owner = state.nodes.find(node => node.id === thread.surface && !node.hidden);
  if (!owner) return issue(t('sideChat.unavailable'));
  const { nodes, edges } = revealSideTurns(state.nodes.filter(node => node !== skip?.node),
    state.edges.filter(edge => edge !== skip?.edge), family, owner.position);
  commit(nodes, edges);
  return id;
}

export function attachSide(id: string): string | null {
  if (locked()) return null;
  const { nodes, edges } = useStore.getState();
  const first = edges.find(edge => edge.target === id && edge.data?.sideDock === 'root');
  if (!first) return null;
  const { byId, chain, containing } = sideGraph(nodes, edges);
  const turns = chain(first);
  const surface = containing.get(first.source)?.surface ?? first.source;
  const owner = byId.get(surface);
  if (!owner || owner.hidden || !turns.length || turns.some(turn => turn.node.hidden || !available(turn.node))) {
    return issue(t('sideChat.unavailable'));
  }
  const family = new Set(turns.map(turn => turn.node.id));
  const links = new Set(turns.map(turn => turn.edge.id));
  if (edges.some(edge => !links.has(edge.id) && (family.has(edge.target) || (family.has(edge.source)
    && !(edge.data?.sideDock === 'root' && edge.hidden && byId.get(edge.target)?.hidden))))) {
    return issue(t('sideChat.connections'));
  }
  commit(nodes.map(node => family.has(node.id) ? hiddenNode(node) : node),
    edges.map(edge => links.has(edge.id) ? { ...edge, hidden: true, selected: false } : edge));
  return surface;
}
