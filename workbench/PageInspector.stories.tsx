import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Crosshair, Hand, PanelRightOpen } from 'lucide-react';
import { resolveOwners } from './page-inspector/ownership';
import { attachPicking, outlineSelection } from './page-inspector/pick';
import { SelectionDetails, type Selection } from './page-inspector/SelectionDetails';
import { pageInspectorId, storyLink, useWorkbenchTheme } from './navigation';
import './page-inspector/inspector.css';

const scenes = {home:'首页',canvas:'画布',settings:'设置'} as const;
type Scene = keyof typeof scenes;
const ProductPage = lazy(() => import('./page-inspector/ProductPage').then(module => ({default:module.ProductPage})));

function Inspector({scene,onScene}: {scene:Scene;onScene:(scene:Scene)=>void}) {
  const theme = useWorkbenchTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc,setDoc] = useState<Document | null>(null);
  const [picking,setPicking] = useState(true);
  const [selection,setSelection] = useState<Selection | null>(null);
  const [active,setActive] = useState(0);
  const [show,setShow] = useState(false);
  const [side,setSide] = useState<'left'|'right'>('right');
  const element = selection?.owners[active]?.element ?? selection?.target;
  useEffect(() => {
    if (!doc || !picking) return;
    return attachPicking(doc, target => {
      const owners = resolveOwners(target);
      const rect = target.getBoundingClientRect();
      const width = target.ownerDocument.defaultView?.innerWidth ?? 0;
      // Keep the initial hit visible when it is near the right edge.
      setSide(width > 0 && rect.left + rect.width/2 > width - 345 ? 'left' : 'right');
      setSelection({target,owners}); setActive(owners.length ? 0 : -1); setShow(true);
    }, () => { setShow(false); setPicking(false); });
  },[doc,picking]);
  useEffect(() => {
    if (element && show && picking) return outlineSelection(element);
  },[element,show,picking]);
  useEffect(() => {
    if (!selection || !doc?.body) return;
    const check = () => {
      if (!selection.target.isConnected || !element?.isConnected) { setSelection(null); setShow(false); }
    };
    const monitor = new MutationObserver(check);
    monitor.observe(doc.body,{subtree:true,childList:true});
    if (selection.target.ownerDocument !== doc && selection.target.ownerDocument.body)
      monitor.observe(selection.target.ownerDocument.body,{subtree:true,childList:true});
    return () => monitor.disconnect();
  },[selection,doc,element]);

  const src = new URL('iframe.html',location.href);
  src.searchParams.set('id',pageInspectorId);
  src.searchParams.set('viewMode','story');
  src.searchParams.set('wb-example','PageInspector');
  src.searchParams.set('scene',scene);
  src.searchParams.set('globals','theme:' + theme);
  const mode = (next:boolean) => { setPicking(next); if (!next) setShow(false); };
  return <main className="pi-shell" data-page-inspector onKeyDown={event=>{
    if (event.key==='Escape' && show) { event.stopPropagation(); setShow(false); }
  }}>
    <header className="pi-toolbar">
      <div className="pi-heading"><a href={storyLink('component-directory--all')} target="_top">组件目录</a><span aria-hidden="true">/</span><h1>整页检查</h1></div>
      <label className="pi-scene-label">页面 <select aria-label="选择页面" value={scene} onChange={e=>onScene(e.target.value as Scene)}>
        {Object.entries(scenes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <div className="pi-modes" role="group" aria-label="页面模式">
        <button type="button" onClick={()=>mode(true)} aria-pressed={picking}><Crosshair size={15}/>点选组件</button>
        <button type="button" onClick={()=>mode(false)} aria-pressed={!picking}><Hand size={15}/>操作页面</button>
      </div>
      {selection && !show && <button type="button" className="pi-reopen" onClick={()=>{setPicking(true);setShow(true);}}><PanelRightOpen size={15}/>上次选中</button>}
      <p className="pi-hint">{picking ? '点击页面上的部件查看详情' : '可展开菜单、切换设置或拖动画布'}</p>
    </header>
    <div className="pi-stage">
      <iframe ref={frame} title={'推进版整页 · ' + scenes[scene]} src={src.href}
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
        onLoad={()=>{setDoc(frame.current?.contentDocument ?? null);setSelection(null);setShow(false);}} />
      {show && selection && <SelectionDetails selection={selection} activeIndex={active} choose={setActive}
        close={()=>setShow(false)} side={side}/>}
    </div>
  </main>;
}

function FullPage() {
  const query = new URLSearchParams(location.search);
  const initial = query.get('scene');
  const [scene,setScene] = useState<Scene>(initial && Object.hasOwn(scenes,initial) ? initial as Scene : 'home');
  if (query.get('wb-example')==='PageInspector') return <div className="pi-product">
    <Suspense fallback={<p>正在打开页面…</p>}><ProductPage scene={scene}/></Suspense></div>;
  return <Inspector key={scene} scene={scene} onScene={setScene}/>;
}
export default { id:'page-inspector', title:'目录/整页检查' };
export const Inspect = { name:'点选页面组件',render:FullPage };
