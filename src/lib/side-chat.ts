import { t } from '../i18n';
import { useStore } from '../store';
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
  if (!last || !available(last)) return null;
  if (isSideDraft(last)) return last.id;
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

export async function sendSide(id: string, raw: string, execution?: QuestionExecutionSelection, card?: import('./side-cards/turn').CardTurn): Promise<boolean> {
  if (locked()) return false;
  const thread = current(id);
  const last = thread?.turns.at(-1)?.node;
  const text = raw.trim();
  if (!thread || !last || !available(last) || !isSideDraft(last) || (!text && !last.data.attachments.length)) return false;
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
  const sent = !!useStore.getState().nodes.find(node => node.id === last.id)?.data.askedAt;
  if (sent) {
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
