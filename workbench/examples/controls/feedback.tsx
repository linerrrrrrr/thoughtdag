import { useEffect, useState, type ComponentType } from 'react';
import { Background, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import { useStore } from '../../../src/store';
import { useUiStore, toast } from '../../../src/lib/ui-store';
import { WHATS_NEW } from '../../../src/whats-new';
import { whyBridge } from '../content/why';
import type { ApprovalOutcome } from '../../../src/types';
import AgentMemoryFiles from '../../../src/components/ui/AgentMemoryFiles';
import TopicsPanel from '../../../src/components/ui/TopicsPanel';
import MemoryPage from '../../../src/components/ui/MemoryPage';
import RecallResults, { HitCards } from '../../../src/components/ui/RecallResults';
import { ApprovalCard, ApprovalRecords, DecisionsDisclosure } from '../../../src/components/ui/ApprovalCard';
import { CodexApprovalCard } from '../../../src/components/ui/CodexApprovalCard';
import { AgentTrace } from '../../../src/components/ui/AgentTrace';
import { AgentActivityView, StreamingAnswer } from '../../../src/components/ui/AgentActivityView';
import { AnswerMarkdown } from '../../../src/components/Markdown';
import { AgentRerunButton } from '../../../src/components/ui/AgentRerunButton';
import { MessageCopyButton, ResponseVersions } from '../../../src/components/ui/ResponseActions';
import WaitingPill from '../../../src/components/ui/WaitingPill';
import ReasoningDisclosure from '../../../src/components/ui/ReasoningDisclosure';
import ToolProgressLine from '../../../src/components/ui/ToolProgressLine';
import AnswerProgress from '../../../src/components/ui/AnswerProgress';
import HighlighterButton from '../../../src/components/ui/HighlighterButton';
import Toaster from '../../../src/components/ui/Toaster';
import LadderJobCard from '../../../src/components/ui/LadderJobCard';
import MentionSurface from '../../../src/components/ui/NodeMention';
import { useMentions } from '../../../src/lib/mentions';
import { TimelineBar } from '../../../src/components/ui/TimelineBar';
import WorkspaceSettings from '../../../src/components/ui/WorkspaceSettings';
import TimelineOverviewModal from '../../../src/components/ui/TimelineOverviewModal';
import { WhatsNewMediaView, WhatsNewItems } from '../../../src/components/ui/WhatsNewDialog';
import { apiModel, at, command, demoNodes, record, sampleId, sampleNode } from './fixtures';

export { AgentMemoryFiles, TopicsPanel };
export function Waiting() {
  const open = useUiStore(s => s.panelOpen);
  return <><WaitingPill />{open && <Approval />}</>;
}
export function Approval() {
  const request = useStore(s => s.nodes.find(n => n.id === sampleId)?.data.pendingApprovals?.[0]);
  return request && !request.answered ? <ApprovalCard nodeId={sampleId} request={request} />
    : <p role="status">已记录本次选择。</p>;
}
export function NativeApproval() {
  const [result, setResult] = useState<ApprovalOutcome | null>(null);
  return result ? <p role="status">{result === 'rejected' ? '已拒绝' : '已记录授权选择'}</p>
    : <CodexApprovalCard request={command} busy={false} onAnswer={(_, outcome) => setResult(outcome)} />;
}
export function Records() {
  const [outcome, choose] = useState<ApprovalOutcome>('allowed-once');
  return <><ApprovalRecords records={[{ ...record, outcome }]} />
    <label className="mt-3 flex items-center gap-2 text-control">示例审批结果
      <select value={outcome} onChange={e => choose(e.target.value as ApprovalOutcome)}>
        <option value="allowed-once">允许一次</option><option value="allowed-session">本次会话允许</option><option value="rejected">拒绝</option>
      </select></label></>;
}
export function Decisions() { return <DecisionsDisclosure records={[record]} />; }
export function Trace() {
  const [finished, setFinished] = useState(false);
  return <><AgentTrace entries={[
    { id: 'read', name: '读取', query: '阅读笔记.md', startedAt: at, status: 'ok' },
    { id: 'summarise', name: '整理', query: '摘录与结论', startedAt: at, status: finished ? 'ok' : 'running' },
  ]} /><button className="mt-3 text-control text-accent" onClick={() => setFinished(!finished)}>
    {finished ? '重新演示运行中' : '演示完成状态'}
  </button></>;
}
export function Activity() {
  return <AgentActivityView entries={[
    { id: 'request', kind: 'user', status: 'completed', startedAt: 1000, endedAt: 1200, text: '整理阅读笔记。' },
    { id: 'read', kind: 'command', title: '检查文件列表', command: 'ls notes', output: 'reading.md', status: 'completed', startedAt: 1200, endedAt: 1600 },
    { id: 'done', kind: 'commentary', text: '已找到两组重复出现的观点。', status: 'completed', startedAt: 1600, endedAt: 3100 },
  ]} />;
}
export function LiveReply() {
  const data = { ...sampleNode.data, isLoading: true, response: '## 章节划分\n\n保留 **原编号**，再补充分节。',
    reasoning: '核对 **目录** 和正文。', agentActivity: [] };
  return <StreamingAnswer data={data}><div className="markdown-body text-body"><AnswerMarkdown data={data} /></div></StreamingAnswer>;
}
export function Rerun() {
  const data = useStore(s => s.nodes.find(n => n.id === sampleId)?.data) ?? sampleNode.data;
  if (data.response === '已完成示例工具调用。') return <p role="status">{data.response}</p>;
  return <AgentRerunButton nodeId={sampleId} data={{ ...data, generatedBy: [apiModel], response: '<invoke name="search">阅读笔记</invoke>' }} />;
}
export function Versions() {
  const data = useStore(s => s.nodes.find(n => n.id === sampleId)?.data);
  return data && <div><p className="text-body">{data.response}</p>
    <ResponseVersions nodeId={sampleId} index={data.responseIndex} count={data.responses.length} /></div>;
}
export function Copy() {
  return <div className="flex items-center gap-2"><p className="text-body">{sampleNode.data.response}</p><MessageCopyButton kind="response" text={sampleNode.data.response} /></div>;
}
export function Reasoning() { return <ReasoningDisclosure text="先比较收藏时间与实际阅读的时间，再检查两者之间的间隔。" />; }
export function AnswerProgressExample() {
  return <AnswerProgress data={{ toolProgress: { name: 'web_search', query: '周末客流' }, reasoning: '核对两个观察点的记录时间。' }} />;
}
export function Progress() {
  const [name, setName] = useState('web_search');
  return <><ToolProgressLine progress={{ name, query: '阅读习惯的研究方法' }} />
    <label className="mt-3 flex items-center gap-2 text-control">示例任务
      <select value={name} onChange={e => setName(e.target.value)}>
        <option value="web_search">联网搜索</option><option value="arxiv_search">学术搜索</option>
      </select></label></>;
}
export function Pen() {
  const [active, setActive] = useState(false);
  return <HighlighterButton active={active} onClick={() => setActive(value => !value)} className="size-8" />;
}
export function Mention() {
  const [text, setText] = useState('@');
  const mentions = useMentions();
  const { track, bindAnchor, invokeKey, anchorRef } = mentions;
  useEffect(() => {
    anchorRef.current?.setSelectionRange(1, 1);
    track('@', 1);
  }, [anchorRef, track]);
  return <div className="relative mt-40"><MentionSurface m={mentions} text={text} setText={setText} />
    <textarea ref={bindAnchor} {...mentions.inputProps} aria-label="引用画布节点" data-editor="field" className="w-full"
      value={text} onChange={event => { setText(event.target.value); track(event.target.value, event.target.selectionStart); }}
      onKeyDown={event => { invokeKey(event, text, setText); }} /></div>;
}
export function Hits() {
  const [hits, setHits] = useState<WhyFindHit[]>([]);
  useEffect(() => {
    let active = true;
    void whyBridge()?.find('步行').then(result => { if (active) setHits(result.hits); });
    return () => { active = false; };
  }, []);
  return <HitCards hits={hits} />;
}
export function Results() { return <RecallResults phrase="步行" />; }
export function Memory() {
  const isSettingsOpen = useUiStore(s => s.apiKeyModalOpen);
  const [opened, setOpened] = useState(false);
  return <><MemoryPage query="" onOpened={() => setOpened(true)} onConfigureJudge={() => useUiStore.getState().setApiKeyModalOpen(true, 'judge')} />
    {opened && <p role="status">已定位到示例来源。</p>}
    {isSettingsOpen && <WorkspaceSettings />}</>;
}
export function Reopen({ start, label, View }: { start: () => void; label: string; View: ComponentType }) {
  useEffect(() => { start(); }, [start]);
  return <><button type="button" className="rounded-control border border-line px-3 py-1 text-control" onClick={start}>{label}</button><View /></>;
}
function showToast() { toast('success', '画布名称已保存。', 0); }
function startJob() { useUiStore.getState().setLadderJob({ total: 5, done: 2, failed: 0, skipped: 0, running: true, cancelled: false, model: '示例对话模型' }); }
export function Notice() { return <Reopen start={showToast} label="显示提示" View={Toaster} />; }
export function Job() { return <Reopen start={startJob} label="显示摘要任务" View={LadderJobCard} />; }
export function Media() {
  const [lang, setLang] = useState<'zh' | 'en'>('zh');
  const item = WHATS_NEW.find(entry => entry.media)?.media;
  return item && <><WhatsNewMediaView media={item} lang={lang} />
    <label className="mt-3 flex items-center gap-2 text-control">演示语言
      <select value={lang} onChange={e => setLang(e.target.value === 'en' ? 'en' : 'zh')}>
        <option value="zh">中文</option><option value="en">English</option>
      </select></label></>;
}
export function Changes() { return <WhatsNewItems items={WHATS_NEW[0].items} lang="zh" />; }
export function Timeline() {
  const nodes = demoNodes.map(node => ({ id: node.id, position: node.position, data: { label: node.data.question } }));
  return <div style={{ width: '100%', height: 360 }}><ReactFlowProvider><ReactFlow nodes={nodes} defaultViewport={{ x: 40, y: 50, zoom: 0.55 }}
    proOptions={{ hideAttribution: true }}><Background /><TimelineBar /></ReactFlow></ReactFlowProvider>
    <TimelineOverviewModal onLocate={id => useStore.getState().setSelectedNodeId(id)} /></div>;
}
