import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import AgentConnectionSectionView from '../../../src/components/ui/AgentConnectionSection';
import AgentCwdChip from '../../../src/components/ui/AgentCwdChip';
import AgentPermissionChip from '../../../src/components/ui/AgentPermissionChip';
import CanvasModelList from '../../../src/components/ui/CanvasModelList';
import CanvasModelMenu from '../../../src/components/ui/CanvasModelMenu';
import ModelPicker from '../../../src/components/ui/ModelPicker';
import NodeExecutionPicker, { NodeExecutionBadge } from '../../../src/components/ui/NodeExecutionPicker';
import { DefaultModelSettings, AgentEffortSettings as AgentEffortSettingsView, JudgeToggle, ToolsSettings } from '../../../src/components/ui/CanvasModelSettings';
import JudgeSettings from '../../../src/components/ui/JudgeSettings';
import SettingsNavigation from '../../../src/components/ui/SettingsNavigation';
import CanvasTypographyCurve from '../../../src/components/ui/CanvasTypographyCurve';
import CanvasTypographyPreview from '../../../src/components/ui/CanvasTypographyPreview';
import CanvasTypographySettings from '../../../src/components/ui/CanvasTypographySettings';
import { DEFAULT_CANVAS_TYPOGRAPHY, type CanvasTypography } from '../../../src/lib/canvas-typography';
import { defaultRulePreview, designRuleById, designRules, readDesignRuleTokens, type DesignRuleTokens } from '../../../src/lib/design-rule-catalog';
import type { SettingsSection } from '../../../src/lib/ui-store';
import SearchToggles from '../../../src/components/ui/SearchToggles';
import LangSwitch from '../../../src/components/ui/LangSwitch';
import HarnessViewSwitch from '../../../src/components/ui/HarnessViewSwitch';
import GlobalTooltip from '../../../src/components/ui/GlobalTooltip';
import RecallChip from '../../../src/components/ui/RecallChip';
import ConfirmDialog from '../../../src/components/ui/ConfirmDialog';
import { apiModel, agentModel, draftId, modelData } from './fixtures';

export { ModelPicker, DefaultModelSettings, JudgeSettings, JudgeToggle, CanvasTypographySettings, LangSwitch, SearchToggles };

// Isolated settings examples retain the product form's container queries.
export function AgentConnectionSection() {
  return <div style={{ container: 'settings-fields / inline-size' }}><AgentConnectionSectionView /></div>;
}
export function AgentEffortSettings() {
  return <div style={{ container: 'settings-fields / inline-size' }}><AgentEffortSettingsView /></div>;
}

export function Cwd() {
  const [open, setOpen] = useState(false);
  return <div className="agent-connection agent-connection-fields" style={{ container: 'settings-fields / inline-size' }}>
    <AgentCwdChip open={open} onOpenChange={setOpen} triggerRef={useRef(null)} />
  </div>;
}
export function Permission() {
  const [open, setOpen] = useState(false);
  return <div className="agent-connection agent-connection-fields" style={{ container: 'settings-fields / inline-size' }}>
    <AgentPermissionChip open={open} onOpenChange={setOpen} triggerRef={useRef(null)} />
  </div>;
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
function useExampleContext(zoom: number, settings: CanvasTypography) {
  const ref = useRef<HTMLDivElement>(null);
  const [tokens, setTokens] = useState<DesignRuleTokens | null>(null);
  useLayoutEffect(() => {
    const host = ref.current!;
    const measure = () => setTokens(readDesignRuleTokens(host));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  return { ref, context: tokens && { width: defaultRulePreview.width, height: defaultRulePreview.height, zoom: zoom / 100, tokens, settings } };
}
const bodyRule = designRules.find(rule => rule.id === 'body')!;
export function Curve() {
  const [settings, change] = useState(DEFAULT_CANVAS_TYPOGRAPHY);
  const [ruleId, setRuleId] = useState(bodyRule.id);
  const [zoom, setZoom] = useState(defaultRulePreview.zoomPercent);
  const { ref, context } = useExampleContext(zoom, settings);
  const rule = designRules.find(item => item.id === ruleId)!;
  return <div ref={ref}>{context && <CanvasTypographyCurve rule={rule} context={context} zoom={zoom} onZoom={setZoom} onSelectRule={setRuleId}
    onChange={(field, value) => change(previous => ({ ...previous, [field]: value }))} />}</div>;
}
export function Preview({ rule = bodyRule } = {}) {
  const [selectedId, select] = useState(rule.id);
  const [zoom, setZoom] = useState(defaultRulePreview.zoomPercent);
  const [pan, setPan] = useState(defaultRulePreview.pan);
  const [playing, setPlaying] = useState(false);
  const { ref, context } = useExampleContext(zoom, DEFAULT_CANVAS_TYPOGRAPHY);
  return <div ref={ref}>{context && <CanvasTypographyPreview rule={designRuleById(selectedId)} context={context} zoom={zoom} onZoom={setZoom} onSelectRule={select}
    pan={pan} onPan={setPan} playing={playing} onPlayingChange={setPlaying} />}</div>;
}
export function RuleEffect() { return <Preview rule={designRules.find(rule => rule.id === 'nodeRowGap')!} />; }
export function EdgeDiagram() { return <Preview rule={designRuleById('edgeStroke')} />; }
export function Execution() { return <NodeExecutionPicker nodeId={draftId} />; }
export function Badge() {
  const [model, select] = useState(apiModel);
  return <div className="flex items-center gap-3"><select aria-label="示例执行方式" value={model} onChange={e => select(e.target.value)}>
    <option value={apiModel}>API</option><option value={agentModel}>Agent</option></select>
    <NodeExecutionBadge data={{ model }} /></div>;
}
export function Recall() { return <><RecallChip /><ConfirmDialog /></>; }
export function Tooltip({ focusIcon = false }: { focusIcon?: boolean } = {}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const label = expanded ? '收起文件名' : '展开文件名';
  const Icon = expanded ? Minimize2 : Maximize2;
  const name = '季度研究材料与访谈记录汇总.pdf';
  const toggle = () => setExpanded(value => !value);
  useEffect(() => { if (focusIcon) trigger.current?.focus(); }, [focusIcon]);

  return <div className="flex flex-wrap items-center gap-3">
    <button type="button" ref={trigger} className="grid size-8 place-items-center rounded-control border border-line"
      aria-label={label} onClick={toggle}><Icon size={16} aria-hidden="true" /></button>
    <button type="button" className="h-8 rounded-control border border-line px-3 text-control" onClick={toggle}>{label}</button>
    <span className={`min-w-0 truncate text-control ${expanded ? 'max-w-full' : 'max-w-28'}`}
      data-tooltip={name} data-tooltip-overflow>{name}</span>
    <GlobalTooltip />
  </div>;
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
