import type { ReactFlowInstance } from '@xyflow/react';
import { snapshotEdgeSelectionPaths, intersectingEdgeSelection, type EdgeSelectionPath } from '../../src/lib/canvas-selection';
import { frameMembers, isFrameNode, type Rect } from '../../src/lib/frames';
import { getNodeNameSource } from '../../src/lib/node-display-name';
import { edgeRelation, referenceRangeHandle } from '../../src/lib/graph';
import { recapCamera } from '../../src/lib/recap';
import { useProjects } from '../../src/store/projects';
import { contentBehindSelection } from './selection-surfaces';
import { outlineSelection } from './pick';
import type { ThoughtEdge, ThoughtNode } from '../../src/types';
import { graphInspectionTarget, type GraphObject } from './graph-ownership';
import { graphIdentities, provideGraphIdentities } from './graph-model';
import { areaClearEvent, areaFocusEvent, areaQueryEvent, type AreaItem, type AreaRect,
  type CanvasAreaFocus, type CanvasAreaQuery } from './area-types';

type Flow = ReactFlowInstance<ThoughtNode, ThoughtEdge>;
type Point = { x: number; y: number };

function nodeItem(node: ThoughtNode, nodes: ThoughtNode[], object:GraphObject, paradigm:boolean): AreaItem {
  if (object.kind === 'frame') {
    const contents = frameMembers(node,nodes);
    const nested = contents.filter(isFrameNode).length;
    return {...object,description:`包含 ${contents.length - nested} 个节点${nested ? `和 ${nested} 个子分区` : ''}。`};
  }
  const { data } = node;
  let description: string;
  if (data.stepKind === 'file') description = data.attachments?.map(file => file.name).join('、') || '用于放置文件材料。';
  else if (data.stepKind === 'link') description = data.linkUrl || '保存网页地址和链接材料。';
  else if (data.stepKind === 'markdown') description = data.displaySummary || '画布上的 Markdown 文本，可作为后续对话的材料。';
  else if (paradigm) description = data.instruction || '定义编排中的一步及其执行说明。';
  else if (data.isLoading) description = '正在生成回答。';
  else if (data.generationFailed) description = '本次回答生成失败。';
  else {
    const excerpt = [data.displaySummary, data.response, data.responses?.[data.responseIndex], data.question]
      .map(text => text?.replace(/\s+/g, ' ').trim()).find(text => text && text !== getNodeNameSource(data,''));
    description = excerpt || (data.response || data.responses?.length ? '已记录回答。' : '尚未记录回答。');
  }
  if (description.length > 120) description = description.slice(0,119).trimEnd() + '…';
  return {...object,description};
}

function canvasTarget(root: Element, x: number, y: number): Element | null {
  const stack = document.elementsFromPoint(x, y).filter(element => !element.closest('[data-workbench-area-surface]'));
  const top = contentBehindSelection(stack);
  if (!top || !root.contains(top) || !top.closest('.react-flow__pane, .react-flow__viewport') ||
      top.closest('[role="dialog"], [role="menu"]')) return null;
  return top;
}

function visibleNode(root: Element, element: Element, rect: DOMRect, frame: boolean): boolean {
  const inset = Math.min(2, rect.width / 4, rect.height / 4);
  const points = [[rect.x + rect.width/2, rect.y + rect.height/2], [rect.left + inset, rect.top + inset],
    [rect.right - inset, rect.top + inset], [rect.left + inset, rect.bottom - inset], [rect.right - inset, rect.bottom - inset]];
  return points.some(([x,y]) => {
    const top = canvasTarget(root,x,y);
    return top && (element.contains(top) || frame && !top.closest('.react-flow__node'));
  });
}

