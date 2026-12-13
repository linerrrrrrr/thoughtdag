import { useRef, useState } from 'react';
import FocusPanel from '../../../src/components/focus-panel';
import AgentInstructionInput from '../../../src/components/focus-panel/AgentInstructionInput';
import AgentSessionLine from '../../../src/components/focus-panel/AgentSessionLine';
import AttachmentsSection from '../../../src/components/focus-panel/AttachmentsSection';
import ContextOrderSection from '../../../src/components/focus-panel/ContextOrderSection';
import HandoffLine from '../../../src/components/focus-panel/HandoffLine';
import HeaderActions from '../../../src/components/focus-panel/HeaderActions';
import NodeInfoLine from '../../../src/components/focus-panel/NodeInfoLine';
import QuestionSection from '../../../src/components/focus-panel/QuestionSection';
import RecallSection from '../../../src/components/focus-panel/RecallSection';
import RelatedSection from '../../../src/components/focus-panel/RelatedSection';
import ResponseSection from '../../../src/components/focus-panel/ResponseSection';
import { useTextHighlighter, useConversationHighlights } from '../../../src/lib/use-text-highlighter';
import { useStore } from '../../../src/store';
import { entry, nodeId, question, answer, recall, useNode } from './fixtures';

const group = '节点阅读侧栏';
function Instruction() {
  const [open, setOpen] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  return <><button type="button" ref={trigger} className="rounded-control px-3 py-2 text-control" onClick={() => setOpen(true)}>追加指令</button>
    <AgentInstructionInput nodeId={nodeId} open={open} position={{ top: 36, right: 12 }} triggerRef={trigger} onClose={() => setOpen(false)} /></>;
}
function Attachments() {
  const { data } = useNode();
  const store = useStore.getState();
  return <AttachmentsSection nodeId={nodeId} attachments={data.attachments ?? []}
    excludedAttachmentIds={data.excludedAttachmentIds ?? []} includedAttachmentIds={data.includedAttachmentIds ?? []}
    removeAttachment={store.removeAttachment} toggleExcludeAttachment={store.toggleExcludeAttachment}
    setAttachmentRenderMode={store.setAttachmentRenderMode} getInheritedAttachments={store.getInheritedAttachments} />;
}
function Question() {
  const {data} = useNode();
  return <div className="conversation-surface"><QuestionSection nodeId={nodeId} question={data.question} attachments={data.attachments}
    isHuman isEditing={data.isEditing} penActive={false} highlights={[]} /></div>;
}
function Response() {
  const {data} = useNode();
  const ref = useRef<HTMLDivElement>(null);
  const highlighter = useTextHighlighter({ scopeKey: nodeId, enabled: true, surfaceRef: ref, nodeId });
  const {questionHighlights, responseHighlights} = useConversationHighlights(data.highlights);
  return <div className="conversation-surface" ref={ref}><ResponseSection nodeId={nodeId} data={data} hasMultipleVersions
    highlightedTexts={responseHighlights} questionHighlights={questionHighlights} highlighter={highlighter} /></div>;
}
function Panel() {
  const selected = useStore(s => s.selectedNodeId);
  return selected ? <FocusPanel nodeId={selected} onFocusNode={id => useStore.setState({ selectedNodeId: id })} />
    : <button type="button" onClick={() => useStore.setState({selectedNodeId: nodeId})}>打开节点详情</button>;
}
function Recall() {
  const data = useNode().data;
  return <RecallSection nodeId={nodeId} items={data.recallItems ?? [recall]} recallOn />;
}
export const focusExamples = {
  FocusPanel: entry('节点详情侧栏', group, '阅读当前节点的问题、回答、附件和上游来源，切换回答版本或在栏内编辑。', Panel, 'src/components/focus-panel/index.tsx'),
  AgentInstructionInput: entry('追加运行指令', group, '为运行中的 Agent 输入补充要求，按 Esc 取消；此例不启动 Agent。', Instruction),
  AgentSessionLine: entry('会话来源与目录', group, '查看当前轮次的运行环境、工作目录和续接状态。', function Session() {return <AgentSessionLine data={useNode().data} />;}),
  AttachmentsSection: entry('节点附件区域', group, '展开附件，查看当前节点或上游文件，移除本例中的附件。', Attachments),
  ContextOrderSection: entry('上下文顺序', group, '用上下箭头调整两条上游对话进入此节点的顺序。', () => <ContextOrderSection nodeId={nodeId} inspect />),
  HandoffLine: entry('向下游传递工具记录', group, '切换本轮工具输出是否进入下游上下文。', function Handoff() {return <HandoffLine nodeId={nodeId} data={useNode().data} />;}),
  HeaderActions: entry('节点详情操作', group, '打开更多操作，查看节点的执行方式与菜单项。', () => <HeaderActions nodeId={nodeId} isLoading={false} />),
  NodeInfoLine: entry('节点信息行', group, '读取本轮 token 数及附件数量。', function Info() {return <NodeInfoLine data={useNode().data} />;}),
  QuestionSection: entry('问题阅读与编辑', group, '阅读问题，打开编辑框修改文字，或按 Esc 返回。', Question),
  RecallSection: entry('回忆结果区域', group, '展开匹配的历史片段，查看内容并切换其上下文状态。', Recall),
  RelatedSection: entry('关联对话检索', group, '展开后浏览示例历史，添加检索词或选择主题。', () => <RelatedSection question={question} answer={answer} />),
  ResponseSection: entry('回答阅读与操作', group, '切换回答版本、复制内容或使用高亮工具。', Response),
};
