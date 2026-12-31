// The representative is a product component, not a mock of its appearance.
// Host pages and the design guide run in their own test hosts.
export const samples = {
  StartupFailure: '启动失败提示和重试操作',
  LandingPage: '入口标题、首问与发送按钮',
  Tutorial: '教程正文、导航与关闭',
  ProjectSwitcher: '当前画布与切换入口',
  CanvasLibrary: '画布库卡片、目录与主操作',
  ImportChatModal: '导入对话框与文件选择',
  CanvasControls: '画布工具与图标',
  CanvasCreationMenu: '创建菜单与类型图标',
  CanvasDetailControl: '详细程度与当前档位',
  CanvasLayoutPanel: '排版选项与应用操作',
  SelectionToolbar: '框选动作与属性入口',
  FrameNode: '分区轮廓与标题',
  MindMapProperties: '主题样色与填充选项',
  ConnectionProperties: '连线属性与关系选项',
  NodeMetadataEditor: '名称、摘要与保存操作',
  ThoughtNode: '问答节点轮廓与标题操作',
  AgentInstructionInput: '详情页发送与消息队列',
  AttachmentMenu: '附件菜单和文件图标',
  NodeContextSources: '节点编号、来源入口与来源列表',
  FocusPanel: '阅读栏、会话双方与工具',
  AnswerMarkdown: '正文、引用与代码',
  ResponseVersions: '版本切换入口与当前版本',
  CanvasChat: '聊天卡片、问答与操作',
  SideChatSlot: '来源节点左侧停靠的侧聊与工具栏',
  ContentNode: '材料卡片与身份色',
  MaterialReader: '材料阅读表面与操作区',
  ReadingHistory: '划读与停留记录、原文位置与覆盖率',
  VideoMaterial: '视频、字幕搜索与当前位置',
  StructureManager: '章节树、原文映射与概览',
  NodeHighlightsSection: '高光列表与操作',
  MaterialsOverviewModal: '材料总览标题与列表',
  DocumentAttachmentCard: '文档身份与阅读入口',
  PdfDocumentView: '文档阅读器外壳与工具',
  HtmlMaterialView: '网页材料容器与原文边界',
  OfficeReviewDialog: '审阅清单与提交状态',
  ConversationLink: '文件引用与链接图标',
  ModelPicker: '来源、模型与能力图标',
  WorkspaceProvidersPage: '连接状态与设置动作',
  WorkspaceAgentsPage: '执行设置与权限状态',
  ApprovalPrompt: '待批准提示与操作',
  AgentActivityView: '执行记录与展开标记',
  MemoryPage: '记忆列表与编辑入口',
  RunnableNode: '运行状态与操作图标',
  WorkspaceSettings: '设置导航与选中状态',
  CanvasPropertyDetail: '属性详情与预览',
  WorkspaceEdgesPage: '排线设置与样例',
  ConfirmDialog: '确认框、后果与操作',
  Toaster: '通知文字与状态标记',
  NodeMention: '节点候选与当前项，仅在工作台渲染',
  BackupDialog: '备份范围与动作',
  HarnessViewSwitch: '嵌入入口与持续选中态',
};

export const externalSamples = {
  SideDiscussionEditor: ['侧聊更新回答、分出支线、撤销与草稿预览', 'test:side-chat'],
  PdfActivityCard: ['PDF 纸面边界、阅读统计和同一目录下的侧聊切换', 'test-pdf-reading-layout-ui.mjs', 'test-pdf-reading-dock-ui.mjs'],
  ResearchPanel: ['导图探索的提案、评议、标记和窄屏操作', 'test:topic-research-ui'],
  TodoList: ['待办清单生成提示的文字、底色与尺寸', 'test:todo-ui'],
  CondenseDialog: ['凝练工作窗与生成的普通问答', 'test-condense-ui.mjs'],
  DesktopSplash: ['启动、授权、错误和文档状态页面', 'test:visual-hosts'],
  OfflineCanvas: ['离线画布和只读详情', 'test-canvas-html-ui.mjs', 'test:canvas-html-dark'],
  'src/design-system/StyleGuide.tsx': ['基础组件与设计样张', 'test:design-ui'],
};

export function visualSample(row) {
  const sources = [...row.parts, ...row.files];
  const matches = sources.filter(key => Object.hasOwn(samples, key) || Object.hasOwn(externalSamples, key));
  if (matches.length !== 1) throw new Error(row.name + ': expected one visual sample, found ' + matches.join(', '));
  const key = matches[0];
  const [subject, ...checks] = externalSamples[key] ?? [samples[key], 'test:visual-catalog'];
  return { key, subject, checks };
}
