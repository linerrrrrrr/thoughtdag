import { useEffect, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { copyText } from '../../../src/lib/export';
import type { Attachment } from '../../../src/types';
import { encodeBytes } from '../../../src/lib/attachment-vault';
import { useStore } from '../../../src/store';
import { parseNotebook } from '../../../src/lib/notebook';
import { HtmlMaterialView } from '../../../src/components/HtmlMaterialView';
import { NotebookCells, NotebookView } from '../../../src/components/NotebookView';
import DocumentAttachmentCard from '../../../src/components/DocumentAttachmentCard';
import DocumentActionsMenu from '../../../src/components/DocumentActionsMenu';
import DocumentEditPreview from '../../../src/components/DocumentEditPreview';
import DocumentOriginalButton from '../../../src/components/DocumentOriginalButton';
import DocumentRichBody from '../../../src/components/DocumentRichBody';
import FileIdentity from '../../../src/components/FileIdentity';
import FileAttachmentHeader from '../../../src/components/FileAttachmentHeader';
import { StructureEntry, StructureHost } from '../../../src/components/StructureEntry';
import { ChapterRequests, LiveChatAnswer } from '../../../src/components/structure/ChapterRequests';
import { RecognitionLog } from '../../../src/lib/structure/recognition-log';
import { useUiStore } from '../../../src/lib/ui-store';
import MaterialReader from '../../../src/components/MaterialReader';
import AgentRulesFile from '../../../src/components/AgentRulesFile';
import FileTextPreview, { StreamingFileText } from '../../../src/components/FileTextPreview';
import OfficeDocumentEditor, { OfficeNavigationMenu } from '../../../src/components/OfficeDocumentEditor';
import OfficeSheetTabs from '../../../src/components/OfficeSheetTabs';
import { HighlightBranchLink } from '../../../src/components/HighlightBranchLink';
import PdfDocumentView from '../../../src/components/PdfDocumentView';
import { Again, entry, html, nodeId, notebook, OpenChild, paragraph, plain, webPage } from './fixtures';
import { TopicBody } from '../../../src/components/TopicBody';
import docxUrl from './field-note.docx?url';
import pdfUrl from './field-note.pdf?url';

const group = '文档与附件';
const doc: Attachment = { ...plain, id: 'walking-docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  name: '街区观察记录.docx', content: '', documentHtml: html, extractedText: paragraph };
const pdf: Attachment = { ...plain, id: 'walking-pdf', type: 'application/pdf', name: '路线采样.pdf', content: '', numPages: 2, extractedText: 'Field notes',
  pdfAnnotations: [{ id: 'walk-mark', kind: 'note', page: 1, rects: [[0.08, 0.22, 0.35, 0.03]], color: '#ffe467', text: 'Field notes', comment: '补一次傍晚的观察。', createdAt: '2025-06-01T10:00:00Z' }] };

function NativeFile({ format, children }: { format: 'pdf' | 'docx'; children: (attachment: Attachment) => ReactNode }) {
  const attachmentId = format === 'pdf' ? pdf.id : doc.id;
  const file = useStore(s => s.nodes.find(n => n.id === nodeId)?.data.attachments?.find(a => a.id === attachmentId));
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const res = await fetch(format === 'pdf' ? pdfUrl : docxUrl, { signal: controller.signal });
      if (!res.ok) throw Error(res.statusText);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (controller.signal.aborted) return;
      const attachment = { ...(format === 'pdf' ? pdf : doc), size: bytes.length, content: encodeBytes(bytes) };
      useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === nodeId
        ? { ...node, data: { ...node.data, attachments: [attachment] } } : node) }));
    })().catch(err => { if (!controller.signal.aborted) setError(String(err)); });
    return () => controller.abort();
  }, [format]);
  if (error) return <p role="alert">{error}</p>;
  return file ? children(file) : <p role="status">正在打开示例文件…</p>;
}

function ChapterPdfExample() {
  return <NativeFile format="pdf">{file =>
    <OpenChild selector="[data-structure-open][aria-expanded=false]">
      <FileAttachmentHeader attachment={file}><StructureEntry nodeId={nodeId} file={file} /></FileAttachmentHeader>
      <StructureHost />
    </OpenChild>}
  </NativeFile>;
}

