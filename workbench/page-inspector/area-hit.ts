import { areaPointerEvent } from './area-gesture';
import type { AreaItem } from './area-types';
import { boundsInPreview } from './element-info';
import { inspectableTarget } from './ownership';
import { hitAtDocumentPoint, observeInspectionDocuments } from './pick';
import { selectionFillRegion } from './selection-surfaces';
import { renderedParent } from './semantic-parts';

type AreaHit = {item:AreaItem;overviewNode?:AreaItem};

export function attachAreaHover(doc:Document, items:AreaItem[], onHover:(item:AreaItem | null,overviewNode?:AreaItem)=>void) {
  const win = doc.defaultView;
  if (!win || !items.length) return () => {};
  const byElement = new WeakMap<Element,AreaItem>();
  const nodes = new Map<string,AreaItem>();
  const edges = new Map<string,AreaItem>();
  const controls = new Map<string,AreaItem[]>();
  const frames = new Set<HTMLIFrameElement>();
  const shadows = new Set<ShadowRoot>();
  for (const item of items) {
    if (item.kind === 'edge') edges.set(item.id,item);
    if (item.kind === 'node' || item.kind === 'frame') nodes.set(item.id,item);
    if (item.nodeControl) {
      const id = item.nodeControl.nodeId;
      const group = controls.get(id);
      if (group) group.push(item); else controls.set(id,[item]);
    }
    if (!item.element) continue;
    byElement.set(item.element,item);
    // Events inside embedded documents and scroll events in shadow trees
    // do not bubble to the page's document.
    for (let el:Element | null = item.element; el;) {
      if (el.localName === 'iframe') frames.add(el as HTMLIFrameElement);
      const root = el.getRootNode();
      if ('host' in root) {
        shadows.add(root as ShadowRoot);
        el = (root as ShadowRoot).host;
      } else {
        el = el.ownerDocument === doc ? null : el.ownerDocument.defaultView?.frameElement ?? null;
      }
    }
  }

  const nodeSelector = '.react-flow__node[data-id]';
  const remounted = new WeakMap<Element,WeakMap<Element,AreaItem>>();
  const changes = new MutationObserver(records => {
    for (const {target} of records) {
      if (target.nodeType !== Node.ELEMENT_NODE) continue;
      const node = (target as Element).closest(nodeSelector);
      if (node) remounted.delete(node);
    }
  });
  if (controls.size && doc.body) changes.observe(doc.body,{childList:true,subtree:true});
  function remountedControls(node:Element) {
    const known = remounted.get(node);
    if (known) return known;
    // Virtualized nodes can return with fresh elements for the same controls.
    // Resolve once per mount, refreshing when React replaces its children.
    const index = new WeakMap<Element,AreaItem>();
    for (const item of controls.get(node.getAttribute('data-id')!) ?? []) {
      if (item.element?.isConnected) continue;
      const current = item.nodeControl!.find(node);
      if (current) index.set(current,item);
    }
    remounted.set(node,index);
    return index;
  }
  function match(hit:Element | null):AreaHit | null {
    if (!hit) return null;
    const target = inspectableTarget(hit);
    const node = target.closest(nodeSelector);
    const remapped = node && remountedControls(node);
    for (let el:Element | null = target; el; el = renderedParent(el)) {
      const component = byElement.get(el) ?? remapped?.get(el);
      if (component) {
        const owner = component.nodeControl && el.closest('[data-node-overview-surface]')
          ? nodes.get(component.nodeControl.nodeId) : undefined;
        return {item:component,overviewNode:owner};
      }
      const edgeId = el.getAttribute('data-graph-edge') ?? el.getAttribute('data-edge-label-for') ??
        el.getAttribute('data-context-edge-id') ?? el.getAttribute('data-edge-direction');
      const edge = edgeId && edges.get(edgeId);
      if (edge) return {item:edge};
      if (el.matches(nodeSelector)) {
        const object = nodes.get(el.getAttribute('data-id')!);
        if (object) return {item:object};
      }
    }
    return null;
  }

  let hovered:AreaHit | null = null;
  let point:{x:number;y:number} | null = null;
  let animation = 0;
  const notify = (hit:AreaHit | null) => {
    if (hit?.item === hovered?.item && hit?.overviewNode === hovered?.overviewNode) return;
    hovered = hit;
    onHover(hit?.item ?? null,hit?.overviewNode);
  };
  const schedule = () => {
    if (!point || animation) return;
    animation = win.requestAnimationFrame(() => {
      animation = 0;
      if (!point) return;
      const {x,y} = point;
      const hit = hitAtDocumentPoint(doc,x,y);
      // A translucent product selection can cover selected nodes and edges.
      const behind = hit && selectionFillRegion(hit) && match(hitAtDocumentPoint(doc,x,y,undefined,true));
      notify(behind || match(hit));
    });
  };
  const leave = () => {
    win.cancelAnimationFrame(animation);
    animation = 0;
    point = null;
    notify(null);
  };
  const pointer = (event:PointerEvent, current:Document) => {
    if (event.type === 'pointerdown' || event.buttons || event.pointerType === 'touch') { leave(); return; }
    point = boundsInPreview(current.documentElement,doc,new DOMRect(event.clientX,event.clientY,0,0));
    schedule();
  };
  const captured = (event:Event) => pointer((event as CustomEvent<PointerEvent>).detail,doc);
  doc.addEventListener(areaPointerEvent,captured);
  const stop = observeInspectionDocuments(doc, current => {
    const events = new AbortController();
    const options = {capture:true,passive:true,signal:events.signal};
    const host = current.defaultView!;
    const move = (event:PointerEvent) => pointer(event,current);
    host.addEventListener('pointermove',move,options);
    host.addEventListener('pointerdown',leave,options);
    host.addEventListener('pointercancel',leave,options);
    host.addEventListener('blur',leave,options);
    current.documentElement.addEventListener('pointerleave',leave,{signal:events.signal});
    host.addEventListener('scroll',schedule,options);
    host.addEventListener('resize',schedule,options);
    for (const shadow of shadows) if (shadow.ownerDocument === current) shadow.addEventListener('scroll',schedule,options);
    return () => events.abort();
  },frames);
  return () => {
    stop();
    changes.disconnect();
    win.cancelAnimationFrame(animation);
    doc.removeEventListener(areaPointerEvent,captured);
  };
}
