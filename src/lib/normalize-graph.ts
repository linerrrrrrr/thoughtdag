import type { ThoughtData, ThoughtEdge, ThoughtNode, TopicFigure } from '../types';
import { RUNNABLE_KINDS } from '../types';
import { COLORS } from './constants';
import { normalizeMindMapLinks } from './mind-map-context';
import { rasterData } from './answer-assets';
import { topicInsets, topicMinWidth, topicShapes, topicSizes, topicSpacings } from './mind-map-geometry';

// One-way cleanup at storage/import boundaries. These names are accepted
// only to remove retired configuration; no runtime consumes them.
const RETIRED_NODE_FIELDS = [
  'condensedFrom', 'instruction', 'isRoot', 'isBranch', 'isEvaluator', 'branchContext', 'fanoutRoles',
  'study', 'studyCards',
  'autoRerun', 'autoRerunRounds', 'evaluatorTrigger',
  'rolePrompt', 'roleMode', 'roleSourceId', 'roleSourceNodeId', 'appliedRole',
] as const;
const RETIRED_EDGE_FIELDS = [
  'isBranchFromSelection', 'branchYRatio', 'isWatch', 'followsTip', 'contextDepth',
] as const;
const CURRENT_KINDS = new Set(['markdown', 'file', 'folder', 'link', 'frame', 'todo', ...RUNNABLE_KINDS]);

// Persistence also normalizes on unrelated graph edits. Scan each immutable
// raster once instead of re-reading its full base64 string on every write.
const validFigures = new WeakSet<TopicFigure>();
function cleanFigure(image: TopicFigure | null) {
  if (!image || validFigures.has(image)) return image || null;
  if (!Number.isSafeInteger(image.width) || image.width <= 0 || !Number.isSafeInteger(image.height) || image.height <= 0
    || !Number.isFinite(image.percent) || image.percent < 10 || image.percent > 100 || !rasterData(image.src)) return null;
  validFigures.add(image);
  return image;
}

