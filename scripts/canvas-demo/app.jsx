import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import { VisualCamera } from '../../src/lib/visual-camera';
import App from '../../src/App';
import { bindDocumentLanguage } from '../../src/i18n';
import { initAppearance, useAppearance } from '../../src/lib/appearance';
import { initAppZoom } from '../../src/lib/app-zoom';
import { set } from '../../src/lib/disk-storage';
import { isHtmlFile } from '../../src/lib/html-file';
import { numberCanvasNodes } from '../../src/lib/node-numbers';
import { makeNode } from '../../src/lib/import-chat';
import { previewRulerAppearance } from '../../src/lib/overview-ruler-style';
import { useUiStore } from '../../src/lib/ui-store';
import { bootProjects, projectStorageKey } from '../../src/store/projects';
import { makeScenarioGraph, scenarioGroups } from '../../workbench/page-inspector/scenario-graph';
import { makeWetlands, restoreVisualScene } from '../../src/lib/visual-scene';

if (import.meta.hot) {
  import.meta.hot.on('demo:reload', () => window.parent.location.reload());
  import.meta.hot.on('vite:afterUpdate', () => window.refreshDemo?.());
}

// The inspector has its own street survey fixtures. Keep them out of the
// gallery before creating the demo project, never filter a saved canvas.
function makeDemoGallery(research) {
  const { nodes, edges } = makeScenarioGraph();
  const included = new Set([
    'note-empty', 'file-empty',
    'question-blank', 'question-failed', 'question-api', 'agent-ready',
    'approval-confirm', 'approval-select', 'approval-input', 'approval-editor', 'approval-form', 'approval-history',
  ]);
  const views = {};
  for (const group of scenarioGroups) {
    const ids = group.nodeIds.filter(id => included.has(id));
    const frame = nodes.find(node => node.id === group.frameId);
    const add = (key, x, y, width, height) => {
      const data = research[key];
      const node = makeNode(data.question ?? '', '');
      node.id = 'research-' + key;
      node.position = { x: frame.position.x + x, y: frame.position.y + y };
      Object.assign(node.data, { responses: [], responseIndex: -1, isCollapsed: false, detailLevel: 'full' }, data);
      nodes.push({ ...node, width, height });
      ids.push(node.id);
      included.add(node.id);
    };
    if (group.id === 'material') {
      add('web', 42, 95, 890, 550);
      add('benchmark', 42, 695, 890, 385);
      nodes.find(node => node.id === 'file-empty').position = { x: frame.position.x + 1022, y: frame.position.y + 495 };
    }
    if (group.id === 'documents') {
      add('html', 42, 95, 660, 630);
      add('results', 762, 95, 660, 630);
      add('composition', 42, 780, 660, 455);
      add('strategies', 762, 780, 660, 455);
    }
    if (!ids.length) continue;
    views[group.title] = ids;
    included.add(group.frameId);
  }
  return {
    nodes: nodes.filter(node => included.has(node.id)),
    edges: edges.filter(edge => included.has(edge.source) && included.has(edge.target)),
    views,
  };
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
  const { scene, files, canvasName, savedScene } = await window.demoInput;
  const guide = import.meta.env.DEV && scene?.chapterDemo
    ? (await import('./chapters/guide.jsx')).chapterGuide(scene.chapterDemo) : null;
  initAppearance();
  initAppZoom();
  bindDocumentLanguage();
  const restored = savedScene && await restoreVisualScene(savedScene, files);
  const conversation = !restored && scene === 'conversation' ? await import('./conversation') : null;
  const graph = restored?.state ?? conversation?.conversationGraph() ?? (scene === 'gallery'
    ? makeDemoGallery(files.research)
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
  const conversationControls = conversation?.openConversationSide();
  const ui = useUiStore.getState();
  ui.setTutorialOpen(false);
  ui.setReleaseNotesOpen(false);
  if (typeof scene === 'string') ui.setCanvasDetail('full');
  ui.setPanelOpen(false);
  if (window.previewCases?.length) {
    ui.setVisualPreview({ section: 'visual' });
  }

  const views = { ...(restored?.views ?? graph.views) };
  const html = graph.nodes.filter(n => n.data.stepKind === 'file' && n.data.attachments?.some(isHtmlFile));
  const web = graph.nodes.filter(n => n.data.stepKind === 'link' && n.data.linkSnapshotHtml);
  if (html.length) views.HTML ??= html.map(n => n.id);
  if (web.length) views['网页快照'] ??= web.map(n => n.id);
  const ready = (focus, flow) => window.demoReady({
    focus, light: value => useAppearance.getState().setLighting(value, { persist: false }),
    visible: id => { const node = flow.getNode(id); return node && !node.hidden; },
    ruler: previewRulerAppearance,
    ...conversationControls?.(focus, flow),
    ...guide?.controls(focus, flow),
  }, views);
  const initialViewport = conversation && window.demoInput.sideChats ? { x: 0, y: 0, zoom: 1 } : restored?.viewport;
  createRoot(document.getElementById('root'), { onUncaughtError: window.demoError }).render(
    <ReactFlowProvider fitView={!initialViewport}>
      <App initialViewport={initialViewport} />
      <VisualCamera ready={ready} />
      {guide && <guide.View />}
    </ReactFlowProvider>,
  );
}

start().catch(window.demoError);
