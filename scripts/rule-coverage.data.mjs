import { visualSample } from './visual-states.data.mjs';

// Each row owns a user journey. Workbench keys are explicit, including internal parts.
// Only mark a specific, testable requirement as covered. A run result is a separate fact.
const reference = 'docs/reference/';
export const rules = {
  type: ['字号光标', '字号角色、空间边界与交互光标已登记', 'scripts/design-registry-vite.ts'],
  theme: ['视觉状态', '深浅主题、轮廓、状态色与图标表达一致', 'DESIGN.md'],
  layout: ['间距层级', '标题、分组与操作区在可用空间内有序呈现', reference + 'design-acceptance.md'],
  scale: ['尺寸缩放', '按界面、画布和文档的坐标空间换算尺寸与命中位置', reference + 'design-dimensions.md'],
  layers: ['浮层提示', '入口、锚点、互斥、边缘回退与提示可预测', reference + 'overlay-placement.md'],
  edit: ['编辑退出', '外点、Esc、输入法、草稿和显式提交各守边界', reference + 'interaction-contract.md'],
  keys: ['键盘焦点', '操作可通过键盘完成，名称清晰，焦点可见并能返回', reference + 'shortcuts.md'],
  graph: ['画布语义', '保持选区、布局、连线用途和上下文方向', reference + 'edge-routing.md'],
  read: ['内容阅读', '保留原文、版本、引用和阅读位置', reference + 'answer-rendering.md'],
  data: ['数据恢复', '明确保存、撤销、分享、备份与删除范围', reference + 'privacy-storage.md'],
  run: ['模型执行', '明确发送、授权、执行范围和取消结果', reference + 'interaction-contract.md'],
  copy: ['双语文案', '中文与英文名称、提示、插值和功能标识一致', 'AGENTS.md'],
  hosts: ['跨端呈现', '同一任务在支持的入口与宿主保留约定行为', 'CONTRIBUTING_ZH.md'],
  perf: ['性能验收', '完整操作有可重复的测量，检查后续步骤与交互约定', reference + 'optimization-checks.md'],
};

const covered = (note, ...checks) => ({ status: 'covered', note, checks });
const partial = (note, ...checks) => ({ status: 'partial', note, checks });
const gap = note => ({ status: 'gap', note, checks: [] });
const na = { status: 'na', note: '此任务不承担这项职责。', checks: [] };
const base = {
  type: na, theme: na, layout: na, scale: na, layers: na, edit: na, keys: na,
  graph: na, read: na, data: na, run: na, copy: na, hosts: na, perf: na,
};
const ui = {
  ...base,
  type: covered('查登记与交互目标。实际文字排版和命中效果另看布局、缩放。', 'typography:check', 'cursor:check'),
  theme: null, // Require an explicit product sample for each visual journey below.
  layout: partial('需按场景复核长文本、窄宽和主要操作的可达性。'),
  scale: partial('沿用所在界面的缩放，需复核放大后换行及实际点击位置。'),
  keys: partial('需逐项走查 Tab 顺序、可访问名称和焦点反馈。'),
  copy: partial('词典键和参数可查，组件内文案、语义与截断仍需复核。', 'rules:check'),
  hosts: partial('跨端测试以问答节点为样本，此任务的其他入口仍需单独验证。'),
};
const layer = partial('已按入口或相关界面记录位置，需补边缘与共存组合。');
const edit = partial('需复核组合输入、内外切换与取消后的状态。');
const data = partial('需分别复核复制、归档、删除、撤销和恢复的影响。');
const reading = partial('需对照长内容、定位和换回原稿后的阅读位置。');
const graph = partial('按对象用途复核连线与选区操作是否改变上下文。');
const run = partial('需复核显式触发、取消、失败与迟到结果。');
const settings = { ...ui, layers: layer, edit, data,
  layout: covered('设置正文四档间距、页面登记和绑定。', 'spacing:check', 'test:spacing-ui') };
