import { useLayoutEffect, useRef, useState } from 'react';
import { Grid2X2 } from 'lucide-react';
import { Panel, useNodesInitialized, useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../../src/store';
import { moveProjectToFolder, setProjectArchived, useProjects } from '../../src/store/projects';
import { useT } from '../../src/i18n';
import { useCanvasEditing } from '../../src/lib/canvas-editing';
import { useProjectActions } from '../../src/lib/use-project-actions';
import { duplicateLibraryCanvas } from '../../src/lib/canvas-library-files';
import { nodeDetailScope } from '../../src/lib/node-detail';
import { toast, useUiStore } from '../../src/lib/ui-store';
import { CanvasToolbarOverflowContext } from '../../src/lib/use-responsive-canvas-header';
import { DEFAULT_EDGE_ROUTING_SETTINGS, EDGE_ROUTING_LIMITS } from '../../src/lib/edge-path-geometry';
import type { ThoughtEdge, ThoughtNode } from '../../src/types';
import { edgeRelation } from '../../src/lib/graph';
import { buildIncomingContext } from '../../src/store/context-builder';
import CanvasChat from '../../src/components/CanvasChat';
import CanvasControls from '../../src/components/CanvasControls';
import CanvasDetailControl, { CanvasDetailChoices, NodeDetailControls } from '../../src/components/CanvasDetailControl';
import CanvasLayoutChoices from '../../src/components/CanvasLayoutChoices';
import CanvasLayoutPanel from '../../src/components/CanvasLayoutPanel';
import CanvasLibrary from '../../src/components/CanvasLibrary';
import CanvasLibraryCard from '../../src/components/CanvasLibraryCard';
import CanvasLibraryDialog, { type LibraryAction } from '../../src/components/CanvasLibraryDialog';
import CanvasLibraryPreviewDialog from '../../src/components/CanvasLibraryPreviewDialog';
import CanvasToolbarOverflowAction from '../../src/components/CanvasToolbarOverflowAction';
import CanvasWheelZoom from '../../src/components/CanvasWheelZoom';
import ConnectionProperties from '../../src/components/ConnectionProperties';
import EdgeAvoidancePreview from '../../src/components/EdgeAvoidancePreview';
import EdgeCurvePreview from '../../src/components/EdgeCurvePreview';
import { EdgeRelationOptions, EdgeRouteOptions } from '../../src/components/EdgeInspectorControls';
import { Diagram, selectionIds, useFixtureSelection } from './canvas-fixture';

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
    {open && <CanvasLibrary triggerRef={trigger} onClose={() => setOpen(false)} onSwitched={() => {}} />}</>;
}
export function LibraryCardExample() {
  const t = useT();
  const [action, setAction] = useState<LibraryAction | null>(null);
  const [preview, setPreview] = useState(false);
  const [opened, setOpened] = useState(false);
  const [working, setWorking] = useState(false);
  const previewOpener = useRef<HTMLElement | null>(null);
  const actionOpener = useRef<HTMLElement | null>(null);
  const project = useProjects(state => state.projects.find(p => p.id === state.activeId));
  const folder = useProjects(state => state.folders.find(item => item.id === project?.folderId));
  const projectActions = useProjectActions(() => setOpened(false));
  if (!project) return null;
  const move = (opener: HTMLElement | null) => {
    actionOpener.current = opener;
    setAction({ type: 'move', projectId: project.id });
  };
  const run = async (operation: () => Promise<unknown>) => {
    if (working || projectActions.busy) return;
    setWorking(true);
    try { await operation(); } catch { toast('error', t('library.actionFailed')); }
    finally { setWorking(false); }
  };
  const duplicate = () => void run(() => duplicateLibraryCanvas(project.id));
  const restore = () => void run(() => setProjectArchived(project.id, false));
  return <><CanvasLibraryCard project={project} active busy={working || projectActions.busy} onOpen={() => setOpened(true)} onPreview={opener => {
    previewOpener.current = opener;
    setPreview(true);
  }} onMove={move} onManage={action => void projectActions.run(project, action)} onDuplicate={duplicate} onRestore={restore} />
    {opened && <><Diagram /><button className="wb-canvas-trigger" onClick={() => setOpened(false)}>收起画布</button></>}
    {preview && <CanvasLibraryPreviewDialog project={project} active folderName={folder?.name ?? t('library.unfiled')}
      busy={working || projectActions.busy} restoreFocusRef={previewOpener} onClose={() => setPreview(false)} onMove={move}
      onDuplicate={duplicate} onRestore={restore} onManage={action => void projectActions.run(project, action)}
      onEnter={() => { setPreview(false); setOpened(true); }} />}
    {action && <CanvasLibraryDialog action={action} restoreFocusRef={actionOpener} onMove={moveProjectToFolder}
      onClose={() => setAction(null)} onFolderCreated={() => setAction(null)} />}</>;
}
export function LibraryDialogExample() {
  const [open, setOpen] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const folders = useProjects(s => s.folders);
  return <><button ref={trigger} className="wb-canvas-trigger" onClick={() => setOpen(true)}>新建文件夹</button>
    {open ? <CanvasLibraryDialog action={{ type: 'new-folder' }} restoreFocusRef={trigger} onMove={moveProjectToFolder}
      onClose={() => setOpen(false)} onFolderCreated={() => setOpen(false)} />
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
  const nodes = useStore(s => s.nodes);
  const edges = useStore(s => s.edges);
  const edge = edges.find(item => item.id === 'observation-question');
  const flow = useReactFlow<ThoughtNode, ThoughtEdge>();
  const measured = useNodesInitialized();
  const width = useFlowStore(s => s.width);
  const height = useFlowStore(s => s.height);
  useLayoutEffect(() => {
    useStore.setState(state => {
      const wire = state.edges.find(item => item.id === 'observation-question')!;
      const content = '按阅读情境搜索时，第一次就找到了笔记。';
      const attachment = { id: 'search-log', name: '检索记录.txt', type: 'text/plain', size: new Blob([content]).size, content };
      const response = '按使用情境整理笔记。';
      return {
        nodes: state.nodes.filter(node => node.id === wire.source || node.id === wire.target).map(node => ({
          ...node, selected: false, deletable: false,
          data: node.id === wire.source ? { ...node.data, attachments: [attachment] } : { ...node.data, response, responses: [response] },
        })),
        edges: [{ ...wire, deletable: false, data: { ...wire.data, isAssociation: true },
          style: { stroke: 'var(--color-accent)', strokeWidth: 2 } }],
        selectedNodeId: null, selectedNodeIds: [],
      };
    });
  }, []);
  useLayoutEffect(() => {
    if (!measured || !width || !height) return;
    const frame = requestAnimationFrame(() => {
      void flow.fitView({ nodes: selectionIds.map(id => ({ id })), padding: 0.12, maxZoom: 1.15 });
    });
    return () => cancelAnimationFrame(frame);
  }, [flow, measured, width, height]);
  if (!edge) return null;
  const { messages } = buildIncomingContext(edge.target, nodes, edges);
  return <div className="wb-relation-example">
    <Diagram autoPorts />
    <div className="wb-relation-details">
      <fieldset className="edge-inspector-section"><legend>连接用途</legend>
        <EdgeRelationOptions value={edgeRelation(edge)} onChange={relation => useStore.getState().updateSelectedEdges([edge.id], { relation })} />
      </fieldset>
      <section><h3>目标节点收到的前文</h3>
        <output data-example-incoming-context>{messages.map(message => message.content).join('\n\n') || '没有上游内容'}</output>
      </section>
    </div>
  </div>;
}
export function RouteExample() {
  const [mode, setMode] = useState<'curve' | 'orthogonal'>('curve');
  return <EdgeRouteOptions value={mode} onChange={setMode} />;
}
export function AvoidanceExample() {
  const t = useT();
  const [min, max] = EDGE_ROUTING_LIMITS.obstacleClearance;
  const [gap, setGap] = useState(DEFAULT_EDGE_ROUTING_SETTINGS.obstacleClearance);
  return <><EdgeAvoidancePreview obstacleClearance={gap} routeMode="orthogonal" />
    <label className="wb-canvas-controls">{t('edgeRouting.clearance')}
      <input type="range" min={min} max={max} step="0.1" value={gap} onChange={e => setGap(+e.target.value)} />
      <span aria-hidden="true">{gap} px</span></label></>;
}
export function CurveExample() {
  const t = useT();
  const [min, max] = EDGE_ROUTING_LIMITS.curvature;
  const [bend, setBend] = useState(DEFAULT_EDGE_ROUTING_SETTINGS.curvature * 100);
  return <><EdgeCurvePreview settings={{ ...DEFAULT_EDGE_ROUTING_SETTINGS, curvature: bend / 100 }} />
    <label className="wb-canvas-controls">{t('edgeRouting.curvature')}
      <input type="range" min={min * 100} max={max * 100} step="0.1" value={bend} onChange={e => setBend(+e.target.value)} />
      <span aria-hidden="true">{bend}%</span></label></>;
}
export function locate(id: string) {
  useStore.getState().setSelectedNodeId(id);
  useUiStore.getState().setBeaconNodeId(id);
}
