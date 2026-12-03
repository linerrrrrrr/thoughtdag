import { components } from '../registered';
import type { AreaAction, AreaItem, AreaRect } from './area-types';
import { availableForInspection, dockedPanelAt, inspectableTarget, inspectionPath } from './ownership';
import { hitAtDocumentPoint, outlineSelection } from './pick';
import { boundsInPreview, controlSelector as controls, elementTitle, elementType } from './element-info';
import { contentBehindSelection, inspectionBounds, selectionFillRegion } from './selection-surfaces';
import { graphObjectKind } from './graph-ownership';
import { renderedChildren, renderedParent } from './semantic-parts';

const parts = components.flatMap(component => component.selector ? [component.selector] : []);
const ids = new WeakMap<Element,string>();
let nextId = 0;
function elementId(el:Element) {
  let id = ids.get(el);
  if (!id) { id = 'area-control-' + ++nextId; ids.set(el,id); }
  return id;
}

// A covered control can have a perfectly valid bounding box beneath a menu.
function visibleIn(doc:Document, el:Element, box:DOMRect, shield:Element | null) {
  const {left,right,top,bottom} = box;
  const dx = Math.min(1,(right-left)/2), dy = Math.min(1,(bottom-top)/2);
  for (const y of [(top+bottom)/2,top+dy,bottom-dy]) {
    for (const x of [(left+right)/2,left+dx,right-dx]) {
      const hit = hitAtDocumentPoint(doc,x,y,shield ?? undefined);
      if (!hit) continue;
      if (el.contains(hit) || inspectableTarget(hit) === el) return true;
      // Range handles share a pane with the painted marquee. A visible edge
      // also makes its marquee visible when graph content covers the center.
      if (el.hasAttribute('data-selection-region') &&
        hit.closest('[data-selection-region-grips]')?.parentElement === el.parentElement) return true;
      if (hit.ownerDocument !== el.ownerDocument || hit.getRootNode() !== el.getRootNode()) {
        for (let parent = renderedParent(hit); parent; parent = renderedParent(parent)) if (el === parent) return true;
      }
      if (selectionFillRegion(hit)) {
        const stack = doc.elementsFromPoint(x,y).filter(item => !shield?.contains(item));
        if (el.contains(contentBehindSelection(stack) ?? null)) return true;
      }
    }
  }
  return false;
}

export function collectAreaComponents(doc:Document,area:AreaRect): AreaItem[] {
  const shield = doc.querySelector('[data-workbench-area-surface]');
  const hits: AreaItem[] = [];
  const pending = [doc.documentElement as Element];
  while (pending.length) {
    const el = pending.pop()!;
    if (el.matches('style,script,link,template,defs,[hidden],[data-workbench-outline],[data-workbench-pick-surface],[data-workbench-area-surface]')) continue;
    const contents = renderedChildren(el);
    for (let i=contents.length-1;i>=0;i--) pending.push(contents[i]);
    if (graphObjectKind(el) || selectionFillRegion(el)) continue; // Graph queries already own whole instances.
    const box = boundsInPreview(el,doc,inspectionBounds(el));
    if (box.width <= 0 || box.height <= 0 || box.left < area.left || box.right > area.right || box.top < area.top || box.bottom > area.bottom) continue;
    if (!availableForInspection(el) || inspectableTarget(el) !== el) continue;
    const action = el.closest(controls);
    const node = el.closest<HTMLElement>('.react-flow__node[data-id]');
    if (!visibleIn(doc,el,box,shield)) continue;
    const path = inspectionPath(el);
    const owner = path.filter(level => level.key).at(-1);
    const item: AreaItem = {
      id:elementId(el),kind:'component',title:path[path.length - 1].title,typeLabel:elementType(el),
      parentTitle:path.at(-2)?.title,
      cardKey:owner?.key,element:el,
      dockName:dockedPanelAt(el)?.name,
    };
    if (node) {
      // React Flow unmounts off-screen nodes. Keep a semantic address for
      // the same part or control so it can be found again after a camera jump.
      const part = !action && parts.find(selector => el.matches(selector));
      const name = elementTitle(el);
      const matches = (root:Element) => part ? [...root.querySelectorAll(part)] :
        [...root.getElementsByTagName(el.localName)].filter(candidate => elementType(candidate) === item.typeLabel && elementTitle(candidate) === name);
      const index = matches(node).indexOf(el);
      item.nodeControl = {nodeId:node.dataset.id!, find:root => root.contains(el) ? el : matches(root)[index]};
    }
    hits.push(item);
  }
  return hits;
}

export function focusAreaComponent(item:AreaItem, action:AreaAction): (()=>void) | null {
  const el = item.element;
  if (!el?.isConnected || !availableForInspection(el)) return null;
  if (action === 'locate') el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  return outlineSelection(el);
}