// Only accept native topic metadata on markdown cards. Imported strings
// ultimately reach a CSS custom property, so restrict colors to hex literals.
function normalizedTopic(data: ThoughtData) {
  const topic = data.mindMap;
  if (!topic || typeof topic !== 'object' || Array.isArray(topic) || data.stepKind !== 'markdown'
    || typeof topic.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(topic.color)) return undefined;
  const { layout, side, folded, size, shape, filled, paddingX, paddingY, spacing, body, figures, bodyFolded, fixedWidth } = topic;
  const file = topic.bodyDocument;
  const validFile = file && typeof file.docx === 'string' && file.docx.startsWith('UEsD')
    && typeof file.pdf === 'string' && file.pdf.startsWith('JVBERi0') && Number.isFinite(file.aspect) && file.aspect > 0;
  const images = !validFile && Array.isArray(figures) && typeof body === 'string' ? figures.map(cleanFigure) : undefined;
  const { research, researchMark } = topic;
  const validResearch = research && typeof research.run === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(research.run)
    && Number.isSafeInteger(research.round) && research.round > 0 && research.round <= 5
    && (research.seat === 'chair' ? research.verdict === 'summary' :
      ['A', 'B', 'C', 'D'].includes(research.seat) && ['advance', 'hold', 'drop'].includes(research.verdict));
  const votes = validResearch && research.seat !== 'chair' && research.votes && typeof research.votes === 'object'
    && !Array.isArray(research.votes) && Object.entries(research.votes).every(([seat, stance]) =>
      seat !== research.seat && ['A', 'B', 'C', 'D'].includes(seat) && ['support', 'challenge', 'uncertain'].includes(stance))
    ? research.votes : undefined;
  const clean = {
    color: topic.color,
    ...(validResearch && { research: { run: research.run, round: research.round, seat: research.seat,
      verdict: research.verdict, ...(votes && { votes }) } }),
    ...((researchMark === 'focus' || researchMark === 'verify' || researchMark === 'park') && { researchMark }),
    ...(typeof body === 'string' && { body }),
    ...(validFile && { bodyDocument: { docx: file.docx, pdf: file.pdf, aspect: file.aspect,
      ...(typeof file.width === 'number' && Number.isFinite(file.width) && file.width >= topicMinWidth && file.width <= 16384 && { width: file.width }) } }),
    ...(images && { figures: images }),
    ...(typeof bodyFolded === 'boolean' && { bodyFolded }),
    ...(typeof fixedWidth === 'boolean' && { fixedWidth }),
    ...(typeof topic.canvasHeight === 'number' && Number.isFinite(topic.canvasHeight)
      && topic.canvasHeight > 0 && { canvasHeight: topic.canvasHeight }),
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
  return Object.keys(clean).length === Object.keys(topic).length && (!research || Object.keys(research).length === (votes ? 5 : 4))
    && !images?.some((image, i) => image !== figures?.[i]) ? topic : clean;
}

export function normalizeConversationNode(node: ThoughtNode): ThoughtNode {
  const original = node.data;
  const idList = (ids: unknown) => Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0);
  const invalidRefs = original.graphReferenceIds !== undefined && (original.stepKind !== undefined || !idList(original.graphReferenceIds));
  const versions = original.graphReferenceVersions;
  const invalidVersions = versions !== undefined && (original.stepKind !== undefined || !Array.isArray(versions) || !versions.every(idList));
  // Persisted canvases and imports can contain kinds predating the live type.
  const storedKind: string | undefined = original.stepKind;
  const legacyMarkdown = storedKind === 'note';
  const retiredKind = storedKind !== undefined && !legacyMarkdown && !CURRENT_KINDS.has(storedKind);
  const root = original.folderRootId;
  const invalidRoot = root !== undefined && (storedKind !== 'folder' || typeof root !== 'string'
    || (root !== 'canvas' && !/^[a-f0-9]{64}$/.test(root)));
  if (storedKind === 'folder' && node.connectable !== false) node = { ...node, connectable: false };
  const hasRetiredAttachmentFields = original.attachments?.some(att => 'sourcePath' in att || 'studyReview' in att);
  const topic = normalizedTopic(original);
  // Older topics inherited a material card's fixed 120px height on resize.
  // Drop that constraint on import, preserving the chosen width and position.
  if (topic && (node.height != null || node.style?.height != null || node.initialHeight != null
    || (node.width ?? 0) < topicMinWidth || !Number.isFinite(node.width))) {
    node = { ...node, height: undefined, initialHeight: undefined, measured: undefined,
      width: Number.isFinite(node.width) ? Math.max(topicMinWidth, node.width!) : 120,
      style: node.style ? { ...node.style, height: undefined } : undefined };
  }
  if (!invalidRoot && !invalidRefs && !invalidVersions && !legacyMarkdown && !retiredKind && !hasRetiredAttachmentFields && topic === original.mindMap
    && !RETIRED_NODE_FIELDS.some(key => key in original)) return node;
  const data: ThoughtData = { ...original };
  if (invalidRoot) delete data.folderRootId;
  if (invalidRefs) delete data.graphReferenceIds;
  if (invalidVersions) delete data.graphReferenceVersions;
  if (topic) data.mindMap = topic;
  else delete data.mindMap;
  if (hasRetiredAttachmentFields) data.attachments = original.attachments?.map(att => {
    if (!('sourcePath' in att) && !('studyReview' in att)) return att;
    const clean = { ...att };
    Reflect.deleteProperty(clean, 'sourcePath');
    Reflect.deleteProperty(clean, 'studyReview');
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
  const nodes = graph.nodes.map(normalizeConversationNode);
  return {
    ...graph,
    nodes,
    edges: normalizeMindMapLinks(nodes, graph.edges.map(normalizeConversationEdge)),
  };
}
