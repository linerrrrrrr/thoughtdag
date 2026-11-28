import { useLayoutEffect, useState } from 'react';
import { FrameNavigationMenu } from '../../src/components/FrameNode';
import FrameSettings, { FrameObjectActions } from '../../src/components/FrameSettings';
import SelectionArrangeMenu, { ArrangeItems } from '../../src/components/SelectionArrangeMenu';
import SelectionInspector from '../../src/components/SelectionInspector';
import SelectionRegion from '../../src/components/SelectionRegion';
import SelectionResizeControls from '../../src/components/SelectionResizeControls';
import SelectionTargetControl from '../../src/components/SelectionTargetControl';
import SelectionToolbar from '../../src/components/SelectionToolbar';
import NodeContextMenu from '../../src/components/NodeContextMenu';
import { useCanvasEditing } from '../../src/lib/canvas-editing';
import { useStore } from '../../src/store';
import { Diagram, region, selectionIds, useFixtureNode, viewportRect } from './canvas-fixture';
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
  return <><button className="wb-canvas-trigger" onClick={() => setOpen(true)}>选区属性</button>{open &&
    <SelectionInspector getViewportRect={viewportRect} withDetails onClose={() => setOpen(false)} onLocateNode={locate} />}</>;
}
export function SelectionToolbarExample() {
  return <SelectionToolbar getViewportRect={viewportRect} />;
}
function SetRegion() {
  useLayoutEffect(() => { useCanvasEditing.getState().setSelectionRegion(region); }, []);
  return null;
}
export function RegionExample() {
  return <div className="wb-canvas-full-diagram"><Diagram><SetRegion /><SelectionRegion hasNodeSurface={false} /></Diagram></div>;
}
export function SelectionTargetExample() {
  return <><SelectionTargetControl region={region} /><Diagram /></>;
}
export function SelectionResizeExample() {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  return <Diagram><SelectionResizeControls leftDragPans={false} onNodeContextMenu={(event, node) => {
    setMenu({ id: node.id, x: event.clientX, y: event.clientY });
  }} />{menu && <NodeContextMenu nodeId={menu.id} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}</Diagram>;
}
