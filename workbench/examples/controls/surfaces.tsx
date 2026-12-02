import { useEffect, useState, type ReactNode } from 'react';
import { AgentActivityView } from '../../../src/components/ui/AgentActivityView';
import type { AgentActivityEntry } from '../../../src/types';
import { ApprovalCard } from '../../../src/components/ui/ApprovalCard';
import { useStore } from '../../../src/store';
import GlobalTooltip from '../../../src/components/ui/GlobalTooltip';
import CanvasTypographySettings from '../../../src/components/ui/CanvasTypographySettings';
import { DraftExecutionPicker } from '../../../src/components/ui/ModelPicker';
import { type AgentTurnOptions } from '../../../src/types';
import { Copy, Memory } from './feedback';
import { Map } from './dialogs';
import { approval, agentModel, apiModel, modelData, sampleId } from './fixtures';
import './surfaces.css';

// Internal parts remain owned by their product components. Enter the host's normal
// state once, then leave its own click, keyboard and dismissal behavior in control.
function FocusPart({ target, open, children }: { target: string; open?: string; children: ReactNode }) {
  useEffect(() => {
    let triggered = false;
    const enter = () => {
      const found = document.querySelector<HTMLElement>(target);
      if (found) { found.scrollIntoView({block: 'center', inline: 'nearest'}); return true; }
      const button = open && document.querySelector<HTMLElement>(open);
      if (!triggered && button) { triggered = true; button.click(); }
      return false;
    };
    const observer = new MutationObserver(() => { if (enter()) observer.disconnect(); });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    if (enter()) observer.disconnect();
    return () => observer.disconnect();
  }, [target, open]);
  return children;
}

export function Row() {
  return <AgentActivityView running entries={[{
    id: 'lookup', kind: 'tool', status: 'completed', startedAt: 1000, endedAt: 2300,
    title: '查找阅读笔记', text: '匹配到两条笔记。',
  }]} />;
}
export function ReadingProperties() {
  return <FocusPart target="[data-rule-projection]" open="[data-rule-family=reading]"><CanvasTypographySettings /></FocusPart>;
}
const plan: AgentActivityEntry = { id: 'plan', kind: 'plan', status: 'running', startedAt: 1000, title: '整理记录',
  details: { plan: [{ step: '核对材料来源', status: 'completed' }, { step: '整理摘录', status: 'inProgress' }] } };
export function Structured() { return <AgentActivityView entries={[plan]} running />; }
export function Terminal() {
  const output = Array.from({ length: 22 }, (_, index) => 'reading-' + String(index + 1).padStart(2, '0') + '.md').join('\n');
  return <AgentActivityView entries={[{ id: 'terminal', kind: 'command', status: 'running', startedAt: 1000, command: 'ls notes', output }]} running />;
}
export function Form() {
  const state = useStore(s => s.nodes.find(n => n.id === sampleId)?.data.pendingApprovals?.[0]);
  if (!state || state.answered) return <p role="status">已记录表单结果。</p>;
  return <ApprovalCard nodeId={sampleId} request={{ ...approval, kind: 'form', questions: [
    { id: 'format', header: '输出形式', question: '用哪种形式呈现记录？', options: [{ label: '列表' }, { label: '段落' }] },
    { id: 'scope', header: '资料来源', question: '使用哪些材料？', multiSelect: true, options: [{ label: '访谈记录' }, { label: '观察笔记' }], custom: true },
  ] }} />;
}
export function Tip() {
  useEffect(() => { document.querySelector<HTMLElement>('[data-tip-trigger]')?.focus(); }, []);
  return <><button type="button" data-tip-trigger data-tooltip="显示画布的完整内容" className="text-control rounded-control border border-line px-3 py-1">适合窗口</button><GlobalTooltip /></>;
}
export function Profile() {
  return <div data-memory-part="profile"><FocusPart target="[data-mp-profile-drawer]" open="[data-mp-doc=preferences]"><Memory /></FocusPart></div>;
}
export function Dossier() {
  return <div data-memory-part="project"><FocusPart target="[data-mp-dossier]" open="[data-mp-project]"><Memory /></FocusPart></div>;
}
export function Fold() {
  return <div data-memory-part="sources"><FocusPart target="[data-mp-fold=sources]"><Memory /></FocusPart></div>;
}
export function Toggle() {
  return <div data-memory-part="toggle"><Memory /></div>;
}
function OpenPicker({lane, sources = false}: {lane:'api' | 'codex'; sources?:boolean}) {
  const [model, select] = useState(lane === 'api' ? apiModel : agentModel);
  const [options, change] = useState<AgentTurnOptions | undefined>({ effort: 'medium' });
  const panel = (lane === 'api' ? 'api' : 'agent') + (sources ? '-sources' : '-models');
  return <FocusPart target={`[data-model-picker-panel="${panel}"]`}
    open={sources ? `[data-node-execution-option="${lane}"]` : '[data-model-picker-trigger]'}><DraftExecutionPicker value={model}
    kind={lane} models={modelData.models} agentOptions={options} onPick={select} onAgentOptionsChange={change} /></FocusPart>;
}
export const AgentModels = () => <OpenPicker lane="codex" />;
export const ApiModels = () => <OpenPicker lane="api" />;
export const AgentSources = () => <OpenPicker lane="codex" sources />;
export const ApiSources = () => <OpenPicker lane="api" sources />;
export function ManualCopy() {
  useEffect(() => {
    // Exercise the production fallback without using the operating system clipboard.
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Clipboard unavailable in this sample'); } } });
    document.querySelector<HTMLButtonElement>('[data-copy-sample] button')?.click();
    return () => {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    };
  }, []);
  return <div data-copy-sample><Copy /></div>;
}
export function Artwork() { return <FocusPart target="[data-tmap-art]"><Map /></FocusPart>; }
export function Stat() { return <FocusPart target=".tmap-sg"><Map /></FocusPart>; }
export function Logo() { return <FocusPart target=".tmap-brand svg"><Map /></FocusPart>; }
export function Graph() { return <FocusPart target=".tmap-graph svg"><Map /></FocusPart>; }
