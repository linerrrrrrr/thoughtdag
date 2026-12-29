import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { ReactFlow, ReactFlowProvider, Background, applyNodeChanges, applyEdgeChanges, addEdge, useStore as useFlowStore, type NodeProps } from '@xyflow/react';
import { useCanvasViewportStyles } from '../../src/lib/use-canvas-viewport-styles';
import { useCanvasSelectionModifiers } from '../../src/lib/use-canvas-selection-modifiers';
import { ownsResizeMeasurement, useCanvasGeometry } from '../../src/lib/canvas-geometry-session';
import { renderResizeNodes } from '../../src/lib/node-geometry';
import CanvasAlignmentGuides from '../../src/components/CanvasAlignmentGuides';
import { useStore } from '../../src/store';
import { useProjects, type ProjectMeta } from '../../src/store/projects';
import { useUiStore } from '../../src/lib/ui-store';
import { useCanvasEditing } from '../../src/lib/canvas-editing';
import { resolveCanvasSelection } from '../../src/lib/canvas-selection';
import { anchorHandle, resolveEdgeAnchors } from '../../src/lib/edge-anchors';
import { makeNode } from '../../src/lib/import-chat';
import { buildLocalLadder } from '../../src/lib/ladder-core';
import { appSettings, set as storeValue } from '../../src/lib/disk-storage';
import { useCanvasToolCards } from '../../src/lib/use-canvas-tool-card';
import { setModelsCache } from '../../src/lib/use-models';
import type { ThoughtNode, ThoughtEdge } from '../../src/types';
import ThoughtNodeView from '../../src/components/ThoughtNode';
import ContentNode from '../../src/components/ContentNode';
import RunnableNode from '../../src/components/RunnableNode';
import FrameNode from '../../src/components/FrameNode';
import NodeConnectionHandles from '../../src/components/NodeConnectionHandles';
import ThoughtEdgeView from '../../src/components/ThoughtEdgeView';
import ConfirmDialog from '../../src/components/ui/ConfirmDialog';
import { StructureHost } from '../../src/components/StructureEntry';
import GlobalTooltip from '../../src/components/ui/GlobalTooltip';
import { provideGraphIdentities } from '../page-inspector/graph-model';
import './canvas.css';

export const question = '为什么有些笔记更容易找回？';
export const answer = '按使用情境整理笔记。把原始材料和自己的问题放在一起，再用连线记录它们之间的关系。';
export const ladder = buildLocalLadder(question, answer, '按使用情境整理笔记。', '笔记检索')!;
export const project: ProjectMeta = { id: 'storybook-canvas', name: '笔记整理实验', createdAt: Date.UTC(2025, 4, 1), updatedAt: Date.UTC(2025, 4, 8) };
export const selectionIds = ['observation', 'question'];
export function useFixtureSelection() {
  const { nodes, edges, selectedNodeIds } = useStore();
  const { selectionRegion, selectionTarget } = useCanvasEditing();
  return resolveCanvasSelection(nodes, edges, selectedNodeIds, selectionRegion ? selectionTarget : null);
}
export const region = { rect: { x: -28, y: -28, width: 546, height: 198 }, nodeIds: selectionIds, edgeIds: ['observation-question'], frameIds: [] };
export const viewportRect = () => ({ x: 0, y: 0, width: 720, height: 420 });

function node(id: string, title: string, response: string, x: number, y: number, width: number, height: number): ThoughtNode {
  const base = makeNode(title, response);
  return { ...base, id, width, height, position: { x, y }, data: {
    ...base.data, displayName: title, detailLevel: 'full', isCollapsed: false,
  } };
}

