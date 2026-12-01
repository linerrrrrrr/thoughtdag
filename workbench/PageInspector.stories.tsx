import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BoxSelect, Crosshair, Hand, PanelRightOpen, RotateCcw } from 'lucide-react';
import { inspectionHierarchy } from './page-inspector/ownership';
import { boundsInPreview } from './page-inspector/element-info';
import { attachPicking, outlineSelection } from './page-inspector/pick';
import { SelectionDetails } from './page-inspector/SelectionDetails';
import { CatalogCardHost } from './page-inspector/CatalogCardLink';
import { pageInspectorId } from './navigation';
import { scenarioGroups } from './page-inspector/scenario-groups';
import { ModelServiceControl } from './page-inspector/ModelServiceControl';
import { AreaInspection, type AreaResultSelection } from './page-inspector/AreaInspection';
import './page-inspector/inspector.css';

const scenes = {canvas:'综合画布',template:'范式编辑',run:'范式运行',home:'首页',settings:'设置'} as const;
type Scene = keyof typeof scenes;
const ProductPage = lazy(() => import('./page-inspector/ProductPage').then(module => ({default:module.ProductPage})));

function Inspector({scene,onScene}: {scene:Scene;onScene:(scene:Scene)=>void}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc,setDoc] = useState<Document | null>(null);
  const [tool,setTool] = useState<'operate'|'pick'|'area'>('operate');
  const [areaOpen,setAreaOpen] = useState(false);
  const picking = tool === 'pick';
  const exitArea = useCallback(() => {setAreaOpen(false);setTool('operate');},[]);
  const [initialGroup] = useState(() => {
    const requested = new URLSearchParams(location.search).get('scenario');
    return requested && scenarioGroups.some(item=>item.id === requested) ? requested : 'all';
  });
  const [ready,setReady] = useState(false);
  const [selection,setSelection] = useState<ReturnType<typeof inspectionHierarchy> | null>(null);
  const [bounds,setBounds] = useState<DOMRect | null>(null);
  const [element,setElement] = useState<Element | null>(null);
  const [show,setShow] = useState(false);
  const [side,setSide] = useState<'left'|'right'>('right');
  const [areaResult,setAreaResult] = useState<AreaResultSelection | null>(null);
  const closeDetails = useCallback((restoreFocus = true) => {
    setShow(false);
    setAreaResult(null);
    if (restoreFocus && areaResult) areaResult.trigger.focus({preventScroll:true});
  },[areaResult]);
  const showSelection = useCallback((target:Element,result:AreaResultSelection | null = null) => {
    setAreaResult(result);
    setSelection(inspectionHierarchy(target));
    setElement(target);
    setShow(true);
  },[]);
  useEffect(() => {
    const win = doc?.defaultView;
    if (!win) return;
    const checkReady = () => setReady(doc.documentElement.dataset.scenarioReady === 'true');
    win.addEventListener('workbench:scenario-ready',checkReady);
    checkReady();
    return () => win.removeEventListener('workbench:scenario-ready',checkReady);
  },[doc]);
  useEffect(() => {
    if (!doc || !picking) return;
    return attachPicking(doc, target => {
      const rect = boundsInPreview(target,doc);
      const width = doc.documentElement.clientWidth;
      // Keep the initial hit visible when it is near the right edge.
      setSide(width > 0 && rect.left + rect.width/2 > width - 345 ? 'left' : 'right');
      showSelection(target);
    }, () => { setShow(false); setTool('operate'); });
  },[doc,picking,showSelection]);
  useLayoutEffect(() => {
    if (!doc || !element || !show) return;
    let previous = '';
    return outlineSelection(element, local => {
      const rect = boundsInPreview(element,doc,local);
      const key = [rect.x,rect.y,rect.width,rect.height].map(Math.round).join(',');
      if (key !== previous) { previous = key; setBounds(rect); }
    },doc);
  },[doc,element,show]);
  useEffect(() => {
    const target = selection?.path.at(-1)?.element;
    if (!target || !doc?.body) return;
    const check = () => {
      if (!target.isConnected || !element?.isConnected) { setSelection(null); setElement(null); closeDetails(); }
    };
    const monitor = new MutationObserver(check);
    monitor.observe(doc.body,{subtree:true,childList:true});
    if (target.ownerDocument !== doc && target.ownerDocument.body)
      monitor.observe(target.ownerDocument.body,{subtree:true,childList:true});
    return () => monitor.disconnect();
  },[selection,doc,element,closeDetails]);

  const src = new URL('iframe.html',location.href);
  src.searchParams.set('id',pageInspectorId);
  src.searchParams.set('viewMode','story');
  src.searchParams.set('wb-example','PageInspector');
  src.searchParams.set('scene',scene);
  if (scene === 'canvas') src.searchParams.set('scenario',initialGroup);
  const changeTool = (next:typeof tool) => {
    setTool(next);
    setShow(false);
    setAreaResult(null);
    if (next === 'area') setAreaOpen(true);
    if (next === 'pick') setAreaOpen(false);
  };
  const details = show && selection && element && <SelectionDetails selection={selection} bounds={bounds} element={element}
    choose={setElement} close={closeDetails} fromArea={!!areaResult} side={side}/>;
  return <main className="pi-shell" data-page-inspector onKeyDown={event=>{
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (show) { event.stopPropagation(); closeDetails(); }
    else if (tool === 'area' || areaOpen) { event.stopPropagation(); exitArea(); }
  }}>
    <header className="pi-toolbar">
      <label className="pi-scene-label">页面 <select aria-label="选择页面" value={scene} onChange={e=>onScene(e.target.value as Scene)}>
        {Object.entries(scenes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <div className="pi-modes" role="group" aria-label="页面模式">
        <button type="button" onClick={()=>changeTool('operate')} aria-pressed={tool==='operate'}><Hand size={15}/>操作页面</button>
        <button type="button" onClick={()=>changeTool('pick')} aria-pressed={picking}><Crosshair size={15}/>点选组件</button>
        <button type="button" onClick={()=>changeTool('area')} aria-pressed={tool==='area'}><BoxSelect size={15}/>框选对象</button>
      </div>
      {selection && !show && tool !== 'area' && <button type="button" className="pi-reopen" onClick={()=>{changeTool('pick');setShow(true);}}><PanelRightOpen size={15}/>上次选中</button>}
      <ModelServiceControl doc={doc}/>
      {scene === 'canvas' && <button className="pi-icon" type="button" aria-label="还原样例" title="还原综合画布样例" disabled={!ready} onClick={()=>{
        changeTool('operate');
        setAreaOpen(false);
        doc?.defaultView?.dispatchEvent(new CustomEvent('workbench:reset-scenarios'));
      }}><RotateCcw size={16}/></button>}
    </header>
    <div className="pi-stage">
      <iframe ref={frame} title={'整页预览 · ' + scenes[scene]} src={src.href}
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
        onLoad={()=>{setDoc(frame.current?.contentDocument ?? null);setReady(false);setSelection(null);setShow(false);setAreaResult(null);exitArea();}} />
      {!areaResult && details}
      {doc && (tool==='area' || areaOpen) && <AreaInspection doc={doc} drawing={tool==='area'} open={areaOpen}
        setOpen={setAreaOpen} exit={exitArea} expanded={areaResult?.item} inspect={showSelection} closeDetails={closeDetails}>
        {areaResult && details}
      </AreaInspection>}
    </div>
  </main>;
}

function FullPage() {
  const query = new URLSearchParams(location.search);
  const initial = query.get('scene');
  const [scene,setScene] = useState<Scene>(initial && Object.hasOwn(scenes,initial) ? initial as Scene : 'canvas');
  if (query.get('wb-example')==='PageInspector') return <div className="pi-product">
    <Suspense fallback={<p>正在打开页面…</p>}><ProductPage scene={scene}/></Suspense></div>;
  return <CatalogCardHost><Inspector key={scene} scene={scene} onScene={setScene}/></CatalogCardHost>;
}
export default { id:'page-inspector', title:'全局画布' };
export const Inspect = { name:'全局画布',render:FullPage };
