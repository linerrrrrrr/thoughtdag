import { useState, type ComponentType } from 'react';
import { useStore } from '../../../src/store';
import { useUiStore, confirmDialog } from '../../../src/lib/ui-store';
import BackupDialog from '../../../src/components/ui/BackupDialog';
import CondenseDialog from '../../../src/components/ui/CondenseDialog';
import ConfirmDialog from '../../../src/components/ui/ConfirmDialog';
import ReleaseNotesDialog from '../../../src/components/ui/ReleaseNotesDialog';
import WhatsNewDialog from '../../../src/components/ui/WhatsNewDialog';
import ShareDialog from '../../../src/components/ui/ShareDialog';
import ThoughtMapDialog from '../../../src/components/ui/ThoughtMapDialog';
import TimelineOverviewModal from '../../../src/components/ui/TimelineOverviewModal';
import HighlightsOverviewModal from '../../../src/components/ui/HighlightsOverviewModal';
import MaterialsOverviewModal from '../../../src/components/ui/MaterialsOverviewModal';
import MemoryManagerModal from '../../../src/components/ui/MemoryManagerModal';
import WorkspaceSettings from '../../../src/components/ui/WorkspaceSettings';
import { Reopen } from './feedback';

const locate = (id: string) => useStore.getState().setSelectedNodeId(id);
function TimelineOverview() { return <><TimelineOverviewModal onLocate={locate} /><ThoughtMapDialog /></>; }
function Highlights() { return <HighlightsOverviewModal onLocate={locate} />; }
function Materials() { return <MaterialsOverviewModal onLocate={locate} />; }
function Share() { return <><ShareDialog /><ThoughtMapDialog /></>; }
function MemoryManager() { return <><MemoryManagerModal /><WorkspaceSettings /></>; }

function dialog(View: ComponentType, label: string, start: () => void) {
  return function DialogExample() { return <Reopen start={start} label={label} View={View} />; };
}
const ui = useUiStore.getState;
export const Backup = dialog(BackupDialog, '打开备份设置', () => ui().setBackupDialogOpen(true));
export const Confirm = dialog(ConfirmDialog, '发起确认', () => { void confirmDialog({ title: '归档这张示例卡片？', message: '你可以稍后在归档列表中找到它。', confirmLabel: '归档' }); });
export const Condense = dialog(CondenseDialog, '打开对话提炼', () => ui().setCondenseDialogOpen(true));
export const Workspace = dialog(WorkspaceSettings, '打开工作区设置', () => ui().setApiKeyModalOpen(true, 'general'));
export const GeneralPage = dialog(WorkspaceSettings, '打开界面设置页', () => ui().setApiKeyModalOpen(true, 'general'));
export const NodesPage = dialog(WorkspaceSettings, '打开节点设置页', () => ui().setApiKeyModalOpen(true, 'nodes'));
export const EdgesPage = dialog(WorkspaceSettings, '打开连线设置页', () => ui().setApiKeyModalOpen(true, 'edges'));
export const ProvidersPage = dialog(WorkspaceSettings, '打开回答模型设置页', () => ui().setApiKeyModalOpen(true, 'providers'));
export const AgentsPage = dialog(WorkspaceSettings, '打开Agent 设置页', () => ui().setApiKeyModalOpen(true, 'agents'));
export const JudgePage = dialog(WorkspaceSettings, '打开判断模型设置页', () => ui().setApiKeyModalOpen(true, 'judge'));
export const ToolsPage = dialog(WorkspaceSettings, '打开工具设置页', () => ui().setApiKeyModalOpen(true, 'tools'));
export const ProviderForm = dialog(WorkspaceSettings, '添加 API 连接', () => {
  ui().setApiKeyPresetHint('custom');
  ui().setApiKeyModalOpen(true, 'providers');
});
export const History = dialog(ReleaseNotesDialog, '查看版本记录', () => ui().setReleaseNotesOpen(true));
export const ShareMenu = dialog(Share, '打开分享菜单', () => ui().setShareDialogOpen(true));
export const Map = dialog(ThoughtMapDialog, '打开思维图导出', () => ui().setThoughtMapOpen(true));
export const TimelineList = dialog(TimelineOverview, '打开时间线', () => ui().setTimelineOverviewOpen(true));
export const HighlightsList = dialog(Highlights, '打开高亮总览', () => ui().setHighlightsOverviewOpen(true));
export const FilesList = dialog(Materials, '打开材料总览', () => ui().setMaterialsOverviewOpen(true));
export const Memories = dialog(MemoryManager, '打开记忆管理', () => ui().setMemoryManagerOpen(true));
export function Latest() {
  const [mount, setMount] = useState(0);
  return <><button type="button" className="text-control text-accent" onClick={() => setMount(previous => previous + 1)}>再看一次更新</button>
    <WhatsNewDialog key={mount} /><ReleaseNotesDialog /></>;
}
