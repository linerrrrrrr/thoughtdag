import { use, useEffect, useState } from 'react';
import { sampleCanvasFileHost } from '../../.storybook/canvas-files.fixture';
import { preserveInstanceFocus } from '../../.storybook/offline-preview';
import App from '../../src/App';
import { appSettings } from '../../src/lib/disk-storage';
import { showFilePanel } from '../../src/lib/canvas-files';
import { setModelsCache, type ModelData } from '../../src/lib/use-models';
import { useUiStore } from '../../src/lib/ui-store';
import { initialModel, models } from '../examples/picker-models';
import { installAreaCanvas } from './area-canvas';
import { installDemoConnections } from './demo-connections';
import { installLocalModelService } from './local-model-service';
import { restoreScenarioDrafts } from './scenario-drafts';
import { prepareScenarioProjects, type PageScene } from './scenario-projects';
import { useScenarioNavigation } from './scenario-navigation';
import { scenarioGroups } from './scenario-groups';
import { inspectableTarget, inspectionHierarchy, directInspectionChildren } from './ownership';
import { hitAtDocumentPoint } from './pick';

export type { PageScene } from './scenario-projects';
const catalog: ModelData = {models,default:initialModel,runtimes:{codex:{installed:true}},agentsPending:false};

export function ProductPage({ scene, openFiles = false }: { scene: PageScene; openFiles?: boolean }) {
  const files = use(sampleCanvasFileHost());
  const [readyScene, setReadyScene] = useState<PageScene>();
  const [error,setError] = useState('');
  useEffect(preserveInstanceFocus,[]);
  useEffect(() => {
    setModelsCache(catalog);
    const removeDemo = installDemoConnections(catalog, files);
    const removeLocal = installLocalModelService(catalog);
    useUiStore.setState({drafts:restoreScenarioDrafts()});
    const stopDrafts = useUiStore.subscribe((state,previous) => {
      if (previous.drafts !== state.drafts) appSettings.setItem('workbench.scenarioDrafts',JSON.stringify(state.drafts));
    });
    return () => { stopDrafts(); removeLocal(); removeDemo(); };
  },[files]);
  useEffect(() => {
    let active = true;
    void prepareScenarioProjects(scene).then(() => {
      if (!active) return;
      appSettings.setItem('thoughtdag.tutorialDone','1');
      if (!appSettings.getItem('thoughtdag.lastDraftModelBySource')) {
        appSettings.setItem('thoughtdag.lastDraftModelBySource',JSON.stringify({'agent/Codex':initialModel}));
      }
      if (!useUiStore.getState().selectedModel) useUiStore.getState().setSelectedModel(initialModel);
      if (appSettings.getItem('thoughtdag.agentEffort') === null) useUiStore.getState().setAgentEffort('max');
      useUiStore.setState({tutorialOpen:false});
      useUiStore.getState().setApiKeyModalOpen(scene === 'settings','general');
      if (openFiles && files) showFilePanel();
      setReadyScene(scene);
    }).catch((cause:unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; };
  },[scene,openFiles,files]);
  useScenarioNavigation(scene === 'canvas' && readyScene === scene);
  useEffect(() => {
    if (readyScene !== scene) return;
    const root = document.documentElement;
    root.dataset.wbPageScene = scene;
    if (new URLSearchParams(location.search).get('wb-ownership-audit') === '1')
      Object.assign(window,{__workbenchOwnership:{inspectableTarget,inspectionHierarchy,directInspectionChildren,hitAtDocumentPoint,scenarioGroups}});
    return () => {
      delete root.dataset.wbPageScene;
      Reflect.deleteProperty(window,'__workbenchOwnership');
    };
  },[scene,readyScene]);
  useEffect(() => {
    if (readyScene === scene) return installAreaCanvas();
  }, [readyScene, scene]);
  if (error) return <p role="alert">样例画布未能打开。{error}</p>;
  if (openFiles && !files) return <p className="wb-empty" role="status" data-file-host-unavailable>画布文件需要本机文件服务。运行 <code>npm run storybook</code> 后，可在此样例中整理文件并打开磁盘目录。</p>;
  return readyScene === scene
    ? <div data-inspector-product={scene} style={{position:'fixed',inset:0}}><App /></div>
    : null;
}
