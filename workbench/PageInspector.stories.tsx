import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BoxSelect, Crosshair, Hand, LocateFixed, PanelRightOpen, RotateCcw } from 'lucide-react';
import { resolveOwners } from './page-inspector/ownership';
import { attachPicking, outlineSelection } from './page-inspector/pick';
import { SelectionDetails, type Selection } from './page-inspector/SelectionDetails';
import { pageInspectorId, storyLink, useWorkbenchTheme } from './navigation';
import { scenarioGroups } from './page-inspector/scenario-groups';
import { ModelServiceControl } from './page-inspector/ModelServiceControl';
import { AreaInspection } from './page-inspector/AreaInspection';
import './page-inspector/inspector.css';

const scenes = {canvas:'综合画布',template:'范式编辑',run:'范式运行',home:'首页',settings:'设置'} as const;
type Scene = keyof typeof scenes;
const ProductPage = lazy(() => import('./page-inspector/ProductPage').then(module => ({default:module.ProductPage})));

function Inspector({scene,onScene}: {scene:Scene;onScene:(scene:Scene)=>void}) {
  const theme = useWorkbenchTheme();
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
  const [group,setGroup] = useState(initialGroup);
  const [nodeId,setNodeId] = useState('');
  const [nodeNames,setNodeNames] = useState<Record<string,string>>({});
  const [ready,setReady] = useState(false);
  const [selection,setSelection] = useState<Selection | null>(null);
  const [active,setActive] = useState(0);
  const [show,setShow] = useState(false);
  const [side,setSide] = useState<'left'|'right'>('right');
  const element = selection?.owners[active]?.element ?? selection?.target;
  useEffect(() => {
    const win = doc?.defaultView;
    if (!win) return;
    const checkReady = () => {
      setReady(doc.documentElement.dataset.scenarioReady === 'true');
      win.dispatchEvent(new Event('workbench:read-scenario-index'));
    };
    const onFocus = (event: Event) => setGroup((event as CustomEvent<string>).detail);
    const onIndex = (event: Event) => setNodeNames((event as CustomEvent<Record<string,string>>).detail);
    win.addEventListener('workbench:scenario-ready',checkReady);
    win.addEventListener('workbench:scenario-focused',onFocus);
    win.addEventListener('workbench:scenario-index',onIndex);
    checkReady();
    return () => {
      win.removeEventListener('workbench:scenario-ready',checkReady);
      win.removeEventListener('workbench:scenario-focused',onFocus);
      win.removeEventListener('workbench:scenario-index',onIndex);
    };
  },[doc]);
  useEffect(() => {
    if (!doc || !picking) return;
    return attachPicking(doc, target => {
      const owners = resolveOwners(target);
      const rect = target.getBoundingClientRect();
      const width = target.ownerDocument.defaultView?.innerWidth ?? 0;
      // Keep the initial hit visible when it is near the right edge.
      setSide(width > 0 && rect.left + rect.width/2 > width - 345 ? 'left' : 'right');
      setSelection({target,owners});
      setActive(owners.findIndex(owner => owner.element === target));
      setShow(true);
    }, () => { setShow(false); setTool('operate'); });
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
  if (scene === 'canvas') src.searchParams.set('scenario',initialGroup);
  src.searchParams.set('globals','theme:' + theme);
  const changeTool = (next:typeof tool) => {
    setTool(next);
    setShow(false);
    if (next === 'area') setAreaOpen(true);
    if (next === 'pick') setAreaOpen(false);
  };
  const locate = (id: string) => {
    setGroup(id);
    setNodeId('');
    setSelection(null);
    setShow(false);
    doc?.defaultView?.dispatchEvent(new CustomEvent('workbench:focus-scenario',{detail:id}));
  };
  const locateNode = (id: string) => {
    if (!id) { locate(group); return; }
    const owner = scenarioGroups.find(item => item.nodeIds.includes(id));
    if (owner) setGroup(owner.id);
    setNodeId(id);
    setSelection(null);
    setShow(false);
    doc?.defaultView?.dispatchEvent(new CustomEvent('workbench:focus-scenario-node',{detail:id}));
  };
  const visibleGroups = group === 'all' ? scenarioGroups : scenarioGroups.filter(item => item.id === group);
  return <main className="pi-shell" data-page-inspector onKeyDown={event=>{
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (show) { event.stopPropagation(); setShow(false); }
    else if (tool === 'area' || areaOpen) { event.stopPropagation(); exitArea(); }
  }}>
    <header className="pi-toolbar">
      <div className="pi-heading"><a href={storyLink('component-directory--all')} target="_top">组件目录</a><span aria-hidden="true">/</span><h1>全局画布</h1></div>
      <label className="pi-scene-label">页面 <select aria-label="选择页面" value={scene} onChange={e=>onScene(e.target.value as Scene)}>
        {Object.entries(scenes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      {scene === 'canvas' && <div className="pi-coverage">
        <label className="pi-scene-label">定位 <select aria-label="定位节点组合" disabled={!ready} value={group} onChange={event=>locate(event.target.value)}>
          <option value="all">全图 · {scenarioGroups.length} 组</option>
          {scenarioGroups.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <select className="pi-node-jump" aria-label="定位样例节点" title="按名称定位样例节点" disabled={!ready} value={nodeNames[nodeId] ? nodeId : ''}
          onFocus={()=>doc?.defaultView?.dispatchEvent(new Event('workbench:read-scenario-index'))} onChange={event=>locateNode(event.target.value)}>
          <option value="">选节点（{visibleGroups.reduce((n,item)=>n+item.nodeIds.filter(id=>id in nodeNames).length,0)}）</option>
          {visibleGroups.map(item=><optgroup key={item.id} label={item.title}>{item.nodeIds.filter(id=>id in nodeNames).map(id=>
            <option key={id} value={id}>{nodeNames[id]}</option>)}</optgroup>)}
        </select>
        <button className="pi-icon" type="button" disabled={!ready} aria-label="重新定位" title="重新定位到所选节点或组合" onClick={()=>nodeNames[nodeId] ? locateNode(nodeId) : locate(group)}><LocateFixed size={16}/></button>
      </div>}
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
      <iframe ref={frame} title={'推进版整页 · ' + scenes[scene]} src={src.href}
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
        onLoad={()=>{setDoc(frame.current?.contentDocument ?? null);setReady(false);setSelection(null);setShow(false);exitArea();}} />
      {show && selection && <SelectionDetails selection={selection} activeIndex={active} choose={setActive}
        close={()=>setShow(false)} side={side}/>}
      {doc && (tool==='area' || areaOpen) && <AreaInspection doc={doc} drawing={tool==='area'} open={areaOpen}
        setOpen={setAreaOpen} exit={exitArea}/>}
    </div>
  </main>;
}

function FullPage() {
  const query = new URLSearchParams(location.search);
  const initial = query.get('scene');
  const [scene,setScene] = useState<Scene>(initial && Object.hasOwn(scenes,initial) ? initial as Scene : 'canvas');
  if (query.get('wb-example')==='PageInspector') return <div className="pi-product">
    <Suspense fallback={<p>正在打开页面…</p>}><ProductPage scene={scene}/></Suspense></div>;
  return <Inspector key={scene} scene={scene} onScene={setScene}/>;
}
export default { id:'page-inspector', title:'全局画布' };
export const Inspect = { name:'全局画布',render:FullPage };
