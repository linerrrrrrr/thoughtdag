import type { ThoughtData, ThoughtEdge, ThoughtNode } from '../types';
import { RUNNABLE_KINDS } from '../types';
import { COLORS } from './constants';
import { topicInsets, topicMinWidth, topicShapes, topicSizes, topicSpacings } from './mind-map-geometry';

// One-way cleanup at storage/import boundaries. These names are accepted
// only to remove retired configuration; no runtime consumes them.
const RETIRED_NODE_FIELDS = [
  'instruction', 'isRoot', 'isBranch', 'isEvaluator', 'branchContext', 'fanoutRoles',
  'autoRerun', 'autoRerunRounds', 'evaluatorTrigger',
  'rolePrompt', 'roleMode', 'roleSourceId', 'roleSourceNodeId', 'appliedRole',
] as const;
const RETIRED_EDGE_FIELDS = [
  'isBranchFromSelection', 'branchYRatio', 'isWatch', 'followsTip', 'contextDepth',
] as const;
const CURRENT_KINDS = new Set(['markdown', 'file', 'link', 'frame', ...RUNNABLE_KINDS]);

// Only accept native topic metadata on markdown cards. Imported strings
// ultimately reach a CSS custom property, so restrict colors to hex literals.
function normalizedTopic(data: ThoughtData) {
  const topic = data.mindMap;
  if (!topic || typeof topic !== 'object' || Array.isArray(topic) || data.stepKind !== 'markdown'
    || typeof topic.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(topic.color)) return undefined;
  const { layout, side, folded, size, shape, filled, paddingX, paddingY, spacing } = topic;
  const clean = {
    color: topic.color,
    ...((layout === 'left' || layout === 'right' || layout === 'both') && { layout }),
    ...((side === 'left' || side === 'right') && { side }),
    ...(typeof folded === 'boolean' && { folded }),
    ...(size && topicSizes.includes(size) && { size }),
    ...(shape && topicShapes.includes(shape) && { shape }),
    ...(spacing && topicSpacings.includes(spacing) && { spacing }),
    ...(typeof filled === 'boolean' && { filled }),
    ...(typeof paddingX === 'number' && paddingX >= topicInsets.minX && paddingX <= topicInsets.maxX && { paddingX }),
    ...(typeof paddingY === 'number' && paddingY >= topicInsets.minY && paddingY <= topicInsets.maxY && { paddingY }),
  };
  return Object.keys(clean).length === Object.keys(topic).length ? topic : clean;
}

function normalizedSideChats(chats: ThoughtData['sideChats']) {
  if (!Array.isArray(chats) || !chats.length) return undefined;
  const ids = new Set<string>();
  const valid = chats.filter(chat => {
    if (!chat || typeof chat.id !== 'string' || !chat.id || ids.has(chat.id)
      || typeof chat.passage !== 'string' || !Number.isFinite(chat.offset)
      || (chat.side !== 'right' && chat.side !== 'left') || !Array.isArray(chat.turns)
      || !chat.turns.every(turn => typeof turn?.question === 'string' && typeof turn.answer === 'string')) return false;
    ids.add(chat.id);
    return true;
  });
  return valid.length === chats.length ? chats : valid.length ? valid : undefined;
}

