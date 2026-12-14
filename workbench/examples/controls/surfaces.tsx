import { useEffect, useState, type ReactNode } from 'react';
import { AgentActivityView } from '../../../src/components/ui/AgentActivityView';
import composition from '../../../website/assets/turn-cost-composition-zh.png?url&inline';
import forwarding from '../../../website/assets/turn-cost-forwarding-zh.png?url&inline';
import carry from '../../../website/assets/turn-cost-carry-zh.png?url&inline';
import type { AgentActivityEntry } from '../../../src/types';
import { ApprovalPrompt, type ApprovalDraft } from '../../../src/components/ui/ApprovalPrompt';
import { Tooltip } from './pickers';
import CanvasTypographySettings from '../../../src/components/ui/CanvasTypographySettings';
import { ruleScene, type RuleFamily } from '../../../src/lib/design-rule-families';
import { DraftExecutionPicker } from '../../../src/components/ui/ModelPicker';
import { type AgentTurnOptions } from '../../../src/types';
import { Copy, Memory } from './feedback';
import { approval, agentModel, apiModel, modelData } from './fixtures';
import './surfaces.css';

// Internal parts remain owned by their product components. Enter the host's normal
// state once, then leave its own click, keyboard and dismissal behavior in control.
function FocusPart({ target, open, children }: { target: string; open?: string | string[]; children: ReactNode }) {
  useEffect(() => {
    const triggered = new Set<string>();
    const enter = () => {
      const found = document.querySelector<HTMLElement>(target);
      if (found) { found.scrollIntoView({block: 'center', inline: 'nearest'}); return true; }
      for (const selector of Array.isArray(open) ? open : open ? [open] : []) {
        if (triggered.has(selector)) continue;
        const button = document.querySelector<HTMLElement>(selector);
        if (!button) break;
        triggered.add(selector);
        button.click();
      }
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
export function ViewedImages() {
  return <AgentActivityView running entries={[composition, forwarding, carry].map((dataUrl, i) => ({
    id: String(i), kind: 'tool', sourceType: 'imageView', status: 'completed', startedAt: 1000 + i, images: [{ dataUrl }],
  }))} />;
}
export function ReadingProperties() {
  return <PropertyPart family="shell" target="[data-property-measurement]" />;
}
export function FunctionDetail() {
  return <PropertyPart family="reading" target="[data-property-capability=source]" />;
}
function PropertyPart({ family, target }: { family: RuleFamily; target: string }) {
  return <FocusPart target={target} open={[`[data-rule-scene="${ruleScene(family)}"]`, `[data-rule-family="${family}"]`]}>
    <CanvasTypographySettings />
  </FocusPart>;
}
export const ReadonlyDetail = () => <PropertyPart family="bodyInsets" target="[data-property-detail]" />;
export const NodePreview = () => <PropertyPart family="bodyInsets" target="[data-preview-node]" />;
export const MeasurePreview = () => <PropertyPart family="bodyInsets" target=".property-preview-measure" />;
export const OverviewPreview = () => <PropertyPart family="overviewType" target=".property-preview-overview" />;
export const CompactPreview = () => <PropertyPart family="compactLayout" target="[data-compact-part]" />;
export const CoordinatePreview = () => <PropertyPart family="coordinates" target=".property-preview-coordinates" />;
export const EdgePreview = () => <PropertyPart family="edges" target=".property-preview-edge" />;
export const FramePreview = () => <PropertyPart family="frames" target=".property-preview-frame" />;
export const InterfacePreview = () => <PropertyPart family="interfaceType" target=".property-preview-interface-panel" />;
const plan: AgentActivityEntry = { id: 'plan', kind: 'plan', status: 'running', startedAt: 1000, title: '整理记录',
  details: { plan: [{ step: '核对材料来源', status: 'completed' }, { step: '整理摘录', status: 'inProgress' }] } };
export function Structured() { return <AgentActivityView entries={[plan]} running />; }
export function Terminal() {
  const output = Array.from({ length: 22 }, (_, index) => 'reading-' + String(index + 1).padStart(2, '0') + '.md').join('\n');
  return <AgentActivityView entries={[{ id: 'terminal', kind: 'command', status: 'running', startedAt: 1000, command: 'ls notes', output }]} running />;
}
export function Form() {
  const [draft, edit] = useState<ApprovalDraft>({});
  const [done, finish] = useState(false);
  if (done) return <p role="status">已记录表单结果。</p>;
  return <ApprovalPrompt draft={draft} onDraft={edit} onAnswer={() => finish(true)} request={{ ...approval, kind: 'form', questions: [
    { id: 'format', header: '输出形式', question: '用哪种形式呈现记录？', options: [{ label: '列表' }, { label: '段落' }] },
    { id: 'scope', header: '资料来源', question: '使用哪些材料？', multiSelect: true, options: [{ label: '访谈记录' }, { label: '观察笔记' }], custom: true },
  ] }} />;
}
export function Tip() {
  return <Tooltip focusIcon />;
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
