import { cards } from '../catalog';
import { components } from '../registered';
import type { AreaAction, AreaItem, AreaRect } from './area-types';
import { dockedPanelAt, dockedPanelSelector, resolveOwners } from './ownership';
import { outlineSelection } from './pick';
import { controlSelector as controls, elementLabel as label, elementType } from './element-info';
import { contentBehindSelection, inspectionBounds, selectionFillRegion, selectionPartKey, selectionPartsSelector } from './selection-surfaces';

const content = 'h1,h2,h3,[role=heading],img,iframe';
const parts = components.flatMap(component => component.selector ? [component.selector] : []);
const candidates = [controls,content,...parts,selectionPartsSelector,dockedPanelSelector,'[data-wb-path],[data-wb-part],[data-model-picker-panel]'].join(',');
const pageShells = new Set(['App','Canvas','LandingPage','WorkspaceSettings']);
const ids = new WeakMap<Element,string>();
let nextId = 0;
function elementId(el:Element) {
  let id = ids.get(el);
  if (!id) { id = 'area-control-' + ++nextId; ids.set(el,id); }
  return id;
}

// A covered control can have a perfectly valid bounding box beneath a menu.
function visibleIn(el:Element, area:AreaRect, shield:Element | null) {
  const doc = el.ownerDocument;
  const {left,right,top,bottom} = inspectionBounds(el);
  if (left < area.left || right > area.right || top < area.top || bottom > area.bottom) return false;
  if (right <= left || bottom <= top || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) return false;
  const dx = Math.min(1,(right-left)/2), dy = Math.min(1,(bottom-top)/2);
  for (const y of [(top+bottom)/2,top+dy,bottom-dy]) {
    for (const x of [(left+right)/2,left+dx,right-dx]) {
      const stack = doc.elementsFromPoint(x,y).filter(hit=>!shield?.contains(hit));
      const front = stack[0];
      if (front && (el.contains(front) || selectionFillRegion(front) === el || el.contains(contentBehindSelection(stack) ?? null))) return true;
    }
  }
  return false;
}

export function collectAreaComponents(doc:Document,area:AreaRect,graphItems:readonly AreaItem[]=[]): AreaItem[] {
  const shield = doc.querySelector('[data-workbench-area-surface]');
  const selectedNodes = new Set(graphItems.filter(item => item.kind === 'node' || item.kind === 'frame').map(item => item.id));
  const hits: AreaItem[] = [];
  for (const el of doc.querySelectorAll(candidates)) {
    if (el.closest('[aria-hidden="true"],[hidden]') || selectionFillRegion(el)) continue;
    const action = el.closest(controls);
    if (action && action !== el) continue; // A button owns its icon and text.
    const node = el.closest<HTMLElement>('.react-flow__node[data-id]');
    const part = node && !action ? parts.find(selector => el.matches(selector)) : undefined;
    if (el.closest('.react-flow__viewport,.react-flow__edgelabel-renderer')) {
      if (!node || node === el || selectedNodes.has(node.dataset.id!) || !(action || part)) continue;
    }
    if (!visibleIn(el,area,shield)) continue;
    const owner = resolveOwners(el)[0];
    const card = owner && !pageShells.has(owner.key) ? cards[owner.key] : undefined;
    const standalone = !!action || el.matches(content);
    // Keep a registered panel and its controls when the whole panel fits.
    // Layout wrappers that only inherit an owner's registration have no row.
    if (!standalone && (!card || owner.element !== el)) continue;
    const kind = elementType(el);
    const namedPart = selectionPartKey(el);
    const name = label(el);
    const title = standalone && !namedPart ? name || card?.title || kind : card!.title;
    const typeLabel = namedPart ? name || kind : owner?.element === el ? card?.title ?? kind : kind;
    const item: AreaItem = {
      id:elementId(el),kind:'component',title,typeLabel,
      description:card?.description ?? (owner ? '位于' + cards[owner.key].title + '中的' + kind + '。' : kind),
      cardKey:owner?.key,element:el,
      dockName:dockedPanelAt(el)?.name,
    };
    if (node) {
      // React Flow unmounts off-screen nodes. Keep a semantic address for
      // the same part or control so it can be found again after a camera jump.
      const matches = (root:Element) => part ? [...root.querySelectorAll(part)] : [...root.querySelectorAll(controls)]
        .filter(candidate => candidate.localName === el.localName && label(candidate) === name);
      const index = matches(node).indexOf(el);
      item.nodeControl = {nodeId:node.dataset.id!, find:root => root.contains(el) ? el : matches(root)[index]};
    }
    hits.push(item);
  }
  return hits;
}

export function focusAreaComponent(item:AreaItem, action:AreaAction): (()=>void) | null {
  const el = item.element;
  if (!el?.isConnected || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) return null;
  if (action === 'locate') el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  return outlineSelection(el);
}
