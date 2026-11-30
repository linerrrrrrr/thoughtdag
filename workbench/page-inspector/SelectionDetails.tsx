import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cards } from '../catalog';
import { measure } from '../live-style-source';
import { CatalogCardLink } from './CatalogCardLink';
import { SourceEvidence } from '../SourceEvidence';
import { directInspectionChildren, dockedPanelAt, inspectionHierarchy, type InspectionLevel } from './ownership';
import { elementLabel, elementType } from './element-info';
import { CopyNameButton } from './CopyNameButton';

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
  selection: ReturnType<typeof inspectionHierarchy>;
  bounds: DOMRect | null;
  element: Element;
  choose: (element:Element) => void;
  close: () => void;
  fromArea: boolean;
  side: 'left' | 'right';
};
export function SelectionDetails({selection,bounds,element,choose,close,fromArea,side}:Props) {
  const original = selection.path[selection.path.length-1];
  const {path,related} = useMemo(() => original.element === element ? selection : inspectionHierarchy(element),
    [original.element,element,selection]);
  const active = path[path.length-1];
  const parent = path.at(-2);
  const card = active.key ? cards[active.key] : undefined;
  const exampleOwner = path.slice().reverse().find(level => level.key);
  const example = exampleOwner?.key ? cards[exampleOwner.key] : undefined;
  const dock = dockedPanelAt(element);
  const placement = example?.placement;
  const type = elementType(element);
  const reading = useStyleReading(element);
  const children = useMemo(() => directInspectionChildren(element),[element]);
  function levelButton(level:InspectionLevel, contextual = false) {
    const group = contextual && level.element.parentElement?.closest('[role="group"][aria-labelledby],fieldset');
    const subject = group && elementLabel(group);
    const name = subject && level.title.startsWith(subject) ? level.title.slice(subject.length).replace(/^ · /,'') : level.title;
    return <button type="button" aria-label={level.title} aria-pressed={level.element === element}
      onClick={() => choose(level.element)}>{name || level.title}</button>;
  }
  return <aside className="pi-details" id={fromArea ? 'area-result-card' : undefined}
    data-side={side} data-area-detail={fromArea || undefined} aria-label="组件详情">
    <header><div><small>组件详情 · {card?.group ?? type}</small>
      <div className="pi-name-title"><h2>{active.title}</h2>
        {(!fromArea || element !== original.element) && <CopyNameButton key={active.title} name={active.title}/>}
      </div>
      {example && <CatalogCardLink className="pi-card-link" card={example}>
        <span>查看「{example.title}」的说明卡</span>
      </CatalogCardLink>}</div>
      <button type="button" className="pi-icon" onClick={() => close()} aria-label={fromArea ? '收起卡片' : '收起详情'}><X size={17}/></button></header>
    <div className="pi-details-body">
      {parent && <dl className="pi-location pi-parent" aria-label="对象归属"><div><dt>直接上级</dt><dd>{parent.title}</dd></div></dl>}
      <h3>组件层级</h3>
      <nav className="pi-owners pi-path" aria-label="组件层级">
        {path.reduceRight<ReactNode>((branch,level) =>
          <ol><li>{levelButton(level,true)}{branch}</li></ol>,null)}
      </nav>
      {element !== original.element && <button className="pi-expand" type="button" aria-label="返回最初点选的对象"
        onClick={() => choose(original.element)}>返回「{original.title}」</button>}
      {children.length > 0 && <><h3>直接下级</h3><nav className="pi-owners pi-neighbors" aria-label="直接下级">
        <ul>{children.map((child,i) => <li key={i}>{levelButton(child,true)}</li>)}</ul>
      </nav></>}
      {related.length > 0 && <><h3>关联组件</h3><nav className="pi-owners pi-neighbors" aria-label="关联组件">
        <ul>{related.map((level,i) => <li key={i}>{level.opener && <small>打开入口</small>}{levelButton(level)}</li>)}</ul>
      </nav></>}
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
