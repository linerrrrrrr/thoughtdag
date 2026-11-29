import { useLayoutEffect, useRef, useState } from 'react';
import { Grid2X2 } from 'lucide-react';
import { Panel, useReactFlow } from '@xyflow/react';
import { useStore } from '../../src/store';
import { useProjects } from '../../src/store/projects';
import { useCanvasEditing } from '../../src/lib/canvas-editing';
import { nodeDetailScope } from '../../src/lib/node-detail';
import { useUiStore } from '../../src/lib/ui-store';
import { CanvasToolbarOverflowContext } from '../../src/lib/use-responsive-canvas-header';
import { DEFAULT_EDGE_ROUTING_SETTINGS } from '../../src/lib/edge-path';
import type { ThoughtEdge, ThoughtNode } from '../../src/types';
import CanvasChat from '../../src/components/CanvasChat';
import CanvasControls from '../../src/components/CanvasControls';
import CanvasDetailControl, { CanvasDetailChoices, NodeDetailControls } from '../../src/components/CanvasDetailControl';
import CanvasLayoutChoices from '../../src/components/CanvasLayoutChoices';
import CanvasLayoutPanel from '../../src/components/CanvasLayoutPanel';
import CanvasLibrary from '../../src/components/CanvasLibrary';
import CanvasLibraryCard from '../../src/components/CanvasLibraryCard';
import CanvasLibraryDialog, { type LibraryAction } from '../../src/components/CanvasLibraryDialog';
import CanvasToolbarOverflowAction from '../../src/components/CanvasToolbarOverflowAction';
import CanvasWheelZoom from '../../src/components/CanvasWheelZoom';
import ConnectionProperties from '../../src/components/ConnectionProperties';
import EdgeAvoidancePreview from '../../src/components/EdgeAvoidancePreview';
import EdgeCurvePreview from '../../src/components/EdgeCurvePreview';
import { EdgeRelationOptions, EdgeRouteOptions } from '../../src/components/EdgeInspectorControls';
import { Diagram, project, useFixtureSelection } from './canvas-fixture';

export function ChatExample() {
  const [open, setOpen] = useState(true);
  const [located, setLocated] = useState('');
  useLayoutEffect(() => {
    // Exercise the real send, citation and paste-onto-canvas flow with a local completion.
    const original = window.fetch;
    const respond: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === '/api/claude') return Promise.resolve(Response.json({
        text: '示例回答：观察记录 [[n1]] 和问题 [[n2]] 都强调，保留原始使用情境有助于找回笔记。',
        model: 'preview/chat',
      }));
      return original(input, init);
    };
    window.fetch = respond;
    return () => { if (window.fetch === respond) window.fetch = original; };
  }, []);
  return <><button className="wb-canvas-trigger" onClick={() => setOpen(true)}>向画布提问</button>
    {located && <output>{located}</output>}
    <CanvasChat open={open} onClose={() => setOpen(false)} onLocate={id => {
      useStore.getState().setSelectedNodeId(id);
      setLocated(useStore.getState().nodes.find(n => n.id === id)?.data.question ?? '');
    }} /></>;
}

