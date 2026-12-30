import type { ThoughtEdge } from '../types';
import { useStore } from '../store';
import { generateId } from '../utils';
import { COLORS, EDGE_ARROW_GEOMETRY } from './constants';
import { newQuestionWidth } from './node-geometry';
import { withInitialQuestionHeight } from './node-content-height';
import { condenseGuard } from './condense-guard';
import { placeNewNodes } from './layout';
import type { InsertionTarget } from './canvas-insertion';
import { useUiStore } from './ui-store';
import { inheritedNodeExecution } from './node-execution';
import { positionNodeAtConnectionEnd, positionNodeFromOutput, rulerSourceHandle, type AnchorSide } from './edge-anchors';
import { liveDocxRulerNode } from './docx-ruler-data';
import { isChapterRulerHandle, overviewRulerMarks, resolveRulerHandle } from './overview-ruler';
import type { ConnectionLayout } from './connection-layout-preferences';
import type { StoreState } from '../store/types';

export interface QuestionDraftOptions {
  parentId?: string;
  sourceHandle?: string | null;
  additionalHandles?: string[];
  position?: InsertionTarget;
  /** Released wire tip in canvas coordinates; anchors the new input when a parent exists. */
  connectionEnd?: { x: number; y: number };
  extensionSide?: AnchorSide;
  connectionLayout?: ConnectionLayout;
  editor?: 'canvas' | 'panel';
}

/** Create one unsent turn. The question editor owns all later generation. */
export function createQuestionDraft(options: QuestionDraftOptions = {}): string | null {
  if (condenseGuard()) return null;
  const state = useStore.getState();
  const draft = buildQuestionDraft(state, options, generateId());
  if (!draft) return null;
  const { node, edge } = draft;
  const parent = !!options.parentId;
  const deselectedEdges = state.edges.map((existing) => existing.selected ? { ...existing, selected: false } : existing);
  const edges = edge ? [...deselectedEdges, edge] : deselectedEdges;
  if (edge && options.additionalHandles?.length) {
    const source = state.nodes.find(n => n.id === edge.source);
    if (!source) return null;
    const available = new Set(overviewRulerMarks(liveDocxRulerNode(source).data).map(m => m.id));
    for (const handle of new Set(options.additionalHandles)) {
      if (!available.has(handle)) return null;
      if (handle !== edge.sourceHandle) edges.push(draftEdge(edge.source, node.id, handle, generateId()));
    }
  }
  const nodes = [...state.nodes.map((existing) => existing.selected ? { ...existing, selected: false } : existing), node];
  state.pushHistory();
  useStore.setState({
    nodes: options.position || (parent && (options.connectionEnd || options.extensionSide)) ? nodes : placeNewNodes(nodes, edges, [node.id]), edges,
    selectedNodeId: node.id, selectedNodeIds: [node.id],
  });
  useStore.getState().pushHistory();
  return node.id;
}

function draftEdge(source: string, id: string, mark?: string, suffix = ''): ThoughtEdge {
  return {
    id: `edge-${source}-${id}` + suffix, source, target: id,
    sourceHandle: mark ?? 'continue', targetHandle: 'top',
    type: 'smoothstep', animated: false,
    style: { stroke: COLORS.accent, strokeWidth: 2, ...(isChapterRulerHandle(mark) && { strokeDasharray: '8 4' }) },
    markerEnd: { type: 'arrowclosed', color: COLORS.accent, ...EDGE_ARROW_GEOMETRY },
    data: isChapterRulerHandle(mark) ? { isCrossLink: true, chapterHandle: mark } : {},
  };
}

export function buildQuestionDraft(state: Pick<StoreState, 'nodes'>, options: QuestionDraftOptions, id: string) {
  const parent = options.parentId ? state.nodes.find((node) => node.id === options.parentId) : undefined;
  if (options.parentId && (!parent || parent.data.stepKind === 'frame' || parent.data.mindMap)) return null;
  const rulerParent = parent && liveDocxRulerNode(parent);
  const mark = rulerSourceHandle(options.sourceHandle);
  if (mark && (!rulerParent || resolveRulerHandle(rulerParent.data, mark) !== mark)) return null;
  const node = withInitialQuestionHeight({
    id, type: 'thought', position: { x: 0, y: 0 }, dragHandle: '.drag-handle', selected: true,
    width: newQuestionWidth(parent),
    data: {
      question: '', response: '', responses: [], responseIndex: -1,
      createdAt: new Date().toISOString(),
      isCollapsed: false, isEditing: true, questionEditor: options.editor ?? 'canvas',
      isEditingResponse: false, isLoading: false, tokenCount: 0,
      highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      ...inheritedNodeExecution(parent?.data, useUiStore.getState().selectedModel),
      layoutDirection: parent?.data.layoutDirection, edgeRouteDefault: parent?.data.edgeRouteDefault,
      // Search and recall choices are snapshotted only by an explicit send.
    },
  });
  const edge = parent ? draftEdge(parent.id, id, mark) : undefined;
  if (options.position) node.position = typeof options.position === 'function' ? options.position(node, state.nodes) : options.position;
  if (rulerParent && options.connectionEnd) node.position = positionNodeAtConnectionEnd(rulerParent, node, options.connectionEnd, undefined, options.connectionLayout, options.sourceHandle);
  else if (parent && options.extensionSide && !options.position) node.position = positionNodeFromOutput(parent, node, state.nodes, options.extensionSide);
  return { node, edge };
}