function ConversationStructureExample() {
  const data = useStore(s => s.nodes.find(n => n.id === nodeId)?.data);
  useEffect(() => {
    const response = ['## 河岸路线', paragraph, '### 桥下步道', '**树荫连续**，适合午后步行。',
      '## 街道路线', '- 对照公交站的位置。\n- 记录行人停留时间。'].join('\n\n');
    useStore.setState(s => ({ nodes: s.nodes.map(node => node.id === nodeId
      ? { ...node, data: { ...node.data, response, responses: [response], responseIndex: 0 } } : node) }));
    return () => {
      if (useUiStore.getState().structureTarget?.nodeId === nodeId) useUiStore.setState({ structureTarget: null });
    };
  }, []);
  return data?.response.startsWith('## 河岸路线') ? <OpenChild selector="[data-structure-open][aria-expanded=false]">
    <StructureEntry nodeId={nodeId} data={data} label /><StructureHost />
  </OpenChild> : null;
}

const chapterLog = new RecognitionLog([{
  messages: [{ role: 'user', content: '按时间和地点划分章节。' }], requested: 'example-chat',
  startedAt: 1000, dispatchedAt: 1100, endedAt: 5200, state: 'complete', updates: 3,
  text: '## 步行记录\n\n保留**原编号**。\n\n| 编号 | 时段 | 地点 |\n| --- | --- | --- |\n| `01` | 清晨 | 东岸 |\n| `02` | 傍晚 | 桥下 |',
}]);
function RequestExample() {
  return <Again>{close => <div className="st-layer"><div className="st-dialog">
    <ChapterRequests log={chapterLog} close={close} />
  </div></div>}</Again>;
}
function ChapterResponseExample() {
  return <div className="st-chat side-chat-window" data-type-surface="conversation"
    style={{ position: 'relative', width: 'min(100%, 22rem)', height: 'min(80vh, 26rem)' }}>
    <div className="side-chat-body conversation-node"><div className="branch-log st-chat-log">
      <article className="side-chat-turn st-chat-turn"><LiveChatAnswer log={chapterLog} /></article>
    </div></div>
  </div>;
}

function StructureExample({ mode = 'open' }: { mode?: string }) {
  const file = useStore(s => s.nodes.find(n => n.id === nodeId)?.data.attachments[0]);
  useEffect(() => {
    const content = ['# 河岸路线', paragraph, '## 桥下步道', '树荫连续，适合午后步行。', '## 观景平台', '下午两点，阳光直射平台。',
      '# 街道路段', '两侧均有公交站。', '## 街角广场', '傍晚，树下开始聚集等车的人。', '## 市集入口', '沿着树荫步行到市集。'].join('\n\n');
    const paper = { ...plain, id: 'walking-structure', name: '步行观察.md', type: 'text/markdown', content, size: new TextEncoder().encode(content).length };
    useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === nodeId
      ? { ...node, data: { ...node.data, stepKind: 'file', attachments: [paper] } } : node) }));
    if (mode === 'reader') useUiStore.getState().setReaderNodeId(nodeId, { attachmentId: paper.id });
    return () => {
      const ui = useUiStore.getState();
      if (ui.structureTarget?.nodeId === nodeId) useUiStore.setState({ structureTarget: null });
      if (ui.readerNodeId === nodeId) ui.setReaderNodeId(null);
    };
  }, [mode]);
  if (file?.id !== 'walking-structure') return null;
  if (mode === 'reader') return <><MaterialReader onLocate={() => {}} /><StructureHost /></>;
  const header = <FileAttachmentHeader attachment={file}><StructureEntry nodeId={nodeId} file={file} /></FileAttachmentHeader>;
  const target = mode === 'select' || mode === 'edit' ? '[data-structure-item] [data-chapter]' : '[data-structure-' + mode + ']';
  return <>
    {mode === 'entry' ? header : <OpenChild selector="[data-structure-open][aria-expanded=false]">{header}</OpenChild>}
    <StructureHost />
    {mode !== 'entry' && mode !== 'open' && <OpenChild selector={target}>{null}</OpenChild>}
    {mode === 'edit' && <OpenChild selector="[data-structure-edit]">{null}</OpenChild>}
  </>;
}

