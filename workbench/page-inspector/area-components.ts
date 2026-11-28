import { cards } from '../catalog';
import type { AreaItem, AreaRect } from './area-types';
import { resolveOwners } from './ownership';
import { outlineSelection } from './pick';

const controls = 'button,a[href],input:not([type=hidden]),textarea,select,summary,[contenteditable=true],[role=button],[role=switch],[role=checkbox],[role=radio],[role=tab],[role=option],[role^=menuitem]';
const content = 'h1,h2,h3,[role=heading],img,iframe';
const candidates = [controls,content,'[data-wb-path],[data-wb-part],[data-model-picker-panel]'].join(',');
const pageShells = new Set(['App','Canvas','LandingPage','WorkspaceSettings']);
const ids = new WeakMap<Element,string>();
let nextId = 0;
function elementId(el:Element) {
  let id = ids.get(el);
  if (!id) { id = 'area-control-' + ++nextId; ids.set(el,id); }
  return id;
}

function label(el:Element) {
  const doc = el.ownerDocument;
  const labelledBy = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>doc.getElementById(id)?.textContent).join(' ').trim();
  const text = labelledBy || el.getAttribute('aria-label') || el.getAttribute('data-tooltip') ||
    el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder') ||
    el.querySelector('.draft-source-option-name > :first-child')?.textContent ||
    (el as HTMLInputElement).labels?.[0]?.textContent || (el as HTMLElement).innerText;
  return text?.replace(/\s+/g,' ').trim().slice(0,80) ?? '';
}

function elementType(el:Element) {
  const role = el.getAttribute('role') ?? el.localName;
  switch (role) {
    case 'a': return '链接';
    case 'input': return el.getAttribute('type') === 'checkbox' ? '复选框' : '输入框';
    case 'textarea': return '文本输入框';
    case 'select': return '下拉选择器';
    case 'switch': return '开关';
    case 'checkbox': return '复选框';
    case 'radio': return '单选按钮';
    case 'tab': return '标签页';
    case 'option': return '选项';
    case 'menuitem': case 'menuitemcheckbox': case 'menuitemradio': return '菜单项';
    case 'button': return '按钮';
    case 'summary': return '展开按钮';
    case 'img': return '图片';
    case 'iframe': return '嵌入文档';
    case 'h1': case 'h2': case 'h3': case 'heading': return '标题';
    default: return el.matches('[contenteditable=true]') ? '编辑区' : '界面组件';
  }
}

// A covered control can have a perfectly valid bounding box beneath a menu.
function visibleIn(el:Element, area:AreaRect, shield:Element | null) {
  const doc = el.ownerDocument;
  const {left,right,top,bottom} = el.getBoundingClientRect();
  if (left < area.left || right > area.right || top < area.top || bottom > area.bottom) return false;
  if (right <= left || bottom <= top || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) return false;
  const dx = Math.min(1,(right-left)/2), dy = Math.min(1,(bottom-top)/2);
  for (const y of [(top+bottom)/2,top+dy,bottom-dy]) {
    for (const x of [(left+right)/2,left+dx,right-dx]) {
      const front = doc.elementsFromPoint(x,y).find(hit=>!shield?.contains(hit));
      if (front && el.contains(front)) return true;
    }
  }
  return false;
}

export function collectAreaComponents(doc:Document,area:AreaRect,graphItems:readonly AreaItem[]=[]): AreaItem[] {
  const shield = doc.querySelector('[data-workbench-area-surface]');
  const selectedNodes = new Set(graphItems.filter(item => item.kind === 'node' || item.kind === 'frame').map(item => item.id));
  const hits: AreaItem[] = [];
  for (const el of doc.querySelectorAll(candidates)) {
    if (el.closest('[aria-hidden="true"],[hidden]')) continue;
    const action = el.closest(controls);
    if (action && action !== el) continue; // A button owns its icon and text.
    const node = el.closest<HTMLElement>('.react-flow__node[data-id]');
    if (el.closest('.react-flow__viewport,.react-flow__edgelabel-renderer')) {
      if (!node || node === el || selectedNodes.has(node.dataset.id!) || !action) continue;
    }
    if (!visibleIn(el,area,shield)) continue;
    const owner = resolveOwners(el)[0];
    const card = owner && !pageShells.has(owner.key) ? cards[owner.key] : undefined;
    const standalone = !!action || el.matches(content);
    // Keep a registered panel and its controls when the whole panel fits.
    // Layout wrappers that only inherit an owner's registration have no row.
    if (!standalone && (!card || owner.element !== el)) continue;
    const kind = elementType(el);
    const title = standalone ? label(el) || card?.title || kind : card!.title;
    const item: AreaItem = {
      id:elementId(el),kind:'component',title,typeLabel:owner?.element === el ? card?.title ?? kind : kind,
      description:card?.description ?? (owner ? '位于' + cards[owner.key].title + '中的' + kind + '。' : kind),
      cardKey:owner?.key,element:el,
    };
    if (node && action) {
      // React Flow unmounts off-screen nodes. Keep a semantic address for
      // this particular control so it can be found again after a camera jump.
      const name = label(el);
      const matches = (root:Element) => [...root.querySelectorAll(controls)]
        .filter(candidate => candidate.localName === el.localName && label(candidate) === name);
      const index = matches(node).indexOf(el);
      item.nodeControl = {nodeId:node.dataset.id!, find:root => root.contains(el) ? el : matches(root)[index]};
    }
    hits.push(item);
  }
  return hits;
}

export function focusAreaComponent(item:AreaItem): (()=>void) | null {
  const el = item.element;
  if (!el?.isConnected || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) return null;
  el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  return outlineSelection(el);
}
