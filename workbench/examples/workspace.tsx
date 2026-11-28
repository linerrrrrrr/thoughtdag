import { useEffect, useState, type ComponentType } from 'react';
import App from '../../src/App';
import { useStore } from '../../src/store';
import { useProjects } from '../../src/store/projects';
import { makeExampleGraph } from './content/fixtures';
import type { Example } from '../example-types';
import splash from '../../runtime/status-pages/splash.html?raw';
import authorized from '../../runtime/status-pages/authorized.html?raw';
import startupError from '../../runtime/status-pages/startup-error.html?raw';
import statusStyles from '../../runtime/status-pages/typography.css?raw';
import cursorStyles from '../../runtime/design-system/cursors.css?raw';

function Workspace({ initial = 'canvas' }: { initial?: 'canvas' | 'more' | 'edge' | 'map' }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    void Promise.resolve(useStore.persist.rehydrate()).then(() => {
      if (!mounted) return;
      const graph = makeExampleGraph();
      graph.nodes.forEach((node, i) => { node.position = { x: i * 610, y: (i % 2) * 170 }; });
      useStore.setState(graph);
      const now = Date.now();
      useProjects.setState({ activeId: 'workbench', projects: [{ id:'workbench', name:'街区观察', createdAt: now, updatedAt: now }] });
      setReady(true);
    });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!ready || initial === 'canvas') return;
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 60) { clearInterval(timer); return; }
      if (initial === 'more') {
        const trigger = document.querySelector<HTMLButtonElement>('[data-toolbar-more]');
        if (trigger) { trigger.click(); clearInterval(timer); }
      } else if (initial === 'edge') {
        const edge = document.querySelector('.react-flow__edge-interaction');
        if (edge) {
          edge.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, clientX:innerWidth / 2, clientY:innerHeight / 2 }));
          clearInterval(timer);
        }
      } else if (document.querySelector('[data-map-dock]')) clearInterval(timer);
      else document.querySelector<HTMLButtonElement>('.react-flow__controls-zoomout')?.click();
    }, 125);
    return () => clearInterval(timer);
  }, [initial, ready]);
  return ready ? <div style={{ position:'fixed', inset:0 }}><App /></div> : null;
}

function StatusPage({ html }: {html:string}) {
  const content = html.replace(/<link[^>]+href="typography.css"[^>]*>/, '<style>' + statusStyles + '</style>')
    .replace(/<link[^>]+href="\.\.\/design-system\/cursors.css"[^>]*>/, '<style>' + cursorStyles + '</style>')
    .replace("new URLSearchParams(location.search).get('port')", "'3001'");
  return <iframe title="桌面状态页" srcDoc={content} style={{width:'100%', minHeight:'85vh', border:0}} />;
}
function entry(title:string, group:string, description:string, render:ComponentType): Example {
  return { title, group, description, render };
}
function Startup() {
  const [opened,setOpened] = useState(false);
  useEffect(() => {
    const ready = () => setOpened(true);
    window.addEventListener('workbench-project-ready',ready);
    localStorage.setItem('thoughtdag.lang','zh');
    void import('../../src/main.tsx?wb-boot');
    return () => window.removeEventListener('workbench-project-ready',ready);
  },[]);
  return opened ? <Workspace /> : <div id="root" />;
}
export const workspaceExamples: Record<string,Example> = {
  App: entry('推进版工作区','工作区','在本地样例画布中选择节点、打开侧栏，或从工具栏进入设置。',Workspace),
  Canvas: entry('画布工作面','工作区','平移、缩放或选择示例图中的节点和连线。',Workspace),
  NodeDispatch: entry('画布节点类型','画布节点','选择示例画布里的问答和资料节点，比较各自的外观与操作。',Workspace),
  StartupProgress: entry('本地数据启动进度','应用启动','查看数据核对进度；样例读取完成后进入画布。',Startup),
  BrowserImportChoice: entry('旧画布导入选择','应用启动','选择直接打开或导入示例旧画布，观察启动提示和完成后的画布。',Startup),
  StartupFailure: entry('本地数据启动失败','应用启动','在示例错误提示中点击重试，重新读取并进入画布。',Startup),
  MoreActions: entry('更多操作菜单','画布工具','从已展开的更多菜单选择一个工具，按 Esc 收起。',() => <Workspace initial="more" />),
  EdgeContextMenu: entry('连线右键菜单','画布工具','从连线的右键菜单查看或编辑连线属性。关闭后可在示例连线上再次右键打开。',() => <Workspace initial="edge" />),
  ThoughtMapPill: entry('思路地图与继续工作入口','画布工具','在缩远的画布底边打开思路地图，或回到最近处理的节点。',() => <Workspace initial="map" />),
  DesktopSplash: entry('启动等待页','桌面状态','查看桌面应用启动时的标志与进度动画。',() => <StatusPage html={splash} />),
  DesktopAuthorization: entry('授权完成页','桌面状态','查看授权完成后呈现给用户的确认信息。',() => <StatusPage html={authorized} />),
  DesktopStartupError: entry('启动失败页','桌面状态','查看启动失败时显示的服务端口和提示。',() => <StatusPage html={startupError} />),
};
