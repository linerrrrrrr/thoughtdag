import { useEffect, useLayoutEffect, useState, type ComponentType } from 'react';
import type { Example } from '../example-types';
import { ReactFlow } from '@xyflow/react';
import { createStore } from 'zustand';
import TodoNode from '../../src/components/TodoNode';
import { TodoReplyProgress } from '../../src/components/TodoDialogue';
import type { StructuredReply } from '../../src/lib/answer-assets';
import type { ThoughtNode } from '../../src/types';
import { CodexVisual } from '../../src/components/CodexVisual';
import { ConversationLink } from '../../src/components/ConversationLink';
import ConversationSplit from '../../src/components/ConversationSplit';
import DiagnosticsPanel from '../../src/components/DiagnosticsPanel';
import ImportChatModal from '../../src/components/ImportChatModal';
import LandingExample from '../../src/components/LandingExample';
import LandingPage from '../../src/components/LandingPage';
import { AnswerMarkdown, HighlightedMarkdown, Markdown } from '../../src/components/Markdown';
import MaterialReader, { CanvasExportReader } from '../../src/components/MaterialReader';
import ProjectSwitcher from '../../src/components/ProjectSwitcher';
import AttachmentHost from '../../src/components/AttachmentHost';
import { openAttachment, useAttachmentNavigation } from '../../src/lib/open-attachment';
import QuestionAttachments, { QuestionAttachmentTray, QuestionFilePicker, SentQuestionAttachments } from '../../src/components/QuestionAttachments';
import SearchBar from '../../src/components/SearchBar';
import TaskMonitor, { SubscriptionUsage } from '../../src/components/TaskMonitor';
import Tutorial from '../../src/components/Tutorial';
import { readFileToAttachment } from '../../src/lib/attachments';
import { encodeBytes } from '../../src/lib/attachment-vault';
import { useUiStore } from '../../src/lib/ui-store';
import { useStore } from '../../src/store';
import { beginTask } from '../../src/store/running-tasks';
import type { Attachment } from '../../src/types';
import { focusExamples } from './content/focus';
import { documentExamples } from './content/documents';
import { researchExamples } from './content/research';
import { readingExamples } from './content/reading';
import { videoExamples } from './content/video';
import Offline from './content/offline';
import { createPreviewAgentBridge } from './controls/fixtures';
import { Again, answer, entry, html, makeExampleGraph, nodeId, OpenChild, paragraph, plain, question, ReadingSurface, useNode, webPage } from './content/fixtures';

