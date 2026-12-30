import { useEffect, useState, type ComponentType } from 'react';
import { useStore } from '../../../src/store';
import { useUiStore, confirmDialog } from '../../../src/lib/ui-store';
import { useAppearance } from '../../../src/lib/appearance';
import { officeReviewSnapshot, reviewOfficeEdits } from '../../../src/lib/agents/office-review';
import BackupDialog from '../../../src/components/ui/BackupDialog';
import CondenseDialog from '../../../src/components/ui/CondenseDialog';
import ConfirmDialog from '../../../src/components/ui/ConfirmDialog';
import OfficeReviewDialog from '../../../src/components/ui/OfficeReviewDialog';
import ReleaseNotesDialog from '../../../src/components/ui/ReleaseNotesDialog';
import WhatsNewDialog from '../../../src/components/ui/WhatsNewDialog';
import ShareDialog from '../../../src/components/ui/ShareDialog';
import TimelineOverviewModal from '../../../src/components/ui/TimelineOverviewModal';
import HighlightsOverviewModal from '../../../src/components/ui/HighlightsOverviewModal';
import MaterialsOverviewModal from '../../../src/components/ui/MaterialsOverviewModal';
import MemoryManagerModal from '../../../src/components/ui/MemoryManagerModal';
import SettingsDialog from '../../../src/components/ui/WorkspaceSettings';
import VisualWorkspace from '../../../src/components/ui/VisualWorkspace';
import { Reopen } from './feedback';

const locate = (id: string) => useStore.getState().setSelectedNodeId(id);
function TimelineOverview() { return <TimelineOverviewModal onLocate={locate} />; }
function Highlights() { return <HighlightsOverviewModal onLocate={locate} />; }
function Materials() { return <MaterialsOverviewModal onLocate={locate} />; }
function WorkspaceSettings() { return <><SettingsDialog /><VisualWorkspace /></>; }
function MemoryManager() { return <><MemoryManagerModal /><WorkspaceSettings /></>; }

