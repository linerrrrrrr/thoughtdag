import { useEffect, useLayoutEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { Example } from '../../example-types';
import { makeNode } from '../../../src/lib/import-chat';
import { setModelsCache } from '../../../src/lib/use-models';
import { useStore } from '../../../src/store';
import { useProjects } from '../../../src/store/projects';
import type { Attachment, RecallItem, ThoughtNode } from '../../../src/types';

export const nodeId = 'walking-observation';
export const question = '怎样记录步行路线上的遮荫？';
export const answer = '先选两条距离相近的路线，在同一时段步行一次。\n\n- 记录有树荫的路段。\n- 标出行人停留的位置。\n- 比较两条路线的观察结果。';
export const paragraph = '树荫覆盖的路段，停留时间较长。';
export const html = '<article><h1>街区观察记录</h1><p>' + paragraph + '</p><h2>采样方法</h2><p>在中午与傍晚沿同一路线步行。</p></article>';
export const plain: Attachment = { id: 'walking-notes', name: '步行观察.txt', content: paragraph + '\n路线 A · 河岸\n路线 B · 市集',
  type: 'text/plain', size: 122, addedAt: '2025-06-01T10:00:00Z' };
export const webPage: Attachment = { ...plain, id: 'walking-article', name: '街区观察.html', type: 'text/html', content: html };
const toolStep: Attachment = { ...plain, id: 'walk-read', name: 'tool: Read', op: 'read' };
export const notebook: Attachment = { ...plain, id: 'walking-notebook', name: '路线比较.ipynb', type: 'application/x-ipynb+json', content: JSON.stringify({
  nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { language: 'python' } }, cells: [
    { cell_type: 'markdown', source: ['## 路线比较\n', '比较两次观察记录的树荫长度。'] },
    { cell_type: 'code', execution_count: 1, source: ['shade = [120, 180]\n', 'print(sum(shade))'], outputs: [{ output_type: 'stream', name: 'stdout', text: ['300\n'] }] },
  ],
}) };
export const recall: RecallItem = { id: 'walk-recall', kind: 'turn', runner: 'thoughtdag', session: 'previous-walk', turn: 1, title: '河岸观察',
  cwd: '街区研究', file: '采样笔记', open: '', matched: ['遮荫'], text: paragraph, tokens: 18 };
export function makeExampleGraph() {
  const primary = makeNode(question, answer);
  primary.id = nodeId;
  Object.assign(primary.data, { responses: ['先选两条路线。', answer], responseIndex: 1, attachments: [plain, toolStep], nodeNumber: 3,
    recallItems: [recall], agentSession: { runtime: 'codex', sessionId: 'walk-example', sessionFile: null, cwd: '示例项目/街区研究', effort: 'medium', continued: true } });
  const origins = ['河岸路段', '市集路段'].map((name, index) => {
    const node = makeNode(name, paragraph);
    node.id = 'walk-source-' + index;
    node.data.nodeNumber = index + 1;
    return node;
  });
  return { nodes: [...origins, primary], edges: origins.map((source, i) => ({ id: 'walk-edge-' + i, source: source.id, target: nodeId, data: { contextOrder: i } })) };
}

function Seed({ children }: { children: ReactNode }) {
  const ready = useStore(state => state.nodes.some(node => node.id === nodeId));
  useLayoutEffect(() => {
    const graph = makeExampleGraph();
    useStore.setState({ ...graph, selectedNodeId: nodeId });
    const now = Date.parse('2025-06-01T10:00:00Z');
    useProjects.setState({ activeId: 'walk-survey', projects: ['街区观察', '阅读笔记'].map((name, i) =>
      ({ id: i === 0 ? 'walk-survey' : 'reading', name, createdAt: now, updatedAt: now })) });
    setModelsCache({ default: 'example-chat', models: [{ id: 'example-chat', provider: 'API', name: '示例模型', sourceId: 'example-api', sourceLabel: '示例连接', vision: false }], agentsPending: false });
  }, []);
  return ready ? children : null;
}

export function entry(title: string, group: string, description: string, View: ComponentType, source?: string): Example {
  return { title, group, description, source, render: () => <Seed><View /></Seed> };
}
export function useNode(): ThoughtNode {
  return useStore(s => s.nodes.find(n => n.id === nodeId)!);
}
export function Again({ children, label = '重新打开' }: { children: (close: () => void) => ReactNode; label?: string }) {
  const [open, setOpen] = useState(true);
  return open ? children(() => setOpen(false)) : <button type="button" className="rounded-control border border-line px-3 py-2 text-control" onClick={() => setOpen(true)}>{label}</button>;
}
export function ReadingSurface({ children }: { children: ReactNode }) {
  return <div className="markdown-body text-body text-ink" style={{ width: 'min(100%, 52rem)', padding: 16 }}>{children}</div>;
}

/** Open a named child through the same control as the application, including asynchronously mounted editors. */
export function OpenChild({ children, selector, label, contextMenu }: { children: ReactNode; selector: string; label?: string; contextMenu?: boolean }) {
  useEffect(() => {
    let completed = false;
    const observer = new MutationObserver(open);
    function open() {
      if (completed) return;
      const button = [...document.querySelectorAll<HTMLElement>(selector)].find(el => !label || el.textContent?.trim() === label);
      if (!button || button.matches(':disabled')) return;
      completed = true;
      observer.disconnect();
      if (contextMenu) {
        const box = button.getBoundingClientRect();
        button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: box.left + box.width / 2, clientY: box.bottom }));
      } else button.click();
    }
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    open();
    return () => observer.disconnect();
  }, [selector, label, contextMenu]);
  return children;
}