const start = '首页与画布入口';
const reading = '阅读与展示';
const attachments = '提问附件';
function useFiles() {
  const [files, setFiles] = useState<Attachment[]>([plain]);
  const add = async (input: File[]) => {
    const next = await Promise.all(input.map(file => readFileToAttachment(file)));
    setFiles(items => [...items, ...next.filter((file): file is Attachment => !!file)]);
  };
  const remove = (id: string) => setFiles(items => items.filter(file => file.id !== id));
  const save = (id: string, patch: Partial<Attachment>) => setFiles(items => items.map(file => file.id === id ? { ...file, ...patch } : file));
  return { files, add, remove, save };
}
function ExampleFileHost({ files, save }: Pick<ReturnType<typeof useFiles>, 'files' | 'save'>) {
  const navigation = useAttachmentNavigation(files);
  return <AttachmentHost navigation={navigation} landingFiles={() => files} updateLanding={save} />;
}
function Landing() {
  const files = useFiles();
  const [draft, setDraft] = useState('');
  const [result, setResult] = useState('');
  return <><LandingPage question={draft} onQuestionChange={setDraft} attachments={files.files} pendingFiles={[]}
    onAttach={files.add} onRemoveAttachment={files.remove}
    onSubmit={() => setResult('已在样例中提交「' + draft + '」')} onOpenDocuments={async input => { await files.add(input); setResult('已添加 ' + input.length + ' 份材料'); }}
    onOpenExample={() => setResult('已选择示例画布')} draggingFiles={false} /><ExampleFileHost {...files} /><Tutorial />
    {result && <output className="fixed bottom-4 left-4 bg-card border border-line rounded-content p-2 text-control">{result}</output>}</>;
}
function Reader() {
  const readerId = useUiStore(s => s.readerNodeId);
  useLayoutEffect(() => {
    useStore.setState(s => ({
      nodes: s.nodes.map(n => {
        if (n.id === nodeId) return {...n, data: {...n.data, stepKind: 'file',
          attachments: [{ ...webPage, extractedText: paragraph }, plain]}};
        if (n.id === 'walk-source-1') return {...n, data: {...n.data, stepKind: 'file', attachments: [plain]}};
        return n;
      }),
      edges: s.edges.map(edge => edge.id === 'walk-edge-0' ? {...edge, source: nodeId, target: 'walk-source-0'} : edge),
    }));
    useUiStore.getState().setReaderNodeId(nodeId);
  }, []);
  return readerId ? <MaterialReader onLocate={id => useStore.setState({selectedNodeId: id})} />
    : <button type="button" onClick={() => useUiStore.getState().setReaderNodeId(nodeId)}>重新打开阅读器</button>;
}
function ExportReader() {
  const node = useNode();
  return <CanvasExportReader node={node} body={'<div data-reading-answer>' + html + '</div>'} dock={{ docked: false, collapsed: false, width: 0, maxWidth: 640 }} />;
}
function ReaderLink({ markdown = false }: { markdown?: boolean }) {
  useEffect(() => {
    // The real link can read only this in-memory example path in its isolated iframe.
    const previous = window.desktopLocal;
    window.desktopLocal = { read: async () => ({ ok: true, text: plain.content }), open: async () => ({ok: true, kind: 'file'}),
      reveal: async () => ({ok: true}), image: async () => null };
    return () => { window.desktopLocal = previous; };
  }, []);
  return <ReadingSurface>{markdown ? <Markdown base="E:/示例项目">{'[查看采样文件](./notes.txt)'}</Markdown>
    : <ConversationLink href="./notes.txt" base="E:/示例项目">观察记录.txt</ConversationLink>}</ReadingSurface>;
}
function SelectedPassage() {
  useEffect(() => {
    const observer = new MutationObserver(selectPassage);
    function selectPassage() {
      const passage = document.querySelector('[data-reader-highlight-content] p');
      const selection = window.getSelection();
      if (!passage || !selection) return;
      observer.disconnect();
      const range = document.createRange();
      range.selectNodeContents(passage);
      selection.removeAllRanges();
      selection.addRange(range);
      const box = range.getBoundingClientRect();
      passage.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: box.left + box.width / 2, clientY: box.bottom }));
    }
    observer.observe(document.body, { childList: true, subtree: true });
    selectPassage();
    return () => observer.disconnect();
  }, []);
  return <OpenChild selector="button[aria-pressed]" label="提取文本"><Reader /></OpenChild>;
}
function Split() {
  return <div className="conversation-surface" style={{ height: 250 }}><ConversationSplit nodeId={nodeId} enabled surface="panel"
    question={<div className="p-4 text-body">{[question, paragraph, question].map((s,i) => <p key={i}>{s}</p>)}</div>}
    answer={<div className="markdown-body p-4 text-body"><Markdown>{answer + '\n\n' + answer}</Markdown></div>} /></div>;
}
function ExampleCanvas() {
  const [opened, setOpened] = useState(false);
  return <><LandingExample onOpen={() => setOpened(true)} />{opened && <output className="text-control">已选择示例画布</output>}</>;
}
function Walkthrough() {
  const open = useUiStore(s => s.tutorialOpen);
  useLayoutEffect(() => {useUiStore.getState().setTutorialOpen(true);}, []);
  return <>{!open && <button type="button" onClick={() => useUiStore.getState().setTutorialOpen(true)}>查看使用指南</button>}<Tutorial /></>;
}
function Search() {
  const [open, setOpen] = useState(true);
  const [found, setFound] = useState('');
  return <><button type="button" onClick={() => setOpen(true)}>搜索画布</button>
    <SearchBar open={open} onClose={() => setOpen(false)} onLocate={id => {setFound(useStore.getState().nodes.find(n => n.id === id)?.data.question ?? '');setOpen(false);}} />
    {found && <p className="text-body">已定位 · {found}</p>}</>;
}
function FilePicker() {
  const {files, add, remove, save} = useFiles();
  return <><QuestionFilePicker onAttach={add} /><QuestionAttachmentTray source={{ kind: 'landing' }} files={files} pendingFiles={[]} onRemove={remove} /><ExampleFileHost files={files} save={save} /></>;
}
function FileTray() {
  const {files, add, remove, save} = useFiles();
  return <><QuestionAttachmentTray source={{ kind: 'landing' }} files={files} pendingFiles={[]} onRemove={remove} /><ExampleFileHost files={files} save={save} /><QuestionFilePicker onAttach={add} /></>;
}
function FileDialog() {
  const [initial] = useState<Attachment>({ ...plain, name: 'sample.svg', type: 'image/svg+xml',
    content: btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><circle cx="100" cy="50" r="36" fill="steelblue"/></svg>') });
  const [file, setFile] = useState(initial);
  const open = () => openAttachment({ kind: 'landing' }, file, 'edit');
  useEffect(() => { openAttachment({ kind: 'landing' }, initial, 'edit'); }, [initial]);
  return <><button type="button" onClick={open}>打开图片</button><ExampleFileHost files={[file]} save={(_, patch) => setFile(f => ({ ...f, ...patch }))} /></>;
}
function SentFiles() {
  useLayoutEffect(() => { useStore.setState(state => ({ nodes: state.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, attachments: [plain] } } : n) })); }, []);
  const node = useNode();
  return <><SentQuestionAttachments nodeId={nodeId} files={node.data.attachments} /><ExampleFileHost files={[]} save={() => {}} /></>;
}
function Project() {
  const [message, setMessage] = useState('');
  return <><ProjectSwitcher onSwitched={() => setMessage('已切换样例画布')} />{message && <output>{message}</output>}</>;
}
function Diagnostics() {
  const [found, setFound] = useState('');
  return <><DiagnosticsPanel onLocate={id => setFound(useStore.getState().nodes.find(n => n.id === id)?.data.question ?? '')} />{found && <output>{found}</output>}</>;
}
function Monitor({ usageOnly = false }: { usageOnly?: boolean }) {
  const [found, setFound] = useState('');
  useLayoutEffect(() => {
    const previous = window.desktopAgents;
    const now = Math.floor(Date.now() / 1000);
    window.desktopAgents = { ...createPreviewAgentBridge(), codexUsage: async () => ({
      planType: 'plus', credits: { balance: '12.5', unlimited: false },
      windows: [
        { remainingPercent: 64, windowMinutes: 300, resetsAt: now + 7200 },
        { remainingPercent: 85, windowMinutes: 10080, resetsAt: now + 259200 },
      ],
    }) };
    const walk = beginTask(useStore.getState, 'walk-survey', nodeId, question);
    const reading = beginTask(useStore.getState, 'reading', nodeId, '整理本周的阅读笔记');
    reading.update({ awaitingApproval: true });
    return () => { walk.finish(); reading.finish(); window.desktopAgents = previous; };
  }, []);
  if (usageOnly) return <div className="max-w-[376px] w-full bg-card"><SubscriptionUsage /></div>;
  return <OpenChild selector="[data-task-monitor-trigger]">
    <div className="canvas-toolbar"><TaskMonitor onLocate={task => setFound(task.question)} /></div>
    {found && <output>{found}</output>}
  </OpenChild>;
}
function MarkdownPreview() {
  return <ReadingSurface><Markdown>{'## 步行记录\n\n' + answer + '\n\n```text\n路线 A：河岸\n路线 B：市集\n```'}</Markdown></ReadingSurface>;
}
const visual = '<body style="font:16px system-ui;padding:16px"><details><summary>路线 A · 河岸</summary><p>沿岸有连续树荫。</p></details></body>';
// Export examples hydrate the application before they seed their own native canvas.
function example(title: string, group: string, description: string, render: ComponentType): Example {
  return { title, group, description, render };
}
const todoTypes = { thought: TodoNode };
function TodoProgressExample() {
  const [progress] = useState(() => createStore<StructuredReply>(() => ({
    reasoning: '正在核对各节的阅读进度。',
    text: '先复习 **线性方程组**，再练习消元法。\n\n- 整理系数矩阵\n- 用初等行变换求解',
  })));
  return <ReadingSurface><TodoReplyProgress progress={progress} /></ReadingSurface>;
}

