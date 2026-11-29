import type { ReactFlowInstance } from '@xyflow/react';
import { snapshotEdgeSelectionPaths, intersectingEdgeSelection, type EdgeSelectionPath } from '../../src/lib/canvas-selection';
import { isContentKind } from '../../src/lib/content';
import { frameMembers, isFrameNode, type Rect } from '../../src/lib/frames';
import { getNodeNameSource } from '../../src/lib/node-display-name';
import { recapCamera } from '../../src/lib/recap';
import { useProjects } from '../../src/store/projects';
import { contentBehindSelection } from './selection-surfaces';
import type { ThoughtEdge, ThoughtNode } from '../../src/types';
import { areaClearEvent, areaFocusEvent, areaQueryEvent, type AreaItem, type AreaRect,
  type CanvasAreaFocus, type CanvasAreaQuery } from './area-types';

type Flow = ReactFlowInstance<ThoughtNode, ThoughtEdge>;
type Point = { x: number; y: number };

function nodeItem(node: ThoughtNode, nodes: ThoughtNode[], paradigm: boolean): AreaItem {
  const { data } = node;
  if (isFrameNode(node)) {
    const contents = frameMembers(node, nodes);
    const nested = contents.filter(isFrameNode).length;
    return { id:node.id, kind:'frame', title:data.question || '未命名分区', typeLabel:'画布分区', cardKey:'FrameNode',
      description:`包含 ${contents.length - nested} 个节点${nested ? `和 ${nested} 个子分区` : ''}。` };
  }
  const material = isContentKind(data.stepKind);
  const labels = { file:'文件节点', link:'链接节点', note:'笔记节点', human:'人工步骤', prompt:'提示词步骤',
    python:'Python 脚本', 'notebook-cell':'Notebook 单元格', cli:'CLI 命令' };
  const typeLabel = data.stepKind && data.stepKind !== 'frame' ? labels[data.stepKind] : paradigm ? '编排步骤' : '对话节点';
  const title = getNodeNameSource(data, `未命名${typeLabel}`);
  let description: string;
  if (data.stepKind === 'file') description = data.attachments?.map(file => file.name).join('、') || '用于放置文件材料。';
  else if (data.stepKind === 'link') description = data.linkUrl || '保存网页地址和链接材料。';
  else if (data.stepKind === 'note') description = data.displaySummary || '保存在画布上的笔记，可作为后续对话的材料。';
  else if (paradigm) description = data.instruction || '定义编排中的一步及其执行说明。';
  else if (data.isLoading) description = '正在生成回答。';
  else if (data.generationFailed) description = '本次回答生成失败。';
  else {
    const excerpt = [data.displaySummary, data.response, data.responses?.[data.responseIndex], data.question]
      .map(text => text?.replace(/\s+/g, ' ').trim()).find(text => text && text !== title);
    description = excerpt || (data.response || data.responses?.length ? '已记录回答。' : '尚未记录回答。');
  }
  if (description.length > 120) description = description.slice(0,119).trimEnd() + '…';
  return {id:node.id, kind:'node', title, typeLabel, description, cardKey:material ? 'ContentNode' : paradigm ? 'ParadigmNode' : 'ThoughtNode'};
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
  for (const element of root.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')) {
    const node = byId.get(element.dataset.id ?? '');
    if (!node || node.hidden || node.selectable === false) continue;
    const r = element.getBoundingClientRect();
    if (!r.width || !r.height || r.left < rect.left || r.right > rect.right || r.top < rect.top || r.bottom > rect.bottom) continue;
    if (visibleNode(root,element,r,isFrameNode(node))) items.push({...nodeItem(node,nodes,paradigm), projectId});
  }
  const paths = snapshotEdgeSelectionPaths(root);
  const hits = new Set(intersectingEdgeSelection(paths, { x:rect.left, y:rect.top, width:rect.right-rect.left, height:rect.bottom-rect.top }));
  for (const path of paths) {
    if (!hits.has(path.id) || !visibleRoute(root,path,rect)) continue;
    const edge = flow.getEdge(path.id);
    if (!edge || edge.hidden || edge.selectable === false) continue;
    const source = getNodeNameSource(byId.get(edge.source)?.data ?? {}, edge.source);
    const target = getNodeNameSource(byId.get(edge.target)?.data ?? {}, edge.target);
    const reference = !!edge.data?.isCrossLink;
    const title = edge.data?.label || `${source} → ${target}`;
    items.push({ id:edge.id, kind:'edge', title, typeLabel:reference ? '单节点引用连线' : '续接上文连线',
      description:reference ? `「${target}」引用「${source}」的本轮内容。` : `「${target}」沿用「${source}」的上下文。`, cardKey:'ThoughtEdgeView', projectId });
  }
}

function center(root: HTMLElement, flow: Flow, bounds: Rect) {
  const zoom = Math.max(.04, Math.min(1, root.clientWidth * .82 / Math.max(1,bounds.width),
    root.clientHeight * .75 / Math.max(1,bounds.height)));
  void flow.setCenter(bounds.x + bounds.width/2, bounds.y + bounds.height/2, {zoom});
}

export function installAreaCanvas() {
  let stopFocus: (() => void) | undefined;
  const clear = () => { stopFocus?.(); stopFocus = undefined; };
  const root = () => document.querySelector<HTMLElement>('[data-inspector-product] .react-flow');
  // App registers the actual React Flow instance in its shared camera on initialization.
  const camera = () => recapCamera.current as Flow | null;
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
    const locateEdge = action === 'locate' && !!edge;
    let fittedRoute = false;
    let marked: Element | undefined;
    const mark = () => {
      if (marked?.isConnected && (!locateEdge || fittedRoute)) return;
      const object = canvas.querySelector(selector);
      const element = item.nodeControl && object ? item.nodeControl.find(object) : object;
      if (!element || useProjects.getState().activeId !== item.projectId) return;
      element.setAttribute('data-workbench-area-focused','');
      marked = element;
      const path = locateEdge && element.querySelector<SVGPathElement>('.react-flow__edge-path');
      if (path && !fittedRoute) {
        fittedRoute = true;
        center(canvas,flow,path.getBBox());
      }
    };
    const observer = new MutationObserver(mark);
    observer.observe(canvas, {childList:true, subtree:true});
    stopFocus = () => { observer.disconnect(); marked?.removeAttribute('data-workbench-area-focused'); };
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
    clear(); stopProject();
    window.removeEventListener(areaQueryEvent, query);
    window.removeEventListener(areaFocusEvent, focus);
    window.removeEventListener(areaClearEvent, clear);
  };
}
