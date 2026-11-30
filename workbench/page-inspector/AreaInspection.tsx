import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, LocateFixed, PanelRightClose } from 'lucide-react';
import { cards } from '../catalog';
import { storyLink } from '../navigation';
import { attachAreaGesture } from './area-gesture';
import { collectAreaComponents, focusAreaComponent } from './area-components';
import { areaClearEvent, areaFocusEvent, areaQueryEvent, type AreaAction, type AreaItem, type CanvasAreaFocus, type CanvasAreaQuery } from './area-types';

const sections = {node:'节点',edge:'连线',frame:'分区',component:'界面组件'} as const;
const itemKey = (item:AreaItem) => [item.projectId ?? '',item.kind,item.id].join(':');

interface Props {
  doc: Document;
  drawing: boolean;
  open: boolean;
  setOpen: (open:boolean)=>void;
  exit: ()=>void;
}

export function AreaInspection({doc,drawing,open,setOpen,exit}:Props) {
  const [items,setItems] = useState<AreaItem[] | null>(null);
  const [focused,setFocused] = useState('');
  const [message,setMessage] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const removeOutline = useRef<(() => void) | null>(null);
  const clearHighlight = useCallback(() => {
    removeOutline.current?.();
    removeOutline.current = null;
    doc.defaultView?.dispatchEvent(new Event(areaClearEvent));
  },[doc]);

  useEffect(() => clearHighlight,[clearHighlight]);
  useEffect(() => {
    if (!drawing) return;
    return attachAreaGesture(doc,rect => {
      clearHighlight();
      const detail: CanvasAreaQuery = {rect,items:[]};
      doc.defaultView?.dispatchEvent(new CustomEvent(areaQueryEvent,{detail}));
      const components = collectAreaComponents(doc,rect);
      for (const item of components) if (item.nodeControl) item.projectId = detail.projectId;
      setItems([...detail.items,...components]);
      setFocused('');
      setMessage('');
      setOpen(true);
      if (scroller.current) scroller.current.scrollTop = 0;
    },exit);
  },[doc,drawing,clearHighlight,exit,setOpen]);

  function focusItem(item:AreaItem, action:AreaAction) {
    clearHighlight();
    let found: boolean;
    if (item.kind === 'component' && !item.nodeControl) {
      removeOutline.current = focusAreaComponent(item,action);
      found = !!removeOutline.current;
    } else {
      const detail: CanvasAreaFocus = {item,action,found:false};
      doc.defaultView?.dispatchEvent(new CustomEvent(areaFocusEvent,{detail}));
      found = detail.found;
    }
    setFocused(found ? itemKey(item) : '');
    setMessage(found ? '' : '这个对象已离开当前页面，可以重新框选。');
  }

  if (!open) return null;
  return <aside className="pi-area-panel" aria-label="框选结果" onKeyDown={event=>{
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {event.stopPropagation();exit();}
  }}>
    <header className="pi-area-header">
      <h2>框选结果 <span aria-live="polite">{items?.length ?? 0}</span></h2>
      <button className="pi-icon" type="button" aria-label="收起框选结果" title="收起框选结果" onClick={()=>{clearHighlight();setFocused('');setOpen(false);}}>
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
            const card = item.cardKey && cards[item.cardKey];
            const parentId = item.parentTitle ? 'parent-' + item.id : undefined;
            return <li key={key} data-area-kind={item.kind} data-area-id={item.id}>
              <div className="pi-area-result">
                <button type="button" className="pi-area-highlight" aria-label={'高亮'+item.title} aria-describedby={parentId}
                  aria-current={focused===key ? 'true' : undefined} onClick={()=>focusItem(item,'highlight')}>
                  <strong>{item.title}</strong>
                  <small id={parentId}>{item.parentTitle ? '直接上级 ' + item.parentTitle : item.typeLabel}{item.dockName && ' · '+item.dockName}</small>
                  {item.description && <span>{item.description}</span>}
                </button>
                <button type="button" className="pi-area-locate pi-icon" aria-label={'定位到'+item.title} aria-describedby={parentId}
                  title={'定位到'+item.title} onClick={()=>focusItem(item,'locate')}>
                  <LocateFixed size={15} aria-hidden="true"/>
                </button>
              </div>
              {card && <a className="pi-area-card" href={storyLink(card.storyId)} target="_blank" rel="noreferrer"
                aria-label={item.title+'的说明卡'} aria-describedby={parentId}>说明卡 <ExternalLink size={12}/></a>}
            </li>;
          })}</ul>
        </section>;
      })}
    </div>
  </aside>;
}
