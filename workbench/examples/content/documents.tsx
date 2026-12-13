import { useEffect, useState, type ReactNode } from 'react';
import type { Attachment } from '../../../src/types';
import { encodeBytes } from '../../../src/lib/attachment-vault';
import { useStore } from '../../../src/store';
import { parseNotebook } from '../../../src/lib/notebook';
import { HtmlMaterialView } from '../../../src/components/HtmlMaterialView';
import { NotebookCells, NotebookView } from '../../../src/components/NotebookView';
import DocumentAttachmentCard from '../../../src/components/DocumentAttachmentCard';
import DocumentEditPreview from '../../../src/components/DocumentEditPreview';
import DocumentOriginalButton from '../../../src/components/DocumentOriginalButton';
import DocumentRichBody from '../../../src/components/DocumentRichBody';
import FileIdentity from '../../../src/components/FileIdentity';
import FileAttachmentHeader from '../../../src/components/FileAttachmentHeader';
import AgentRulesFile from '../../../src/components/AgentRulesFile';
import FileTextPreview, { StreamingFileText } from '../../../src/components/FileTextPreview';
import OfficeDocumentEditor from '../../../src/components/OfficeDocumentEditor';
import PdfDocumentView from '../../../src/components/PdfDocumentView';
import { Again, entry, html, nodeId, notebook, paragraph, plain, webPage } from './fixtures';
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
  AgentRulesFile: entry('画布规则节点', group, '编辑 AGENTS.md，点外部暂存草稿，再继续编辑并保存。', RulesExample),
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
  OfficeDocumentEditor: entry('办公文档编辑器', group, '离线样例未连接文档服务。点击「打开文档编辑」可查看连接提示并重试。', NativeDocument),
};