function RulesExample() {
  const file = useStore(s => s.nodes.find(n => n.id === nodeId)?.data.attachments[0]);
  useEffect(() => {
    const content = '# 观察记录\n\n- 写明观察时间和地点。\n- 标出还需实地核对的细节。';
    const rules = { ...plain, id: 'walking-rules', name: 'AGENTS.md', content, size: new TextEncoder().encode(content).length };
    useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === nodeId
      ? { ...node, data: { ...node.data, stepKind: 'file', attachments: [rules] } } : node) }));
  }, []);
  return file?.id === 'walking-rules' ? <AgentRulesFile canvasId="walk-survey" nodeId={nodeId}
    attachment={file} fill={false} onEditingChange={() => {}} /> : null;
}

// Ordered worksheet metadata from the public FY25 Q4 financial statements.
const sheets = [
  { id: '1', title: 'Splash', part: 'xl/worksheets/sheet1.xml' },
  { id: '2', title: 'Income Statements', part: 'xl/worksheets/sheet2.xml' },
  { id: '15', title: 'Comprehensive Income', part: 'xl/worksheets/sheet3.xml' },
  { id: '3', title: 'Balance Sheets', part: 'xl/worksheets/sheet4.xml' },
  { id: '4', title: 'Cash Flows', part: 'xl/worksheets/sheet5.xml' },
];
function SheetNavigation() {
  const [activeId, select] = useState(sheets[0].id);
  return <div className="flex w-full min-w-0 flex-col gap-2">
    <div className="flex justify-end">
      <DocumentActionsMenu>
        <OfficeNavigationMenu overview={{ format: 'xlsx', entries: sheets, truncated: true }}
          disabled={false} onSelect={index => select(sheets[index].id)} />
      </DocumentActionsMenu>
    </div>
    <OfficeSheetTabs sheets={sheets} activeId={activeId} onSelect={select} />
  </div>;
}

function NativeDocument() {
  return <NativeFile format="docx">{file => <div data-reader-body className="w-full min-w-0 flex flex-col" style={{height:'88vh'}}>
    <OfficeDocumentEditor nodeId={nodeId} attachment={file} compact />
  </div>}</NativeFile>;
}
function PdfExample() {
  return <NativeFile format="pdf">{file => <div className="w-full min-w-0" style={{ height: '82vh', overflow: 'auto' }}>
    <PdfDocumentView nodeId={nodeId} attachment={file} />
  </div>}</NativeFile>;
}
function HtmlExample() {
  const [selection, setSelection] = useState('');
  return <><HtmlMaterialView source={webPage.content} onSelect={s => setSelection(s?.text ?? '')} />
    {selection && <output className="text-control">已选文字 · {selection}</output>}</>;
}