export function ControlsExample() {
  const [pan, setPan] = useState(false);
  return <Diagram leftDragPans={pan}><CanvasControls leftDragPans={pan} onTogglePan={() => setPan(!pan)} /></Diagram>;
}
export function WheelExample() {
  return <Diagram><CanvasWheelZoom /></Diagram>;
}
export function DetailExample() {
  const selection = useFixtureSelection();
  return <div className="canvas-toolbar"><CanvasDetailControl scope={nodeDetailScope(selection)} /></div>;
}
export function DetailChoiceExample() {
  const [value, setValue] = useState<'auto' | 'compact' | 'summary' | 'full'>('summary');
  return <CanvasDetailChoices title="画布节点显示" value={value} onChange={setValue} />;
}
export function NodeDetailExample() {
  return <NodeDetailControls nodeId="question" />;
}
export function LayoutChoiceExample() {
  const [value, setValue] = useState('vertical');
  return <CanvasLayoutChoices label="排列方向" value={value} choices={[
    { value: 'vertical', label: '从上到下' }, { value: 'horizontal', label: '从左到右' },
  ]} onChange={setValue} />;
}
function LayoutTool() {
  const flow = useReactFlow<ThoughtNode, ThoughtEdge>();
  const open = useCanvasEditing(s => s.layoutOpen);
  return <><Panel position="top-left"><button data-layout-entry className="wb-canvas-trigger"
    onClick={() => useCanvasEditing.getState().setLayoutOpen(true)}>画布布局</button></Panel>
    {open && <CanvasLayoutPanel flow={flow} />}</>;
}
export function LayoutExample() {
  useLayoutEffect(() => { useCanvasEditing.getState().setLayoutOpen(true); }, []);
  return <div className="wb-canvas-full-diagram"><Diagram><LayoutTool /></Diagram></div>;
}
export function LibraryExample() {
  const [open, setOpen] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  return <><button className="wb-canvas-trigger" ref={trigger} onClick={() => setOpen(true)}>画布库</button>
    {open && <CanvasLibrary triggerRef={trigger} onClose={() => setOpen(false)} onSwitched={() => setOpen(false)} />}</>;
}
export function LibraryCardExample() {
  const [action, setAction] = useState<LibraryAction | null>(null);
  const [opened, setOpened] = useState(false);
  return <><CanvasLibraryCard project={project} active onOpen={() => setOpened(true)} onMove={() => setAction({ type: 'move', projectId: project.id })} />
    {opened && <><Diagram /><button className="wb-canvas-trigger" onClick={() => setOpened(false)}>收起画布</button></>}
    {action && <CanvasLibraryDialog action={action} onClose={() => setAction(null)} onFolderCreated={() => setAction(null)} />}</>;
}
export function LibraryDialogExample() {
  const [open, setOpen] = useState(true);
  const folders = useProjects(s => s.folders);
  return <><button className="wb-canvas-trigger" onClick={() => setOpen(true)}>新建文件夹</button>
    {open ? <CanvasLibraryDialog action={{ type: 'new-folder' }} onClose={() => setOpen(false)} onFolderCreated={() => setOpen(false)} />
      : <ul>{folders.map(f => <li key={f.id}>{f.name}</li>)}</ul>}</>;
}
export function OverflowExample() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(false);
  return <div className="wb-canvas-controls"><button onClick={() => setOpen(!open)} aria-expanded={open}>更多</button>
    <CanvasToolbarOverflowContext.Provider value={{ target: open ? target : null, close: () => setOpen(false) }}>
      <CanvasToolbarOverflowAction label="画布详情" icon={<Grid2X2 size={16} />}>
        <button onClick={() => setVisible(!visible)} aria-pressed={visible}>画布详情</button>
      </CanvasToolbarOverflowAction>
    </CanvasToolbarOverflowContext.Provider><div ref={setTarget} />
    {visible && <DetailChoiceExample />}</div>;
}
export function EdgePropertiesExample() {
  const edges = useStore(s => s.edges);
  const [located, setLocated] = useState('');
  return <><ConnectionProperties selected={edges.slice(0, 1)} onLocateNode={id => {
    useStore.getState().setSelectedNodeId(id);
    setLocated(useStore.getState().nodes.find(n => n.id === id)?.data.question ?? '');
  }} />{located && <output>{located}</output>}</>;
}
export function RelationExample() {
  const [mode, setMode] = useState<'continue' | 'reference'>('continue');
  return <EdgeRelationOptions value={mode} onChange={setMode} />;
}
export function RouteExample() {
  const [mode, setMode] = useState<'curve' | 'orthogonal'>('curve');
  return <EdgeRouteOptions value={mode} onChange={setMode} />;
}
export function AvoidanceExample() {
  const [gap, setGap] = useState(24);
  return <><EdgeAvoidancePreview obstacleClearance={gap} routeMode="orthogonal" />
    <label className="wb-canvas-controls">避障距离 <input type="range" min="8" max="64" value={gap} onChange={e => setGap(+e.target.value)} />{gap} px</label></>;
}
export function CurveExample() {
  const [curvature, setCurvature] = useState(.5);
  return <><EdgeCurvePreview settings={{ ...DEFAULT_EDGE_ROUTING_SETTINGS, curvature }} />
    <label className="wb-canvas-controls">曲率 <input type="range" min="0" max="1" step=".01" value={curvature} onChange={e => setCurvature(+e.target.value)} /></label></>;
}
export function locate(id: string) {
  useStore.getState().setSelectedNodeId(id);
  useUiStore.getState().setBeaconNodeId(id);
}
