// Inspection code runs in the outer workbench; the graph store lives in the product iframe.
export const graphQueryEvent = 'workbench:graph-objects';
export interface GraphObject {
  id:string;
  kind:'frame' | 'node' | 'edge';
  title:string;
  typeLabel:string;
  cardKey:string;
  parentId?:string;
}
export interface GraphIndex {
  nodes:Map<string,GraphObject>;
  edges:Map<string,GraphObject>;
}
export interface GraphQuery { root:Element; index?:GraphIndex }

const nodeWrapper = '.react-flow__node[data-id]';
const nodeCard = nodeWrapper + ' > [data-type-surface="canvas-geometry"]';
const edge = '[data-graph-edge]';
const port = '.react-flow__handle[data-connection-role][data-connection-side]';
const edgeLabel = '[data-edge-annotation]';
const edgeOrder = '[data-merge-order][data-context-edge-id]';
const arrow = '[data-edge-direction]';
const resize = '[data-frame-node] .react-flow__resize-control';
export const graphObjectSelector = [nodeCard,edge,port,edgeLabel,edgeOrder,arrow,resize,'[data-frame-header]'].join(',');
const layers = '.react-flow,.react-flow__renderer,.react-flow__pane,.react-flow__viewport,.react-flow__nodes,.react-flow__edges,.react-flow__edgelabel-renderer,.react-flow__background';

function graphIndex(root:Element) {
  const detail:GraphQuery = {root};
  root.dispatchEvent(new CustomEvent(graphQueryEvent,{bubbles:true,detail}));
  return detail.index;
}

function cardFor(root:Element,id:string) {
  return root.querySelector('.react-flow__node[data-id="' + CSS.escape(id) + '"] > [data-type-surface="canvas-geometry"]');
}

export function graphObjectKind(element:Element):GraphObject['kind'] | undefined {
  if (element.matches(nodeCard)) return element.hasAttribute('data-frame-node') ? 'frame' : 'node';
  if (element.matches(edge)) return 'edge';
}

export function graphInspectionKey(el:Element):string | undefined {
  if (el.matches(port)) return 'NodeConnectionHandles';
  if (el.matches(edgeLabel + ',' + edgeOrder)) return 'LabelLayer';
  if (el.matches(edge + ',' + arrow)) return 'ThoughtEdgeView';
  if (el.matches('[data-frame-header],' + resize)) return 'FrameNode';
  if (!el.matches(nodeCard)) return;
  if (el.hasAttribute('data-frame-node')) return 'FrameNode';
  if (el.hasAttribute('data-runnable-node')) return 'RunnableNode';
  if (el.hasAttribute('data-node-paradigm')) return 'ParadigmNode';
  if (el.matches('.content-card,.material-markdown,.material-link,.material-file')) return 'ContentNode';
  return 'ThoughtNode';
}

export function graphInspectionTarget(hit:Element):Element | null {
  if (hit.matches(nodeWrapper)) return hit.querySelector(':scope > [data-type-surface="canvas-geometry"]');
  if (hit.matches('.react-flow__edge-path,.react-flow__edge-interaction,.tdag-flow-ov')) return hit.closest(edge);
  if (hit.matches('.react-flow__edge[data-id]')) return hit.querySelector(edge);
  if (hit.matches('[data-frame-border]')) return hit.closest('[data-frame-node]');
  if (hit.matches('.edge-label-content,[data-type-surface="edge-label"]')) return hit.querySelector(edgeLabel);
  if (hit.matches(layers) || hit.closest('.react-flow__background')) {
    return hit.closest('.react-flow')?.querySelector('.react-flow__pane') ?? null;
  }
  return null;
}

