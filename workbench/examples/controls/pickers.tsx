import { useEffect, useRef, useState } from 'react';
import AgentConnectionSection from '../../../src/components/ui/AgentConnectionSection';
import AgentCwdChip from '../../../src/components/ui/AgentCwdChip';
import AgentPermissionChip from '../../../src/components/ui/AgentPermissionChip';
import CanvasModelList from '../../../src/components/ui/CanvasModelList';
import CanvasModelMenu from '../../../src/components/ui/CanvasModelMenu';
import ModelPicker from '../../../src/components/ui/ModelPicker';
import NodeExecutionPicker, { NodeExecutionBadge } from '../../../src/components/ui/NodeExecutionPicker';
import { DefaultModelSettings, AgentEffortSettings, JudgeToggle, ToolsSettings } from '../../../src/components/ui/CanvasModelSettings';
import JudgeSettings from '../../../src/components/ui/JudgeSettings';
import SettingsNavigation from '../../../src/components/ui/SettingsNavigation';
import CanvasTypographyCurve from '../../../src/components/ui/CanvasTypographyCurve';
import CanvasTypographyPreview from '../../../src/components/ui/CanvasTypographyPreview';
import CanvasTypographySettings from '../../../src/components/ui/CanvasTypographySettings';
import { DEFAULT_CANVAS_TYPOGRAPHY } from '../../../src/lib/canvas-typography';
import type { SettingsSection } from '../../../src/lib/ui-store';
import SearchToggles from '../../../src/components/ui/SearchToggles';
import LangSwitch from '../../../src/components/ui/LangSwitch';
import HarnessViewSwitch from '../../../src/components/ui/HarnessViewSwitch';
import GlobalTooltip from '../../../src/components/ui/GlobalTooltip';
import RecallChip from '../../../src/components/ui/RecallChip';
import ConfirmDialog from '../../../src/components/ui/ConfirmDialog';
import { apiModel, agentModel, draftId, modelData } from './fixtures';

export { AgentConnectionSection, ModelPicker, AgentEffortSettings, DefaultModelSettings, JudgeSettings, JudgeToggle, CanvasTypographySettings, LangSwitch, SearchToggles };

export function Cwd() {
  const [open, setOpen] = useState(false);
  return <AgentCwdChip open={open} onOpenChange={setOpen} triggerRef={useRef(null)} />;
}
export function Permission() {
  const [open, setOpen] = useState(false);
  return <AgentPermissionChip open={open} onOpenChange={setOpen} triggerRef={useRef(null)} />;
}
export function Models() {
  const [active, setActive] = useState(apiModel);
  return <CanvasModelList models={modelData.models} activeId={active} onPick={setActive} />;
}
export function Menu() {
  const [settings, setSettings] = useState(false);
  return settings ? <><button className="text-control text-accent" onClick={() => setSettings(false)}>返回模型菜单</button><DefaultModelSettings /></>
    : <CanvasModelMenu models={<Models />} onSettings={() => setSettings(true)} />;
}
export function Tools() {
  const [draft, change] = useState('');
  return <ToolsSettings anysearchDraft={draft} setAnysearchDraft={change} />;
}
export function Navigation() {
  const [page, change] = useState<SettingsSection>('general');
  return <SettingsNavigation section={page} onChange={change} />;
}
export function Curve() {
  const [settings, change] = useState(DEFAULT_CANVAS_TYPOGRAPHY);
  const [zoom, setZoom] = useState(100);
  return <CanvasTypographyCurve settings={settings} rootSize={16} zoom={zoom} onZoom={setZoom}
    onChange={(field, value) => change(previous => ({ ...previous, [field]: value }))} />;
}
export function Preview() {
  const [zoom, setZoom] = useState(100);
  const [playing, setPlaying] = useState(false);
  return <CanvasTypographyPreview settings={DEFAULT_CANVAS_TYPOGRAPHY} zoom={zoom} onZoom={setZoom} playing={playing} onPlayingChange={setPlaying} />;
}
export function Execution() { return <NodeExecutionPicker nodeId={draftId} />; }
export function Badge() {
  const [model, select] = useState(apiModel);
  return <div className="flex items-center gap-3"><select aria-label="示例执行方式" value={model} onChange={e => select(e.target.value)}>
    <option value={apiModel}>API</option><option value={agentModel}>Agent</option></select>
    <NodeExecutionBadge data={{ model }} /></div>;
}
export function Recall() { return <><RecallChip /><ConfirmDialog /></>; }
export function Tooltip() {
  return <><button className="border border-line rounded-control px-3 py-1 text-control" data-tooltip="显示画布的完整内容">适合窗口</button><GlobalTooltip /></>;
}
export function Harness() {
  const [showChat, change] = useState(false);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source === window && event.data?.source === 'dsh-thoughtdag' && event.data?.type === 'td:close') change(true);
    };
    // The real switch sends a close request to its same-origin embedding host.
    window.parent.addEventListener('message', onMessage);
    return () => window.parent.removeEventListener('message', onMessage);
  }, []);
  return showChat ? <div className="grid gap-2"><span>对话视图</span><button className="text-accent" onClick={() => change(false)}>返回思维图</button></div> : <HarnessViewSwitch />;
}