function visibleRoute(root: Element, { points }: EdgeSelectionPath, rect: AreaRect): boolean {
  const inside = ({x,y}: Point) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  const visible = ({x,y}: Point) => {
    const top = canvasTarget(root,x,y);
    const node = top?.closest('.react-flow__node');
    return !!top && (!node || !!node.querySelector('[data-frame-node]'));
  };
  // Include crossings of narrow rectangles falling entirely between two route samples.
  return points.some((a, index) => {
    if (inside(a) && visible(a)) return true;
    const b = points[index + 1];
    if (!b || inside(a) && inside(b)) return false;
    for (const [axis, boundary] of [['x',rect.left], ['x',rect.right], ['y',rect.top], ['y',rect.bottom]] as const) {
      if (a[axis] === b[axis] || (a[axis] < boundary) === (b[axis] < boundary)) continue;
      const t = (boundary - a[axis]) / (b[axis] - a[axis]);
      const p = {x:a.x + t * (b.x - a.x), y:a.y + t * (b.y - a.y), [axis]:boundary};
      if (inside(p) && visible(p)) return true;
    }
    return false;
  });
}

function collect(root: HTMLElement, flow: Flow, {rect,items}: CanvasAreaQuery, projectId: string) {
  const nodes = flow.getNodes();
  const byId = new Map(nodes.map(node => [node.id,node]));
  const paradigm = useProjects.getState().projects.find(project => project.id === projectId)?.kind === 'paradigm';
  const index = graphIdentities(nodes,flow.getEdges(),paradigm);
  for (const element of root.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')) {
    const node = byId.get(element.dataset.id ?? '');
    if (!node || node.hidden) continue;
    const r = element.getBoundingClientRect();
    if (!r.width || !r.height || r.left < rect.left || r.right > rect.right || r.top < rect.top || r.bottom > rect.bottom) continue;
    const object = index.nodes.get(node.id)!;
    if (visibleNode(root,element,r,isFrameNode(node))) items.push({...nodeItem(node,nodes,object,paradigm),
      parentTitle:object.parentId && root.querySelector('.react-flow__node[data-id="' + CSS.escape(object.parentId) + '"]') ? index.nodes.get(object.parentId)?.title : '画布',projectId});
  }
  const paths = snapshotEdgeSelectionPaths(root);
  const hits = new Set(intersectingEdgeSelection(paths, { x:rect.left, y:rect.top, width:rect.right-rect.left, height:rect.bottom-rect.top }));
  for (const path of paths) {
    if (!hits.has(path.id) || !visibleRoute(root,path,rect)) continue;
    const edge = flow.getEdge(path.id);
    if (!edge || edge.hidden) continue;
    const source = getNodeNameSource(byId.get(edge.source)?.data ?? {}, edge.source);
    const target = getNodeNameSource(byId.get(edge.target)?.data ?? {}, edge.target);
    const description = {
      bidirectional: `「${source}」和「${target}」互为上下游，共享上游上下文。`,
      association: `「${source}」与「${target}」仅在画布上关联。`,
      reference: referenceRangeHandle(edge, byId.get(edge.target)) ? `「${target}」引用「${source}」的选定内容。`
        : `「${target}」引用「${source}」自身的内容。`,
      continue: `「${target}」沿用「${source}」的上下文。`,
    }[edgeRelation(edge)];
    items.push({ ...index.edges.get(edge.id)!, parentTitle:'画布',
      description, projectId });
  }
}

function center(root: HTMLElement, flow: Flow, bounds: Rect) {
  const zoom = Math.max(.04, Math.min(1, root.clientWidth * .82 / Math.max(1,bounds.width),
    root.clientHeight * .75 / Math.max(1,bounds.height)));
  void flow.setCenter(bounds.x + bounds.width/2, bounds.y + bounds.height/2, {zoom});
}

