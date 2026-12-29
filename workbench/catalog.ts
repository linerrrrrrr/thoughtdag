import overlayRegister from '../src/design-system/overlay-placement.json';
import { useSyncExternalStore } from 'react';
import styleRegistry from 'virtual:workbench-style-registry';
import { components } from './registered';

export type CardId = string;

export interface StyleBinding {
  part: string;
  property: string;
  source: string;
  token?: string;
  local?: string;
}

export function bindingTokens(binding:StyleBinding): string[] {
  if (binding.token) return [binding.token];
  return [...new Set([...(binding.local ?? '').matchAll(/var\((--[\w-]+)/g)].map(match => match[1]))];
}

interface Placement {
  natural: string;
  fallback: string;
  coexistence: string;
  difference?: string;
  dock?: { name: string; anchor: string; selector: string };
}

export interface ComponentCard {
  title: string;
  group: string;
  storyId: string;
  description: string;
  hosts: string[];
  interaction: string[];
  bindings: StyleBinding[];
  sources: string[];
  placement?: Placement;
  selector?: string;
  ownsWhitespace?: boolean;
}

type RegisteredSurface = Partial<Placement> & { id: string; natural: string; entry:string };
const placementGroups: { fallback: string; coexistence: string; surfaces: RegisteredSurface[] }[] = overlayRegister.groups;
const docksBySurface = new Map<string, NonNullable<Placement['dock']>>();
for (const {name, anchor, panels} of overlayRegister.toolDocks) {
  for (const [id, selector] of Object.entries(panels)) docksBySurface.set(id, {name, anchor, selector});
}

function registeredPlacement(id: string): Placement {
  for (const group of placementGroups) {
    const surface = group.surfaces.find(item => item.id === id);
    if (surface) {
      return {
        natural: surface.natural,
        fallback: surface.fallback ?? group.fallback,
        coexistence: surface.coexistence ?? group.coexistence,
        difference: surface.difference,
        dock: docksBySurface.get(id),
      };
    }
  }
  throw new Error(`Missing overlay placement: ${id}`);
}

const picker = 'src/components/ui/ModelPicker.tsx';
const optionStyles = 'src/components/ui/AgentModelOptions.css';
const switchComponent = 'src/components/CanvasSettingSwitch.tsx';
const switchStyles = 'src/components/CanvasLayoutPanel.css';
const pickerHosts = ['首页提问区', '画布节点草稿', '右侧提问编辑区'];

function typography(part: string, role: 'control' | 'meta' | 'page', source: string): StyleBinding[] {
  return [
    { part, property: '字号', token: `--text-${role}`, source },
    { part, property: '行高', token: `--text-${role}--line-height`, source },
  ];
}

export const cards: Record<CardId, ComponentCard> = {
  'source-picker': {
    title: '来源选择器',
    selector: '[data-draft-source-picker]',
    group: '提问输入区',
    storyId: 'source-picker--closed',
    description: '选择本次提问使用的 API 或 Agent 来源，再进入该来源的模型设置。',
    hosts: pickerHosts,
    interaction: [
      '点「Agent」或「API 聊天」打开对应的来源列表，再点具体来源进入模型设置。',
      '来源列表打开时，再点同一来源按钮或按 Esc 即可收起。',
    ],
    bindings: [
      ...typography('来源按钮', 'control', `${picker}#draft-execution-button text-control`),
      { part: '首页来源按钮', property: '圆角', token: '--radius-control', source: 'src/components/LandingPage.css#.landing-execution-options button, .landing-connect' },
      { part: '菜单外框', property: '圆角', token: '--radius-overlay', source: `${picker}#rounded-overlay shadow-lg overflow-y-auto` },
    ],
    sources: [`${picker}#data-draft-source-picker`, 'src/components/LandingPage.tsx#<DraftExecutionPicker', 'src/components/ui/NodeExecutionPicker.tsx#<DraftExecutionPicker'],
    placement: registeredPlacement('draft-source'),
  },
  'source-row': {
    title: '来源选项行',
    group: '来源选择器的部件',
    storyId: 'source-picker--source-row',
    description: '一整行表示一个来源。主名称下方显示模型提示，右侧对勾标明当前选中项。',
    hosts: ['来源列表'],
    interaction: [
      '图标、文字和行内留白都属于同一个按钮。点击留白也会选择该来源。',
      '选中来源后进入模型设置，按 Esc 返回当前来源列表。',
    ],
    bindings: [
      ...typography('主名称（继承选项行）', 'control', `${picker}#draft-source-option text-control`),
      ...typography('模型提示', 'meta', `${picker}#text-meta text-ink-muted`),
      { part: '选项行', property: '圆角', token: '--radius-control', source: `${optionStyles}#.agent-options-model {` },
      { part: '来源图标底板', property: '宽高', token: '--spacing-control-size', source: `${optionStyles}#.draft-source-icon {` },
      { part: '选项行', property: '上下内边距', local: '6px', source: `${optionStyles}#.draft-source-option {` },
    ],
    sources: [`${picker}#data-draft-model-source={source.key}`, `${optionStyles}#.draft-source-option {`],
  },
  'model-panel': {
    title: 'Agent 模型设置面板',
    selector: '[data-model-picker-panel="agent-models"]',
    ownsWhitespace: true,
    group: '提问输入区',
    storyId: 'source-picker--via-source',
    description: '切换本次提问使用的模型。模型支持推理强度或快速模式时，面板会显示对应设置。',
    hosts: pickerHosts,
    interaction: [
      '通过来源选项行进入时，按 Esc 先返回来源列表。直接点模型名进入时，按 Esc 收起面板。',
      '在双栏面板中点模型或调整参数后，可以继续操作。单栏列表在选择模型后收起。',
    ],
    bindings: [
      ...typography('模型名称', 'control', `${picker}#className="agent-options-model text-control"`),
      ...typography('当前推理强度', 'page', `${picker}#agent-options-value text-page`),
      { part: '面板外框', property: '圆角', token: '--radius-overlay', source: `${picker}#rounded-overlay shadow-lg overflow-y-auto` },
      { part: '模型选项', property: '圆角', token: '--radius-control', source: `${optionStyles}#.agent-options-model {` },
      { part: '强度刻度', property: '圆角', token: '--radius-tag', source: `${optionStyles}#.agent-options-bars button {` },
    ],
    sources: [`${picker}#data-model-picker-panel={panelKind}`, `${picker}#function AgentModelParameters`, 'src/lib/anchored-menu.ts#followAnchoredMenu'],
    placement: registeredPlacement('draft-model'),
  },
  'setting-switch': {
    title: '设置开关',
    group: '基础控件',
    storyId: 'setting-switch--off',
    description: '一行设置包含名称、可选说明和开关。开关通过选中状态向辅助技术报告当前值。',
    hosts: ['画布偏好', '连线布局', '模型设置'],
    interaction: [
      '点击标签或开关切换当前值。使用键盘时，按 Tab 聚焦开关，再按空格或 Enter。',
      '禁用时保留原值，无法通过点击或键盘切换。',
    ],
    bindings: [
      ...typography('标签与说明', 'control', `${switchComponent}#text-control font-medium`),
      { part: '开关按钮', property: '圆角', token: '--radius-control', source: `${switchStyles}#.canvas-routing-switch {` },
      { part: '普通轨道与滑块', property: '圆角', token: '--radius-control', source: `${switchStyles}#.canvas-routing-switch-track` },
      { part: '开启时的轨道', property: '背景色', token: '--color-accent', source: `${switchStyles}#.canvas-routing-switch[aria-checked="true"]` },
      { part: '快速模式的轨道与滑块', property: '圆角', local: '100px', source: `${optionStyles}#.agent-options-speed .canvas-routing-switch-track` },
    ],
    sources: [`${switchComponent}#export default function CanvasSettingSwitch`, `${switchStyles}#.canvas-routing-switch {`, `${picker}#<CanvasSettingSwitch`],
  },
};

const overlayForCard: Record<string,string> = {
  CanvasCreationMenu:'creation-menu',
  ProjectSwitcher:'project-menu', CanvasModelMenu:'canvas-model', CanvasFilesPanel:'canvas-files', MoreActions:'more', CanvasLayoutPanel:'layout',
  CanvasDetailControl:'canvas-detail', CanvasChat:'canvas-chat', SearchBar:'canvas-search', FrameNavigationMenu:'frame-nav',
  DiagnosticsPanel:'diagnostics', TaskMonitor:'task-monitor', SelectionInspector:'selection-properties', SelectionTargetControl:'selection-target',
  AgentSourcePanel:'draft-source', ApiSourcePanel:'draft-source', ApiModelPanel:'draft-model',
  RecallChip:'recall-menu', NodeContextSources:'node-sources', ArrangeItems:'selection-align', LayerItems:'selection-layers',
  DocumentActionsMenu:'document-actions', ReaderHighlightMenu:'reader-highlights', FocusMoreMenu:'focus-more', AgentInstructionInput:'agent-instruction',
  MaterialSwitcherMenu:'material-switcher', NodeContextMenu:'node-context', EdgeContextMenu:'edge-context',
  ConversationLinkMenu:'conversation-link', ReaderSelectionActions:'reader-selection', WorkspaceSettings:'workspace-settings',
  ConfirmDialog:'confirm', ImportChatModal:'import-chat', BackupDialog:'backup', ShareDialog:'share',
  MemoryManagerModal:'memory', MaterialsOverviewModal:'materials-overview', HighlightsOverviewModal:'highlights-overview',
  TimelineOverviewModal:'timeline-overview', QuestionAttachmentDialog:'attachment', Tutorial:'tutorial', WhatsNewDialog:'whats-new',
  ReleaseNotesDialog:'release-notes', CanvasLibrary:'library', CanvasLibraryNavigation:'library-nav', CanvasLibraryDialog:'library-action',
  CondenseDialog:'condense', FocusPanel:'focus-reader', MaterialReader:'material-reader', ReaderThreadRail:'reader-thread',
  FilePreview:'file-preview', OfficeDocumentEditor:'office-state', PdfComment:'pdf-comment', MaterialClipRegion:'clip-region',
  ManualCopy:'manual-copy', GlobalTooltip:'tooltip', Toaster:'toast', LadderJobCard:'summary-job', PaletteDragPreview:'palette-drag',
  ReaderClipFlight:'clip-flight', OfflineFrames:'offline-frames', OfflineReader:'offline-reader', OfflineDetails:'offline-focus',
};
for (const item of components) {
  if (item.key === 'CanvasSettingSwitch' || item.key === 'DraftExecutionPicker') continue;
  const group = item.category ?? '应用组件';
  const bindings = styleRegistry.bindings[item.key] ?? [];
  const overlay = overlayForCard[item.key];
  const surface = overlay && placementGroups.flatMap(section=>section.surfaces).find(surface=>surface.id===overlay);
  cards[item.key] = {
    title: item.title ?? item.key, group, storyId: item.storyId,
    selector: item.selector, ownsWhitespace: item.ownsWhitespace,
    description: item.description ?? item.key, hosts: [surface ? surface.entry : group],
    interaction: [item.description ?? item.key], bindings,
    sources: [styleRegistry.sources[item.key] ?? item.file],
    ...(overlay && {placement:registeredPlacement(overlay)}),
  };
}

interface TokenUse {
  cardId: CardId;
  part: string;
  property: string;
}

const tokenUses = new Map<string, TokenUse[]>();
function indexTokens() {
  tokenUses.clear();
  for (const [cardId,card] of Object.entries(cards)) {
    for (const binding of card.bindings) {
      for (const token of bindingTokens(binding)) {
        const usage = tokenUses.get(token) ?? [];
        usage.push({ cardId, part:binding.part, property:binding.property });
        tokenUses.set(token, usage);
      }
    }
  }
  return Array.from(tokenUses.keys()).sort();
}

export let tokens = indexTokens();
export let tokenDefinitions = styleRegistry.definitions;
export const bindingsForToken = (token: string): readonly TokenUse[] => tokenUses.get(token) ?? [];

let revision = 0;
const subscribers = new Set<() => void>();
function subscribe(notify:() => void) {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}
export function useCatalogStyles() {
  useSyncExternalStore(subscribe, () => revision);
}

// A style inspection update must leave the open product UI and its selection
// mounted. Only the cards and rule index consume this generated data.
if (import.meta.hot) import.meta.hot.accept('virtual:workbench-style-registry', updated => {
  if (!updated) return;
  const registry:typeof styleRegistry = updated.default;
  for (const item of components) {
    const card = cards[item.key];
    if (!card) continue;
    card.bindings = registry.bindings[item.key] ?? [];
    card.sources = [registry.sources[item.key] ?? item.file];
  }
  tokenDefinitions = registry.definitions;
  tokens = indexTokens();
  revision++;
  for (const notify of subscribers) notify();
});