const row = (area, name, parts, cells, files = []) => {
  const journey = { area, name, parts: parts ? parts.split(' ') : [], files, cells };
  if (cells.theme === null) {
    const { key, subject, checks } = visualSample(journey);
    const shared = cells.type.status !== 'na' && checks.includes('test:visual-catalog') ? ['test:visual-states-ui'] : [];
    journey.cells = { ...cells, theme: covered(
      '深浅主题样本为' + subject + '（' + key + '）。核对配色与几何，组件沿用场景结论。' +
      (shared.length ? '交互状态另由主界面专项抽查。' : ''),
      'visual:check', ...checks, ...shared,
    ) };
  }
  return journey;
};
const home = '入口与画布库', canvas = '画布与对象', chat = '提问与回答', reader = '阅读与文件';
const agents = '模型与执行', tools = '设置与通用工具', services = '数据与宿主';

export const journeys = [
  row(home, '启动、迁移与重试', 'StartupProgress StartupFailure BrowserImportChoice', {
    ...ui, layers: layer, data: partial('浏览器导入与磁盘回退需分别验证。', 'test-project-storage-entry.mjs', 'test-disk-migration.mjs'),
  }, ['src/app-entry.tsx']),
  row(home, '首页与首次提问', 'LandingExample LandingPage LangSwitch', {
    ...ui, layers: layer, edit, run, layout: covered('入口标题和首问框在宽窄窗口中的可达性。', 'hierarchy:check', 'test:layout-visibility'),
  }),
  row(home, '教程与版本说明', 'Card DIAGRAMS Tutorial ReleaseNotesDialog WhatsNewDialog WhatsNewItems WhatsNewMediaView', {
    ...ui, layers: partial('教程有嵌套退出测试，版本页还需复核长内容。', 'test-layer-dismiss-ui.mjs'), read: reading,
  }),
  row(home, '切换、改名与归档', 'ProjectSwitcher ProjectUuid', {
    ...ui, layers: layer, edit: partial('短名称外点保存，需验证失败时的输入恢复。', 'test-inline-fields-ui.mjs'), data,
  }, ['src/store/projects.ts']),
  row(home, '画布库、目录与预览', 'CanvasLibrary CanvasLibraryCard CanvasLibraryDialog CanvasLibraryMenu CanvasLibraryNavigation CanvasLibraryPreview CanvasLibraryPreviewDialog CanvasLibrarySidebar CanvasLibraryStack StackThumbnail', {
    ...ui, layers: layer, edit, layout: covered('集合页角色、网格与窄屏目录。', 'hierarchy:check', 'test:hierarchy-ui'),
    graph: partial('预览需保留图形关系，不改变活动画布。', 'test:hierarchy-ui'),
    data: partial('已检查排序、移动与撤销。', 'test:library-organization', 'test:library-magnetic-ui'),
  }, ['src/lib/use-canvas-library-drag.ts']),
  row(home, '导入对话与历史', 'ImportChatModal', {
    ...ui, layers: layer, data: partial('导入后需检查身份隔离和独立草稿。', 'test-edit-dismiss-ui.mjs'), graph, read: reading,
  }),
  row(canvas, '工作区、平移与小地图', 'App Canvas CanvasMiniMap CanvasControls CanvasWheelZoom ContinueLastThread', {
    ...ui, layers: layer, graph, keys: partial('还需复核文本字段与面板优先级。', 'test-canvas-history-shortcuts-ui.mjs'),
    scale: covered('应用缩放后平移、落点与小地图换算。', 'test-ui-scale-ui.mjs'),
    perf: covered('大图平移后重返编辑，按同机基准比较。', 'perf:canvas', 'test:canvas-motion'),
  }),
  row(canvas, '创建工具与更多操作', 'ContentPalette PaletteDragPreview CanvasCreationMenu MoreActions CanvasToolbarOverflowAction', {
    ...ui, graph, layers: covered('工具卡替换、关闭与重新打开。', 'test-toolbar-states-ui.mjs', 'test-canvas-creation-ui.mjs'),
    layout: covered('工具栏宽窄模式下的命中区。', 'test:layout-visibility'),
  }),
  row(canvas, '对象显示、概览与标尺', 'NodeDispatch CanvasDetailChoices CanvasDetailControl NodeDetailControls NodeOverview NodeOverviewBody OverviewRuler LadderMorph ZoomText', {
    ...ui, layers: layer, graph, read: reading, scale: covered('概览层级与画布字号换算。', 'test:canvas-type-ui', 'test-semantic-zoom.mjs'),
    perf: partial('需同步观察运动时文字与手柄的实际呈现。', 'test:canvas-motion'),
  }),
  row(canvas, '排版与对齐参考线', 'CanvasAlignmentGuides CanvasLayoutChoices CanvasLayoutPanel', {
    ...ui, layers: layer, data, graph: covered('自动排版遵循箭头，手动对齐按选区执行。', 'test:layout', 'test-arrange-selection.mjs', 'test-canvas-alignment.mjs'),
  }, ['src/lib/layout.ts']),
  row(canvas, '框选、移动与调整尺寸', 'ArrangeItems LayerItems SelectionActionPopover SelectionArrangeMenu SelectionInspector SelectionKinds SelectionRegion SelectionRegionResizeHandle SelectionResizeControls SelectionSpringPad SelectionTargetControl PickedSelectionControl GeometryEditor SelectionToolbar NodeResizeControls', {
    ...ui, layers: layer, edit, data, scale: partial('缩放与尺寸命中有实测，仍需检查极小选区。', 'test-ui-scale-ui.mjs'),
    graph: covered('类型切换、框选范围、几何与选区属性。', 'test-selection-region-ui.mjs', 'test-selection-properties-ui.mjs', 'test-selection-surface-ui.mjs'),
  }, ['src/lib/use-canvas-marquee.ts', 'src/lib/use-region-selection.ts']),
  row(canvas, '分区与成员', 'FrameNavigationMenu FrameNode FrameName FrameObjectActions FrameSelectionActions FrameSettings', {
    ...ui, layers: layer, edit: covered('分区名外点提交、组合输入与取消。', 'test-inline-fields-ui.mjs'),
    graph: partial('需复核嵌套分区、混合选区与框内成员。', 'test-frame-settings.mjs'), data,
  }),
  row(canvas, '导图主题与分支', 'MindMapProperties MindMapToolbar MindMapTopic TopicInset TopicOptions', {
    ...ui, layers: partial('主题工具栏有独立避让逻辑，需验证与属性卡共存。'), edit, data,
    graph: covered('原生分支和旧图的上下文传递。', 'test-native-mind-map.mjs', 'test:edge-routing'),
  }),
  row(canvas, '连线、端口与属性', 'LabelLayer ThoughtEdgeView NodeConnectionHandles EdgeContextMenu ConnectionForm ConnectionProperties EdgeRelationOptions EdgeRouteOptions', {
    ...ui, edit, data, layers: gap('连线右键菜单靠右或靠下时缺少自动回移。'),
    graph: covered('端口与路径不决定上下文用途。', 'test:edge-routing', 'test:edge-routing:ui', 'test-canvas-connections-ui.mjs'),
  }, ['src/lib/edge-adornments.ts']),
  row(canvas, '节点菜单、名称与摘要', 'NodeContextMenu NodeMetadataEditor NodeDetailsButton', {
    ...ui, layers: layer, edit: covered('摘要外点保留、显式保存、Esc 取消。', 'test-edit-dismiss-ui.mjs'),
    graph: covered('单节点与分支删除区分共享后代。', 'test:node-deletion'), data,
  }),
  row(chat, '节点首问和修订', 'ThoughtNode ThoughtNodeHeader NodeInputRegion SourceGroup QuestionComposerBar QuestionBubbleButton QuestionSection', {
    ...ui, layers: layer, data, graph, run: covered('修订显式发送与本轮来源。', 'test-question-revision-execution-ui.mjs'),
    edit: covered('跨节点与详情恢复空草稿。', 'test-question-draft-surfaces-ui.mjs', 'test-edit-dismiss-ui.mjs'),
    layout: covered('首问和修订按钮同排可操作。', 'test:layout-visibility'),
    hosts: partial('四入口对照使用同一问答样本。', 'test:render-parity'),
  }, ['src/components/QuestionBubble.tsx']),
  row(chat, '排队与追加指令', 'CanvasPromptQueue CanvasPromptQueues PromptQueue PromptQueueDragPreview PromptQueueRow PromptQueueSourceHandle GuidanceBubbles AgentInstructionInput', {
    ...ui, layers: layer, graph, edit, data: partial('队列备份和恢复有样本，需覆盖每类资源。', 'test:prompt-queue'),
    run: covered('串行执行、回执、暂停恢复和迟到结果。', 'test:prompt-queue'),
  }, ['src/store/prompt-queues.ts']),
  row(chat, '问题附件与预览', 'AttachmentButton AttachmentImage AttachmentMenu AttachmentRowButton AttachmentsSection ImageDialog QuestionAttachmentDialog QuestionAttachments QuestionAttachmentTile QuestionAttachmentTray QuestionFilePicker SentQuestionAttachments AttachmentEditFields', {
    ...ui, layers: covered('菜单与附件入口命中。', 'test-attachment-menu-ui.mjs', 'test:layout-visibility'), edit, graph, data, read: reading,
  }, ['src/lib/attachment-actions.ts', 'src/lib/attachments.ts']),
  row(chat, '来源、顺序与用量', 'NodeContextSources ContextOrderSection NodeTokenUsage NodeInfoLine', {
    ...ui, layers: layer, graph: covered('多来源排序、引用分离和所选上下文。', 'test-context-sources-ui.mjs', 'test:explicit-context'), data,
  }, ['src/store/context-builder.ts']),
  row(chat, '节点回答与右侧详情', 'FocusPanel ReadingPanelShell FocusMoreMenu HeaderActions ResponseSection ReasoningDisclosure ConversationSplit ResizableConversation', {
    ...ui, layers: layer, edit, run, data, read: covered('流式跟随、暂停和完成后的阅读位置。', 'test:answer-stream-ui', 'test:conversation-split-ui'),
    perf: partial('合并更新与长文解析还需同机对照。', 'benchmark-answer-streaming.mjs'),
  }, ['src/store/streaming.ts']),
  row(chat, '富文本、公式与来源引用', 'Anchor AnswerMarkdown CodePre DiagramPlaceholder HighlightedMarkdown Img LocalImage Markdown MermaidBlock Paragraph Pre Table', {
    ...ui, layers: layer, read: covered('原始 Markdown、格式化、清理和版本引用。', 'test:answer-stream-ui', 'test-web-citations-ui.mjs'),
    perf: partial('图形延迟排版需核对长文滚动和解析耗时。', 'benchmark-answer-streaming.mjs'),
  }, ['src/components/MarkdownViewportAnchor.tsx', 'src/lib/markdown-viewport.ts']),
  row(chat, '复制回答与切换版本', 'ManualCopy MessageCopyButton ResponseVersions', {
    ...ui, layers: layer, data, read: partial('已覆盖消息复制和版本切换，需核对剪贴板受限宿主。', 'test-response-actions-ui.mjs'),
  }),
  row(chat, '画布聊天和凝练', 'CanvasChat CondenseDialog LadderJobCard', {
    ...ui, layers: layer, graph, edit, data, run, read: partial('画布聊天有独立跟随逻辑，凝练任务需复核。', 'test-canvas-chat-stream-ui.mjs'),
  }, ['src/lib/canvas-chat.ts']),
  row(chat, '小窗聊天', 'SideChat SideChatButton NodeChatButton SideChatMarks AttachedChat SideChatWindow SideChatSettings', {
    ...ui, layers: layer, edit, data, run, read: partial('核对原文选区和画布、阅读器间的位置切换。', 'test-side-chat-ui.mjs'),
  }, ['src/store/side-chats.ts']),
  row(reader, '材料节点与提取正文', 'ContentNode ExtractionEditor AttachmentBody AttachmentDetails AttachmentHost FileContent FileAttachmentHeader FileIdentity FileName FileTextPreview StreamingFileText', {
    ...ui, layers: layer, data, read: reading, graph, edit: covered('正文与提取文本草稿可清空、取消和确认。', 'test-inline-fields-ui.mjs'),
    perf: partial('拖动后重排与输入等待需要同机比较。', 'test-material-resize-ui.mjs'),
  }, ['src/lib/content.ts']),
  row(reader, '阅读器、材料切换与讨论', 'DigestBody ImageFigure MaterialReader MaterialSwitcherMenu ReaderClipFlight ReaderOverlay ReaderSelectionActions ReaderThreadRail', {
    ...ui, layers: layer, edit, graph, run, data, read: partial('讨论栏有独立的跟随状态，需核对切换后锚点。', 'test-reader-markdown-edit-ui.mjs', 'test-reader-boundaries-ui.mjs'),
  }),
  row(reader, '高光、批注与分支', 'BranchMessage NodeHighlightMessages NodeHighlightsSection ReaderHighlightMenu HighlighterButton', {
    ...ui, layers: layer, graph, edit, data, read: partial('需对照选区和原文版本。', 'test-highlighter-ui.mjs', 'test-highlight-markdown-ui.mjs'),
  }, ['src/lib/document-highlights.ts']),
  row(reader, '材料、高光与时间线总览', 'HighlightsOverviewModal MaterialsOverviewModal TimelineBar TimelineOverviewModal', {
    ...ui, layers: layer, edit, read: reading, graph, run, data,
    layout: partial('窄窗标题有检查，列表主次、空结果和辅助动作未共用层级检查。', 'test:layout-visibility'),
  }),
  row(reader, '原文档与冻结预览', 'DocumentAttachmentCard DocumentFreezeButton DocumentOriginalButton DocumentRichBody', {
    ...ui, read: reading, data, scale: partial('核对画布与阅读器间的原文定位。', 'test-document-viewport-ui.mjs'),
    perf: partial('需复核多文档冻结和恢复的峰值与延迟。', 'test-pdf-freeze-ui.mjs'),
  }),
  row(reader, 'PDF 原文与批注', 'PdfComment PdfDocumentView PdfOriginalPage PdfPageSurface', {
    ...ui, layers: layer, data, read: reading, edit: covered('批注草稿外点保留、Esc 取消、显式保存。', 'test-layer-dismiss-ui.mjs'),
    scale: partial('文档缩放与选择坐标有专项，需核对不同设备。', 'test-pdf-document-ui.mjs'),
  }),
  row(reader, 'HTML 材料、裁剪与预览', 'HtmlAppPreview HtmlMaterialView MaterialClipRegion PageFrame', {
    ...ui, layers: layer, data, read: partial('原版与提取文本分别验证。', 'test-html-report-ui.mjs', 'test-html-highlights-ui.mjs'),
  }, ['src/lib/html-highlights.ts', 'src/lib/html-material.ts']),
  row(reader, '办公文档编辑与审阅', 'DocumentEditPreview OfficeDocumentEditor OfficeDocumentPreview OfficeDocumentView OfficeCloseDialog OfficeReview OfficeReviewDialog', {
    ...ui, layers: layer, edit, run, data, read: reading, hosts: partial('开发机测试不能替代干净系统离线安装、真实输入、恢复和保真验收。', 'test:office-documents-ui', 'test:office-native-desktop'),
    perf: partial('仍需真实内核与大型文档压力实测。', 'test:office-native'),
  }, ['runtime/status-pages/office.html', 'src/lib/office-document-client.ts', 'src/lib/office-embedded.ts', 'src/lib/office-document-session.ts', 'src/lib/agents/office-package.ts', 'src/lib/office-blank.ts']),
  row(reader, '画布文件、文件菜单与本地链接', 'CanvasFileMenu CanvasFileProperties CanvasFilesPanel ConversationLink ConversationLinkMenu FilePreview', {
    ...ui, layers: layer, edit, graph, read: reading, data: partial('文件身份和移动有检查，系统回收站及外部移动需实机复核。', 'test:local-files', 'test:canvas-file-menu', 'test:file-links-ui'),
  }, ['runtime/canvas-file-tree.cjs', 'runtime/managed-documents.cjs']),
  row(agents, '切换来源、连接和本轮模型', 'CanvasModelList CanvasModelMenu VisionIcon AgentEffortField AgentModelCatalog AgentModelParameters AgentSourcePanel ApiModelCatalog ApiModelPanel ApiSourcePanel DraftExecutionPicker ModelPicker NodeExecutionBadge NodeExecutionPicker', {
    ...ui, layers: layer, edit, data, run: partial('首问与重答要单独验证选择和权限。', 'test-node-model-picker-ui.mjs', 'test-question-revision-execution-ui.mjs'),
  }),
  row(agents, '连接、账号和判断模型', 'DefaultModelSettings JudgeToggle ToolsSettings JudgeSettings JudgeSources PlanAccountName PlanChatSettings ProviderConnectionForm WorkspaceProvidersPage WorkspaceJudgePage WorkspaceToolsPage SearchToggles', {
    ...settings, run: partial('配置和登录路径需要独立验证。', 'test-agent-api-connections-ui.mjs', 'test:plan-chat'),
  }),
  row(agents, '工作目录、权限与画布规则', 'AgentConnectionSection AgentCwdChip DirectoryPath AgentEffortRow AgentEffortSettings AgentMemoryFiles AgentPermissionChip AgentRulesFile EffortControl WorkspaceAgentsPage', {
    ...settings, run: covered('明确保存画布规则才注入后续 Agent 指令。', 'test:agent-rules'),
  }, ['src/lib/agents/canvas-rules.ts']),
  row(agents, '审批与补充信息', 'ApprovalCard ApprovalPrompt ApprovalRecords DecisionsDisclosure FormQuestions CodexApprovalCard', {
    ...ui, edit, layers: layer, data, run: partial('授权边界、重连与会话复用需分别核对。', 'test-codex-approval-ui.mjs', 'test-codex-approval-transport.mjs'),
  }),
  row(agents, '活动记录、任务与等待提示', 'ActivityMedia ActivityRow AgentActivityView AnswerWorkSummary AgentRerunButton AgentSessionLine AgentTrace CodexVisual HandoffLine ImageGallery StructuredDetails TerminalOutput TaskMonitor SubscriptionUsage ToolProgressLine WaitingPill', {
    ...ui, layers: layer, run, data, read: partial('活动时间线需保持顺序、去重和独立滚动。', 'test:agent-activity-ui', 'test:agent-activity'),
  }, ['src/waiting-popup.tsx', 'src/store/running-tasks.ts']),
  row(agents, '记忆、回忆与相关主题', 'MemoryManagerModal DossierDrawer Fold MemoryPage ProfileDrawer Toggle RecallChip RecallResults HitCards RecallSection RelatedSection TopicsPanel', {
    ...ui, layers: layer, edit, run, read: reading, data: partial('需区分跨画布记忆与画布内材料的保留范围。', 'test-memory-judge.mjs'),
  }),
  row(agents, '代码、笔记本与运行环境', 'NotebookCells NotebookView Output RunnableCodeEditor RunnableDetails RunnableEnvironmentPanel RunnableNode RunnableOutput RunnableWorkspace', {
    ...ui, layers: layer, edit, data, graph, read: reading, run: covered('运行、观察、输出预览和工作区。', 'test:runnable-nodes'),
    perf: partial('需对照大型输出、并发运行和环境释放耗时。'),
  }, ['runtime/node-run-service.cjs', 'runtime/node-jupyter.cjs']),
  row(tools, '设置导航、外观与偏好', 'AppearanceChoices InterfacePreferences NodePreferences CanvasSettingSwitch BrowserNotificationSettings SettingsNavigation WorkspaceGeneralPage WorkspaceNodesPage WorkspaceSettings CodeSettings HighlightPromptSettings OfficeSettings', {
    ...settings, run, keys: covered('设置模态窗口中焦点循环、Esc 和焦点恢复。', 'test-layer-dismiss-ui.mjs'),
  }),
  row(tools, '尺寸规则与函数编辑', 'CanvasPropertyDetail ReadonlyPropertyDetail SourcePropertyDetail CanvasTypographySettings DesignRuleOverview FunctionCurveEditor FunctionEditorController PropertyOverviewMap CompactPropertyScene CoordinatePropertyScene EdgePropertyScene FramePropertyScene InterfacePropertyScene NodePropertyScene OverviewPropertyScene PreviewMeasure PreviewNode PropertyPreview PropertyPreviewScene PropertyMeasurement PropertySampleFields RulePropertyFields', {
    ...settings, scale: covered('属性目录、求值与实际预览。', 'test:property-detail', 'test:node-display:ui'),
    data: partial('检查有效草稿与落盘边界。', 'test-function-disk-storage-ui.mjs'),
  }, ['src/lib/design-rule-tokens.ts']),
  row(tools, '连线与接入区设置', 'ConnectionLayoutControls LayoutSample EdgeAvoidancePreview EdgeCurvePreview EdgeRoutingControls RoutingValue WorkspaceEdgesPage', {
    ...settings, graph: covered('预览与真实画布偏好分离，设置不改变连接用途。', 'test-edge-routing-settings-ui.mjs'),
  }),
  row(tools, '通用确认框', 'ConfirmDialog', {
    ...ui, layers: covered('短窗口、长内容与操作区可见。', 'test:layout-visibility'),
    keys: covered('确认焦点和嵌套取消。', 'test-edit-dismiss-ui.mjs', 'test-layer-dismiss-ui.mjs'),
    edit: covered('根据操作类型显式确认，Esc 取消。', 'test-edit-dismiss-ui.mjs'),
  }, ['src/lib/use-dismissable-layer.ts', 'src/lib/use-inline-edit-dismiss.ts']),
  row(tools, '搜索、提示、反馈与诊断', 'SearchBar GlobalTooltip TipBox Toaster DiagnosticsPanel', {
    ...ui, edit, layers: partial('提示有悬停与焦点专项，需复核诊断和通知共存。', 'test-tooltip-ui.mjs'),
  }),
  row(tools, '节点候选菜单（未接入）', 'NodeMention', {
    ...base, theme: null, layers: gap('源码保留候选菜单，尚无主界面入口可执行端到端验收。'),
  }),
  row(services, '备份、分享与窗口退出', 'BackupDialog ShareDialog WindowExitDialog', {
    ...ui, layers: layer, edit, data: partial('备份写入和退出有测试，需明确独立数据与全库备份的差别。', 'test:backup', 'test-window-exit-ui.mjs', 'test-desktop-close.mjs'),
  }, ['src/lib/local-backup.ts', 'src/lib/export.ts', 'src/lib/docx-export.ts', 'src/lib/window-exit.ts']),
  row(services, '离线 HTML 与只读阅读', 'OfflineCanvas OfflineDetails OfflineFrames OfflineReader CanvasExportReader', {
    ...ui, layers: layer, graph, read: reading, data, hosts: partial('静态内容有独立管线，需逐种核对文档与引用。', 'test-canvas-html-ui.mjs', 'test-canvas-html-fidelity.mjs'),
  }, ['src/lib/canvas-html-assets.ts', 'src/lib/canvas-html-content.tsx', 'src/lib/canvas-html-document-pages.ts', 'src/lib/canvas-html-native-graph.tsx', 'src/lib/canvas-html-pdf.ts', 'src/lib/canvas-html-readonly.ts', 'src/lib/canvas-html-surface.ts', 'src/lib/canvas-html-viewer.js']),
  row(services, '桌面启动、授权和错误页', 'DesktopAuthorization DesktopSplash DesktopStartupError', {
    ...ui, run, hosts: partial('源码桌面版核对启动进度、构建复用和窗口行为。安装包需另行验收。',
      'test-status-typography-ui.mjs', 'test:startup-theme', 'test:source-build', 'test-desktop-startup.mjs'),
  }, ['desktop/main.js', 'desktop/preload.js']),
  row(services, '嵌入宿主与视图切换', 'HarnessViewSwitch', {
    ...ui, layers: layer, run, data, hosts: partial('需逐个宿主核对侧栏、浮层与工作目录。', 'test:harness-workspace'),
  }, ['dsh/lib/client.js', 'dsh/lib/index.js']),
  row(services, '本地存储、迁移与数据锁', '', {
    ...base, data: partial('分开验证 IndexedDB、磁盘存储和迁移，补独立记录与画布的关联清理。', 'test-browser-storage.mjs', 'test-project-storage-entry.mjs', 'test-disk-migration.mjs'),
    hosts: partial('对照纯浏览器、源码和安装包的数据根。', 'test-project-storage-entry.mjs'),
  }, ['src/lib/disk-storage.ts', 'runtime/browser-storage.cjs', 'runtime/project-database.cjs', 'runtime/storage-lock.cjs']),
  row(services, '模型代理与本地执行服务', '', {
    ...base, data, hosts: partial('开发代理、边缘函数及本机进程需要分别验证。'), run: partial('请求路由、明确上下文和真实授权需分开验收。', 'test:explicit-context', 'test:agent-qa'),
  }, ['server.mjs', 'functions/api/[[path]].js', 'runtime/agents/http.cjs', 'runtime/api-model-sources.mjs']),
  row(services, '命令行、索引与工具接口', '', {
    ...base, data: partial('检查索引、源会话和缓存的隔离。', 'cli/test/why.test.mjs'), run: partial('独立命令行测试需单独构建与运行。', 'cli/test/mcp.test.mjs'),
  }, ['cli/src/main.ts', 'cli/src/lib.ts']),
  row(services, '开发样张与组件工作台', '', {
    ...ui, layout: partial('核对样张与真实组件。', 'test:design-ui'), hosts: partial('工作台覆盖公开组件，部分入口只有产品页链接。', 'storybook:check', 'test:render-parity'),
  }, ['src/design-system/StyleGuide.tsx', 'src/design-system/main.tsx', 'workbench/catalog.ts']),
];