export function installAreaCanvas() {
  let stopFocus: (() => void) | undefined;
  const clear = () => {
    const stop = stopFocus;
    stopFocus = undefined;
    stop?.();
  };
  const root = () => document.querySelector<HTMLElement>('[data-inspector-product] .react-flow');
  // App registers the actual React Flow instance in its shared camera on initialization.
  const camera = () => recapCamera.current as Flow | null;
  const stopGraph = provideGraphIdentities(window,element => {
    const flow = camera();
    if (!flow || element !== root()) return;
    const p = useProjects.getState();
    return {nodes:flow.getNodes(),edges:flow.getEdges(),paradigm:p.projects.find(item => item.id === p.activeId)?.kind === 'paradigm'};
  });
  const query = (event: Event) => {
    const project = useProjects.getState(), canvas = root(), flow = camera();
    if (canvas && flow && project.activeId && !project.switching) {
      const detail = (event as CustomEvent<CanvasAreaQuery>).detail;
      detail.projectId = project.activeId;
      collect(canvas, flow, detail, project.activeId);
    }
  };
  const focus = (event: Event) => {
    const detail = (event as CustomEvent<CanvasAreaFocus>).detail;
    const {item,action} = detail;
    const project = useProjects.getState(), canvas = root(), flow = camera();
    clear();
    if (!canvas || !flow || project.switching || project.activeId !== item.projectId) return;
    const objectId = item.nodeControl?.nodeId ?? item.id;
    const edge = item.kind === 'edge' ? flow.getEdge(item.id) : undefined;
    const node = item.kind === 'edge' ? undefined : flow.getNode(objectId);
    if ((!edge && !node) || node?.hidden || edge?.hidden) return;
    const selector = `.react-flow__${edge ? 'edge' : 'node'}[data-id="${CSS.escape(objectId)}"]`;
    const mountedNode = canvas.querySelector(selector);
    if (item.nodeControl && mountedNode && !item.nodeControl.find(mountedNode)) return;
    if (detail.action === 'inspect') {
      const target = () => {
        const wrapper = canvas.querySelector(selector);
        return wrapper && (item.nodeControl ? item.nodeControl.find(wrapper) : graphInspectionTarget(wrapper));
      };
      const current = target();
      detail.found = true;
      if (current) { detail.onTarget(current); return; }
      // React Flow can virtualize the original DOM between selection and inspection.
      let resolved:Element | null = null;
      const observer = new MutationObserver(() => {
        resolved = target() ?? null;
        if (resolved) clear();
      });
      const timeout = window.setTimeout(clear,2000);
      stopFocus = () => {
        observer.disconnect();
        window.clearTimeout(timeout);
        detail.onTarget(resolved);
      };
      observer.observe(canvas,{childList:true,subtree:true});
      center(canvas,flow,flow.getNodesBounds(edge ? [edge.source,edge.target] : [objectId]));
      return;
    }
    const locateEdge = action === 'locate' && !!edge;
    let fittedRoute = false;
    let marked: Element | undefined;
    let removeOutline: (() => void) | undefined;
    const mark = () => {
      if (marked?.isConnected && (!locateEdge || fittedRoute)) return;
      const object = canvas.querySelector(selector);
      const element = item.nodeControl && object ? item.nodeControl.find(object) : object;
      if (!element || useProjects.getState().activeId !== item.projectId) return;
      element.setAttribute('data-workbench-area-focused','');
      marked = element;
      // Outline in viewport pixels, including at the full-canvas overview zoom.
      if (!edge) {
        removeOutline?.();
        removeOutline = outlineSelection(element);
      }
      const path = locateEdge && element.querySelector<SVGPathElement>('.react-flow__edge-path');
      if (path && !fittedRoute) {
        fittedRoute = true;
        center(canvas,flow,path.getBBox());
      }
    };
    const observer = new MutationObserver(mark);
    observer.observe(canvas, {childList:true, subtree:true});
    stopFocus = () => {
      observer.disconnect();
      removeOutline?.();
      marked?.removeAttribute('data-workbench-area-focused');
    };
    detail.found = true;
    mark();
    // An off-screen edge remounts when its endpoints are brought back into view.
    if (action === 'locate' && !fittedRoute) center(canvas,flow,flow.getNodesBounds(edge ? [edge.source,edge.target] : [objectId]));
  };
  const stopProject = useProjects.subscribe((state,previous) => {
    if (state.activeId !== previous.activeId || state.switching) clear();
  });
  window.addEventListener(areaQueryEvent, query);
  window.addEventListener(areaFocusEvent, focus);
  window.addEventListener(areaClearEvent, clear);
  return () => {
    clear(); stopProject(); stopGraph();
    window.removeEventListener(areaQueryEvent, query);
    window.removeEventListener(areaFocusEvent, focus);
    window.removeEventListener(areaClearEvent, clear);
  };
}
