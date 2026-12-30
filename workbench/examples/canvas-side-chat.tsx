import { useLayoutEffect, useRef } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useStore } from '../../src/store';
import { useUiStore } from '../../src/lib/ui-store';
import { createSide, detachSide } from '../../src/lib/side-chat';
import { SideChatPick } from '../../src/components/side-chat/SideChatSelection';
import { CardStudioHost } from '../../src/components/side-chat/SideChatSlot';
import { resetSideView, showSide, useSideView } from '../../src/components/side-chat/side-chat-view';
import { encodeBytes } from '../../src/lib/attachment-vault';
import docxUrl from './content/field-note.docx?url';
import { Diagram } from './canvas-fixture';
import { CanvasWorkspaceExample } from './canvas-parts';
import { OpenChild } from './content/fixtures';

type State = 'actions' | 'dock' | 'passage' | 'independent' | 'card' | 'studio';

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
    const controller = new AbortController();
    if (mode === 'card' || mode === 'studio') {
      void fetch(docxUrl, { signal: controller.signal }).then(async result => {
        if (!result.ok) throw new Error(result.statusText);
        const bytes = new Uint8Array(await result.arrayBuffer());
        if (controller.signal.aborted) return;
        const file = { id: 'walking-card', name: '街区观察记录.docx', cardThreadId: id,
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          addedAt: '2025-06-01T10:00:00Z', size: bytes.length, content: encodeBytes(bytes) };
        useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === source.id
          ? { ...node, data: { ...node.data, sideCards: [file] } } : node) }));
        const panel = { owner: source.id, mode: 'dock' as const, card: file.id };
        useSideView.setState({ view: mode === 'card' ? panel :
          { owner: source.id, mode: 'dock', current: id, studio: file.id, returnTo: panel } });
      }).catch(error => { if (!controller.signal.aborted) throw error; });
    }
    const frame = requestAnimationFrame(() => {
      if (mode === 'dock' || mode === 'passage') showSide(source.id, id, mode);
      if (detached) void flow.fitView({ nodes: [{ id: detached }], maxZoom: 1, padding: .2 });
    });
    return () => { controller.abort(); cancelAnimationFrame(frame); resetSideView(); };
  }, [mode, flow]);
  return <>
    <div ref={canvas}><Diagram view="thought" /></div>
    {(mode === 'card' || mode === 'studio') && <CardStudioHost />}
    <SideChatPick showButton={false} showSelection canvasRef={canvas} />
  </>;
}

export function ActionsExample() { return <SideExample mode="actions" />; }
export function CardExample() { return <SideExample mode="card" />; }
export function StudioExample() { return <SideExample mode="studio" />; }
export function PickExample() {
  useLayoutEffect(() => {
    const { askInToolbar, askOnSelection, canvasDetail } = useUiStore.getState();
    useUiStore.setState({ askInToolbar: true, askOnSelection: true, canvasDetail: 'full' });
    return () => useUiStore.setState({ askInToolbar, askOnSelection, canvasDetail });
  }, []);
  return <OpenChild selector="[data-canvas-ask]"><CanvasWorkspaceExample /></OpenChild>;
}
export function DockExample() { return <SideExample mode="dock" />; }
export function BranchExample() {
  return <OpenChild selector="[data-side-use]"><DockExample /></OpenChild>;
}
export function PopupExample() { return <SideExample mode="passage" />; }
export function ReturnExample() { return <SideExample mode="independent" />; }
export function MenuExample() {
  return <OpenChild selector="[data-node-header-menu]"><ActionsExample /></OpenChild>;
}
