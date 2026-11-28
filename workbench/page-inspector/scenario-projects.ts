import { appSettings, get, set } from '../../src/lib/disk-storage';
import { numberCanvasNodes } from '../../src/lib/node-numbers';
import type { PersistedState } from '../../src/store/types';
import { bootProjects, projectStorageKey, switchProject, useProjects, type ProjectFolder, type ProjectMeta } from '../../src/store/projects';
import { makeScenarioGraph, makeWorkflowGraph, scenarioGroups } from './scenario-graph';

export type PageScene = 'home' | 'canvas' | 'settings' | 'template' | 'run';
export const galleryProjectId = 'wb-scenario-canvas';
const projectIds = { canvas:galleryProjectId, home:'wb-scenario-home', template:'wb-scenario-template', run:'wb-scenario-run' };
const names = { canvas:'节点组合全景', home:'首页演练', template:'调查流程 · 范式模板', run:'调查流程 · 运行实例' };
type Sample = keyof typeof projectIds;
type Index = {projects:ProjectMeta[];folders?:ProjectFolder[];activeId:string};
const indexKey = 'thoughtdag:projects';
const approvalsInstalled = 'workbench.scenario.approvals-installed';

// Early sessions predate the approvals group. Append only this group once,
// preserving changes and intentional deletions in every existing example.
async function upgradeGallery() {
  if (appSettings.getItem(approvalsInstalled)) return;
  const key = projectStorageKey(galleryProjectId);
  type Envelope = {version:number;state:PersistedState};
  const saved = await get<Envelope | string>(key);
  if (!saved) return;
  const record:Envelope = typeof saved === 'string' ? JSON.parse(saved) : saved;
  const group = scenarioGroups.find(item => item.id === 'approvals');
  if (!group) return;
  const ids = new Set([group.frameId,...group.nodeIds]);
  // A session seeded by a newer build can already have partial edits here.
  if (!record.state.nodes.some(node => ids.has(node.id))) {
    const seed = makeScenarioGraph();
    const added = seed.nodes.filter(node => ids.has(node.id));
    const numbered = numberCanvasNodes([...record.state.nodes,...added],record.state.lastNodeNumber,record.state.nodes);
    const edges = [...record.state.edges,...seed.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))];
    await set(key,{...record,state:{...record.state,...numbered,edges}});
  }
  appSettings.setItem(approvalsInstalled,'1');
}

export async function prepareScenarioProjects(scene: PageScene) {
  const current = await get<Index>(indexKey);
  const sample: Sample = scene === 'settings' ? 'canvas' : scene;
  const activeId = projectIds[sample];
  const projects = [...(current?.projects ?? [])];
  const now = Date.now();
  for (const type of Object.keys(projectIds) as Sample[]) {
    const id = projectIds[type];
    // Keep project switches, names and edits made through the real library.
    // Recreate a deleted built-in project only when visiting its own scene.
    if (projects.some(p => p.id === id) || (current && type !== sample)) continue;
    const graph = type === 'canvas' ? makeScenarioGraph() : type === 'home' ? {nodes:[],edges:[]} : makeWorkflowGraph(type);
    await set(projectStorageKey(id),{version:1,state:{...graph,events:[]}});
    if (type === 'canvas' && scenarioGroups.some(group => group.id === 'approvals')) appSettings.setItem(approvalsInstalled,'1');
    projects.push({id,name:names[type],createdAt:now,updatedAt:now,kind:type === 'template' ? 'paradigm' : 'chat',
      ...(type === 'run' ? {instantiatedFrom:{name:names.template,at:new Date(now).toISOString()}} : {})});
  }
  if (projects.some(project => project.id === galleryProjectId)) await upgradeGallery();
  await set(indexKey,{projects,folders:current?.folders ?? [],activeId});
  await bootProjects();
  if (useProjects.getState().activeId !== activeId) {
    useProjects.setState({projects,folders:current?.folders ?? []});
    await switchProject(activeId);
  }
}
