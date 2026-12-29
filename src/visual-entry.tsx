import { createRoot } from 'react-dom/client';
import { ReactFlowProvider, type ReactFlowInstance } from '@xyflow/react';
import { OverviewCamera, VisualCamera } from './lib/visual-camera';
import App from './App';
import { bindDocumentLanguage } from './i18n';
import { initAppearance } from './lib/appearance';
import { previewSettings } from './lib/visual-settings';
import { initAppZoom } from './lib/app-zoom';
import { set } from './lib/disk-storage';
import { rulerDisplay } from './lib/overview-ruler';
import { numberCanvasNodes } from './lib/node-numbers';
import { useUiStore } from './lib/ui-store';
import { useStore } from './store';
import { bootProjects, projectStorageKey } from './store/projects';
import { installVisualReplay, playExample, selectReplaySource } from './lib/visual-replay';
import { makeWetlands, restoreVisualScene, visualDocuments } from './lib/visual-scene';
import { isOverviewViewer } from './lib/viewer-mode';
import type { PreviewFrame } from './lib/visual-frame';

export async function renderOverviewCanvas(owner: NonNullable<PreviewFrame['overview']>, files: Record<string, string>) {
  if (!isOverviewViewer) throw new Error('Overview requires a read-only frame');
  initAppearance();
  initAppZoom();
  bindDocumentLanguage();
  // This realm has no active project. Only the copied graph participates
  // in rendering, with no queue, project switch, replay or editing session.
  const { graph, center } = owner.scene;
  const snapshot = structuredClone({
    graph: { nodes: graph.nodes, edges: graph.edges, lastNodeNumber: graph.lastNodeNumber, officePreviews: graph.officePreviews },
    center,
  });
  const { state, viewport } = await restoreVisualScene(snapshot, files);
  if (!state.nodes.some(node => !node.hidden && !node.data.sideChatMember)) throw new Error('No visible overview nodes');
  useStore.setState({
    nodes: state.nodes.map(node => ({
      ...node, selected: false, draggable: false, connectable: false,
      data: {
        ...node.data, isLoading: false, isEditing: false, isEditingResponse: false,
        questionEditor: undefined, responseEditor: undefined, initialDraftText: undefined,
      },
    })),
    edges: state.edges.map(edge => ({ ...edge, selected: false, reconnectable: false })),
    lastNodeNumber: state.lastNodeNumber, history: [], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [],
  });
  useUiStore.setState({ tutorialOpen: false, releaseNotesOpen: false, panelOpen: false });
  createRoot(document.getElementById('root')!, { onUncaughtError: owner.fail }).render(
    <ReactFlowProvider>
      <App initialViewport={viewport ?? { x: 0, y: 0, zoom: 1 }} />
      <OverviewCamera owner={owner} />
    </ReactFlowProvider>,
  );
}

export async function renderVisualCanvas(owner: NonNullable<PreviewFrame['preview']>, files: Record<string, string>) {
  initAppearance();
  initAppZoom();
  bindDocumentLanguage();
  let selected = owner.sample;
  installVisualReplay(() => selected);
  const saved = await owner.load();
  const restored = saved && await restoreVisualScene(saved, files);
  const graph = restored?.state ?? await makeWetlands({ pdf: files.pdf });
  const id = 'visual-preview', now = Date.now();
  await set('thoughtdag:projects', { projects: [{
    id, name: owner.lang === 'zh' ? '视觉对比 · 模拟画布' : 'Visual preview', createdAt: now, updatedAt: now,
  }], folders: [], activeId: id });
  await set(projectStorageKey(id), { version: 1, state: restored?.state ?? {
    ...numberCanvasNodes(graph.nodes), edges: graph.edges, events: [],
  } });
  await bootProjects();
  const ui = useUiStore.getState();
  ui.setTutorialOpen(false);
  ui.setReleaseNotesOpen(false);
  ui.setPanelOpen(false);
  previewSettings(owner.style, owner.theme);
  let busyNode: string | undefined;
  let rulerNode: string | undefined;
  const initialViewport = restored?.viewport;
  const onReady = (fit: (ids?: string[]) => void, flow: ReactFlowInstance) => {
    owner.ready({
      documents: visualDocuments(useStore.getState().nodes).map(({ id, label, name }) => ({
        label, name, focus: () => fit([id]),
      })),
      focus(view) {
        if (view === 'all') return fit();
        const nodes = useStore.getState().nodes;
        if (view === 'chat') {
          const chat = nodes.find(n => n.id === 'chat') ?? nodes.find(n => !n.data.stepKind);
          if (chat) fit([chat.id]);
          return;
        }
        if (view === 'documents') fit(nodes.filter(n => n.data.stepKind === 'file').map(n => n.id));
      },
      focusRuler(panel, target = 'all') {
        // Re-evaluate after a replay or an edit. Only explicit navigation moves the saved camera.
        const targets = useStore.getState().nodes.filter(n => !n.hidden && !n.data.archived && flow.getNode(n.id) &&
          rulerDisplay(n.data).visible.some(m => target === 'all' || (target === 'highlight' ? !m.chapter : m.chapter?.kind === 'chapter')));
        if (!targets.length) return false;
        const next = (targets.findIndex(n => n.id === rulerNode) + 1) % targets.length;
        rulerNode = targets[next].id;
        const bounds = flow.getNodesBounds([rulerNode]);
        const left = panel.left >= innerWidth - panel.right ? 0 : panel.right;
        const space = Math.max(200, left ? innerWidth - left : panel.left);
        const zoom = Math.min(1.55, (space - 80) / (bounds.width + 84), (innerHeight - 144) / Math.min(920, bounds.height));
        const scale = Math.max(.25, zoom);
        void flow.setViewport({
          zoom: scale,
          x: left + space / 2 - (bounds.x + bounds.width / 2 + 36) * scale,
          y: Math.max(80, (innerHeight - bounds.height * scale) / 2) - bounds.y * scale,
        }, { duration: 220 });
        return true;
      },
      appearance: previewSettings,
      sample(next, source) {
        selected = next;
        selectReplaySource(source);
      },
      async play(kind, sample) {
        try {
          await playExample(kind, sample, nodeId => { busyNode = nodeId; });
        } finally { busyNode = undefined; }
      },
      stop() { if (busyNode) useStore.getState().stopGeneration(busyNode); },
    });
  };
  createRoot(document.getElementById('root')!, { onUncaughtError: owner.fail }).render(
    <ReactFlowProvider fitView={!initialViewport}>
      <App initialViewport={initialViewport} />
      <VisualCamera ready={onReady} />
    </ReactFlowProvider>,
  );
}