function graph() {
  const observation = node('observation', '观察记录', '上周按主题检索三次才找到了原文。', 0, 0, 188, 112);
  const next = node('question', question, answer, 270, 24, 220, 118);
  Object.assign(next.data, { highlights: [{ id: 'passage', text: '按使用情境整理笔记。' }], summaryLadders: [ladder],
    reasonings: ['比较了两种检索方式。'], displaySummary: '把材料和提问放在同一个情境里。' });
  const material = node('note', '访谈笔记', '回看收藏时，更容易记起当时在解决的问题。', 0, 212, 240, 120);
  material.data.stepKind = 'markdown';
  const frame = node('frame', '阅读与检索', '', -34, -50, 570, 230);
  Object.assign(frame.data, { stepKind: 'frame', frameColor: 'violet' });
  frame.zIndex = -1;
  const edges: ThoughtEdge[] = ['observation', 'note'].map(source => ({
    id: source + '-question', type: 'smoothstep', source, target: 'question',
    sourceHandle: anchorHandle('source', 'right'), targetHandle: anchorHandle('target', 'left'),
    data: { contextOrder: source === 'observation' ? 0 : 1 },
  }));
  observation.selected = next.selected = true;
  return { nodes: [observation, next, material, frame], edges };
}

export function CanvasFixture({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    let current = true;
    const { nodes, edges } = graph();
    setModelsCache({ models: [{ id: 'preview/chat', provider: 'API', name: '示例模型', vision: false }],
      default: 'preview/chat', agentsPending: false });
    useStore.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
    useStore.setState({ nodes, edges, selectedNodeId: 'question', selectedNodeIds: selectionIds, history: [], historyIndex: -1 });
    useCanvasEditing.getState().reset();
    useCanvasToolCards.setState({ active: null });
    useUiStore.setState({ panelOpen: false, drafts: {} });
    const folders = [{ id: 'research', name: '研究项目' }];
    const projects = [{ ...project, folderId: 'research' }];
    useProjects.setState({ projects, folders, activeId: project.id });
    // The Storybook origin supplies session-only storage for the real folder workflow.
    const seeded = storeValue('thoughtdag:projects', { projects, folders, activeId: project.id });
    appSettings.setItem('thoughtdag.canvasChat.' + project.id, JSON.stringify([
      { id: 'q', role: 'user', text: '画布里的两种整理方式有什么共同点？', at: '2025-05-08T12:00:00Z' },
      { id: 'a', role: 'assistant', text: '两种方式都保留了检索时需要的情境。', at: '2025-05-08T12:01:00Z' },
    ]));
    void seeded.then(() => { if (current) setReady(true); });
    return () => { current = false; };
  }, []);
  return ready ? <ReactFlowProvider><div className="wb-canvas-fixture">{children}<StructureHost /><ConfirmDialog /><GlobalTooltip /></div></ReactFlowProvider> : null;
}

export function useFixtureNode(id = 'question') {
  return useStore(s => s.nodes.find(n => n.id === id));
}

type GraphView = 'diagram' | 'selection' | 'thought' | 'content' | 'frame' | 'runnable' | 'sizing';
const View = createContext<GraphView>('diagram');
function DiagramNode(props: NodeProps<ThoughtNode>) {
  const view = useContext(View);
  if (view === 'sizing') return props.data.stepKind === 'markdown' ? <ContentNode {...props} /> : <ThoughtNodeView {...props} />;
  if (view === 'thought') return <ThoughtNodeView {...props} />;
  if (view === 'frame' || props.data.stepKind === 'frame') return <FrameNode {...props} />;
  if (view === 'content') return <ContentNode {...props} />;
  if (view === 'runnable') return <RunnableNode {...props} />;
  return <div className={`wb-fixture-node drag-handle${props.selected ? ' node-selected' : ''}`} data-type-surface="canvas-geometry">
    <NodeConnectionHandles id={props.id} /><strong>{props.data.question}</strong><p>{props.data.response}</p>
  </div>;
}
const nodeTypes = { thought: DiagramNode };
const edgeTypes = { smoothstep: ThoughtEdgeView };
const byView = { diagram: selectionIds, selection: [...selectionIds, 'frame'], thought: ['question'], content: ['note'], frame: ['frame'], runnable: ['cell'], sizing: selectionIds };

