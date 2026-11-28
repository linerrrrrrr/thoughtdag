import { useEffect } from 'react';
import { canvasLayoutBounds } from '../../src/lib/canvas-layout-preferences';
import type { Rect } from '../../src/lib/frames';
import { set } from '../../src/lib/disk-storage';
import { getNodeNameSource } from '../../src/lib/node-display-name';
import { flushPendingWrites } from '../../src/lib/persistence';
import { confirmDialog, toast, useUiStore } from '../../src/lib/ui-store';
import { recapCamera } from '../../src/lib/recap';
import { useStore } from '../../src/store';
import { projectStorageKey, switchProject, useProjects } from '../../src/store/projects';
import { scenarioGroups, makeScenarioGraph } from './scenario-graph';
import { galleryProjectId } from './scenario-projects';
import { scenarioDrafts } from './scenario-drafts';

function focusScenario(groupId:string, animate:boolean, nodeId?:string) {
  const nodes = useStore.getState().nodes;
  const group = scenarioGroups.find(item => item.id === groupId);
  const members = group && nodes.filter(node => group.nodeIds.includes(node.id));
  const anchor = nodeId ? nodes.find(node => node.id === nodeId) : group &&
    (nodes.find(node => node.id === group.anchorId) ?? members?.[0] ?? nodes.find(node => node.id === group.frameId));
  if ((nodeId || groupId !== 'all') && !anchor) {
    toast('info','这个组合的节点已移除，可以用「还原样例」恢复。');
    return;
  }
  const flow = document.querySelector<HTMLElement>('[data-inspector-product] .react-flow');
  if (!flow || !recapCamera.current) return;
  let bounds = canvasLayoutBounds(group ? nodes.filter(node => group.nodeIds.includes(node.id) || node.id === group.frameId) : nodes);
  if (!bounds) return;
  const fit = (rect:Rect) => Math.min(.96,flow.clientWidth * .90 / rect.width,
    Math.max(100,flow.clientHeight - 138) / rect.height);
  // Show the entire topology whenever readable, and land on a real node when
  // fitting a large group on a narrow screen would reduce everything to glyphs.
  if (anchor && (nodeId || fit(bounds) < .62)) bounds = canvasLayoutBounds([anchor])!;
  const zoom = Math.max(.04,fit(bounds));
  recapCamera.current.setCenter(bounds.x + bounds.width / 2,bounds.y + bounds.height / 2,{
    zoom, duration:animate && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 250 : 0,
  });
  window.dispatchEvent(new CustomEvent('workbench:scenario-focused',{detail:groupId}));
}

export function useScenarioNavigation(active:boolean) {
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let frame = 0;
    let resetPending = false;
    let request = 0;
    const first = scenarioGroups[0].id;
    const locate = async (id:string, nodeId?:string) => {
      const ticket = ++request;
      if (useProjects.getState().activeId !== galleryProjectId) {
        if (!useProjects.getState().projects.some(project => project.id === galleryProjectId)) {
          toast('info','综合样例画布已移除；重新打开「综合画布」即可恢复。'); return;
        }
        await switchProject(galleryProjectId);
        // When the destination contains more nodes the product briefly follows
        // the newest card. Let that scheduled transition start before centering.
        await new Promise(resolve => window.setTimeout(resolve,160));
      }
      if (!disposed && ticket === request && useProjects.getState().activeId === galleryProjectId) focusScenario(id,true,nodeId);
    };
    const focus = (event:Event) => {
      const groupId:unknown = (event as CustomEvent).detail;
      if (typeof groupId === 'string' && (groupId === 'all' || scenarioGroups.some(group => group.id === groupId))) void locate(groupId);
    };
    const focusNode = (event:Event) => {
      const id:unknown = (event as CustomEvent).detail;
      if (typeof id !== 'string') return;
      const group = scenarioGroups.find(group => group.nodeIds.includes(id));
      void locate(group?.id ?? 'all',id);
    };
    let published = '';
    const index = (force:boolean) => {
      if (useProjects.getState().activeId !== galleryProjectId) return;
      const labels = Object.fromEntries(useStore.getState().nodes.filter(node => node.data.stepKind !== 'frame')
        .map(node => [node.id,getNodeNameSource(node.data,'未命名节点')]));
      const signature = JSON.stringify(labels);
      if (force || published !== signature) {
        published = signature;
        window.dispatchEvent(new CustomEvent('workbench:scenario-index',{detail:labels}));
      }
    };
    const read = () => index(true);
    const stopIndex = useStore.subscribe((state,prev) => { if (state.nodes !== prev.nodes) index(false); });
    const reset = async () => {
      if (resetPending) return;
      resetPending = true;
      try {
        const confirmed = await confirmDialog({title:'还原综合样例画布',message:'将综合样例画布的节点、连线和位置还原为预置组合。其他项目会保留。',danger:true,confirmLabel:'还原'});
        if (!confirmed || disposed) return;
        await flushPendingWrites();
        if (disposed) return;
        const graph = makeScenarioGraph();
        await set(projectStorageKey(galleryProjectId),{version:1,state:{...graph,events:[]}});
        const {drafts} = useUiStore.getState();
        const ids = new Set(graph.nodes.map(node => node.id));
        useUiStore.setState({drafts:{...Object.fromEntries(Object.entries(drafts).filter(([key]) =>
          !ids.has(key.slice(key.lastIndexOf(':')+1)))),...scenarioDrafts}});
        // Remount the inner app with the new history, file vault and reader
        // sessions. Other projects and the outer workbench remain available.
        window.location.reload();
      } finally { resetPending = false; }
    };
    const ready = () => {
      if (disposed) return;
      if (!recapCamera.current || !document.querySelector('.react-flow__viewport')) {
        frame = requestAnimationFrame(ready); return;
      }
      const initial = new URLSearchParams(location.search).get('scenario');
      focusScenario(initial === 'all' || scenarioGroups.some(group => group.id === initial) ? initial! : first,false);
      document.documentElement.dataset.scenarioReady = 'true';
      window.dispatchEvent(new CustomEvent('workbench:scenario-ready'));
      read();
    };
    window.addEventListener('workbench:focus-scenario',focus);
    window.addEventListener('workbench:focus-scenario-node',focusNode);
    window.addEventListener('workbench:read-scenario-index',read);
    window.addEventListener('workbench:reset-scenarios',reset);
    frame = requestAnimationFrame(ready);
    return () => {
      disposed = true;
      stopIndex();
      cancelAnimationFrame(frame);
      delete document.documentElement.dataset.scenarioReady;
      window.removeEventListener('workbench:focus-scenario',focus);
      window.removeEventListener('workbench:focus-scenario-node',focusNode);
      window.removeEventListener('workbench:read-scenario-index',read);
      window.removeEventListener('workbench:reset-scenarios',reset);
    };
  },[active]);
}
