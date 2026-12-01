import { useEffect, useRef, useState, type RefObject } from 'react';
import { Crosshair } from 'lucide-react';
import { cards } from './catalog';
import { measure } from './live-style-source';
import { controlSelector } from './page-inspector/element-info';
import { inspectableTarget, inspectionPath } from './page-inspector/ownership';
import { attachPicking } from './page-inspector/pick';
import './page-inspector/inspector.css';

function nestedDocument(frame:Element) {
  try { return (frame as HTMLIFrameElement).contentDocument; } catch { return null; }
}

function firstTarget(doc:Document, embedded = false): Element | null {
  const example = embedded ? doc.body : doc.querySelector('[data-example]');
  if (!example || example.textContent?.trim() === '正在加载样例…') return null;
  const roots = [doc.querySelector('[role="dialog"],[role="alertdialog"]'),example];
  for (const root of roots) {
    if (!root) continue;
    for (const el of root.querySelectorAll(controlSelector + ',h1,h2,h3,h4,h5,h6,label,p,svg,canvas,iframe,span')) {
      if (el.getBoundingClientRect().height <= 0) continue;
      if (el.localName === 'iframe') {
        const inner = nestedDocument(el);
        if (inner?.body) return firstTarget(inner,true) ?? el;
      }
      return el;
    }
  }
  return example.firstElementChild;
}

function readSample(element:Element, frame:HTMLIFrameElement) {
  const key = frame.closest('[data-workbench-card]')?.getAttribute('data-workbench-card');
  const path = inspectionPath(element,key ? cards[key]?.title : undefined);
  return { name:path[path.length - 1].title, parentTitle:path.at(-2)?.title, tag:element.localName, ...measure(element) };
}

export function LiveStyles({ frame, selector }: {frame:RefObject<HTMLIFrameElement | null>; selector?:string}) {
  const [picking,setPicking] = useState(false);
  const [sample,setSample] = useState<ReturnType<typeof readSample> | null>(null);
  const selected = useRef<Element | null>(null);
  useEffect(() => {
    const host = frame.current;
    if (!host) return;
    let observer: MutationObserver | undefined;
    let timer = 0;
    let detachDocument = () => {};
    const attach = () => {
      detachDocument();
      observer?.disconnect();
      window.clearTimeout(timer);
      setSample(null);
      const doc = host.contentDocument;
      if (!doc?.body) return;
      const find = () => {
        const picked = selected.current;
        const el = picked?.isConnected && picked.ownerDocument.defaultView?.document === picked.ownerDocument
          ? picked : selector ? doc.querySelector(selector) : firstTarget(doc);
        if (el) { setSample(readSample(inspectableTarget(el),host)); observer?.disconnect(); }
      };
      const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(find,80); };
      const embeddedLoaded = (event:Event) => {
        if ((event.target as Element)?.localName === 'iframe') schedule();
      };
      host.addEventListener('workbench:preview-updated', schedule);
      doc.addEventListener('load', embeddedLoaded, true);
      detachDocument = () => {
        host.removeEventListener('workbench:preview-updated', schedule);
        doc.removeEventListener('load', embeddedLoaded, true);
      };
      observer = new MutationObserver(schedule);
      observer.observe(doc.body,{childList:true,subtree:true});
      find();
    };
    host.addEventListener('load',attach);
    attach();
    return () => { host.removeEventListener('load',attach); detachDocument(); observer?.disconnect(); window.clearTimeout(timer); };
  },[frame,selector]);
  useEffect(() => {
    const host = frame.current;
    const doc = host?.contentDocument;
    if (!picking || !host || !doc) return;
    return attachPicking(doc,element => {
      selected.current = element;
      setSample(readSample(element,host));
      setPicking(false);
    },() => setPicking(false));
  },[frame,picking]);
  return <section className="wb-inspect-live">
    <button type="button" aria-pressed={picking} onClick={() => setPicking(!picking)}><Crosshair size={16}/>{picking ? '取消选取' : '选取预览中的部位'}</button>
    {picking && <p>点击左侧预览中的文字、按钮或边框。</p>}
    {sample && <><p>{sample.name} <code>&lt;{sample.tag}&gt;</code></p>
      {sample.parentTitle && <dl aria-label="对象归属"><div><dt>直接上级</dt><dd>{sample.parentTitle}</dd></div></dl>}
      <dl aria-label="当前样式">{sample.values.map(item => <div key={item.label}>
      <dt>{item.label}</dt><dd><strong>{item.value}</strong><code>{item.source?.value ?? '浏览器初始样式'}</code>
        {item.source && <small>{item.source.selector}</small>}</dd></div>)}</dl></>}
  </section>;
}
