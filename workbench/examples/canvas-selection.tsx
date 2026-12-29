import { useLayoutEffect, useState } from 'react';
import { useNodesInitialized, useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { FrameNavigationMenu } from '../../src/components/FrameNode';
import FrameSettings, { FrameObjectActions, FrameSelectionActions } from '../../src/components/FrameSettings';
import SelectionArrangeMenu, { ArrangeItems } from '../../src/components/SelectionArrangeMenu';
import SelectionInspector from '../../src/components/SelectionInspector';
import SelectionRegion from '../../src/components/SelectionRegion';
import SelectionResizeControls from '../../src/components/SelectionResizeControls';
import SelectionTargetControl, { PickedSelectionControl } from '../../src/components/SelectionTargetControl';
import SelectionToolbar, { TodoProperties } from '../../src/components/SelectionToolbar';
import { buildContentNode } from '../../src/lib/content';
import { emptyTodo, todoText } from '../../src/lib/todo';
import NodeContextMenu from '../../src/components/NodeContextMenu';
import { useCanvasEditing } from '../../src/lib/canvas-editing';
import { regionCandidates } from '../../src/lib/canvas-selection';
import { useStore } from '../../src/store';
import { Diagram, region, selectionIds, useFixtureNode, useFixtureSelection, viewportRect } from './canvas-fixture';
import { locate } from './canvas-tools';

export function FrameNavigationExample() {
  const frame = useFixtureNode('frame');
  const [open, setOpen] = useState(false);
  return frame && <><FrameNavigationMenu frames={[frame]} style={{ position: 'relative', inset: 'auto' }}
    onLocate={() => { locate(frame.id); setOpen(true); }} />
    {open && <Diagram view="frame" />}</>;
}
export function FrameSettingsExample() {
  const frame = useFixtureNode('frame');
  return frame && <FrameSettings frames={[frame]}><FrameObjectActions frames={[frame]} /></FrameSettings>;
}
function selectFrameAndNote() {
  useStore.getState().setSelectedNodeIds(['frame', 'note']);
}
export function FrameSelectionExample() {
  const { nodes, frames } = useFixtureSelection();
  useLayoutEffect(selectFrameAndNote, []);
  return <>
    <button type="button" className="wb-canvas-trigger" onClick={selectFrameAndNote}>重选分区和访谈笔记</button>
    {frames.length > 0 && <FrameSelectionActions frames={frames} nodeIds={nodes.map(node => node.id)} />}
    <output>{[...frames, ...nodes].map(node => node.data.displayName).join('、')}</output>
  </>;
}
export function PickedSelectionExample() {
  const selection = useFixtureSelection();
  useLayoutEffect(selectFrameAndNote, []);
  return <><PickedSelectionControl selection={selection} />
    <output>{[...selection.frames, ...selection.nodes].map(node => node.data.displayName).join('、')}</output></>;
}
export function FrameActionsExample() {
  const frame = useFixtureNode('frame');
  const count = useStore(s => s.nodes.filter(n => n.data.stepKind === 'frame').length);
  return <><output>分区数量 {count}</output>{frame && <FrameObjectActions frames={[frame]} />}</>;
}
export function ArrangeExample() {
  return <><SelectionArrangeMenu ids={selectionIds} getViewportRect={viewportRect} /><Diagram /></>;
}
export function ArrangeItemsExample() {
  const [open, setOpen] = useState(true);
  return <><button className="wb-canvas-trigger" onClick={() => setOpen(!open)}>对齐与分布</button>
    {open && <div role="menu"><ArrangeItems ids={selectionIds} getViewportRect={viewportRect} onClose={() => setOpen(false)} /></div>}
    <Diagram /></>;
}
export function SelectionInspectorExample() {
  const [open, setOpen] = useState(true);
  const selection = useFixtureSelection();
  return <><button className="wb-canvas-trigger" onClick={() => setOpen(true)}>选区属性</button>{open &&
    <SelectionInspector selection={selection} getViewportRect={viewportRect} withDetails onClose={() => setOpen(false)} onLocateNode={locate} />}</>;
}
export function SelectionToolbarExample() {
  const selection = useFixtureSelection();
  return <SelectionToolbar selection={selection} getViewportRect={viewportRect} />;
}
export function TodoPropertiesExample() {
  const node = useFixtureNode('reading-plan');
  useLayoutEffect(() => {
    const groups = [{ id: 'chapter', title: '阅读笔记', items: [
      { id: 'read', title: '阅读章节', done: true },
      { id: 'write', title: '整理问题', done: false },
    ] }];
    const plan = buildContentNode('todo', { x: 0, y: 0 }, { displayName: '本周阅读', question: todoText(groups) });
    plan.id = 'reading-plan';
    plan.data.todo = { ...emptyTodo(), groups };
    useStore.setState({ nodes: [plan], edges: [], selectedNodeId: plan.id, selectedNodeIds: [plan.id] });
  }, []);
  return node && <TodoProperties nodes={[node]} />;
}
function SetRegion() {
  const { fitBounds } = useReactFlow();
  const measured = useNodesInitialized();
  const width = useFlowStore(state => state.width);
  const height = useFlowStore(state => state.height);
  useLayoutEffect(() => { useCanvasEditing.getState().setSelectionRegion(region); }, []);
  useLayoutEffect(() => {
    if (!measured || !width || !height) return;
    const frame = requestAnimationFrame(() => { void fitBounds(region.rect, { padding: 0.24 }); });
    return () => cancelAnimationFrame(frame);
  }, [fitBounds, measured, width, height]);
  return null;
}
export function RegionExample() {
  return <div className="wb-canvas-full-diagram"><SelectionResizeExample withRegion /></div>;
}
export function SpringPadExample() {
  const ready = useStore(state => state.nodes.some(node => node.id === 'observation' && node.data.stepKind === 'markdown'));
  useLayoutEffect(() => {
    useStore.setState(state => {
      const nodes = state.nodes.filter(node => selectionIds.includes(node.id)).map(node => node.id === 'observation'
        ? { ...node, width: 840, height: 240, position: { x: 0, y: 0 }, data: { ...node.data,
          stepKind: 'markdown' as const, displayName: '访谈笔记', question: '# 访谈笔记\n回看收藏时，更容易记起当时在解决的问题。' } }
        : { ...node, width: 900, height: 260, position: { x: 0, y: 308 } });
      return { nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 };
    });
    useCanvasEditing.getState().setSelectionRegion({ nodeIds: selectionIds, edgeIds: [], frameIds: [],
      rect: { x: -24, y: -24, width: 958, height: 624 } });
  }, []);
  return ready && <div className="wb-canvas-full-diagram"><Diagram view="sizing">
    <SelectionRegion /><SelectionResizeControls leftDragPans={false} onNodeContextMenu={() => {}} />
  </Diagram></div>;
}
export function SelectionTargetExample() {
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  return <><SelectionTargetControl candidates={regionCandidates({ ...region, frameIds: ['frame'] }, nodes, edges)} /><Diagram view="selection" /></>;
}
export function SelectionResizeExample({ withRegion = false }: { withRegion?: boolean }) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  return <Diagram>{withRegion && <><SetRegion /><SelectionRegion /></>}
    <SelectionResizeControls leftDragPans={false} onNodeContextMenu={(event, node) => {
    setMenu({ id: node.id, x: event.clientX, y: event.clientY });
  }} />{menu && <NodeContextMenu nodeId={menu.id} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}</Diagram>;
}
