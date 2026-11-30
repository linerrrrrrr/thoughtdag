import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { makeNode } from '../../../src/lib/import-chat';
import { appSettings } from '../../../src/lib/disk-storage';
import { useUiStore } from '../../../src/lib/ui-store';
import { useStore } from '../../../src/store';
import { makeExampleGraph, nodeId, plain } from './fixtures';
import type { ThoughtNode } from '../../../src/types';

const App = lazy(() => import('../../../src/App'));
type OpenView = 'canvas' | 'details' | 'reader' | 'frames';

function exportGraph() {
  const { nodes, edges } = makeExampleGraph();
  const frame: ThoughtNode = makeNode('步行调查', '');
  frame.id = 'walking-frame';
  frame.data.stepKind = 'frame';
  frame.position = { x: -42, y: -80 };
  frame.style = { width: 870, height: 460 };
  frame.width = 870; frame.height = 460;
  const qa = nodes.find(node => node.id === nodeId)!;
  qa.position = { x: 20, y: 0 };
  qa.width = 370; qa.height = 260; qa.style = {width: 370, height: 260};
  qa.data.isCollapsed = false;
  const material = nodes[0];
  material.position = { x: 430, y: 40 };
  material.width = 290; material.height = 210; material.style = { width: 290, height: 210 };
  material.data.stepKind = 'file';
  material.data.attachments = [plain];
  return { nodes: [frame, qa, material], edges: [edges[0]] };
}
export default function Offline({ initial }: { initial: OpenView }) {
  const [revision,setRevision] = useState(0);
  useEffect(() => {
    const hot = import.meta.hot;
    if (!hot) return;
    // A completed export embeds its CSS and DOM. Re-run the product exporter
    // against a freshly mounted canvas once the development update is applied.
    const refresh = () => setRevision(value => value + 1);
    hot.on('vite:afterUpdate',refresh);
    return () => hot.off('vite:afterUpdate',refresh);
  },[]);
  return <OfflineExport key={revision} initial={initial}/>;
}

function OfflineExport({ initial }: { initial: OpenView }) {
  const graph = useRef<ReturnType<typeof exportGraph> | null>(null);
  const [mounted, setMounted] = useState(false);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!source) return;
    // The exported document already owns its native UI scale.
    const previous = document.body.style.zoom;
    document.body.style.zoom = '1';
    return () => { document.body.style.zoom = previous; };
  }, [source]);
  useEffect(() => {
    let active = true;
    void Promise.resolve(useStore.persist.rehydrate()).then(() => {
      if (!active) return;
      graph.current = exportGraph();
      appSettings.setItem('thoughtdag.tutorialDone', '1');
      useStore.setState({ ...graph.current, selectedNodeId: null, selectedNodeIds: [] });
      useUiStore.setState({ tutorialOpen:false, readerNodeId:null, readerMode:'full' });
      setMounted(true);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!mounted || !surface.current || !graph.current) return;
    let active = true;
    let started = false;
    const host = surface.current;
    const snapshot = graph.current;
    const observer = new MutationObserver(capture);
    function capture() {
      if (started || !host.querySelector('.react-flow__node[data-id="' + nodeId + '"]') ||
          !host.querySelector('[data-frame-nav-trigger]')) return;
      started = true; observer.disconnect();
      void (async () => {
        // Let React Flow publish measured geometry before freezing the native canvas.
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const { buildCanvasHtml } = await import('../../../src/lib/canvas-html');
        if (!active) return;
        const html = await buildCanvasHtml('街区观察 · 离线画布', snapshot.nodes, snapshot.edges);
        if (active) setSource(html);
      })().catch(err => { if (active) setError(String(err)); });
    }
    observer.observe(host, {childList:true, subtree:true});
    capture();
    return () => { active = false; observer.disconnect(); };
  }, [mounted]);
  if (error) return <p role="alert">{error}</p>;
  if (source) return <iframe title="街区观察 · 离线 HTML 画布" data-offline-example={initial}
    srcDoc={source} sandbox="allow-same-origin allow-scripts" style={{position:'fixed',inset:0,width:'100%',height:'100%',border:0}}
    onLoad={event => {
      const doc = event.currentTarget.contentDocument;
      if (initial === 'details') doc?.querySelector<HTMLElement>('[data-node-details="' + nodeId + '"]')?.click();
      if (initial === 'reader') doc?.querySelector<HTMLElement>('[data-export-node="walk-source-0"]')?.click();
      if (initial === 'frames') doc?.querySelector<HTMLElement>('[data-frame-nav-trigger]')?.click();
    }} />;
  return <><p role="status" className="text-control">正在生成可独立阅读的本地画布…</p>
    {mounted && <div style={{position:'fixed',inset:0,opacity:0,pointerEvents:'none'}} aria-hidden="true">
      <div ref={surface} id="root" style={{position:'fixed',inset:0}}><Suspense><App /></Suspense></div>
    </div>}</>;
}
