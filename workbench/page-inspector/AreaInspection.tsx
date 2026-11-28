import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, LocateFixed, PanelRightClose } from 'lucide-react';
import { cards } from '../catalog';
import { storyLink } from '../navigation';
import { attachAreaGesture } from './area-gesture';
import { collectAreaComponents, focusAreaComponent } from './area-components';
import { areaClearEvent, areaFocusEvent, areaQueryEvent, type AreaItem, type CanvasAreaFocus, type CanvasAreaQuery } from './area-types';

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
      const components = collectAreaComponents(doc,rect,detail.items);
      for (const item of components) if (item.nodeControl) item.projectId = detail.projectId;
      setItems([...detail.items,...components]);
      setFocused('');
      setMessage('');
      setOpen(true);
      if (scroller.current) scroller.current.scrollTop = 0;
    },exit);
  },[doc,drawing,clearHighlight,exit,setOpen]);

  function locate(item:AreaItem) {
    clearHighlight();
    let found: boolean;
    if (item.kind === 'component' && !item.nodeControl) {
      removeOutline.current = focusAreaComponent(item);
      found = !!removeOutline.current;
    } else {
      const detail: CanvasAreaFocus = {item,found:false};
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
      {items === null && <p>在页面上按住并拖出矩形。完整框入的节点、分区和控件，以及经过选区的连线，都会列在这里。</p>}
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
            return <li key={key} data-area-kind={item.kind} data-area-id={item.id}>
              <button type="button" className="pi-area-jump" aria-label={'定位到'+item.title} aria-current={focused===key ? 'true' : undefined} onClick={()=>locate(item)}>
                <strong>{item.title}</strong><LocateFixed size={15} aria-hidden="true"/>
                <small>{item.typeLabel}</small>
                <span>{item.description}</span>
              </button>
              {card && <a className="pi-area-card" href={storyLink(card.storyId)} target="_blank" rel="noreferrer" aria-label={item.title+'的说明卡'}>说明卡 <ExternalLink size={12}/></a>}
            </li>;
          })}</ul>
        </section>;
      })}
    </div>
  </aside>;
}
