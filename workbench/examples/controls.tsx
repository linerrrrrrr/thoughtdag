import { useLayoutEffect, useState, type ComponentType } from 'react';
import type { Example } from '../example-types';
import * as pick from './controls/pickers';
import * as feedback from './controls/feedback';
import * as dialogs from './controls/dialogs';
import * as inner from './controls/surfaces';
import { prepareControls } from './controls/fixtures';
import GlobalTooltip from '../../src/components/ui/GlobalTooltip';

const agent = 'Agent 与批准', models = '模型与工具', reading = '阅读与对话', library = '回忆与资料', setup = '设置', overlays = '对话框与通知';

function entry(group: string, title: string, description: string, View: ComponentType): Example {
  function ControlsExample() {
    const [ready, setReady] = useState(false);
    useLayoutEffect(() => {
      let mounted = true;
      void prepareControls().then(() => { if (mounted) setReady(true); });
      return () => { mounted = false; };
    }, []);
    return ready ? <section className="relative w-full min-w-0 max-w-3xl p-3 text-ink" data-control-example><View />
      {View !== pick.Tooltip && View !== inner.Tip && <GlobalTooltip />}
    </section> : null;
  }
  return { title, group, description, render: ControlsExample };
}

export const controlsExamples: Record<string, Example> = {
  WorkspaceGeneralPage: entry(setup, '界面设置页', '切换界面外观和画布偏好。', dialogs.GeneralPage),
  WorkspaceNodesPage: entry(setup, '节点设置页', '设置节点卡片的显示偏好与文字缩放。', dialogs.NodesPage),
  WorkspaceEdgesPage: entry(setup, '连线设置页', '调整默认线型和避让距离，切换示例布局并恢复连线默认值。', dialogs.EdgesPage),
  OfficeSettings: entry(setup, '办公文档设置页', '查看文档编辑方式和当前编辑会话。示例未连接文档服务。', dialogs.OfficePage),
  CodeSettings: entry(setup, '代码运行设置页', '查看新建 Python 脚本和 Notebook 单元格的默认解释器及其生效范围。', dialogs.CodePage),
  WorkspaceProvidersPage: entry(setup, '回答模型设置页', '管理可用的 API 连接、模型与默认回答模型。', dialogs.ProvidersPage),
  WorkspaceAgentsPage: entry(setup, 'Agent 设置页', '查看 Agent 连接、工作目录、审批方式及推理强度。', dialogs.AgentsPage),
  BrowserNotificationSettings: entry(setup, '浏览器后台提醒', '在本机默认设置中查看授权和提问通知的权限状态。', dialogs.AgentsPage),
  WorkspaceJudgePage: entry(setup, '判断模型设置页', '切换判断模型，打开或关闭辅助判断。', dialogs.JudgePage),
  WorkspaceToolsPage: entry(setup, '工具设置页', '设置搜索能力，编辑当前工具的连接草稿。', dialogs.ToolsPage),
  ProviderConnectionForm: entry(setup, '添加 API 连接表单', '填写示例地址，获取模型清单，勾选模型并保存到演示工作区。', dialogs.ProviderForm),
  ActivityRow: entry(agent, '活动事件行', '点击工具事件展开执行说明。', inner.Row),
  ActivityMedia: entry(agent, '图像查看记录', '收起或展开连续查看的三张图像。', inner.ViewedImages),
  ImageGallery: entry(agent, '活动图像预览', '点开缩略图，用左右方向键切换原图。', inner.ViewedImages),
  StructuredDetails: entry(agent, '结构化活动详情', '查看计划的完成项与进行中步骤，展开原始详情。', inner.Structured),
  TerminalOutput: entry(agent, '命令运行输出', '在输出区滚动阅读终端输出，或收起命令。', inner.Terminal),
  FormQuestions: entry(agent, '运行中多题表单', '选择输出形式和资料范围，可以填写自定义答案或跳过。', inner.Form),
  VisionIcon: entry(models, '图片输入能力图标', '展开模型来源，在支持图片输入的来源或模型旁查看能力标记。', pick.Models),
  TipBox: entry(overlays, '工具提示浮层', '聚焦或悬停触发提示，按 Esc 关闭浮层。', inner.Tip),
  JudgeSources: entry(setup, '判断模型来源', '切换判断模型来源，查看各自的配置字段。', pick.JudgeSettings),
  DossierDrawer: entry(library, '主题文档抽屉', '查看主题文档，展开编辑、来源和更新记录。', inner.Dossier),
  ProfileDrawer: entry(library, '个人记忆文档抽屉', '编辑偏好文档并保存或取消。', inner.Profile),
  Fold: entry(library, '记忆来源折叠区', '展开来源分组，查看或收起索引信息。', inner.Fold),
  Toggle: entry(library, '记忆偏好开关', '打开或关闭回忆与记忆设置。', inner.Toggle),
  AgentModelParameters: entry(models, 'Agent 模型参数区', '调节所选模型的思考强度或切换快速模式。', inner.AgentModels),
  AgentEffortField: entry(models, '思考强度设置', '查看当前思考强度，通过档位或滑块调整，或恢复模型默认值。', inner.AgentModels),
  AgentModelCatalog: entry(models, 'Agent 模型列表', '在当前 Agent 提供的模型之间切换。', inner.AgentModels),
  ApiModelCatalog: entry(models, 'API 模型列表', '从当前 API 连接提供的模型中选择回答模型。', inner.ApiModels),
  ApiModelPanel: entry(models, 'API 模型设置面板', '查看当前连接并选择本次提问使用的 API 模型。', inner.ApiModels),
  AgentSourcePanel: entry(models, 'Agent 来源选择面板', '选择提供本次回答模型的 Agent 来源。', inner.AgentSources),
  ApiSourcePanel: entry(models, 'API 连接选择面板', '选择提供本次回答模型的 API 连接。', inner.ApiSources),
  ManualCopy: entry(reading, '手动复制输入框', '当剪贴板不可用时，文字自动选中，供手动复制。', inner.ManualCopy),
  AgentActivityView: entry(agent, 'Agent 活动记录', '展开完成的运行，查看操作顺序、命令和输出。', feedback.Activity),
  AgentConnectionSection: entry(agent, 'Agent 连接设置', '查看模型连接状态，打开工作目录和审批设置。', pick.AgentConnectionSection),
  AgentCwdChip: entry(agent, '工作目录', '查看当前画布的目录，展开添加目录表单。', pick.AgentConnectionSection),
  DirectoryPath: entry(agent, '工作目录路径', '选中目录文字，查看长路径的完整内容。', pick.AgentConnectionSection),
  AgentMemoryFiles: entry(library, 'Agent 记忆文件', '查看示例记忆文件清单，展开一个文件阅读条目。', feedback.AgentMemoryFiles),
  AgentPermissionChip: entry(agent, '审批权限菜单', '展开权限选项，选择当前示例画布的审批方式。', pick.AgentConnectionSection),
  AgentRerunButton: entry(agent, '使用 Agent 重试', '尝试重新运行一段带工具调用的回答，示例执行后会更新结果。', feedback.Rerun),
  AgentTrace: entry(agent, '工具调用轨迹', '查看工具名、调用参数和每一步的运行状态。', feedback.Trace),
  ApprovalCard: entry(agent, '运行中提问', '从给定选项中指定关注点，并把答案交给示例运行。', feedback.Approval),
  ApprovalPrompt: entry(agent, '提问与授权表单', '填写画布与桌面提醒共用的提问表单。', inner.Form),
  ApprovalRecords: entry(agent, '审批记录', '阅读已完成审批的工具、时间和决定。', feedback.Records),
  DecisionsDisclosure: entry(agent, '审批决定摘要', '展开或收起本轮已作出的审批决定。', feedback.Decisions),
  CodexApprovalCard: entry(agent, '命令授权卡片', '检查示例命令，打开授权范围菜单或拒绝授权。', feedback.NativeApproval),
  BackupDialog: entry(overlays, '自动备份设置', '在演示工作区体验选择备份目录、立即备份和关闭对话框。', dialogs.Backup),
  CanvasModelList: entry(models, '画布模型列表', '展开模型来源并选择其中一个模型。', pick.Models),
  CanvasModelMenu: entry(models, '画布模型菜单', '切换模型或从菜单进入默认模型设置。', pick.Menu),
  DefaultModelSettings: entry(setup, '默认回答模型', '在按来源分组的下拉列表中更改回答模型。', pick.DefaultModelSettings),
  AgentEffortSettings: entry(setup, 'Agent 推理强度', '选择示例 Agent 支持的推理强度。', pick.AgentConnectionSection),
  AgentEffortRow: entry(setup, '推理强度设置行', '查看当前连接支持的推理强度和默认档位。', pick.AgentConnectionSection),
  EffortControl: entry(setup, '推理强度选项', '用方向键切换档位，缩窄区域后可用下拉框选择。', pick.AgentConnectionSection),
  JudgeToggle: entry(setup, '判断模型开关', '启用或关闭判断模型，查看状态变化。', pick.JudgeToggle),
  ToolsSettings: entry(setup, '搜索工具设置', '切换搜索能力并编辑搜索连接草稿。', pick.Tools),
  CanvasTypographySettings: entry(setup, '画布字号与尺寸', '从示意图进入属性分组，查看投影或调整阅读字号曲线。', pick.CanvasTypographySettings),
  DesignRuleOverview: entry(setup, '属性总览', '在节点、画布与应用界面的部位图之间切换。', pick.CanvasTypographySettings),
  PropertyOverviewMap: entry(setup, '属性部位示意图', '点选图内标记，查看对应部位的尺寸。', pick.CanvasTypographySettings),
  CanvasPropertyDetail: entry(setup, '统一属性详情', '在同一工作区查看源函数、派生属性与固定规则，切换倍率或展开公式。', inner.ReadonlyDetail),
  SourcePropertyDetail: entry(setup, '源函数详情', '编辑真实源函数的草稿、撤销或应用，样本恢复独立处理。', inner.FunctionDetail),
  ReadonlyPropertyDetail: entry(setup, '派生与规则详情', '调整样本、查看真实曲线与公式，并从派生属性进入源函数。', inner.ReadonlyDetail),
  FunctionCurveEditor: entry(setup, '属性曲线与公式', '使用所有属性共用的预览、曲线、倍率、公式与状态框架。', inner.FunctionDetail),
  FunctionEditorController: entry(setup, '函数编辑与应用', '编辑、撤销、应用或恢复当前函数。', inner.FunctionDetail),
  RulePropertyFields: entry(setup, '同组属性选择', '切换完整节点的文字角色和测量项。', inner.FunctionDetail),
  PropertySampleFields: entry(setup, '属性样本输入', '修改示例节点尺寸，保留暂时无效的输入，并恢复当前样本。', inner.ReadonlyDetail),
  PropertyMeasurement: entry(setup, '属性测量读数', '随真实样本与倍率计算来源尺寸、比例或参考值及当前屏幕尺寸。', inner.ReadingProperties),
  PropertyPreview: entry(setup, '属性效果预览', '在统一详情中查看真实部位，拖动平移或滚轮缩放。', inner.NodePreview),
  PropertyPreviewScene: entry(setup, '属性预览场景', '按已登记属性显示对应的真实部位，使用共同预览坐标系。', inner.NodePreview),
  PreviewMeasure: entry(setup, '尺寸测量标线', '在实际部位起算边界上标记长度，保持读数与预览一致。', inner.MeasurePreview),
  PreviewNode: entry(setup, '共同节点示例', '正文、边距、外框、端口和标尺共用一个节点示例。', inner.NodePreview),
  NodePropertyScene: entry(setup, '节点部位预览', '切换正文边距与对齐，查看同一个节点中的测量部位。', inner.NodePreview),
  OverviewPropertyScene: entry(setup, '概览文字预览', '切换摘要和简略文字属性，观察真实字号变化。', inner.OverviewPreview),
  CompactPropertyScene: entry(setup, '简略节点预览', '使用产品的简略节点渲染器，核对边框、内距和标题布局。', inner.CompactPreview),
  CoordinatePropertyScene: entry(setup, '坐标与网格预览', '调整倍率，核对点坐标与网格尺寸。', inner.CoordinatePreview),
  EdgePropertyScene: entry(setup, '连线部位预览', '点选线宽、命中宽度、批注或合流序号，查看真实屏幕尺寸。', inner.EdgePreview),
  FramePropertyScene: entry(setup, '分区标题预览', '调整分区宽高与倍率，查看受可用空间限制的标题尺寸。', inner.FramePreview),
  InterfacePropertyScene: entry(setup, '界面部位预览', '查看界面文字与间距的实物示例，保持界面密度与画布倍率分离。', inner.InterfacePreview),
  CondenseDialog: entry(overlays, '对话提炼', '查看示例对话链，选择片段并调整提炼范围。', dialogs.Condense),
  ConfirmDialog: entry(overlays, '操作确认', '在取消和确认之间选择，或按 Esc 收起。', dialogs.Confirm),
  OfficeReviewDialog: entry(overlays, '文档修改确认框', '比较建议的改动，在样例中选择要应用的项目或取消。', dialogs.OfficeReview),
  OfficeReview: entry(overlays, '文档修改清单', '逐项核对内容、文件位置和写入目标。', dialogs.OfficeReview),
  GlobalTooltip: entry(overlays, '工具提示', '悬停或用 Tab 聚焦图标和文字按钮，点击展开文件名，比较裁切前后的提示。', pick.Tooltip),
  HarnessViewSwitch: entry(reading, '宿主视图切换', '从思维图切到宿主对话，再从示例宿主返回。', pick.Harness),
  HighlighterButton: entry(reading, '荧光笔按钮', '点按切换荧光笔的开启状态。', feedback.Pen),
  HighlightPromptSettings: entry(setup, '高亮分支提示词', '编辑从高亮处拉线提问时附加的提示词，或恢复默认值。', dialogs.HighlightPromptPage),
  HighlightsOverviewModal: entry(library, '高亮总览', '阅读画布中的高亮，并定位到来源节点。', dialogs.HighlightsList),
  JudgeSettings: entry(setup, '判断模型设置', '查看判断模型配置，切换服务来源并编辑字段。', pick.JudgeSettings),
  LadderJobCard: entry(overlays, '摘要任务进度卡', '查看后台任务的进度，并尝试停止示例任务。', feedback.Job),
  LangSwitch: entry(setup, '界面语言切换', '切换中英文，查看语言切换按钮的状态。', pick.LangSwitch),
  MaterialsOverviewModal: entry(library, '材料总览', '查看画布材料，选择材料并定位到来源。', dialogs.FilesList),
  MemoryManagerModal: entry(library, '记忆管理窗口', '搜索记录，查看记忆与项目主题，并进入相关设置。', dialogs.Memories),
  MemoryPage: entry(library, '记忆页', '展开偏好、主题和来源，编辑演示记忆文档。', feedback.Memory),
  ModelPicker: entry(models, '回答模型选择器', '打开画布工具栏上的模型列表，选择当前回答模型。', pick.ModelPicker),
  NodeExecutionPicker: entry(models, '节点执行方式选择器', '在草稿节点上选择来源、模型和支持的参数。', pick.Execution),
  NodeExecutionBadge: entry(models, '节点执行方式标记', '切换示例的执行方式，观察节点上的身份标记。', pick.Badge),
  NodeMention: entry(reading, '节点引用选择器', '在输入框中键入 @，用方向键和回车选择画布节点，也可点选或移除引用。', feedback.Mention),
  ReasoningDisclosure: entry(reading, '推理过程折叠区', '展开推理文本，再收起以返回回答。', feedback.Reasoning),
  RecallChip: entry(library, '回忆选项', '打开回忆菜单，设置本次回忆的范围和用量。', pick.Recall),
  RecallResults: entry(library, '回忆搜索结果', '阅读“步行”的搜索结果，展开命中记录查看上下文。', feedback.Results),
  HitCards: entry(library, '回忆命中卡片', '展开一条历史记录，并查看可引用的上下文。', feedback.Hits),
  ReleaseNotesDialog: entry(overlays, '版本记录', '浏览不同版本的变更记录并返回。', dialogs.History),
  MessageCopyButton: entry(reading, '消息复制按钮', '复制示例回答，查看成功提示或手动复制输入框。', feedback.Copy),
  ResponseVersions: entry(reading, '回答版本切换', '在两次回答之间切换，观察版本号和正文。', feedback.Versions),
  SearchToggles: entry(models, '搜索能力开关', '切换联网搜索和学术搜索。', pick.SearchToggles),
  SettingsNavigation: entry(setup, '设置分类导航', '切换设置分区，窄屏时可使用下拉导航。', pick.Navigation),
  ShareDialog: entry(overlays, '导出画布', '选择是否附加只读标记，导出完整画布文件。', dialogs.ShareMenu),
  TimelineBar: entry(reading, '画布时间标尺', '悬停查看节点时间，单击刻度定位，双击进入阅读缩放。', feedback.Timeline),
  TimelineOverviewModal: entry(library, '时间线总览', '调整详略滑块，浏览样例节点并定位。', dialogs.TimelineList),
  Toaster: entry(overlays, '状态通知', '显示保存反馈，点关闭按钮移除通知。', feedback.Notice),
  ToolProgressLine: entry(reading, '工具进度行', '查看运行中的工具名称与查询内容。', feedback.Progress),
  TopicsPanel: entry(library, '主题管理面板', '展开主题、查看相关记录或编辑主题。', feedback.TopicsPanel),
  WaitingPill: entry(agent, '待处理请求入口', '显示等待你回应的节点数量，点按后进入对应请求。', feedback.Waiting),
  WhatsNewDialog: entry(overlays, '版本更新介绍', '阅读升级后的功能介绍或进入完整版本记录。', dialogs.Latest),
  WhatsNewItems: entry(overlays, '版本更新条目', '查看真实版本中的编号、标题、说明和相关链接。', feedback.Changes),
  WhatsNewMediaView: entry(overlays, '版本演示媒体', '在发布说明中查看随应用提供的功能演示。', feedback.Media),
  WorkspaceSettings: entry(setup, '工作区设置', '打开设置，切换画布、模型和连接等分区。', dialogs.Workspace),
};
