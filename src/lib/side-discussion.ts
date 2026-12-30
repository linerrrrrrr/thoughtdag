import { t } from '../i18n';
import { useStore } from '../store';
import { hashContext } from '../store/context-builder';
import { summariesForVersions } from '../store/node-content';
import { useProjects } from '../store/projects';
import type { ThoughtData, ThoughtEdge, ThoughtNode } from '../types';
import { countTokens, generateId } from '../utils';
import { condenseGuard } from './condense-guard';
import { pruneHighlights } from './highlight-match';
import { webReferenceVersions } from './web-references';
import { placeNewNodes } from './layout';
import { buildQuestionDraft } from './question-draft';
import { sideThreads, type SideThread } from './side-chat';
import { sideDistillTurns, type SideDistillInput } from './side-chat-distill';
import { toast } from './ui-store';
import { isViewerMode } from './viewer-mode';

export function discussionSource(thread: SideThread, nodes: ThoughtNode[]) {
  const ownerId = thread.edge.data?.sideOrigin?.ownerId ?? thread.owner;
  return nodes.find(n => n.id === ownerId) ?? nodes.find(n => n.id === thread.owner);
}

export function discussionVersions(thread: SideThread, input: SideDistillInput) {
  return sideDistillTurns(thread).map(({ node }, i) => ({
    id: node.id, version: node.data.responseIndex,
    signature: hashContext([{ role: 'user', content: JSON.stringify({ ...input.turns[i], id: undefined }) }]),
  }));
}

interface Adoption {
  question: string;
  answer: string;
  model?: string;
  reviseCurrent?: boolean;
  scope: NonNullable<ThoughtData['sideDiscussion']>;
}

function adopted(data: ThoughtData, pair: Adoption): ThoughtData {
  const { answer, model, scope, reviseCurrent } = pair;
  const question = reviseCurrent ? data.question : pair.question;
  const previous = data.responses;
  const now = new Date().toISOString();
  const questions = [...previous.map((_, i) => data.questions?.[i] ?? data.question), question];
  return {
    ...data, question, response: answer, responseIndex: previous.length,
    ...summariesForVersions(data, [...previous.map((_, i) => i), undefined]),
    responses: [...previous, answer], questions,
    priorReferences: webReferenceVersions(data), references: undefined,
    highlights: pruneHighlights(data.highlights, answer, question, { ...data, questions, responseIndex: previous.length }),
    insertedAnswers: [...previous.map((_, i) => data.insertedAnswers?.[i]), { origin: 'assistant' }],
    generatedBy: [...previous.map((_, i) => data.generatedBy?.[i]), model],
    generatedAts: [...previous.map((_, i) => data.generatedAts?.[i]), now],
    tokenCount: countTokens(question + answer), lastContextHash: undefined, lastContextParts: undefined,
    lastGeneratedAt: now, agentActivity: undefined, reasoning: undefined, questionBubbleVersion: undefined,
    isEditing: false, isEditingResponse: false, generationFailed: false, questionEditor: undefined,
    sideDiscussion: reviseCurrent ? data.sideDiscussion : { ...scope },
  };
}

export function canReviseCurrent(thread: SideThread, owner: ThoughtNode) {
  return !thread.edge.data?.sideDiscussionRoot && !owner.hidden && !owner.data.stepKind
    && !owner.data.generationFailed && !!owner.data.question.trim() && !!owner.data.response.trim();
}

/** Adopt a complete pair and its hidden discussion in one undo step. */
export function saveSideDiscussion(threadId: string, pair: Adoption): string | null {
  if (!pair?.question?.trim() || !pair.answer?.trim()) return null;
  if (isViewerMode || useProjects.getState().switching || condenseGuard()) return null;
  const state = useStore.getState();
  const thread = sideThreads(state.nodes, state.edges).find(item => item.id === threadId);
  const owner = state.nodes.find(n => n.id === thread?.owner);
  const surface = state.nodes.find(n => n.id === thread?.surface && !n.hidden);
  const unavailable = () => { toast('info', t('sideChat.unavailable')); return null; };
  if (!thread || !surface || !owner || owner.data.archived || owner.data.isLoading
    || thread.turns.some(({ node }) => node.data.isLoading || node.data.archived)) return unavailable();

  let nodes: ThoughtNode[], edges = state.edges, id: string;
  if (thread.edge.data?.sideDiscussionRoot || pair.reviseCurrent) {
    if (owner.data.isEditing || owner.data.isEditingResponse
      || (pair.reviseCurrent ? !canReviseCurrent(thread, owner) : !owner.data.sideDiscussion)) return unavailable();
    id = owner.id;
    nodes = state.nodes.map(node => node === owner ? { ...node, data: adopted(node.data, pair) } : node);
    if (pair.reviseCurrent && !thread.edge.data?.sidePlain && (thread.mark || thread.edge.data?.sideOrigin?.quote)) {
      const sideOrigin = thread.edge.data?.sideOrigin ?? {
        ownerId: owner.id, question: owner.data.question, quote: thread.mark!.text, handle: thread.edge.sourceHandle ?? undefined,
      };
      edges = edges.map(edge => edge === thread.edge ? { ...edge, data: { ...edge.data, sideOrigin, sideRevised: true } } : edge);
    }
  } else {
    id = generateId();
    const draft = buildQuestionDraft(state, { parentId: surface.id }, id);
    if (!draft?.edge) return unavailable();
    const card = draft.node;
    card.data = adopted(card.data, pair);
    const origin = thread.edge.data?.sideOrigin ?? {
      ownerId: owner.id, handle: thread.edge.sourceHandle ?? undefined, plain: thread.edge.data?.sidePlain,
      question: !thread.edge.data?.sidePlain && !thread.mark ? '' : owner.data.stepKind ? owner.data.displayName ?? '' : owner.data.question,
      quote: thread.mark?.text ?? (thread.edge.data?.sidePlain && !owner.data.stepKind ? owner.data.response : ''),
    };
    const root: ThoughtEdge = {
      ...thread.edge, source: id, sourceHandle: 'continue',
      data: { sideDock: 'root', sidePlain: true, sideDiscussionRoot: true, sideOrigin: origin, isAssociation: true },
    };
    const link: ThoughtEdge = {
      ...draft.edge, sourceHandle: 'branch', targetHandle: 'left', markerEnd: undefined,
      style: { ...draft.edge.style, strokeDasharray: '2 5' },
      data: { isAssociation: true, createdAt: card.data.createdAt },
    };
    edges = [...edges.map(e => e === thread.edge ? root : e), link];
    nodes = placeNewNodes([...state.nodes, card], edges, [id], surface.position);
  }

  state.pushHistory();
  // In-place updates do not change selection or open the properties inspector.
  useStore.setState(id === owner.id ? { nodes, edges } : {
    nodes: nodes.map(n => !!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id }),
    edges, selectedNodeId: id, selectedNodeIds: [id],
  });
  useStore.getState().pushHistory();
  return id;
}
