import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, LocateFixed, PanelRightClose, Scan } from 'lucide-react';
import { attachAreaGesture } from './area-gesture';
import { attachAreaHover } from './area-hit';
import { collectAreaComponents, focusAreaComponent } from './area-components';
import { availableForInspection } from './ownership';
import { CopyNameButton } from './CopyNameButton';
import { areaClearEvent, areaFocusEvent, areaQueryEvent, type AreaAction, type AreaItem, type CanvasAreaFocus, type CanvasAreaQuery } from './area-types';

const sections = {node:'节点',edge:'连线',frame:'分区',component:'界面组件'} as const;
const itemKey = (item:AreaItem) => [item.projectId ?? '',item.kind,item.id].join(':');
type Hover = {item:AreaItem;source:'preview' | 'list';overviewNode?:AreaItem};
export type AreaResultSelection = {item:AreaItem;trigger:HTMLButtonElement};

interface Props {
  doc: Document;
  drawing: boolean;
  open: boolean;
  expanded?: AreaItem;
  children: ReactNode;
  inspect: (element:Element,result:AreaResultSelection)=>void;
  closeDetails: (restoreFocus?:boolean)=>void;
  setOpen: (open:boolean)=>void;
  exit: ()=>void;
}

export function AreaInspection({doc,drawing,open,expanded,children,inspect,closeDetails,setOpen,exit}:Props) {
  const [items,setItems] = useState<AreaItem[] | null>(null);
  const [focused,setFocused] = useState<AreaItem | null>(null);
  const [hover,setHover] = useState<Hover | null>(null);
  const activeHover = useRef<Hover | null>(null);
  const pending = useRef<AreaItem | null>(null);
  const [message,setMessage] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const removeOutline = useRef<(() => void) | null>(null);
  const updateHover = useCallback((next:Hover | null) => {
    // Pointer events can cross the iframe boundary before React renders the row.
    activeHover.current = next;
    setHover(next);
  },[]);
  const clearHighlight = useCallback(() => {
    removeOutline.current?.();
    removeOutline.current = null;
    doc.defaultView?.dispatchEvent(new Event(areaClearEvent));
  },[doc]);

  const resetHighlight = useCallback(() => {
    pending.current = null;
    clearHighlight();
    updateHover(null);
    setFocused(null);
  },[clearHighlight,updateHover]);

  useEffect(() => () => {
    pending.current = null;
    clearHighlight();
  },[clearHighlight]);
  function dismiss() {
    const hadPending = !!pending.current;
    resetHighlight();
    if (expanded) closeDetails();
    else if (!hadPending) exit();
  }
  const escapePreview = useEffectEvent(dismiss);
  const clearExpanded = useEffectEvent(() => { if (expanded) closeDetails(false); });
  useEffect(() => {
    if (!drawing) return;
    return attachAreaGesture(doc,rect => {
      clearExpanded();
      resetHighlight();
      const detail: CanvasAreaQuery = {rect,items:[]};
      doc.defaultView?.dispatchEvent(new CustomEvent(areaQueryEvent,{detail}));
      const components = collectAreaComponents(doc,rect);
      for (const item of components) if (item.nodeControl) item.projectId = detail.projectId;
      setItems([...detail.items,...components]);
      setMessage('');
      setOpen(true);
      if (scroller.current) scroller.current.scrollTop = 0;
    },escapePreview);
  },[doc,drawing,resetHighlight,setOpen]);

  function highlightItem(item:AreaItem, action:AreaAction) {
    clearHighlight();
    if (item.kind === 'component' && !item.nodeControl) {
      removeOutline.current = focusAreaComponent(item,action);
      return !!removeOutline.current;
    }
    const detail: CanvasAreaFocus = {item,action,found:false};
    doc.defaultView?.dispatchEvent(new CustomEvent(areaFocusEvent,{detail}));
    return detail.found;
  }

  function hoverItem(item:AreaItem | null, source:Hover['source'], overviewNode?:AreaItem) {
    const previous = activeHover.current;
    if (pending.current || (!item && previous?.source !== source)) return;
    if (item && highlightItem(item,'highlight')) {
      updateHover({item,source,overviewNode});
      return;
    }
    updateHover(null);
    // Leaving the pinned item keeps any in-progress locate operation intact.
    if (!item && previous?.item === focused) return;
    if (focused) highlightItem(focused,'highlight'); else clearHighlight();
  }

  const previewHover = useEffectEvent((item:AreaItem | null,overviewNode?:AreaItem) => hoverItem(item,'preview',overviewNode));
  useEffect(() => {
    if (open && items?.length) {
      return attachAreaHover(doc,items,previewHover);
    }
  },[doc,items,open]);

  useLayoutEffect(() => {
    const list = scroller.current;
    if (hover?.source !== 'preview' || !list) return;
    // A collapsed result includes its actions. An expanded card can be taller than the list.
    const exact = list.querySelector(hover.item === expanded ? '[data-area-hovered] > .pi-area-result' : '[data-area-hovered]');
    if (!exact) return;
    const bounds = exact.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (bounds.top >= viewport.top && bounds.bottom <= viewport.bottom) return;
    // Overview controls can cover almost the whole thumbnail. Keep the node
    // name and the exact part together when their rows are far apart.
    const owner = hover.overviewNode && list.querySelector(hover.overviewNode === expanded
      ? '[data-area-hover-owner] > .pi-area-result' : '[data-area-hover-owner]');
    (owner || exact).scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  },[hover,expanded]);

  useLayoutEffect(() => {
    const list = scroller.current;
    if (!expanded || !list) return;
    const title = list.querySelector('.pi-area-open[aria-expanded="true"]')?.getBoundingClientRect();
    const header = list.querySelector('[data-area-detail] > header')?.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (title && header && (title.top < viewport.top || header.bottom > viewport.bottom)) {
      list.scrollTop += title.top - viewport.top;
    }
  },[expanded]);

  function focusItem(item:AreaItem, action:AreaAction) {
    pending.current = null;
    const found = highlightItem(item,action);
    if (!found || activeHover.current?.item !== item) updateHover(null);
    setFocused(found ? item : null);
    setMessage(found ? '' : '这个对象已离开当前页面，可以重新框选。');
  }

  function inspectItem(item:AreaItem, trigger:HTMLButtonElement) {
    resetHighlight();
    if (item === expanded) { closeDetails(); return; }
    if (expanded) closeDetails(false);
    pending.current = item;
    setMessage('');
    const onTarget = (element:Element | null) => {
      if (pending.current !== item) return;
      pending.current = null;
      if (!trigger.isConnected) return;
      if (element?.isConnected && availableForInspection(element)) inspect(element,{item,trigger});
      else setMessage('这个对象已离开当前页面，可以重新框选。');
    };
    if (item.kind === 'component' && !item.nodeControl) {
      onTarget(item.element ?? null);
      return;
    }
    const detail:CanvasAreaFocus = {item,action:'inspect',found:false,onTarget};
    doc.defaultView?.dispatchEvent(new CustomEvent(areaFocusEvent,{detail}));
    if (!detail.found) onTarget(null);
  }

  if (!open) return null;
  return <aside className="pi-area-panel" aria-label="框选结果" onKeyDown={event=>{
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {event.stopPropagation();dismiss();}
  }}>
    <header className="pi-area-header">
      <h2>框选结果 <span aria-live="polite">{items?.length ?? 0}</span></h2>
      <button className="pi-icon" type="button" aria-label="收起框选结果" title="收起框选结果" onClick={()=>{
        resetHighlight(); if (expanded) closeDetails(false); setOpen(false);
      }}>
        <PanelRightClose size={16}/>
      </button>
    </header>
    <div className="pi-area-scroll" ref={scroller}>
      {items === null && <p>在页面上按住并拖出矩形。这里会列出完全落在矩形内的节点、分区和界面组件，以及穿过矩形的连线。</p>}
      {items?.length === 0 && <p role="status">这次没有框到对象。可以扩大选区，再拖一次。</p>}
      {message && <p role="status">{message}</p>}
      {items && Object.entries(sections).map(([kind,label])=>{
        const rows = items.filter(item=>item.kind === kind);
        if (!rows.length) return null;
        return <section key={kind} aria-label={label}>
          <h3>{label} <span>{rows.length}</span></h3>
          <ul>{rows.map(item=>{
            const key = itemKey(item);
            const isExpanded = item === expanded;
            const parentId = item.parentTitle ? 'parent-' + key : undefined;
            return <li key={key} data-area-kind={item.kind} data-area-id={item.id}
              data-area-hovered={hover?.item === item ? '' : undefined}
              data-area-hover-owner={hover?.overviewNode === item ? '' : undefined}
              onPointerEnter={event=>{if (event.pointerType !== 'touch') hoverItem(item,'list');}}
              onPointerLeave={()=>hoverItem(null,'list')}>
              <div className="pi-area-result">
                <button type="button" className="pi-area-open" aria-label={(isExpanded ? '收起' : '打开')+'「'+item.title+'」的卡片'}
                  aria-expanded={isExpanded} aria-controls={isExpanded ? 'area-result-card' : undefined}
                  aria-describedby={parentId} onClick={event=>inspectItem(item,event.currentTarget)}>
                  <strong>{item.title}</strong>
                  <ChevronDown size={16} aria-hidden="true"/>
                  <small id={parentId}>{item.parentTitle ? '直接上级 ' + item.parentTitle : item.typeLabel}{item.dockName && ' · '+item.dockName}</small>
                  {hover?.overviewNode === item && <small className="pi-area-part-name">当前部件 · {hover.item.title}</small>}
                  {item.description && <span>{item.description}</span>}
                </button>
              </div>
              <div className="pi-area-actions">
                <CopyNameButton key={item.title} name={item.title} showLabel/>
                <button type="button" className="pi-area-highlight pi-icon" aria-label={'高亮'+item.title} aria-describedby={parentId}
                  aria-current={focused===item ? 'true' : undefined} title={'高亮'+item.title}
                  onClick={()=>focusItem(item,'highlight')}><Scan size={15} aria-hidden="true"/></button>
                <button type="button" className="pi-area-locate pi-icon" aria-label={'定位到'+item.title} aria-describedby={parentId}
                  title={'定位到'+item.title} onClick={()=>focusItem(item,'locate')}>
                  <LocateFixed size={15} aria-hidden="true"/>
                </button>
              </div>
              {isExpanded && children}
            </li>;
          })}</ul>
        </section>;
      })}
    </div>
  </aside>;
}
