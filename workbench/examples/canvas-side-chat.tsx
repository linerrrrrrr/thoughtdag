import { useLayoutEffect, useRef } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useStore } from '../../src/store';
import { useUiStore } from '../../src/lib/ui-store';
import { createSide, detachSide } from '../../src/lib/side-chat';
import { SideChatPick } from '../../src/components/side-chat/SideChatSelection';
import { resetSideView, showSide } from '../../src/components/side-chat/side-chat-view';
import { Diagram } from './canvas-fixture';
import { CanvasWorkspaceExample } from './canvas-parts';
import { OpenChild } from './content/fixtures';

type State = 'actions' | 'dock' | 'passage' | 'independent';

function SideExample({ mode }: { mode: State }) {
  const flow = useReactFlow();
  const canvas = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const source = useStore.getState().nodes.find(n => n.id === 'question');
    if (!source) return;
    const nodes = [{ ...source, width: 500, height: 420, position: { x: 0, y: 0 } }];
    useStore.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const id = createSide(source.id, { text: '按使用情境整理笔记。', occurrence: 0 });
    if (!id) return;
    const response = '给笔记补一句当时的问题，例如“下次做访谈时，怎样找到原始记录？”';
    useStore.setState(s => ({ nodes: s.nodes.map(n => n.id !== id ? n : {
      ...n, data: { ...n.data, question: '怎样记录使用情境？', response, responses: [response], responseIndex: 0 },
    }) }));
    createSide(source.id, { text: '把原始材料和自己的问题放在一起', occurrence: 0 });
    const detached = mode === 'independent' && detachSide(id);
    const frame = requestAnimationFrame(() => {
      if (mode === 'dock' || mode === 'passage') showSide(source.id, id, mode);
      if (detached) void flow.fitView({ nodes: [{ id: detached }], maxZoom: 1, padding: .2 });
    });
    return () => { cancelAnimationFrame(frame); resetSideView(); };
  }, [mode, flow]);
  return <>
    <div ref={canvas}><Diagram view="thought" /></div>
    <SideChatPick showButton={false} showSelection canvasRef={canvas} />
  </>;
}

export function ActionsExample() { return <SideExample mode="actions" />; }
export function PickExample() {
  useLayoutEffect(() => {
    const { askInToolbar, askOnSelection, canvasDetail } = useUiStore.getState();
    useUiStore.setState({ askInToolbar: true, askOnSelection: true, canvasDetail: 'full' });
    return () => useUiStore.setState({ askInToolbar, askOnSelection, canvasDetail });
  }, []);
  return <OpenChild selector="[data-canvas-ask]"><CanvasWorkspaceExample /></OpenChild>;
}
export function DockExample() { return <SideExample mode="dock" />; }
export function PopupExample() { return <SideExample mode="passage" />; }
export function ReturnExample() { return <SideExample mode="independent" />; }
export function MenuExample() {
  return <OpenChild selector="[data-node-header-menu]"><ActionsExample /></OpenChild>;
}