export const documentExamples = {
  TopicPdf: entry('主题原始版面', group, '按文档保存时的宽度阅读主题正文。', () =>
    <NativeFile format="pdf">{file => <div style={{ width: 480 }}><TopicBody body={paragraph} width={480}
      bodyDocument={{ pdf: file.content, docx: '', width: 480, aspect: 1.414 }} /></div>}</NativeFile>),
  TopicReflow: entry('主题正文换行', group, '缩窄主题后检查正文的换行和段落。', () =>
    <NativeFile format="docx">{file => <div style={{ width: 360 }}><TopicBody body={paragraph} width={360}
      bodyDocument={{ docx: file.content, pdf: '', width: 480, aspect: 1.414 }} /></div>}</NativeFile>),
  StructureEntry: entry('章节结构入口', group, '点击文件名旁的章节图标，打开树图与原文。', () => <StructureExample mode="entry" />),
  StructureHost: entry('章节结构窗口', group, '关闭后从同一文件重新打开，检查未应用的草稿。', StructureExample),
  StructureManager: entry('章节结构', group, '展开河岸路线，沿着流带核对原文，按需调整章节。', StructureExample),
  ChapterStatus: entry('文档读取状态', group, '重新提取已有的标题，检查读取提示和停止操作。', () => <StructureExample mode="read" />),
  ChapterDivider: entry('树图与原文的分隔线', group, '拖动原文左侧分隔线，检查相邻范围是否对齐。', StructureExample),
  ChapterWorkspace: entry('章节工作区', group, '从原文定位树图节点，再从章节返回对应段落。', StructureExample),
  Panel: entry('章节操作弹窗', group, '在弹窗外点击一次，回到章节工作区。', () => <StructureExample mode="ai" />),
  RecognitionPanel: entry('AI 识别章节', group, '输入划分要求，按 Esc 收起后再打开检查草稿。', () => <StructureExample mode="ai" />),
  ProposalPanel: entry('提取结果预览', group, '移除一个原有标题，再次提取标题，确认要恢复的内容。', StructureExample),
  ParentOptions: entry('所属章节', group, '在编辑窗口中选择所属章节。', () => <StructureExample mode="edit" />),
  ChapterEditor: entry('编辑章节', group, '点击章节名称，输入新名称并保存到草稿。', () => <StructureExample mode="edit" />),
  GapEditor: entry('归类原文', group, '移除章节并保留未归类的原文，再从底部选择所属章节。', StructureExample),
  ConfirmPanel: entry('放弃章节更改', group, '编辑标题后点取消更改，按 Esc 返回草稿。', () => <StructureExample mode="edit" />),
  ChapterFinder: entry('章节与原文搜索', group, '输入桥下，按回车逐项跳转。', () => <StructureExample mode="search" />),
  ChapterHeader: entry('章节窗口标题栏', group, '拖动标题栏，切换最大化，检查搜索和标尺入口。', StructureExample),
  RulerIcon: entry('标尺入口图标', group, '打开标尺显示，检查图标与菜单的状态。', () => <StructureExample mode="visibility" />),
  RulerPreview: entry('标尺预览', group, '悬停标题层级，观察小书上的对应刻度。', () => <StructureExample mode="visibility" />),
  RulerOptions: entry('标尺层级', group, '分别勾选一级和二级标题，确认刻度数量变化。', () => <StructureExample mode="visibility" />),
  RulerCard: entry('概览标尺', group, '切换开关和各级标题，检查小书预览。', () => <StructureExample mode="visibility" />),
  ChapterLabelPreview: entry('章节标尺标签预览', group, '在章节对话中预览标签建议，核对对应章节后再决定是否采用。', () => <StructureExample mode="chat-toggle" />),
  ChapterStream: entry('章节对话正文', group, '缩窄侧栏，检查标题、加粗文字和表格编号。', ChapterResponseExample),
  LiveChatAnswer: entry('章节识别回答', group, '核对模型、请求进度和同一条回答的排版。', ChapterResponseExample),
  ChapterRequests: entry('章节请求记录', group, '展开输入消息，对照原始回答。', RequestExample),
  RequestState: entry('章节请求状态', group, '核对状态、用时和已接收的字符数。', RequestExample),
  ChapterElapsed: entry('章节请求用时', group, '请求结束后，用时停在完成时刻。', RequestExample),
  ChapterRawText: entry('章节原始响应', group, '对照章节对话正文，检查表格分隔符和原始换行。', RequestExample),
  ChapterFlowLayer: entry('章节流带', group, '查看章节与子项怎样同时覆盖右侧原文。', StructureExample),
  ChapterSelectionTools: entry('章节操作', group, '选中节点，从底部工具栏转到相邻章节或调整范围。', () => <StructureExample mode="select" />),
  ChapterTree: entry('章节树', group, '展开或收起一章，检查其余节点的位置。', StructureExample),
  ChapterReadingTools: entry('原文缩放', group, '调整原文缩放并恢复到默认比例。', StructureExample),
  ReadingPane: entry('章节原文', group, '点击加号，在右侧拖选一段文字。', () => <StructureExample mode="add" />),
  ReadingRuler: entry('阅读窗口标尺', group, '点击不同长短的刻度，定位到原文对应章节。', () => <StructureExample mode="reader" />),
  ChapterTextRows: entry('原文段落', group, '改变阅读宽度，检查换行和章节覆盖位置。', StructureExample),
  MarkdownSource: entry('对话原文排版', group, '对照章节树查看回答中的分级标题、强调和列表。', ConversationStructureExample),
  ChapterOriginalPage: entry('PDF 章节原页', group, '在原始版面上核对章节范围。', ChapterPdfExample),
  SourceContent: entry('章节原始版面', group, '对照原始文档和树上的章节位置。', ChapterPdfExample),
  Coverage: entry('章节覆盖范围', group, '跨两节划出新范围，观察原文边界联动。', () => <StructureExample mode="add" />),
  PassageHighlight: entry('预览行定位', group, '沿右侧概览移动鼠标，查看悬停行。', StructureExample),
  ChapterMiniature: entry('原文概览缩略图', group, '核对概览中的内容密度与章节颜色。', StructureExample),
  ChapterOverviewPeek: entry('概览预览', group, '悬停概览查看原文，移出后保留原阅读位置。', StructureExample),
  DocumentOverview: entry('原文概览', group, '悬停查看原文，点击或拖动跳转。', StructureExample),
  ChapterSelectedText: entry('选区文字', group, '拖选原文，从底部打开文字预览，检查两端位置。', () => <StructureExample mode="add" />),
  ChapterFooter: entry('章节草稿操作', group, '拖选一段原文，填写标题并新建章节。', () => <StructureExample mode="add" />),
  AgentRulesFile: entry('画布规则节点', group, '编辑 AGENTS.md，点外部暂存草稿，再继续编辑并保存。', RulesExample),
  DocumentActionsMenu: entry('更多文档操作', group, '用方向键在复制正文和下载文件之间切换，按 Esc 收起菜单。', () =>
    <DocumentActionsMenu>
      <button type="button" role="menuitem" onClick={() => void copyText(plain.content)}><Copy size={15} strokeWidth={1.75} />复制正文</button>
      <DocumentOriginalButton attachment={plain} inMenu />
    </DocumentActionsMenu>),
  DocumentAttachmentCard: entry('节点文档卡片', group, '在节点内阅读两页 PDF，尝试翻页、标注或移除附件。', () =>
    <NativeFile format="pdf">{file => <Again label="重新添加附件">{close => <div className="w-full" style={{ height: '78vh' }}>
      <DocumentAttachmentCard nodeId={nodeId} attachment={file} onRemove={close} fill /></div>}</Again>}</NativeFile>),
  DocumentEditPreview: entry('文档替换预览', group, '在原段落中标出修改后的文字。', () => <DocumentEditPreview attachment={doc} preview={{ before: '较长', after: '更长' }} />),
  DocumentOriginalButton: entry('下载原件按钮', group, '点击后下载这份本地示例文件。', () => <DocumentOriginalButton attachment={plain} />),
  DocumentRichBody: entry('文档富文本正文', group, '阅读并选择段落中的文字。', () => <DocumentRichBody attachment={doc} />),
  FileIdentity: entry('文件类型标识', group, '查看由文件类型决定的图标和扩展名。', () => <FileIdentity name={doc.name} mime={doc.type} />),
  FileAttachmentHeader: entry('附件标题栏', group, '查看文件名称、下载示例原件或移除附件。', () => <Again label="重新添加附件">{close => <FileAttachmentHeader attachment={plain} onRemove={close} />}</Again>),
  FileTextPreview: entry('文件正文预览', group, '在节点中选取或复制纯文本内容。', () => <FileTextPreview nodeId={nodeId} attachment={plain} />),
  StreamingFileText: entry('流式文件修改预览', group, '比较文件原句与替换文字的位置。', () =>
    <StreamingFileText parts={{ leading: '河岸路线：', original: '树荫稀疏', replacement: '树荫连续', trailing: '，适合午后步行。' }} />),
  HtmlMaterialView: entry('网页材料原文', group, '在原始页面里选择文本，查看选中的内容。', HtmlExample),
  NotebookView: entry('笔记本文档', group, '浏览本地笔记本的 Markdown、代码及已保存的执行结果。', () => <NotebookView att={notebook} />),
  NotebookCells: entry('笔记本单元格', group, '分别查看说明、代码、执行序号和输出。', () => <NotebookCells notebook={parseNotebook(notebook.content)} />),
  PdfDocumentView: entry('PDF 阅读与标注', group, '滚动两页原始 PDF，在页面上选择文字或添加标注。', PdfExample),
  HighlightBranchLink: entry('高亮分支', group, '点击分支数量，查看同一处高亮关联的节点。', () =>
    <HighlightBranchLink number={1} targets={['walk-source-0', 'walk-source-1']} />),
  OfficeDocumentEditor: entry('办公文档编辑器', group, '离线样例未连接文档服务。点击「编辑文档」可查看连接提示并重试。', NativeDocument),
  OfficeNavigationMenu: entry('工作表与幻灯片跳转', group, '选择工作表，检查底部标签是否跟随切换。按 Esc 后可从更多文档操作重新打开。', () =>
    <OpenChild selector="[data-office-navigate][aria-expanded=false]">
      <OpenChild selector="[data-document-more][aria-expanded=false]"><SheetNavigation /></OpenChild>
    </OpenChild>),
  OfficeSheetTabs: entry('工作表标签与幻灯片缩略图', group, '点选工作表标签或用左右方向键切换，检查窄窗口中的选中项。', SheetNavigation),
};
