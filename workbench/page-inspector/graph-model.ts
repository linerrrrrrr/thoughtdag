import { isContentKind } from '../../src/lib/content';
import { frameContains, frameMembers, isFrameNode, nodeRect } from '../../src/lib/frames';
import { getNodeNameSource } from '../../src/lib/node-display-name';
import { edgeRelation } from '../../src/lib/graph';
import { isRunnableKind, type ThoughtEdge, type ThoughtNode } from '../../src/types';
import { graphQueryEvent, type GraphIndex, type GraphObject, type GraphQuery } from './graph-ownership';

function nodeIdentity(node: ThoughtNode, paradigm:boolean):GraphObject {
  const { data } = node;
  if (isFrameNode(node)) {
    return {id:node.id,kind:'frame',typeLabel:'画布分区',title:'画布分区 · ' + (data.question || '未命名'),cardKey:'FrameNode'};
  }
  const labels = { file:'文件节点', link:'链接节点', markdown:'Markdown 节点', human:'人工步骤', prompt:'提示词步骤',
    python:'Python 脚本', 'notebook-cell':'Notebook 单元格', cli:'CLI 命令' };
  const typeLabel = data.stepKind && data.stepKind !== 'frame' ? labels[data.stepKind] : paradigm ? '编排步骤' : '问答节点';
  const title = typeLabel + ' · ' + getNodeNameSource(data,'未命名');
  const cardKey = isRunnableKind(data.stepKind) ? 'RunnableNode' : isContentKind(data.stepKind) ? 'ContentNode' : paradigm ? 'ParadigmNode' : 'ThoughtNode';
  return {id:node.id,kind:'node',typeLabel,title,cardKey};
}

function repeatedNames(objects:Iterable<GraphObject>) {
  const groups = new Map<string,GraphObject[]>();
  for (const object of objects) {
    const group = groups.get(object.title) ?? [];
    group.push(object);
    groups.set(object.title,group);
  }
  return [...groups.values()].filter(group => group.length > 1);
}

function distinguishPositions(group:GraphObject[], nodes:Map<string,ThoughtNode>) {
  const items = group.map(object => ({object, ...nodes.get(object.id)!.position}));
  const uniqueX = new Set(items.map(item => item.x)), uniqueY = new Set(items.map(item => item.y));
  const byColumn = uniqueX.size === items.length && (uniqueY.size < items.length ||
    Math.max(...uniqueX) - Math.min(...uniqueX) >= Math.max(...uniqueY) - Math.min(...uniqueY));
  const direction = byColumn ? '从左数' : uniqueY.size === items.length ? '从上数' : '逐行从左数';
  items.sort((a,b) => (byColumn ? a.x - b.x : a.y - b.y || a.x - b.x) || a.object.id.localeCompare(b.object.id));
  for (let start = 0; start < items.length;) {
    const first = items[start];
    let end = start + 1;
    while (end < items.length && items[end].x === first.x && items[end].y === first.y) end++;
    for (let i = start; i < end; i++) {
      const location = [];
      if (end - start < items.length) location.push(direction + '第 ' + (start + 1) + ' 个');
      if (end - start > 1) location.push('同位置序号 ' + (i - start + 1));
      items[i].object.title += '（' + location.join('，') + '）';
    }
    start = end;
  }
}

export function graphIdentities(nodes:ThoughtNode[], edges:ThoughtEdge[], paradigm:boolean):GraphIndex {
  const index:GraphIndex = {nodes:new Map(nodes.filter(node => !node.hidden).map(node => [node.id,nodeIdentity(node,paradigm)])),edges:new Map()};
  const frames = nodes.filter(node => !node.hidden && isFrameNode(node));
  const parents = new Map<string,ThoughtNode[]>();
  for (const frame of frames) {
    for (const member of frameMembers(frame,nodes)) {
      const list = parents.get(member.id) ?? [];
      list.push(frame);
      parents.set(member.id,list);
    }
  }
  for (const [id,candidates] of parents) {
    const innermost = candidates.filter(outer => !candidates.some(inner => frameContains(nodeRect(outer),nodeRect(inner))));
    const object = index.nodes.get(id);
    if (object && innermost.length === 1) object.parentId = innermost[0].id;
  }
  const byId = new Map(nodes.map(node => [node.id,node]));
  for (const group of repeatedNames(index.nodes.values())) distinguishPositions(group,byId);
  const endpoints = new Map<string,string>();
  for (const edge of edges) {
    if (edge.hidden) continue;
    const relation = edgeRelation(edge);
    const typeLabel = { association:'纯视觉连线', bidirectional:'双向连线', reference:'单节点引用连线', continue:'续接上文连线' }[relation];
    const route = [edge.source,edge.target].map(id => {
      const node = index.nodes.get(id);
      return node ? node.title.slice(node.typeLabel.length + ' · '.length) : id;
    }).join(relation === 'association' ? ' · ' : relation === 'bidirectional' ? ' ↔ ' : ' → ');
    const name = edge.data?.label?.trim() || route;
    if (name !== route) endpoints.set(edge.id,route);
    index.edges.set(edge.id,{id:edge.id,kind:'edge',typeLabel,title:typeLabel + ' · ' + name,cardKey:'ThoughtEdgeView'});
  }
  for (const group of repeatedNames(index.edges.values())) {
    for (const object of group) {
      const route = endpoints.get(object.id);
      if (route) object.title += '（' + route + '）';
    }
  }
  for (const group of repeatedNames(index.edges.values())) {
    group.sort((a,b) => a.id.localeCompare(b.id)).forEach((object,i) => { object.title += '（同名同端点连线 ' + (i+1) + '）'; });
  }
  return index;
}

export function provideGraphIdentities(host:EventTarget, read:(root:Element) =>
  {nodes:ThoughtNode[]; edges:ThoughtEdge[]; paradigm:boolean} | undefined) {
  let cached:GraphIndex | undefined;
  let cachedRoot:Element | undefined;
  function query(event:Event) {
    const {detail} = event as CustomEvent<GraphQuery>;
    if (detail.index) return;
    if (!cached || cachedRoot !== detail.root) {
      const graph = read(detail.root);
      if (!graph) return;
      cached = graphIdentities(graph.nodes, graph.edges, graph.paradigm);
      cachedRoot = detail.root;
      queueMicrotask(() => { cached = undefined; cachedRoot = undefined; });
    }
    detail.index = cached;
  }
  host.addEventListener(graphQueryEvent, query);
  return () => host.removeEventListener(graphQueryEvent, query);
}
