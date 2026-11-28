import { useEffect, useState } from 'react';
import App from '../../src/App';
import { appSettings, set as saveSampleValue } from '../../src/lib/disk-storage';
import { setModelsCache, type ModelData } from '../../src/lib/use-models';
import { useUiStore } from '../../src/lib/ui-store';
import { useStore } from '../../src/store';
import { projectStorageKey, useProjects } from '../../src/store/projects';
import { makeExampleGraph } from '../examples/content/fixtures';
import { createPreviewAgentBridge } from '../examples/controls/fixtures';
import { initialModel, models } from '../examples/picker-models';

export type PageScene = 'home' | 'canvas' | 'settings';
const catalog: ModelData = { models, default: initialModel, runtimes: { codex: { installed: true } }, agentsPending: false };
const sampleAnswer = '这是本地演示回答。可以点开这张节点卡，查看问题、回答和相关操作。';

function installDemoConnections() {
  const previousAgent = window.desktopAgents;
  const previousFetch = window.fetch;
  const bridge = createPreviewAgentBridge();
  let listener: Parameters<DesktopAgentsBridge['onEvent']>[0] | undefined;
  const timers = new Map<string, number>();
  bridge.onEvent = callback => { listener = callback; };
  bridge.run = async () => {
    const runId = crypto.randomUUID();
    timers.set(runId, window.setTimeout(() => {
      timers.delete(runId);
      listener?.({ runId, event: { type: 'run_end', text: sampleAnswer } });
    }, 250));
    return runId;
  };
  bridge.abort = async runId => {
    window.clearTimeout(timers.get(runId));
    timers.delete(runId);
    listener?.({ runId, event: { type: 'run_end', how: 'abort' } });
    return true;
  };
  window.desktopAgents = bridge;
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin === location.origin && url.pathname === '/api/models') return Promise.resolve(Response.json(catalog));
    if (url.origin === location.origin && url.pathname === '/api/stream') {
      return Promise.resolve(new Response('data: ' + JSON.stringify({ text: sampleAnswer }) + '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } }));
    }
    return previousFetch(input, init);
  };
  return () => {
    for (const timer of timers.values()) window.clearTimeout(timer);
    window.desktopAgents = previousAgent;
    window.fetch = previousFetch;
  };
}

export function ProductPage({ scene }: { scene: PageScene }) {
  const [readyScene, setReadyScene] = useState<PageScene>();
  useEffect(installDemoConnections, []);
  useEffect(() => {
    let active = true;
    const now = Date.now();
    const project = { activeId: 'workbench', projects: [
      { id: 'workbench', name: '街区观察', createdAt: now, updatedAt: now },
    ] };
    useStore.persist.setOptions({ name: projectStorageKey(project.activeId) });
    void Promise.all([useStore.persist.rehydrate(), saveSampleValue('thoughtdag:projects', project)]).then(() => {
      if (!active) return;
      const graph = scene === 'home' ? { nodes: [], edges: [] } : makeExampleGraph();
      graph.nodes.forEach((node, index) => { node.position = { x: index * 610, y: index % 2 * 170 }; });
      useStore.setState({
        ...graph, events: [], selectedNodeId: null, selectedNodeIds: [],
        history: [graph], historyIndex: 0,
      });
      useProjects.setState(project);
      appSettings.setItem('thoughtdag.tutorialDone', '1');
      appSettings.setItem('thoughtdag.lastDraftModelBySource', JSON.stringify({ 'agent/Codex': initialModel }));
      setModelsCache(catalog);
      useUiStore.setState({ selectedModel: initialModel, agentEffort: 'max', tutorialOpen: false });
      useUiStore.getState().setApiKeyModalOpen(scene === 'settings', 'general');
      setReadyScene(scene);
    });
    return () => { active = false; };
  }, [scene]);
  return readyScene === scene
    ? <div data-inspector-product={scene} style={{ position: 'fixed', inset: 0 }}><App /></div>
    : null;
}