export function normalizeConversationNode(node: ThoughtNode): ThoughtNode {
  const original = node.data;
  // Persisted canvases and imports can contain kinds predating the live type.
  const storedKind: string | undefined = original.stepKind;
  const legacyMarkdown = storedKind === 'note';
  const retiredKind = storedKind !== undefined && !legacyMarkdown && !CURRENT_KINDS.has(storedKind);
  const hasExternalPath = original.attachments?.some(att => 'sourcePath' in att);
  const topic = normalizedTopic(original);
  const conversations = normalizedSideChats(original.sideChats ?? original.bookmarkChats as ThoughtData['sideChats']);
  // Older topics inherited a material card's fixed 120px height on resize.
  // Drop that constraint on import, preserving the chosen width and position.
  if (topic && (node.height != null || node.style?.height != null || node.initialHeight != null
    || (node.width ?? 0) < topicMinWidth || !Number.isFinite(node.width))) {
    node = { ...node, height: undefined, initialHeight: undefined, measured: undefined,
      width: Number.isFinite(node.width) ? Math.max(topicMinWidth, node.width!) : 120,
      style: node.style ? { ...node.style, height: undefined } : undefined };
  }
  if (!legacyMarkdown && !retiredKind && !hasExternalPath && topic === original.mindMap
    && conversations === original.sideChats && !('bookmarkChats' in original)
    && !RETIRED_NODE_FIELDS.some(key => key in original)) return node;
  const data: ThoughtData = { ...original };
  delete data.bookmarkChats;
  if (conversations) data.sideChats = conversations;
  else delete data.sideChats;
  if (topic) data.mindMap = topic;
  else delete data.mindMap;
  if (hasExternalPath) data.attachments = original.attachments?.map(att => {
    if (!('sourcePath' in att)) return att;
    const clean = { ...att };
    Reflect.deleteProperty(clean, 'sourcePath');
    return clean;
  });
  // Keep old step text visible without changing an already submitted question.
  const instruction = original.instruction;
  if (retiredKind && typeof instruction === 'string' && instruction.trim() && instruction !== data.question) {
    if (data.askedAt || data.response || data.questions?.length) {
      data.displaySummary = [data.displaySummary, instruction].filter(Boolean).join('\n\n');
    } else {
      data.question = [data.question, instruction].filter(Boolean).join('\n\n');
    }
  }
  // Preserve the person's selected words as visible question content,
  // including each question version, instead of hidden context metadata.
  const passage = typeof data.branchContext === 'string' ? data.branchContext.trim() : '';
  if (passage) {
    const quote = passage.split('\n').map(line => `> ${line}`).join('\n');
    const withQuote = (question: string) => `${quote}\n\n${question}`.trimEnd();
    data.question = withQuote(data.question);
    if (data.questions) data.questions = data.questions.map(withQuote);
  }
  for (const key of RETIRED_NODE_FIELDS) delete data[key];
  if (legacyMarkdown) data.stepKind = 'markdown';
  else if (retiredKind) delete data.stepKind;
  return { ...node, data };
}

export function normalizeConversationEdge(edge: ThoughtEdge): ThoughtEdge {
  const original = edge.data;
  if (!original) return edge;
  const repairBranch = original.mindMap !== undefined
    && (original.mindMap !== true || original.isBidirectional !== true || !!original.isAssociation || !!original.isCrossLink);
  if (!repairBranch && !RETIRED_EDGE_FIELDS.some(key => key in original)) return edge;
  const data = { ...original } as Record<string, unknown>;
  if (data.mindMap === true) {
    data.isBidirectional = true;
    delete data.isAssociation;
    delete data.isCrossLink;
  } else delete data.mindMap;
  const special = !!(data.isWatch || data.isBranchFromSelection || data.followsTip);
  for (const key of RETIRED_EDGE_FIELDS) delete data[key];
  if (!special) return { ...edge, data };
  if (data.isAssociation || data.isBidirectional) return { ...edge, data, animated: false };
  const reference = !!data.isCrossLink;
  return {
    ...edge, data, animated: false,
    style: { ...edge.style, stroke: COLORS.accent, strokeDasharray: reference ? '8 4' : undefined },
    markerEnd: typeof edge.markerEnd === 'object' ? { ...edge.markerEnd, color: COLORS.accent } : edge.markerEnd,
  };
}

export function normalizeConversationGraph<T extends { nodes: ThoughtNode[]; edges: ThoughtEdge[] }>(graph: T): T {
  return {
    ...graph,
    nodes: graph.nodes.map(normalizeConversationNode),
    edges: graph.edges.map(normalizeConversationEdge),
  };
}
