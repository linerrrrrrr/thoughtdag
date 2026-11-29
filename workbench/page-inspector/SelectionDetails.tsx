import { useEffect, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { cards } from '../catalog';
import { measure } from '../live-style-source';
import { storyLink } from '../navigation';
import { SourceEvidence } from '../SourceEvidence';
import { dockedPanelAt, type resolveOwners } from './ownership';
import { elementLabel, elementType } from './element-info';

export interface Selection {
  target: Element;
  owners: ReturnType<typeof resolveOwners>;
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
  bounds: DOMRect | null;
  activeIndex: number;
  choose: (index:number) => void;
  close: () => void;
  side: 'left' | 'right';
};
export function SelectionDetails({selection,bounds,activeIndex,choose,close,side}:Props) {
  const {target,owners} = selection;
  const active = owners[activeIndex];
  const card = active && cards[active.key];
  const owner = active ?? owners[0];
  const example = owner && cards[owner.key];
  const element = active?.element ?? target;
  const dock = dockedPanelAt(element);
  const placement = example?.placement;
  const tag = target.localName;
  const type = elementType(target);
  const name = elementLabel(target);
  const reading = useStyleReading(element);
  return <aside className="pi-details" data-side={side} aria-label="组件详情">
    <header><div><small>组件详情 · {card?.group ?? type}</small><h2>{card?.title ?? (name || tag)}</h2>
      {example && <a className="pi-card-link" href={storyLink(example.storyId)} target="_blank" rel="noreferrer"
        aria-label={'打开「'+example.title+'」的目录样例'}>
        <span>{card ? '打开目录样例' : '打开「'+example.title+'」的目录样例'}</span><ExternalLink size={13} aria-hidden="true"/>
      </a>}</div>
      <button type="button" className="pi-icon" onClick={close} aria-label="收起详情"><X size={17}/></button></header>
    <div className="pi-details-body">
      {card && <p className="pi-description">{card.description}</p>}
      <h3>组件层级</h3>
      <nav className="pi-owners" aria-label="组件层级">
        {owners.map((owner,i) => <button key={owner.key + '-' + i} type="button" aria-pressed={activeIndex===i}
          onClick={()=>choose(i)}>{cards[owner.key]?.title ?? owner.key}</button>).reverse()}
        <button type="button" aria-pressed={activeIndex < 0} onClick={()=>choose(-1)}>命中元素 <code>&lt;{tag}&gt;</code></button>
      </nav>
      <h3>位置与尺寸</h3>
      <dl className="pi-location" aria-label="位置与尺寸">
        {dock && <div><dt>停靠区域</dt><dd><strong>{dock.name}</strong><span>{dock.anchor}</span></dd></div>}
        {!dock && placement && !placement.dock && <div><dt>打开位置</dt><dd>{placement.natural}
          {placement.difference && <span>{placement.difference}</span>}</dd></div>}
        {bounds && <>
          <div><dt>预览坐标</dt><dd>左 {Math.round(bounds.x)} px · 上 {Math.round(bounds.y)} px</dd></div>
          <div><dt>宽 × 高</dt><dd>{Math.round(bounds.width)} × {Math.round(bounds.height)} px</dd></div>
        </>}
      </dl>
      <h3>当前样式</h3>
      <dl className="pi-values">{reading?.values.map(item=><div key={item.label}>
        <dt>{item.label}</dt><dd><strong>{item.value}</strong><code>{item.source?.value ?? '浏览器默认样式'}</code>
        {item.source && <small>{item.source.selector}</small>}</dd></div>)}</dl>
      {example && <><h3>{card ? '源码' : '所属组件源码'}</h3><SourceEvidence source={example.sources[0]}/></>}
    </div>
  </aside>;
}