function TodoExample({ overview = false }: { overview?: boolean }) {
  const node = useNode();
  useLayoutEffect(() => {
    useStore.setState(state => ({ nodes: state.nodes.map(n => n.id !== nodeId ? n : {
      ...n, data: { ...n.data, stepKind: 'todo', detailLevel: overview ? 'summary' : 'full', todo: {
        revision: 1, groups: [{ id: 'route', title: '街区调查', items: [{ id: 'river', title: '记录河岸步行路线', done: false }] }],
        turns: [{ id: 'walk', index: 0, versions: [{ id: 'v1', question, answer, model: 'example-chat', files: [], parents: [] }] }],
      } },
    }) }));
  }, [overview]);
  const display: ThoughtNode = { ...node, position: { x: 15, y: 15 }, width: 620, height: 430 };
  return <div style={{ height: 480 }}><ReactFlow<ThoughtNode> nodes={[{ ...display, type: 'thought' }]}
    nodeTypes={todoTypes} nodesDraggable={false} zoomOnScroll={false} /></div>;
}
const primary: Record<string, Example> = {
  TodoBody: entry('待办节点', reading, '在待办节点中展开对话和清单。', TodoExample),
  TodoReplyProgress: entry('待办对话生成中', reading, '查看正在生成的回答和公开思考摘要。', TodoProgressExample),
  TodoOverview: entry('待办概览', reading, '查看清单进度和下一项任务。', () => <TodoExample overview />),
  ...focusExamples, ...documentExamples, ...readingExamples, ...videoExamples, ...researchExamples,
  CodexVisual: entry('回答中的交互预览', reading, '在回答内展开示例路线，体验沙盒文档的独立交互。', () => <CodexVisual path="walking.html" title="路线观察" html={visual} />),
  ChatHtmlBlock: entry('聊天中的 HTML 预览', reading, '切换静态预览与源码，检查样式是否只作用于文档内部。', () =>
    <ReadingSurface><AnswerMarkdown text={'~~~html\n<style>body{padding:12px}h2{color:teal}</style><h2>目录</h2><ol><li>基本概念</li><li>例题</li></ol>\n~~~'} /></ReadingSurface>),
  ConversationLink: entry('对话内文件链接', reading, '点击查看样例文件，或用右键打开链接操作菜单。', ReaderLink),
  ConversationSplit: entry('问答分隔与拖动', reading, '拖动问题和回答之间的分隔线，改变两段内容的可见高度。', Split),
  DiagnosticsPanel: entry('画布诊断', start, '点击诊断按钮，查看当前示例画布的检查结果。', Diagnostics),
  ImportChatModal: entry('选择导入的对话', start, '勾选一条或多条示例对话，确认导入或关闭。', () => <Again>{close => <ImportChatModal conversations={['街区观察', '第二次采样'].map(title => ({title, source:'chatgpt', messageCount: 4, build: makeExampleGraph}))} onClose={close} onDone={close} />}</Again>),
  LandingExample: entry('首页示例画布', start, '查看节点间的连接，并选择载入示例。', ExampleCanvas),
  LandingPage: entry('首页提问区', start, '填写问题、选择模型、添加附件或打开指南。发送在当前样例内展示结果。', Landing),
  Markdown: entry('Markdown 正文', reading, '查看段落、列表与代码块，复制或选取其中内容。', MarkdownPreview),
  HighlightedMarkdown: entry('带高亮的 Markdown', reading, '查看标记内容在排版后的原文中所处的位置。', () => <ReadingSurface><HighlightedMarkdown content={paragraph + '\n\n' + answer} highlights={[{ id: 'shade', text: '树荫覆盖的路段' }]} /></ReadingSurface>),
  AnswerMarkdown: entry('回答正文', reading, '查看真实回答数据在阅读界面中的 Markdown 排版。', function Answer() {return <ReadingSurface><AnswerMarkdown data={useNode().data} /></ReadingSurface>;} ),
  MaterialReader: entry('材料阅读器', reading, '在示例材料的原文与文本视图之间切换，体验阅读器工具。', Reader),
  CanvasExportReader: entry('离线画布阅读器', reading, '阅读离线画布中的节点正文，操作阅读器的显示控件。', ExportReader),
  ProjectSwitcher: entry('画布项目切换器', start, '打开项目菜单，浏览两份样例画布及其管理操作。', Project),
  QuestionAttachments: entry('节点提问附件', attachments, '打开节点中的样例附件，编辑或移除文件。', () => <><QuestionAttachments nodeId={nodeId} /><ExampleFileHost files={[]} save={() => {}} /></>),
  QuestionAttachmentDialog: entry('图片附件预览', attachments, '查看原图，编辑名称或图片说明。', FileDialog),
  QuestionAttachmentTray: entry('草稿附件列表', attachments, '打开、移除或重新添加草稿附件。', FileTray),
  QuestionFilePicker: entry('提问文件选择器', attachments, '点回形针选择本机文件，所选附件显示在样例草稿中。', FilePicker),
  SentQuestionAttachments: entry('已发送的附件', attachments, '打开提问时附带的文件进行阅读。', SentFiles),
  SearchBar: entry('画布搜索', start, '输入「步行」「河岸」或「市集」，用方向键移动并回车定位结果。', Search),
  TaskMonitor: entry('跨画布任务', start, '查看两张示例画布的任务，选择一项显示对应的问题。', Monitor),
  SubscriptionUsage: entry('订阅额度', start, '查看示例账号的可用额度、重置时间和积分余额。', () => <Monitor usageOnly />, 'TaskMonitor'),
  Tutorial: entry('使用指南', start, '点击或使用左右方向键翻阅操作示例。', Walkthrough),
  OfflineCanvas: example('导出的离线画布', '离线 HTML', '拖动画布、浏览节点并打开阅读器。样例使用真实导出器生成独立的 HTML。', () => <Offline initial="canvas" />),
  OfflineDetails: example('离线节点详情', '离线 HTML', '在导出文件中打开节点详情，阅读后关闭，再切换到其他节点。', () => <Offline initial="details" />),
  OfflineReader: example('离线材料阅读器', '离线 HTML', '阅读导出文件中的附件，关闭阅读器后可重新打开材料。', () => <Offline initial="reader" />),
  OfflineFrames: example('离线分区导航', '离线 HTML', '从导航菜单选择「步行调查」，让离线画布定位到这个分区。', () => <Offline initial="frames" />),
};
const chart = '```mermaid\nflowchart LR\n  A[步行] --> B[记录] --> C[比较]\n```';
const blocks = '```text\n河岸路线：180 m\n市集路线：120 m\n```';
function md(text: string, diagrams: 'render' | 'placeholder' = 'render'): ComponentType {
  return () => <ReadingSurface><Markdown diagrams={diagrams}>{text}</Markdown></ReadingSurface>;
}
function imageUrl() {
  return new URL(import.meta.env.BASE_URL + 'covers/cover-thinking-map.png', location.href).href;
}
function InlineImage({ local }: { local?: boolean }) {
  useLayoutEffect(() => {
    if (!local) return;
    const previous = window.desktopLocal;
    window.desktopLocal = { read: async () => ({ok: false, reason: 'not-text'}), image: async () => imageUrl(),
      open: async () => ({ ok: true }), reveal: async () => ({ ok: true }) };
    return () => { window.desktopLocal = previous; };
  }, [local]);
  return <ReadingSurface><Markdown base={local ? 'E:/示例项目' : undefined}>{'![路线索引](' + (local ? './route.png' : imageUrl()) + ')'}</Markdown></ReadingSurface>;
}
function ImageReader() {
  const id = useUiStore(s => s.readerNodeId);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(imageUrl(), { signal: controller.signal }).then(r => r.arrayBuffer()).then(buffer => {
      if (controller.signal.aborted) return;
      const image: Attachment = { ...plain, id: 'walk-image', name: '观察索引.png', type: 'image/png', size: buffer.byteLength, content: encodeBytes(new Uint8Array(buffer)) };
      useStore.setState(s => ({nodes: s.nodes.map(n => n.id === nodeId ? {...n, data:{...n.data, stepKind:'file', attachments:[image]}} : n)}));
      useUiStore.getState().setReaderNodeId(nodeId);
      setLoaded(true);
    }).catch(error => { if (!controller.signal.aborted) throw error; });
    return () => controller.abort();
  }, []);
  if (!loaded) return <p role="status">正在打开图片…</p>;
  return id ? <MaterialReader onLocate={() => useStore.setState({selectedNodeId: nodeId})} />
    : <button type="button" onClick={() => useUiStore.getState().setReaderNodeId(nodeId)}>打开图片</button>;
}
function VisualParagraph() {
  const path = '/examples/walking.html';
  const ref = '\uE200visualize\uE202' + JSON.stringify({ path, title: '河岸路线' }) + '\uE201';
  return <ReadingSurface><Markdown visuals={[{path, html: visual}]}>{paragraph + '\n\n' + ref}</Markdown></ReadingSurface>;
}
function part(key: string, title: string, description: string, selector?: string, label?: string): Example {
  const base = primary[key];
  const View = base.render;
  return { ...base, title, description, render: selector ? () =>
    <OpenChild selector={selector} label={label}><View /></OpenChild> : View };
}
export const contentExamples: Record<string, Example> = {
  ...primary,
  ReferencePicker: part('TodoBody', '引用文件', '在资料区查看对话可用的文件。', '[data-file-picker]'),
  TodoModel: part('TodoBody', '待办对话模型', '查看当前待办对话的模型。'),
  TurnEditor: part('TodoBody', '待办对话编辑', '从已保存的对话进入编辑。', '[data-edit-question]'),
  TodoEntry: part('TodoBody', '待办对话轮次', '查看该轮问题和回答。'),
  ConversationLinkMenu: entry('对话链接右键菜单', reading, '打开本地文件预览、复制链接或定位到文件所在位置。', () =>
    <OpenChild selector="[data-local-path]" contextMenu><ReaderLink /></OpenChild>),
  FocusMoreMenu: part('FocusPanel', '节点详情更多菜单', '查看节点操作，复制或导出本轮对话。', '[data-export-omit="edit"] button[aria-expanded]'),
  MaterialSwitcherMenu: part('MaterialReader', '阅读器材料切换菜单', '选择另一份材料，阅读器的标题和正文会同步切换。', '[data-reader-material-picker] > button'),
  ReaderThreadRail: part('MaterialReader', '材料关联讨论栏', '从讨论列表中打开已有对话，查看关联回答。', '[data-grown-chips] button[data-export-reading-label]'),
  ReaderSelectionActions: entry('选文摘录', reading, '将选中文字摘录为画布上的 Markdown 节点。', SelectedPassage),
  MaterialClipRegion: part('MaterialReader', '材料区域截取', '在原文上按住鼠标并拖出矩形，松开完成摘录。', '[data-reader-clip-toggle]'),
  ReaderClipFlight: entry('摘录飞向画布的动画', reading, '点「摘到画布」，观察摘录飞向画布。再选一段文字可以重试。', SelectedPassage),
  FilePreview: part('ConversationLink', '文件链接预览窗', '浏览链接指向的本地示例并关闭预览。', '[data-local-path]'),
  ResizableConversation: part('ConversationSplit', '问答阅读分隔线', '拖动或用键盘调整问题与回答的阅读比例。'),
  PageFrame: part('HtmlMaterialView', '网页材料页面框', '在独立的文档页面里滚动和选取文字。'),
  Anchor: entry('Markdown 链接', reading, '打开正文中嵌入的文件链接，或查看右键菜单。', () => <ReaderLink markdown />),
  CodePre: entry('可复制代码块', reading, '悬停显示复制按钮，点击后会切换为已复制状态。', md(blocks)),
  DiagramPlaceholder: entry('暂缓渲染的图表', reading, '阅读界面以紧凑提示占据流程图的位置。', md(chart, 'placeholder')),
  Img: entry('Markdown 图片', reading, '查看正文内嵌的图像及其替代文字。', () => <InlineImage />),
  LocalImage: entry('对话中的本地图片', reading, '点击样例图片，或使用右键查看文件操作。', () => <InlineImage local />),
  MermaidBlock: entry('流程图与源码', reading, '悬停图表，点击右上角按钮在流程图与源码之间切换。', md(chart)),
  Paragraph: entry('带交互预览的回答段落', reading, '阅读正文并展开段落中嵌入的路线说明。', VisualParagraph),
  Pre: entry('Markdown 预格式块', reading, '查看代码与流程图使用的两种预格式内容。', md(blocks + '\n\n' + chart)),
  Table: entry('Markdown 表格', reading, '对照每条路线的长度和遮荫记录。', md('| 路线 | 长度 | 遮荫 |\n| --- | ---: | --- |\n| 河岸 | 180 m | 连续 |\n| 市集 | 120 m | 间断 |')),
  ImageFigure: entry('阅读器图片画幅', reading, '在阅读器中查看原图，调整缩放或框选局部。', ImageReader),
  ReaderOverlay: part('MaterialReader', '材料阅读面板', '切换原文与文本视图，在面板中滚动阅读。'),
  Output: part('NotebookCells', '笔记本执行结果', '对照代码单元和本地文件保存的输出值。'),
  PdfComment: part('PdfDocumentView', 'PDF 批注编辑器', '选择评论工具，点击高亮文字查看或编辑评论。', '[data-pdf-mode="comment"]'),
  PdfOriginalPage: part('PdfDocumentView', 'PDF 原始页面', '阅读原生分页文本，切换评论模式查看批注。'),
  PdfPageSurface: part('PdfDocumentView', 'PDF 页面图像与文本层', '选取页面文字，或使用高亮工具标记原文。'),
  ProjectUuid: part('ProjectSwitcher', '画布唯一标识', '点项目名称下方的 UUID，复制画布标识。', '[data-project-switcher] button'),
  AttachmentHost: part('SentQuestionAttachments', '打开附件', '从已发送的问题查看附件。', '[data-attachment-open]'),
  AttachmentMenu: entry('附件右键菜单', attachments, '在已发送的附件上打开菜单，检查打开和另存为操作。', () =>
    <OpenChild selector="[data-attachment-open]" contextMenu><SentFiles /></OpenChild>),
  AttachmentBody: part('SentQuestionAttachments', '附件阅读正文', '阅读已保存的文件内容。', '[data-attachment-open]'),
  FileContent: part('SentQuestionAttachments', '文本附件', '在右栏阅读原始文本。', '[data-attachment-open]'),
  AttachmentDetails: part('SentQuestionAttachments', '附件详情', '返回原页或关闭右侧文件详情。', '[data-attachment-open]'),
  AttachmentEditFields: part('QuestionAttachmentTray', '附件名称和文本', '编辑文件名和模型可读文本并保存。', '[data-attachment-open]'),
  ReadingPanelShell: part('FocusPanel', '右侧阅读栏', '拖动左边缘调整阅读宽度。'),
  AttachmentRowButton: part('AttachmentsSection', '资料页附件入口', '从文件名或缩略图进入附件。'),
  ImageDialog: part('QuestionAttachmentDialog', '图片原图预览', '在适合窗口与原始尺寸之间切换。'),
  QuestionAttachmentTile: part('QuestionAttachmentTray', '提问附件标签', '点附件标签查看详情，或使用移除按钮。'),
  OfficeDocumentView: part('OfficeDocumentEditor', '办公文档工作区', '检查阅读页、编辑入口和文件的保存状态。'),
  HighlightBranchPicker: part('HighlightBranchLink', '高亮分支选择', '展开分支列表，用方向键切换，按 Esc 返回入口。', '[data-highlight-branch-link]'),
  OfficeDocumentPreview: part('OfficeDocumentEditor', '办公文档阅读页', '检查阅读页暂不可用时的提示和重试入口。'),
  Card: part('Tutorial', '指南图例中的节点', '查看图例中节点轮廓与状态，再翻页比较不同操作。'),
  DIAGRAMS: part('Tutorial', '指南操作图解', '逐页查看节点、连线和阅读操作的图解。'),
};
