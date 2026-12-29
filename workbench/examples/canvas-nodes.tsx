import { useLayoutEffect, useRef, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import FocusPanel from '../../src/components/focus-panel';
import NodeContextMenu from '../../src/components/NodeContextMenu';
import NodeDetailsButton from '../../src/components/NodeDetailsButton';
import NodeHighlightsSection from '../../src/components/NodeHighlightsSection';
import NodeInputRegion from '../../src/components/NodeInputRegion';
import NodeMetadataEditor from '../../src/components/NodeMetadataEditor';
import NodeOverview, { NodeOverviewBody } from '../../src/components/NodeOverview';
import NodeTokenUsage from '../../src/components/NodeTokenUsage';
import ZoomText, { LadderMorph } from '../../src/components/ZoomText';
import { useUiStore } from '../../src/lib/ui-store';
import { useTextHighlighter } from '../../src/lib/use-text-highlighter';
import { useStore } from '../../src/store';
import { setNodeDetail } from '../../src/lib/node-detail';
import { buildContentNode } from '../../src/lib/content';
import { Diagram, answer, ladder, question, useFixtureNode } from './canvas-fixture';
import { initialModel } from './picker-models';

function useRecordedAnswer(model: string) {
  useLayoutEffect(() => {
    useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === 'question' ? {
      ...node, data: { ...node.data, generatedBy: [model], generatedEfforts: ['high'] },
    } : node) }));
  }, [model]);
}

export function ThoughtExample() { return <Diagram view="thought" />; }
export function OverviewRulerExample() {
  useLayoutEffect(() => {
    const response = '## 去程观察\n沿河步行约八分钟。\n\n### 等候时间\n早高峰过桥，等灯约三分钟。';
    useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === 'question' ? {
      ...node, data: { ...node.data, question: '过桥要预留多久？', response, responses: [response], responseIndex: 0,
        highlights: [{ id: 'wait', text: '等灯约三分钟' }] },
    } : node) }));
  }, []);
  return <Diagram view="thought" />;
}
export function ThoughtHeaderExample() {
  useRecordedAnswer('deepseek/deepseek-v4-pro');
  const panelNodeId = useUiStore(s => s.panelOpen ? s.panelNodeId : null);
  useLayoutEffect(() => { setNodeDetail('question','summary'); }, []);
  return <><Diagram view="thought" />{panelNodeId && <FocusPanel nodeId={panelNodeId} />}</>;
}
export function ContentExample() { return <Diagram view="content" />; }
export function RunnableExample() {
  useLayoutEffect(() => {
    const cell = buildContentNode('notebook-cell', { x: 0, y: 0 });
    cell.id = 'cell';
    cell.data.detailLevel = 'full';
    cell.data.response = '6\n';
    cell.data.runResult = { source: cell.data.question, status: 'success', exitCode: 0, ranAt: '2025-05-08T12:00:00Z' };
    useStore.setState({ nodes: [cell], edges: [], selectedNodeId: cell.id, selectedNodeIds: [cell.id] });
  }, []);
  return <Diagram view="runnable" />;
}
export function FrameExample() { return <Diagram view="frame" />; }
export function HandlesExample() {
  // A blank connection remains available even in the presence of the incoming example wire.
  useLayoutEffect(() => { useStore.setState({ edges: [] }); }, []);
  return <Diagram />;
}
export function ContextMenuExample() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  const [point, setPoint] = useState({ x: 12, y: 44 });
  const node = useFixtureNode();
  useLayoutEffect(() => {
    if (!trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    setPoint({ x: rect.left, y: rect.bottom + 3 });
  }, [open]);
  return <><button ref={trigger} className="wb-canvas-trigger" onClick={() => setOpen(true)}
    onContextMenu={e => { e.preventDefault(); setPoint({ x: e.clientX, y: e.clientY }); setOpen(true); }}>
    {node?.data.displayName || question}</button>
    {open && node && <NodeContextMenu nodeId={node.id} {...point} onClose={() => setOpen(false)} />}</>;
}
export function SourcesExample() {
  // The label uses the selected card's top port, fold control and header text.
  useRecordedAnswer(initialModel);
  return <Diagram view="thought" />;
}
export function DetailsExample() {
  const open = useUiStore(s => s.panelOpen);
  const id = useUiStore(s => s.panelNodeId);
  return <><NodeDetailsButton nodeId="question" label />{open && id && <FocusPanel nodeId={id} />}</>;
}
export function HighlightsExample() {
  const node = useFixtureNode();
  const ref = useRef<HTMLDivElement>(null);
  const highlighter = useTextHighlighter({ scopeKey: 'question', enabled: true, surfaceRef: ref, nodeId: node?.id });
  if (!node) return null;
  return <div ref={ref}><p data-highlight-turn="response" onMouseUp={highlighter.markSelection}>{node.data.response}</p>
    <NodeHighlightsSection nodeId={node.id} highlights={node.data.highlights || []} highlightMode={node.data.highlightMode || 'off'}
      highlighter={highlighter} canHighlight /></div>;
}
export function InputExample() {
  return <div className="wb-fixture-panel"><NodeInputRegion nodeId="question" /></div>;
}
export function MetadataExample() {
  const n = useFixtureNode();
  const [open, setOpen] = useState(false);
  return n && <NodeMetadataEditor id={n.id} data={n.data} name={n.data.displayName || n.data.question}
    preview={n.data.displaySummary} overview={false} variant="panel" open={open} onOpenChange={setOpen} />;
}
export function TokenExample() {
  const n = useFixtureNode();
  const [expanded, setExpanded] = useState(false);
  return n && <><NodeTokenUsage data={{ ...n.data, response: expanded ? n.data.response.repeat(3) : n.data.response }} />
    <label className="wb-canvas-controls"><input type="checkbox" checked={expanded} onChange={e => setExpanded(e.target.checked)} />比较较长的回答</label></>;
}
export function OverviewExample() {
  const [compact, setCompact] = useState(false);
  return <><NodeOverview name={question} preview={answer} compact={compact} />
    <label className="wb-canvas-controls"><input type="checkbox" checked={compact} onChange={e => setCompact(e.target.checked)} />紧凑视图</label></>;
}
export function OverviewBodyExample() {
  const [expanded, setExpanded] = useState(true);
  return <><NodeOverviewBody name={question} preview={expanded ? answer : undefined} />
    <label className="wb-canvas-controls"><input type="checkbox" checked={expanded} onChange={e => setExpanded(e.target.checked)} />显示摘要</label></>;
}
export function LadderExample() {
  const [level, setLevel] = useState<0 | 1 | 2 | 3>(2);
  return <><LadderMorph ladder={ladder} level={level} /><label className="wb-canvas-controls">摘要层级
    <input type="range" min="0" max="3" value={level} onChange={e => setLevel(Number(e.target.value) as typeof level)} /></label></>;
}
export function ZoomExample() {
  const [zoom, setZoom] = useState(.8);
  return <><ZoomText ladder={ladder} /><label className="wb-canvas-controls">画布缩放
    <input type="range" min=".1" max="1.5" step=".05" value={zoom} onChange={e => setZoom(Number(e.target.value))} /></label>
    <Diagram><ZoomControlsSync value={zoom} /></Diagram></>;
}
function ZoomControlsSync({ value }: { value: number }) {
  const flow = useReactFlow();
  useLayoutEffect(() => { void flow.setViewport({ x: 0, y: 0, zoom: value }); }, [flow, value]);
  return null;
}
