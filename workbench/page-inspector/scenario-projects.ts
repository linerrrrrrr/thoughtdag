import { appSettings, get, set } from '../../src/lib/disk-storage';
import { numberCanvasNodes } from '../../src/lib/node-numbers';
import type { PersistedState } from '../../src/store/types';
import { bootProjects, projectStorageKey, switchProject, useProjects, type ProjectFolder, type ProjectMeta } from '../../src/store/projects';
import { makeRouteAssociation, makeScenarioGraph, makeWorkflowGraph, scenarioGroups } from './scenario-graph';

export type PageScene = 'home' | 'canvas' | 'settings' | 'template' | 'run';
export const galleryProjectId = 'wb-scenario-canvas';
const projectIds = { canvas:galleryProjectId, home:'wb-scenario-home', template:'wb-scenario-template', run:'wb-scenario-run' };
const names = { canvas:'节点组合全景', home:'首页演练', template:'调查流程 · 范式模板', run:'调查流程 · 运行实例' };
type Sample = keyof typeof projectIds;
type Index = {projects:ProjectMeta[];folders?:ProjectFolder[];activeId:string};
const indexKey = 'thoughtdag:projects';
const approvalsInstalled = 'workbench.scenario.approvals-installed';
const routeAssociationInstalled = 'workbench.scenario.route-association-installed';

// Install each new sample once so later edits and deletions survive reopening.
async function upgradeGallery() {
  const addApprovals = !appSettings.getItem(approvalsInstalled);
  const addRoute = !appSettings.getItem(routeAssociationInstalled);
  if (!addApprovals && !addRoute) return;
  const key = projectStorageKey(galleryProjectId);
  type Envelope = {version:number;state:PersistedState};
  const saved = await get<Envelope | string>(key);
  if (!saved) return;
  const record:Envelope = typeof saved === 'string' ? JSON.parse(saved) : saved;
  let state = record.state;
  const group = addApprovals && scenarioGroups.find(item => item.id === 'approvals');
  if (group) {
    const ids = new Set([group.frameId,...group.nodeIds]);
    if (!state.nodes.some(node => ids.has(node.id))) {
      const seed = makeScenarioGraph();
      const added = seed.nodes.filter(node => ids.has(node.id));
      const numbered = numberCanvasNodes([...state.nodes,...added],state.lastNodeNumber,state.nodes);
      const edges = [...state.edges,...seed.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))];
      state = {...state,...numbered,edges};
    }
  }
  if (addRoute) {
    const route = makeRouteAssociation();
    const hasEndpoints = [route.source,route.target].every(id => state.nodes.some(node => node.id === id));
    const exists = state.edges.some(edge => edge.id === route.id
      || (edge.source === route.source && edge.target === route.target)
      || (edge.source === route.target && edge.target === route.source));
    if (hasEndpoints && !exists) state = {...state,edges:[...state.edges,route]};
  }
  if (state !== record.state) await set(key,{...record,state});
  if (group) appSettings.setItem(approvalsInstalled,'1');
  if (addRoute) appSettings.setItem(routeAssociationInstalled,'1');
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
    if (type === 'canvas') {
      appSettings.setItem(routeAssociationInstalled,'1');
      if (scenarioGroups.some(group => group.id === 'approvals')) appSettings.setItem(approvalsInstalled,'1');
    }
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