function dialog(View: ComponentType, label: string, start: () => void) {
  return function DialogExample() { return <Reopen start={start} label={label} View={View} />; };
}
const ui = useUiStore.getState;
export const Backup = dialog(BackupDialog, '打开备份设置', () => ui().setBackupDialogOpen(true));
export const Confirm = dialog(ConfirmDialog, '发起确认', () => { void confirmDialog({ title: '归档这张示例卡片？', message: '你可以稍后在归档列表中找到它。', confirmLabel: '归档' }); });
export const OfficeReview = dialog(OfficeReviewDialog, '查看文档修改', () => {
  if (officeReviewSnapshot()) return;
  void reviewOfficeEdits([
    { nodeNumber: 3, name: '街区观察记录.docx', draft: true, location: '第 2 段', target: 'p:2',
      before: '观察两条步行路线。', after: '在中午和傍晚分别观察两条步行路线。' },
    { nodeNumber: 4, name: '步行时长.xlsx', draft: false, location: '河岸路线 · B2', target: 'sheet:1!B2',
      type: 'number', before: '15', after: '18' },
  ]);
});
export const Condense = dialog(CondenseDialog, '打开对话提炼', () => ui().setCondenseDialogOpen(true));
export const Workspace = dialog(WorkspaceSettings, '打开工作区设置', () => ui().setApiKeyModalOpen(true, 'general'));
export const GeneralPage = dialog(WorkspaceSettings, '打开界面设置页', () => ui().setApiKeyModalOpen(true, 'general'));
export const OverviewPage = dialog(WorkspaceSettings, '打开概览画布', () => ui().setApiKeyModalOpen(true, 'demoCanvas'));
export const VisualPage = dialog(WorkspaceSettings, '打开视觉方案设置页', () => ui().setApiKeyModalOpen(true, 'visual'));
export const VisualComparison = dialog(WorkspaceSettings, '打开对比画布', () => {
  const { nodeShadow, selectionShadow } = useAppearance.getState();
  ui().setVisualPreview({ section: 'visual', nodeShadow, selectionShadow });
});
export const NodesPage = dialog(WorkspaceSettings, '打开节点设置页', () => ui().setApiKeyModalOpen(true, 'nodes'));
export const EdgesPage = dialog(WorkspaceSettings, '打开连线设置页', () => ui().setApiKeyModalOpen(true, 'edges'));
export const OfficePage = dialog(WorkspaceSettings, '打开办公文档设置页', () => ui().setApiKeyModalOpen(true, 'office'));
export const CodePage = dialog(WorkspaceSettings, '打开代码运行设置页', () => ui().setApiKeyModalOpen(true, 'code'));
export const HighlightPromptPage = dialog(WorkspaceSettings, '打开高亮分支设置页', () => ui().setApiKeyModalOpen(true, 'highlights'));
// Reach nested settings with the same controls as the user. Only navigate:
// never authorize, probe a provider, change permissions or save a default.
const source = '[data-plan-account] .connection-record-open';
const tools = '[data-runtime="codex"] [data-agent-connection-toggle]';
const canvas = '[data-agent-scope="canvas"]';
const openExamples: Record<string, string[]> = {
  AgentCwdChip: [canvas], DirectoryPath: [canvas],
  AgentPermissionChip: [canvas, '[data-agent-permissions="codex"] [data-agent-permission-chip]'],
  AgentToolSettings: [tools], AgentEffortSettings: [tools], AgentEffortRow: [tools], EffortControl: [tools],
  AgentVerification: [tools, '[data-runtime="codex"] [data-check-connection]'],
  ConnectionInfo: [source], ConnectionDetails: [source], ConnectionUsage: [source],
  ConnectionModels: ['[data-plan-account] [data-field="models"]'], PlanLogin: ['[data-field="subscription"]'],
  ConnectionMenu: ['[data-field="chat-source"]'], AnswerDefaultOption: ['[data-field="chat-source"]'],
  ApiModelSelection: ['[data-connection-id="api-preview"] .connection-record-open', '[data-provider-edit]'],
};
function SettingsExample() {
  const open = useUiStore(s => s.apiKeyModalOpen);
  useEffect(() => {
    const steps = openExamples[new URLSearchParams(location.search).get('wb-example') ?? ''];
    if (!open || !steps?.length) return;
    let index = 0;
    function advance() {
      const button = document.querySelector<HTMLButtonElement>(steps[index]);
      if (!button) return;
      index++;
      button.click();
      if (index === steps.length) observer.disconnect();
    }
    const observer = new MutationObserver(advance);
    observer.observe(document.body, { childList: true, subtree: true });
    advance();
    return () => observer.disconnect();
  }, [open]);
  return <WorkspaceSettings />;
}
export const AccountsPage = dialog(SettingsExample, '打开订阅账号', () => ui().setApiKeyModalOpen(true, 'accounts'));
export const ApisPage = dialog(SettingsExample, '打开 API 连接', () => ui().setApiKeyModalOpen(true, 'apis'));
export const ProvidersPage = dialog(SettingsExample, '打开回答模型设置页', () => ui().setApiKeyModalOpen(true, 'providers'));
export const AgentsPage = dialog(SettingsExample, '打开 Agent 设置页', () => ui().setApiKeyModalOpen(true, 'agents'));
export const JudgePage = dialog(WorkspaceSettings, '打开判断模型设置页', () => ui().setApiKeyModalOpen(true, 'judge'));
export const ToolsPage = dialog(WorkspaceSettings, '打开工具设置页', () => ui().setApiKeyModalOpen(true, 'tools'));
export const ProviderForm = dialog(WorkspaceSettings, '添加 API 连接', () => {
  ui().setApiKeyPresetHint('custom');
  ui().setApiKeyModalOpen(true, 'apis');
});
export const History = dialog(ReleaseNotesDialog, '查看版本记录', () => ui().setReleaseNotesOpen(true));
export const ShareMenu = dialog(ShareDialog, '打开「导出画布」', () => ui().setShareDialogOpen(true));
export const TimelineList = dialog(TimelineOverview, '打开时间线', () => ui().setTimelineOverviewOpen(true));
export const HighlightsList = dialog(Highlights, '打开高亮总览', () => ui().setHighlightsOverviewOpen(true));
export const FilesList = dialog(Materials, '打开材料总览', () => ui().setMaterialsOverviewOpen(true));
export const Memories = dialog(MemoryManager, '打开记忆管理', () => ui().setMemoryManagerOpen(true));
export function Latest() {
  const [mount, setMount] = useState(0);
  return <><button type="button" className="text-control text-accent" onClick={() => setMount(previous => previous + 1)}>再看一次更新</button>
    <WhatsNewDialog key={mount} /><ReleaseNotesDialog /></>;
}
