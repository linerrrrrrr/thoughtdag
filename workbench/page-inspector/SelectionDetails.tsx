import { useEffect, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { cards } from '../catalog';
import { measure } from '../live-style-source';
import { storyLink } from '../navigation';
import { SourceEvidence } from '../SourceEvidence';
import type { resolveOwners } from './ownership';

export interface Selection {
  target: Element;
  owners: ReturnType<typeof resolveOwners>;
}

function describe(element: Element) {
  const name = element.getAttribute('aria-label') || element.getAttribute('placeholder') ||
    element.getAttribute('title') || element.getAttribute('alt') || element.getAttribute('data-tooltip') ||
    element.textContent?.replace(/\s+/g,' ').trim();
  return { tag: element.localName, name: name?.slice(0,65) };
}

function useStyleReading(element: Element) {
  const [reading, setReading] = useState<ReturnType<typeof measure> | null>(null);
  useEffect(() => {
    const doc = element.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    let frame = 0;
    const refresh = () => {
      win.cancelAnimationFrame(frame);
      frame = win.requestAnimationFrame(() => {
        if (element.isConnected) setReading(measure(element));
      });
    };
    refresh();
    const observer = new MutationObserver(refresh);
    if (doc.head) observer.observe(doc.head,{subtree:true,childList:true,characterData:true});
    for (let el: Element | null = element; el; el = el.parentElement) {
      observer.observe(el,{attributes:true,attributeFilter:['class','style','data-theme','aria-checked','aria-pressed']});
    }
    const resize = new ResizeObserver(refresh);
    resize.observe(element);
    win.addEventListener('resize',refresh);
    return () => { win.cancelAnimationFrame(frame); win.removeEventListener('resize',refresh); observer.disconnect(); resize.disconnect(); };
  },[element]);
  return reading;
}

type Props = {
  selection: Selection;
  activeIndex: number;
  choose: (index:number) => void;
  close: () => void;
  side: 'left' | 'right';
};
export function SelectionDetails({selection,activeIndex,choose,close,side}:Props) {
  const {target,owners} = selection;
  const active = owners[activeIndex];
  const card = active && cards[active.key];
  const {tag,name} = describe(target);
  const raw = activeIndex < 0;
  const reading = useStyleReading(active?.element ?? target);
  return <aside className="pi-details" data-side={side} aria-label="组件详情">
    <header><div><small>{card?.group ?? '页面元素'}</small><h2>{card?.title ?? tag}</h2></div>
      <button type="button" className="pi-icon" onClick={close} aria-label="收起详情"><X size={17}/></button></header>
    <div className="pi-details-body">
      {card && <p className="pi-description">{card.description}</p>}
      <h3>组件层级</h3>
      <nav className="pi-owners" aria-label="组件层级">
        {owners.map((owner,i) => <button key={owner.key + '-' + i} type="button" aria-pressed={activeIndex===i}
          onClick={()=>choose(i)}>{cards[owner.key]?.title ?? owner.key}</button>).reverse()}
        <button type="button" aria-pressed={raw} onClick={()=>choose(-1)}>命中元素 <code>&lt;{tag}&gt;</code></button>
      </nav>
      {raw && name && <p className="pi-element-name">{name}</p>}
      {card && <a className="pi-card-link" href={storyLink(card.storyId)} target="_blank" rel="noreferrer">打开组件说明卡 <ExternalLink size={13}/></a>}
      <h3>当前样式</h3>
      <dl className="pi-values">{reading?.values.map(item=><div key={item.label}>
        <dt>{item.label}</dt><dd><strong>{item.value}</strong><code>{item.source?.value ?? '浏览器默认样式'}</code>
        {item.source && <small>{item.source.selector}</small>}</dd></div>)}</dl>
      {card && <><h3>源码</h3><SourceEvidence source={card.sources[0]}/></>}
    </div>
  </aside>;
}
