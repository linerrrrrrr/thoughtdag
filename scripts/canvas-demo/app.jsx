import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import { VisualCamera } from '../../src/lib/visual-camera';
import App from '../../src/App';
import { bindDocumentLanguage } from '../../src/i18n';
import { initAppearance, useAppearance } from '../../src/lib/appearance';
import { initAppZoom } from '../../src/lib/app-zoom';
import { set } from '../../src/lib/disk-storage';
import { numberCanvasNodes } from '../../src/lib/node-numbers';
import { useUiStore } from '../../src/lib/ui-store';
import { bootProjects, projectStorageKey } from '../../src/store/projects';
import { makeScenarioGraph, scenarioGroups } from '../../workbench/page-inspector/scenario-graph';
import { makeWetlands, restoreVisualScene } from '../../src/lib/visual-scene';

if (import.meta.hot) {
  import.meta.hot.on('demo:reload', () => window.parent.location.reload());
  import.meta.hot.on('vite:afterUpdate', () => window.refreshDemo?.());
}

async function start() {
  if (window.frameElement?.hasAttribute('data-visual-frame')) {
    const owner = window.frameElement.overview ?? window.frameElement.preview;
    try {
      const { startVisualFrame } = await import('../../src/lib/visual-start');
      await startVisualFrame(window.demoInput.files);
    } catch { owner?.fail(); }
    return;
  }
  const { scene, files, canvasName, savedScene } = window.demoInput;
  initAppearance();
  initAppZoom();
  bindDocumentLanguage();
  const restored = savedScene && await restoreVisualScene(savedScene, files);
  const graph = restored?.state ?? (scene === 'gallery'
    ? { ...makeScenarioGraph(), views: Object.fromEntries(scenarioGroups.map(g => [g.title, g.nodeIds])) }
    : scene === 'wetlands' ? await makeWetlands(files) : scene);

  const id = 'canvas-demo';
  const now = Date.now();
  await set('thoughtdag:projects', {
    projects: [{ id, name: canvasName, createdAt: now, updatedAt: now }], folders: [], activeId: id,
  });
  await set(projectStorageKey(id), { version: 1, state: restored?.state ?? {
    ...numberCanvasNodes(graph.nodes), edges: graph.edges, events: [],
  } });
  await bootProjects();
  const ui = useUiStore.getState();
  ui.setTutorialOpen(false);
  ui.setReleaseNotesOpen(false);
  if (typeof scene === 'string') ui.setCanvasDetail('full');
  ui.setPanelOpen(false);
  if (window.previewCases?.length) {
    ui.setVisualPreview({ section: 'visual' });
  }

  const ready = focus => window.demoReady({
    focus, light: value => useAppearance.getState().setLighting(value, { persist: false }),
  }, restored?.views ?? graph.views);
  createRoot(document.getElementById('root'), { onUncaughtError: window.demoError }).render(
    <ReactFlowProvider fitView={!restored?.viewport}>
      <App initialViewport={restored?.viewport} />
      <VisualCamera ready={ready} />
    </ReactFlowProvider>,
  );
}

start().catch(window.demoError);