export function Diagram({ view = 'diagram', children, leftDragPans = false, autoPorts = false }: {
  view?: GraphView; children?: ReactNode; leftDragPans?: boolean; autoPorts?: boolean;
}) {
  const graphNodes = useStore(s => s.nodes), graphEdges = useStore(s => s.edges);
  useCanvasViewportStyles();
  useCanvasSelectionModifiers();
  const ids = byView[view];
  const diagram = useRef<HTMLDivElement>(null);
  const root = useFlowStore(state => state.domNode);
  const sizes = useCanvasGeometry(state => state.session?.root === root ? state.sizes : null);
  const geometryActive = useCanvasGeometry(state => state.session?.root === root);
  useLayoutEffect(() => {
    const host = diagram.current;
    if (!host) return;
    return provideGraphIdentities(host, root => {
      if (root !== host.querySelector('.react-flow')) return;
      const graph = useStore.getState();
      return { nodes:graph.nodes.filter(n => ids.includes(n.id)), edges:graph.edges.filter(e => ids.includes(e.source) && ids.includes(e.target)) };
    });
  }, [ids]);
  useLayoutEffect(() => {
    if (view === 'diagram' || view === 'selection' || view === 'sizing') return;
    useStore.setState(state => ({ selectedNodeId: ids[0], selectedNodeIds: ids, nodes: state.nodes.map(n => ({
      ...n, selected: n.id === ids[0], ...(view === 'thought' && n.id === ids[0] ? { width: 380, height: 255 } : {}),
    })) }));
  }, [ids, view]);
  const displayed = view === 'thought' && graphEdges.some(e => e.data?.sideDock)
    ? [...ids, ...graphEdges.filter(e => e.data?.sideDock && !e.hidden).map(e => e.target)] : ids;
  const nodes = renderResizeNodes(graphNodes.filter(n => displayed.includes(n.id)), sizes);
  const edges = graphEdges.filter(e => displayed.includes(e.source) && displayed.includes(e.target)).map(edge => {
    const ports = autoPorts && resolveEdgeAnchors(edge, nodes);
    return ports ? { ...edge, sourceHandle: ports.sourceHandle, targetHandle: ports.targetHandle } : edge;
  });
  return <div className="wb-canvas-diagram" ref={diagram}><View.Provider value={view}>
    <ReactFlow<ThoughtNode, ThoughtEdge> data-type-surface="canvas-viewport" nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      fitView fitViewOptions={{ padding: .32, maxZoom: 1.25 }} minZoom={.1} panOnDrag={leftDragPans ? true : [1, 2]} selectionOnDrag={!leftDragPans}
      proOptions={{ hideAttribution: true }}
      onNodeDoubleClick={(event, node) => {
        const target = event.target;
        if (view !== 'thought' || !(target instanceof Element) || !target.closest('[data-node-details-header]')
          || target.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"], .nodrag')) return;
        const ui = useUiStore.getState();
        ui.setPanelOpen(!(ui.panelOpen && ui.panelNodeId === node.id), node.id);
      }}
      onNodesChange={changes => useStore.setState(s => {
        const accepted = changes.filter(change => change.type !== 'dimensions'
          || !ownsResizeMeasurement(root, change.id));
        if (!accepted.length) return s;
        const next = applyNodeChanges(accepted, s.nodes);
        const select = changes.some(c => c.type === 'select');
        return { nodes: next, ...(select ? { selectedNodeIds: next.filter(n => n.selected).map(n => n.id), selectedNodeId: next.find(n => n.selected)?.id ?? null } : {}) };
      })}
      onEdgesChange={changes => useStore.setState(s => ({ edges: applyEdgeChanges(changes, s.edges) }))}
      onConnect={connection => useStore.setState(s => ({ edges: addEdge({ ...connection, type: 'smoothstep' }, s.edges) }))}>
      <Background />{geometryActive && <CanvasAlignmentGuides />}{children}
    </ReactFlow>
  </View.Provider></div>;
}

export function wrapCanvasExample(Body: ComponentType) {
  return function CanvasExample() { return <CanvasFixture><Body /></CanvasFixture>; };
}
