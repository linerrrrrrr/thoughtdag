import { useEffect, useState, type RefObject } from 'react';
import { Crosshair } from 'lucide-react';
import { measure } from './live-style-source';

function nestedDocument(frame:Element) {
  try { return (frame as HTMLIFrameElement).contentDocument; } catch { return null; }
}

function firstTarget(doc:Document, embedded = false): Element | null {
  const example = embedded ? doc.body : doc.querySelector('[data-example]');
  if (!example || example.textContent?.trim() === '正在加载样例…') return null;
  const roots = [doc.querySelector('[role="dialog"],[role="alertdialog"]'),example];
  for (const root of roots) {
    if (!root) continue;
    for (const el of root.querySelectorAll('button,input,textarea,select,h1,h2,h3,label,p,svg,canvas,iframe,span')) {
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

export function LiveStyles({ frame, selector }: {frame:RefObject<HTMLIFrameElement | null>; selector?:string}) {
  const [picking,setPicking] = useState(false);
  const [sample,setSample] = useState<ReturnType<typeof measure> | null>(null);
  useEffect(() => {
    const host = frame.current;
    if (!host) return;
    let observer: MutationObserver | undefined;
    let timer = 0;
    const attach = () => {
      observer?.disconnect();
      window.clearTimeout(timer);
      setSample(null);
      const doc = host.contentDocument;
      if (!doc?.body) return;
      const find = () => {
        const el = selector ? doc.querySelector(selector) : firstTarget(doc);
        if (el) { setSample(measure(el)); observer?.disconnect(); }
      };
      observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(find,80); });
      observer.observe(doc.body,{childList:true,subtree:true});
      find();
    };
    host.addEventListener('load',attach);
    attach();
    return () => { host.removeEventListener('load',attach); observer?.disconnect(); window.clearTimeout(timer); };
  },[frame,selector]);
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!picking || !doc) return;
    const target = (event:MouseEvent) => {
      const el = event.target as Element | null;
      if (!el?.localName) return;
      event.preventDefault(); event.stopImmediatePropagation();
      setSample(measure(el)); setPicking(false);
    };
    const escape = (event:KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); setPicking(false); } };
    const docs = new Set<Document>();
    const listen = (current:Document) => {
      if (docs.has(current)) return;
      docs.add(current);
      current.addEventListener('click',target,true); current.addEventListener('keydown',escape,true);
      for (const child of current.querySelectorAll('iframe')) {
        const next = nestedDocument(child);
        if (next?.body) listen(next);
      }
    };
    listen(doc);
    return () => { for (const current of docs) {
      current.removeEventListener('click',target,true); current.removeEventListener('keydown',escape,true);
    } };
  },[frame,picking]);
  return <section className="wb-inspect-live">
    <button type="button" aria-pressed={picking} onClick={() => setPicking(!picking)}><Crosshair size={16}/>{picking ? '取消选取' : '选取预览中的部位'}</button>
    {picking && <p>点击左侧预览中的文字、按钮或边框。</p>}
    {sample && <><p>{sample.name}</p><dl>{sample.values.map(item => <div key={item.label}>
      <dt>{item.label}</dt><dd><strong>{item.value}</strong><code>{item.source?.value ?? '浏览器初始样式'}</code>
        {item.source && <small>{item.source.selector}</small>}</dd></div>)}</dl></>}
  </section>;
}