export function graphAtCanvasPoint(hit:Element,x:number,y:number):Element | null {
  if (!hit.matches(layers) && !hit.closest('.react-flow__background')) return null;
  const root = hit.closest('.react-flow');
  if (!root) return null;
  // Frame interiors pass pointer events through to edges and nodes. Resolve
  // their visible paint only after the browser found no such foreground hit.
  let front:Element | null = null, z = -Infinity;
  for (const frame of root.querySelectorAll(nodeCard + '[data-frame-node]')) {
    const r = frame.getBoundingClientRect();
    if (x < r.left || y < r.top || x > r.right || y > r.bottom || !frame.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const layer = Number(frame.ownerDocument.defaultView?.getComputedStyle(frame.parentElement!).zIndex) || 0;
    if (layer >= z) { front = frame; z = layer; }
  }
  return front ?? root.querySelector('.react-flow__pane');
}

export function graphInspectionTitle(el:Element):string | undefined {
  if (!el.matches(graphObjectSelector)) return;
  if (el.matches(port)) {
    const sides:Record<string,string> = {top:'上侧',bottom:'下侧',left:'左侧',right:'右侧'};
    return (sides[el.getAttribute('data-connection-side')!] ?? '') +
      (el.getAttribute('data-connection-role') === 'source' ? '输出端口' : '输入端口');
  }
  if (el.matches(edgeLabel)) return '连线标注 · ' + el.textContent!.trim();
  if (el.matches(edgeOrder)) return '上下文合流顺序 · ' + el.getAttribute('data-merge-order');
  if (el.matches(arrow)) return '连线方向箭头';
  if (el.matches(resize)) {
    const direction = ['top','bottom','left','right'].map((side,i) => el.classList.contains(side) ? ['上','下','左','右'][i] : '').join('');
    return '分区' + direction + (el.classList.contains('line') ? '边调整手柄' : '角调整手柄');
  }
  if (el.matches('[data-frame-header]')) return '分区标题栏';
  const root = el.closest('.react-flow');
  if (!root) return;
  const index = graphIndex(root);
  if (el.matches(edge)) return index?.edges.get(el.getAttribute('data-graph-edge')!)?.title;
  return index?.nodes.get(el.parentElement!.getAttribute('data-id')!)?.title;
}

export function graphInspectionParent(element:Element):Element | null {
  const root = element.closest('.react-flow');
  if (!root) return null;
  const pickerOwner = element.getAttribute('data-node-model-picker');
  if (pickerOwner) return cardFor(root,pickerOwner);
  if (element.matches(edgeLabel + ',' + edgeOrder)) {
    const id = element.getAttribute('data-context-edge-id') ?? element.closest('[data-edge-label-for]')?.getAttribute('data-edge-label-for');
    return id ? root.querySelector('[data-graph-edge="' + CSS.escape(id) + '"]') : null;
  }
  if (element.matches(arrow)) return element.closest(edge);
  if (element.matches(port + ',[data-frame-header],' + resize)) return element.closest(nodeCard);
  if (!graphObjectKind(element)) return null;
  const parentId = element.matches(nodeCard) && graphIndex(root)?.nodes.get(element.parentElement!.getAttribute('data-id')!)?.parentId;
  return (parentId && cardFor(root,parentId)) || root.querySelector('.react-flow__pane');
}

export function graphInspectionChildren(parent:Element):Element[] {
  const root = parent.closest('.react-flow');
  if (!root) return [];
  if (graphObjectKind(parent) === 'node') {
    const id = parent.parentElement!.getAttribute('data-id')!;
    return Array.from(root.querySelectorAll('[data-node-model-picker="' + CSS.escape(id) + '"]'));
  }
  if (parent.matches(edge)) {
    const id = CSS.escape(parent.getAttribute('data-graph-edge')!);
    return Array.from(root.querySelectorAll('[data-edge-direction="' + id + '"],[data-context-edge-id="' + id + '"][data-merge-order],[data-edge-label-for="' + id + '"] ' + edgeLabel));
  }
  if (!parent.matches('.react-flow__pane,[data-frame-node]')) return [];
  const index = graphIndex(root);
  const frameId = parent.matches(nodeCard) ? parent.parentElement!.getAttribute('data-id') : null;
  const children = Array.from(root.querySelectorAll(nodeCard)).filter(card => {
    const id = card.parentElement!.getAttribute('data-id')!;
    const parentId = index?.nodes.get(id)?.parentId;
    return (parentId && cardFor(root,parentId) ? parentId : null) === frameId;
  });
  if (!frameId) children.push(...root.querySelectorAll(edge));
  return children;
}
