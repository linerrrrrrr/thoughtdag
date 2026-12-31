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
const cursorChecks = (scope, ...checks) => covered('查字号与光标登记，实测' + scope, 'typography:check', 'cursor:check', ...checks);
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
  layout: covered('设置正文的基础间距、连续滑杆项间距、页面登记和绑定。', 'spacing:check', 'test:spacing-ui') };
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
    ...ui, layers: layer, edit, run, layout: covered('入口标题、首问框两侧留白和执行入口在宽窄窗口中的可达性。', 'hierarchy:check', 'test:layout-visibility', 'test-landing-execution-ui.mjs'),
  }),
  row(home, '教程与版本说明', 'Card DIAGRAMS Tutorial ReleaseNotesDialog WhatsNewDialog WhatsNewItems WhatsNewMediaView', {
    ...ui, layers: covered('教程嵌套退出，本次更新切换到历史记录，关闭后回到画布。', 'test-layer-dismiss-ui.mjs', 'test-design-composition-ui.mjs'), read: reading,
    keys: covered('键盘翻页、关闭后回到入口、历史列表焦点和收窄后的可见性。', 'test-design-composition-ui.mjs', 'test-layer-dismiss-ui.mjs'),
    scale: partial('教程已验证缩窗与界面放大，完整历史的系统字号组合需单独复核。', 'test-design-composition-ui.mjs'),
    layout: covered('实测教程翻页、版本列表滚动与焦点在缩窗和放大时的交接。', 'test-design-composition-ui.mjs'),
  }),
  row(home, '切换、改名与归档', 'ProjectSwitcher ProjectUuid', {
    ...ui, type: cursorChecks('当前行与可切换行。', 'test:hierarchy-ui'),
    layers: layer, edit: partial('短名称外点保存，需验证失败时的输入恢复。', 'test-inline-fields-ui.mjs'), data,
  }, ['src/store/projects.ts']),
  row(home, '画布库、目录与预览', 'CanvasLibrary CanvasLibraryCard CanvasLibraryDialog CanvasLibraryMenu CanvasLibraryNavigation CanvasLibraryPreview CanvasLibraryPreviewDialog CanvasLibrarySidebar CanvasLibraryStack StackThumbnail', {
    ...ui, type: cursorChecks('画布卡片、目录行和分栏调宽，含跨区拖动与取消。', 'test:library-magnetic-ui'),
    layers: layer, edit, layout: covered('集合页角色、网格与窄屏目录。', 'hierarchy:check', 'test:hierarchy-ui'),
    graph: partial('预览需保留图形关系，不改变活动画布。', 'test:hierarchy-ui'),
    data: partial('已检查排序、移动与撤销。', 'test:library-organization', 'test:library-magnetic-ui'),
  }, ['src/lib/use-canvas-library-drag.ts', 'src/lib/magnetic-sort/use-magnetic-sort.ts']),
  row(home, '导入对话与历史', 'ImportChatModal', {
    ...ui, layers: layer, data: partial('导入后需检查身份隔离和独立草稿。', 'test-edit-dismiss-ui.mjs'), graph, read: reading,
    layout: partial('长列表、长标题与禁用项下操作仍可达，真实导入冲突的所有分支另验。', 'test-design-composition-ui.mjs'),
    keys: partial('检查键盘选取与缩窗后焦点，仍需逐项核对导入来源。', 'test-design-composition-ui.mjs'),
  }),
  row(canvas, '工作区、平移与小地图', 'App Canvas CanvasMiniMap CanvasControls CanvasWheelZoom ContinueLastThread', {
    ...ui, type: cursorChecks('画布、缩略图与工具手势。', 'test-canvas-cursor-ui.mjs'),
    layout: covered('时间轴、小地图、继续入口、缩放和创建工具按可用画布分配位置。低窗口核对隐藏、滚动和真实命中。', 'test-node-navigation-ui.mjs', 'test-canvas-creation-ui.mjs', 'test-ui-scale-ui.mjs'),
    layers: layer, graph, keys: partial('选区、排版和连线属性已验撤销、重做。单选节点时 Tab 与双击底部出线点一致，生成中复用提示词列表。其他面板与输入法仍按路径复核。',
      'test-canvas-history-shortcuts-ui.mjs', 'test-connection-drop-ui.mjs', 'test-node-format-ui.mjs', 'test:prompt-queue'),
    scale: covered('应用缩放后的平移、落点与小地图换算，画布缩放后的可见净距与人工重叠。', 'test-ui-scale-ui.mjs', 'test-canvas-zoom-spacing.mjs'),
    perf: covered('大图平移后重返编辑，按同机基准比较。单选、多选、清空、连线和关闭深色弹窗后，局部字段更新与同一卡片的完整样式更新对照。', 'perf:canvas', 'test:canvas-motion', 'test-canvas-state-scope-ui.mjs'),
  }),
  row(canvas, '创建工具与更多操作', 'ContentPalette PaletteDragPreview CanvasCreationMenu MoreActions CanvasToolbarOverflowAction', {
    ...ui, graph, layers: covered('工具卡替换、关闭与重新打开。', 'test-toolbar-states-ui.mjs', 'test-canvas-creation-ui.mjs'),
    scale: covered('逐步收窄、缩短并放大到 200%，检查工具收纳、创建菜单、滚动和命中。', 'test-toolbar-responsive-ui.mjs', 'test-canvas-creation-ui.mjs'),
    keys: partial('键盘滚到末项，菜单可关且恢复焦点。其余更多操作仍需逐项走查。', 'test-canvas-creation-ui.mjs', 'test-toolbar-states-ui.mjs'),
    layout: covered('按画布可用宽高收纳，保留阅读面板、打开状态和真实命中区。放大后工具组和创建菜单仍可分别滚动。',
      'test:layout-visibility', 'test-toolbar-responsive-ui.mjs', 'test-canvas-creation-ui.mjs', 'test-node-navigation-ui.mjs'),
  }),
  row(canvas, '对象显示、概览与标尺', 'NodeDispatch CanvasDetailChoices CanvasDetailControl NodeDetailControls NodeOverview NodeOverviewBody OverviewRuler RulerLayer RulerReferencePicker RulerDropMenu LadderMorph ZoomText', {
    ...ui, type: cursorChecks('刻度的悬停、连线与松开。', 'test-overview-ruler-navigation-ui.mjs'),
    layers: layer, graph: partial('按原文标识检查标尺发线与位置映射。叠层列表覆盖混合多选、同一目标单线单箭头、逐项拖线、取消、撤销和切换六种预设后的引用。其他层级操作仍须核对。',
      'test-ruler-projection.mjs', 'test-overview-ruler-ui.mjs', 'test:structure', 'test-pdf-stacks-ui.mjs', 'test-edge-port-routing-ui.mjs'),
    read: partial('复核滚动与阅读渐变、密集刻度、不同篇幅的纵向映射。各种原文重排另验。', 'test-overview-ruler.mjs', 'test-ruler-projection.mjs'),
    scale: covered('概览层级、画布字号、起始边线、输入坞底色和滚轮缩放过程中的标尺、刻度、线宽与命中。',
      'test-overview-ruler-ui.mjs',
      'test:canvas-type-ui', 'test-semantic-zoom.mjs', 'test-canvas-detail-ui.mjs', 'test-start-node-outline-ui.mjs',
      'test-overview-presentation-ui.mjs', 'test-compact-overview-ui.mjs'),
    perf: partial('需同步观察运动时文字与手柄的实际呈现。', 'test:canvas-motion'),
  }),
  row(canvas, '排版与对齐参考线', 'CanvasAlignmentGuides CanvasLayoutChoices CanvasLayoutPanel', {
    ...ui, layers: layer, data, graph: covered('自动排版遵循箭头并整体移动导图，手动对齐按选区执行。', 'test:layout', 'test-canvas-layout.mjs', 'test-arrange-selection.mjs', 'test-canvas-alignment.mjs', 'test-canvas-alignment-ui.mjs'),
  }, ['src/lib/layout.ts']),
  row(canvas, '框选、移动与调整尺寸', 'ArrangeItems LayerItems SelectionActionPopover SelectionArrangeMenu SelectionInspector SelectionKinds SelectionRegion SelectionRegionResizeHandle SelectionResizeControls SelectionSpringPad SelectionTargetControl PickedSelectionControl GeometryEditor SelectionToolbar TodoProperties NodeResizeControls', {
    ...ui, type: cursorChecks('单选、多选、保留选框与尺寸摇杆。', 'test-canvas-cursor-ui.mjs', 'test-selection-region-ui.mjs', 'test-selection-properties-ui.mjs'),
    layers: layer, edit, data, scale: partial('缩放与尺寸命中有实测，仍需检查极小选区。', 'test-ui-scale-ui.mjs'),
    graph: covered('类型切换、框选范围、混选尺寸、导图正文高度及待办布局与进度。', 'test-selection-region-ui.mjs', 'test-selection-properties-ui.mjs', 'test-selection-surface-ui.mjs', 'test-node-resize-ui.mjs'),
  }, ['src/lib/use-canvas-marquee.ts', 'src/lib/use-region-selection.ts', 'src/lib/use-canvas-state-attribute.ts']),
  row(canvas, '分区与成员', 'FrameNavigationMenu FrameNode FrameName FrameObjectActions FrameSelectionActions FrameSettings', {
    ...ui, layers: layer, edit: covered('分区名外点提交、组合输入与取消。', 'test-inline-fields-ui.mjs'),
    graph: partial('验证节点与分区切换、联动成员和删除确认。嵌套分区仍需复核。', 'test-frame-settings.mjs', 'test-frame-settings-ui.mjs'), data,
  }),
  row(canvas, '导图多窗口探索', 'ResearchPanel ResearchCard BranchMark ResearchSetup ResearchProgress ResearchWindow ResearchFollowUp ResearchRecord', {
    ...ui, layers: covered('当前主题的工具卡与任务入口互斥，可收起后查看进度。', 'test:topic-research-ui'),
    layout: covered('检查窄屏中英文布局、操作按钮和长标题。', 'test:topic-research-ui'),
    edit: covered('研究问题和定向追问支持空草稿、换行与 Esc，显式开始或继续后才发送。', 'test:topic-research-ui'),
    graph: covered('限定根主题范围和版本，按标记与评议结果推进分支。', 'test:topic-research', 'test:agent-canvas-nodes', 'test:topic-research-ui'),
    data: covered('逐轮撤销与重做，恢复导图不会重启模型。', 'test:topic-research-ui'),
    run: covered('独立提案、互评、回应和综合，验证中止、过期及不完整结果。', 'test:topic-research', 'test:topic-research-ui'),
  }, ['src/lib/research/round.ts', 'src/lib/research/lineage.ts', 'src/lib/research/graph.ts',
    'src/lib/research/session.ts', 'src/lib/research/label.ts', 'src/lib/research/interchange.ts',
    'src/lib/research/exchange-actions.ts', 'src/lib/agents/mind-map-tools.ts']),
  row(canvas, '导图主题与分支', 'MindMapProperties MindMapToolbar MindMapTopic TopicActionBar TopicSelectionTools TopicLink TopicPreview TopicInset TopicOptions TopicImage TopicBody TopicPdf TopicReflow TopicBodyEditor TopicBodyTools', {
    ...ui, type: cursorChecks('主题锁定、拖动、改名、端口与连线命中及浮动工具栏操作。', 'test-mind-map-cursor-ui.mjs'),
    layers: partial('核对浮条与属性卡避让、正文工具开合与画布重心，原生检查需要本机内核。', 'test-mind-map-gestures-ui.mjs', 'test-mind-map-body-native.mjs'), data,
    edit: covered('导图正文原位编辑、兼容迁移、离线阅读、独立收起与选中后调宽。', 'test-mind-map-body-ui.mjs', 'test-mind-map-body-native.mjs'),
    graph: covered('拖放归类、直接并入、关联隔离、整图引用、排版与撤销。', 'test-mind-map-gestures-ui.mjs', 'test-connection-pairs-ui.mjs', 'test-native-mind-map.mjs', 'test-canvas-layout.mjs', 'test:edge-routing'),
  }, ['src/lib/mind-map-body.ts', 'src/lib/mind-map-document.ts', 'src/lib/mind-map-reflow.ts',
    'src/lib/mind-map-links.ts', 'src/lib/mind-map-drop.ts', 'src/lib/mind-map-preview.ts']),
  row(canvas, '连线、端口与属性', 'LabelLayer ThoughtEdgeView NodeConnectionHandles EdgeContextMenu ConnectionForm ConnectionProperties EdgeRelationOptions EdgeRouteOptions', {
    ...ui, edit, data, layers: covered('实测连线右键落点、窗口四角、界面缩放、内部滚动和退出层级。', 'test-context-menus-ui.mjs'),
    graph: covered('端口与路径不决定上下文用途。清选区与双击发线分开处理，新增草稿及其线条一同撤销。', 'test:edge-routing', 'test:edge-routing:ui', 'test-canvas-connections-ui.mjs', 'test-connection-drop-ui.mjs'),
  }, ['src/lib/edge-adornments.ts']),
  row(canvas, '节点菜单、名称与摘要', 'NodeContextMenu NodeMetadataEditor NodeDetailsButton NodeHeaderFold NodeHeaderActions', {
    ...ui, layers: covered('节点菜单按落点和内容尺寸回移，改名退出后焦点恢复。', 'test-context-menus-ui.mjs'),
    scale: covered('问答卡在 75% 至 200% 的缩放样本中核对锚点、字形、两侧留白和点击边界。菜单另测窗口边缘与实际落点。', 'test-visual-spacing-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-node-menu-zoom.mjs', 'test-context-menus-ui.mjs'),
    layout: covered('收展时标题锚点、字形、表单间距、操作组和小窗滚动。对照 120 与 174 px 旧卡的可见范围和指针命中。', 'test-component-recipes-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-visual-spacing-ui.mjs', 'test-focus-panel-scroll-ui.mjs'),
    keys: partial('检查顶栏菜单、详情、改名和摘要页脚的焦点。画布和低窗口详情都测焦点环四条边。未选中进入编辑后，一次 Esc 保留选区属性。其他菜单分支仍需复核。', 'test-node-details-ui.mjs', 'test-context-menus-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-focus-panel-scroll-ui.mjs'),
    edit: covered('名称和摘要共用草稿，外点保留、显式保存、Esc 取消。魔杖只填充草稿。', 'test-edit-dismiss-ui.mjs', 'test-node-metadata-ui.mjs', 'test-conversation-gui-ui.mjs'),
    graph: covered('单节点与分支删除区分共享后代。', 'test:node-deletion'), data,
  }, ['src/design-system/MetadataFields.tsx', 'src/design-system/NodeMenuIcon.tsx', 'src/design-system/disclosures.css', 'src/lib/anchored-menu.ts']),
  row(chat, '节点首问和修订', 'ThoughtNode ThoughtNodeHeader NodeInputRegion SourceGroup QuestionComposerBar QuestionBubbleButton QuestionCodeBlocks QuestionSection', {
    ...ui, type: cursorChecks('画布与详情提问外框。', 'test-question-draft-surfaces-ui.mjs'),
    layers: layer, data, graph, run: covered('修订显式发送与本轮来源。', 'test-question-revision-execution-ui.mjs'),
    edit: covered('画布与详情共享空草稿，问题中的代码块可原位编辑，重发保留原文。', 'test-question-draft-surfaces-ui.mjs', 'test-edit-dismiss-ui.mjs', 'test-stopped-question-ui.mjs'),
    layout: covered('首问和修订按钮同排可操作，短卡片上可选择末项。', 'test:layout-visibility', 'test-node-model-picker-ui.mjs'),
    scale: covered('缩放经过概览阈值时，正在输入的节点保留焦点和打开的模型菜单。', 'test-node-input-zoom-ui.mjs', 'test-node-model-picker-ui.mjs'),
    hosts: partial('四入口对照使用同一问答样本。', 'test:render-parity'),
  }, ['src/components/QuestionBubble.tsx']),
  row(chat, '排队与追加指令', 'CanvasPromptQueue CanvasPromptQueues PromptQueue PromptQueueDragPreview PromptQueueRow PromptQueueMode PromptQueueSourceHandle GuidanceBubbles AgentInstructionInput', {
    ...ui, type: cursorChecks('队列列表、条目、锁定副本与排序手柄。', 'test:prompt-queue'),
    layout: partial('追加入口、长队列、搜索结果与持续生成并用，队列跨卡拖动时的极窄窗口另验。', 'test-prompt-queue-ui.mjs', 'test-search-navigation-ui.mjs'),
    layers: covered('队列、操作栏与连接线随所属节点叠放和淡化，拖动副本透传指针。', 'test:prompt-queue'),
    graph, edit, data: partial('队列备份和恢复有样本，需覆盖每类资源。', 'test:prompt-queue'),
    run: covered('串行执行、回执、暂停恢复和迟到结果。', 'test:prompt-queue'),
  }, ['src/store/prompt-queues.ts']),
  row(chat, '问题附件与预览', 'AttachmentButton AttachmentImage AttachmentMenu AttachmentRowButton AttachmentsSection ImageDialog QuestionAttachmentDialog QuestionAttachments QuestionAttachmentTile QuestionAttachmentTray QuestionFilePicker SentQuestionAttachments AttachmentEditFields', {
    ...ui, layers: covered('菜单与附件入口命中。', 'test-attachment-menu-ui.mjs', 'test:layout-visibility'), edit, graph, data, read: reading,
  }, ['src/lib/attachment-actions.ts', 'src/lib/attachments.ts']),
  row(chat, '来源、顺序与用量', 'NodeContextSources ContextOrderSection NodeTokenUsage NodeInfoLine', {
    ...ui, layers: layer, graph: covered('节点编号复制、多来源排序、引用分离和所选上下文。', 'test-node-numbers-ui.mjs', 'test-context-sources-ui.mjs', 'test:explicit-context'), data,
    keys: partial('用量可用 Tab 到达，Enter 和空格打开，Esc 返回。其他来源入口仍需逐项复核。', 'test-node-status-ui.mjs'),
    scale: covered('单编号和组合标签随缩放对齐顶栏分隔线，缩小后恢复比例位置。', 'test-node-numbers-ui.mjs', 'test-context-sources-ui.mjs'),
    layout: covered('模式、型号、思考强度及用量随可用宽度分级显示，用量数字与单位分别核对。', 'test-node-status-ui.mjs', 'test-typography-ui.mjs'),
  }, ['src/store/context-builder.ts', 'src/lib/node-numbers.ts']),
  row(chat, '节点回答与右侧详情', 'FocusPanel ReadingPanelShell FocusMoreMenu HeaderActions ResponseSection ReasoningDisclosure ConversationSplit ResizableConversation', {
    ...ui, type: cursorChecks('问答分隔线的可调、拖动与内容已放下的状态。', 'test:conversation-split-ui'),
    scale: covered('连续缩放中控件位置稳定，结束后正文重排。调整详情大小时保持焦点可见，保留问答各自的阅读行。分隔线在四档屏幕密度下保持连续。', 'test-node-control-zoom.mjs', 'test-reading-dividers-ui.mjs', 'test-focus-panel-scroll-ui.mjs'),
    layout: covered('固定高度下临时展开、编辑及关闭时保留节点尺寸。短卡和高卡的自然高度一致，末组可见可点。', 'test-node-content-height-ui.mjs', 'test-conversation-content-fit-ui.mjs', 'test-node-size-stability-ui.mjs', 'test-focus-panel-scroll-ui.mjs', 'test-conversation-gui-ui.mjs'),
    keys: partial('双击开合、Esc、焦点环、键盘切页与滚动已检查，系统剪贴板权限单独验证。', 'test-node-details-ui.mjs', 'test-response-actions-ui.mjs', 'test-focus-panel-scroll-ui.mjs'),
    layers: layer, edit, run, data, read: covered('流式跟随、暂停和完成后的阅读位置。分数缩放下连续滚动不带动外层。', 'test:answer-stream-ui', 'test:conversation-split-ui', 'test-page-scroll-chain-ui.mjs'),
    perf: partial('合并更新与长文解析还需同机对照。', 'benchmark-answer-streaming.mjs'),
  }, ['src/store/streaming.ts']),
  row(chat, '富文本、公式与来源引用', 'Anchor AnswerMarkdown ChatHtmlBlock CodePre DiagramPlaceholder HighlightedMarkdown Img LocalImage Markdown MermaidBlock Paragraph Pre Table SideChatQuestion SideChatAnswer', {
    ...ui, type: cursorChecks('图片放大、引用缺失、链接处理中与荧光笔覆盖。', 'test-cursor-states-ui.mjs'),
    layers: layer, read: covered('主聊天、详情、侧聊、阅读器和画布问答的排版、HTML 预览、流式图片与版本归属。', 'test:answer-stream-ui', 'test-web-citations-ui.mjs', 'test:side-chat', 'test:structure', 'test-canvas-chat-stream-ui.mjs', 'test-chat-media-ui.mjs', 'test-activity-images-ui.mjs', 'test-codex-visual-ui.mjs'),
    perf: partial('图形延迟排版需核对长文滚动和解析耗时。', 'benchmark-answer-streaming.mjs'),
  }, ['src/components/MarkdownViewportAnchor.tsx', 'src/lib/markdown-viewport.ts']),
  row(chat, '复制回答与切换版本', 'DeleteResponseVersion ManualCopy MessageCopyButton ResponseVersions', {
    ...ui, layers: layer, data, read: partial('已覆盖消息复制和版本切换，需核对剪贴板受限宿主。', 'test-response-actions-ui.mjs'),
  }),
  row(chat, '选文侧聊与停靠', 'MountedSideChats ReturnToSide SideChatActions SideChatBody SideChatComposer SideChatInput SideChatQueue SideChatStop SideChatFrame SideChatMenu SideChatPick SideChatSelection SideChatSlot SideChatTurn SideChatWidth SideDestination SideRail SideSwitch SideWindow CardWorkspace CardPanel ChatHeading FilePicker CardStudio CardStudioHost', {
    ...ui, layers: layer, read: reading,
    scale: partial('检查缩放时侧聊宽度、与来源的间距和对齐。窄屏另验。', 'test:side-chat'),
    edit: partial('核对输入框伸缩、切换与收起时保留草稿、组词保护和 Esc 逐层退出。真实输入法另验。', 'test:side-chat'),
    graph: partial('核对重复选文的来源、转为独立节点和返回。复杂分支另验。', 'test:side-chat'),
    data: partial('核对创建后的撤销与重做。跨版本恢复另验。', 'test:side-chat'),
    run: partial('核对选文、引导回执、按序发送、取消排队与停止后暂停。真实模型另验。', 'test:side-chat'),
  }, ['src/lib/side-chat.ts', 'src/lib/side-chat-graph.ts', 'src/lib/side-cards/turn.ts',
    'src/lib/side-cards/document.ts', 'src/lib/side-cards/pptx-html.ts', 'src/lib/side-cards/pptx-merge.ts', 'src/lib/side-cards/render.ts']),
  row(chat, '侧聊整理为问答', 'SideDiscussionEditor SideStudio StudioTools', {
    ...ui, layers: layer, read: reading,
    edit: partial('手动填写、选择一轮、生成草稿及统一采用。输入法另验。', 'test:side-chat'),
    graph: partial('侧聊内预览，确认后创建一个独立节点或更新原回答。下游只接收正式问答。', 'test:side-chat'),
    data: partial('保留讨论记录和回答版本，检查撤销及恢复。', 'test:side-chat'),
    run: partial('按所选范围生成，模拟停止、无效来源和歧义。实际模型质量另验。', 'test:side-chat'),
  }, ['src/lib/side-chat-distill.ts', 'src/lib/side-discussion.ts']),
  row(chat, '画布聊天', 'CanvasChat LadderJobCard', {
    ...ui, layers: layer, graph, edit, data, run,
    read: partial('画布聊天有独立跟随逻辑。', 'test-canvas-chat-stream-ui.mjs'),
  }, ['src/lib/canvas-chat.ts']),
  row(chat, '凝练为普通问答', 'CondenseDialog', {
    ...ui, type: cursorChecks('工作窗拖动和窄屏按钮。', 'test-reader-drag-cursors-ui.mjs'),
    layers: covered('Esc 收起保留任务，取消丢弃。', 'test-condense-ui.mjs', 'test-reader-drag-cursors-ui.mjs'),
    graph: covered('分叉、汇合和决策保留，副本独立接线并按普通问答追问。', 'test-condense-ui.mjs'),
    data: covered('复制、独立附件、一步撤销重做、重开与停用字段清理。', 'test-condense-ui.mjs', 'test-conversation-normalization.mjs'),
    read: covered('高光原文、普通问答搜索和相邻节点边界。', 'test-condense-ui.mjs'),
    run: covered('扫描不发送，明确生成后才发起请求。空响应和取消不提交。', 'test-condense-ui.mjs'),
  }, ['src/lib/condense.ts', 'src/lib/condense-copy.ts', 'src/lib/node-copy.ts']),
  row(reader, '材料节点与提取正文', 'ContentNode DocumentActionsMenu ExtractionEditor AttachmentBody AttachmentDetails AttachmentHost FileContent FileAttachmentHeader FileIdentity FileName FileTextPreview StreamingFileText', {
    ...ui, layers: partial('菜单可进入概览标尺，父子菜单逐层退出。各文档类型的边角定位另验。', 'test-file-node-layout-ui.mjs'), data, graph,
    scale: covered('连续缩放时文件操作与材料正文分开核对，结束后正文恢复重排，短卡仍可滚动。', 'test-material-control-zoom.mjs', 'test-node-content-scroll-ui.mjs'),
    keys: partial('文件菜单和概览标尺覆盖键盘打开、子菜单退出及焦点返回。提取进度和各种原文另验。', 'test-file-node-layout-ui.mjs'),
    layout: covered('固定与自动高度下正文独立滚动，底部操作可达，临时编辑不改变原尺寸。', 'test-node-content-scroll-ui.mjs', 'test-node-size-stability-ui.mjs'),
    read: partial('按选择顺序打开材料，保护读取期间新的阅读目标。大型文件在本机宿主另验。', 'test-node-content-scroll-ui.mjs'),
    edit: covered('正文与提取文本草稿可清空、取消和确认。', 'test-inline-fields-ui.mjs'),
    perf: partial('拖动后重排与输入等待需要同机比较。', 'test-material-resize-ui.mjs'),
  }, ['src/lib/content.ts']),
  row(reader, '阅读器、材料切换与讨论', 'ImageFigure MaterialReader MaterialSwitcherMenu ReaderClipFlight ReaderOverlay ReaderSelectionActions ReaderThreadRail', {
    ...ui, type: cursorChecks('文件与 Markdown 背景、PDF 选字和图片平移。', 'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs'),
    layout: covered('阅读栏与详情并用时独立调整，短窗口和窄讨论区的操作保持可达。', 'test-material-reader-layout-ui.mjs', 'test-toolbar-responsive-ui.mjs'),
    layers: layer, edit, graph, run, data, read: partial('讨论栏有独立的跟随状态，需核对切换后锚点。', 'test-reader-markdown-edit-ui.mjs', 'test-reader-boundaries-ui.mjs', 'test-structure-manager-ui.mjs'),
  }),
  row(reader, '章节结构、原文映射与概览标尺', 'StructureEntry StructureHost StructureManager ChapterStatus ChapterDivider ChapterWorkspace Panel ChapterChat ChapterLabelPreview RecognitionPickers ChapterRequests RequestState ChapterElapsed ChapterRawText BatchState LiveChatAnswer ChapterStream ProposalPanel ParentOptions ChapterEditor GapEditor ConfirmPanel ChapterFinder ChapterHeader RulerIcon RulerPreview RulerOptions RulerCard ChapterFlowLayer ChapterSelectionTools ChapterTree ChapterReadingTools ReadingPane ReadingRuler ChapterTextRows ChapterOriginalPage SourceContent MarkdownSource Coverage PassageHighlight ChapterMiniature ChapterOverviewPeek DocumentOverview ChapterSelectedText ChapterFooter', {
    ...ui,
    layout: covered('分栏、窄屏切换、标尺宽度与预览尺寸。', 'test:structure'),
    layers: covered('搜索、标尺、章节编辑与确认框分层退出。', 'test:structure'),
    edit: covered('拖选时两端联动，空标题与未提交范围可恢复。', 'test:structure'),
    read: covered('PDF 与 DOCX 原页、章节范围、重复正文定位、概览悬停与缩放时复用缩略图。', 'test:structure'),
    graph: covered('标题保留端口，隐藏层级只收起独占分支。', 'test:structure'),
    data: covered('应用、撤销与重做，原文变动后核对地址。同号标签分别定位，清空对话保留章节。', 'test:structure'),
    run: covered('全文和章内分开选模型，明确发送、停止与预览。侧聊复用当前范围的历史，使用固定模型响应。', 'test:structure'),
  }, ['src/lib/structure/surface.ts', 'src/lib/structure/page-bitmap.ts']),
  row(reader, '从资料和对话生成待办清单', 'TodoNode TodoBody TodoOverview ReferencePicker TodoModel TurnEditor TodoEntry TodoReplyProgress TodoBar TodoIcon TodoShortEdit TodoFiles TodoDialogue TodoList TodoSettings TodoRowMenu TodoDetailEditor', {
    ...ui, edit, graph, data, read: reading,
    layers: partial('检查分组和待办菜单、拖动取消及清单说明的显隐，另需复核资料选择器。', 'test:todo-ui'),
    run: covered('聊天与生成分别触发，核对实际发送范围及草稿采用前后的清单。', 'test:todo-ui'),
  }, ['src/lib/use-todo-reorder.ts', 'src/lib/magnetic-sort/use-magnetic-sort.ts']),
  row(reader, 'PDF 阅读辅助与侧边统计', 'CanvasPopup ColorMenu DailyTrend HeatMap HistoryEntry HistoryView LensSettings PdfActivityCard ReadingCounts ReadingDock ReadingOverview ReviewPanel', {
    ...ui, graph, data,
    layers: covered('统计卡片与会话互切，配色菜单、日期固定、卡片与目录按层退出。', 'test-pdf-reading-dock-ui.mjs'),
    keys: partial('核对目录与页签键盘导航、柱状图和日历联动、逐字推进与聚焦框等距滚动，更多输入法组合待复核。', 'test-pdf-reading-layout-ui.mjs', 'test-pdf-reading-dock-ui.mjs'),
    layout: partial('核对纸面边界、主题、窄 PDF 工具、逐字镜设置随侧栏调宽和画布缩放对齐、随高度逐项隐藏，触屏目标另验。', 'test-pdf-reading-layout-ui.mjs', 'test-pdf-reading-dock-ui.mjs'),
    read: covered('划读与停留分组计次、聚焦框与逐字推进、推算区间去重、日期聚合和热力图。', 'test:reading', 'test-reading-ui.mjs', 'test-pdf-reading-dock-ui.mjs'),
  }, ['src/lib/reading/pdf-gestures.js', 'src/lib/reading/pdf-lens.js', 'src/components/pdf-reading/useHeat.ts']),
  row(reader, '划读与停留统计', 'ReadingEntry ReadingMeter ReadingHistory ReadingPopover', {
    ...ui, graph,
    layers: partial('划读菜单与模式逐层退出，保留阅读器。边角定位另验。', 'test-reading-ui.mjs'),
    edit: partial('核对暂停和恢复。清除记录前需确认。', 'test-reading-ui.mjs'),
    scale: partial('节点放大后保留选区，重绘不重复计数。', 'test-material-control-zoom.mjs', 'test-reading-ui.mjs'),
    data: covered('重载后恢复暂停状态，个人备份保留记录，只读分享排除记录。', 'test:reading', 'test-reading-ui.mjs'),
    read: covered('重复划读按位置计次，停留独立计时。搜索记录可返回原文。', 'test:reading', 'test-reading-ui.mjs'),
  }),
  row(reader, '视频播放与字幕', 'VideoMaterial VideoPreview', {
    ...ui, graph, layers: layer,
    edit: covered('替换字幕需要确认，Esc 取消后保留原文。', 'test-video-material-ui.mjs'),
    scale: partial('检查缩放时预览入口的尺寸和点击位置。', 'test-material-control-zoom.mjs'),
    data: partial('检查大视频的分块导入与导出。跨设备播放另验。', 'test:video'),
    read: covered('导入与搜索字幕，按时间或待办引用跳播。仅主动划读字幕才增加划读次数。', 'test:video', 'test-video-material-ui.mjs'),
  }, ['src/lib/video-storage.ts']),
  row(reader, '高光、批注与分支', 'BranchMessage NodeHighlightMessages NodeHighlightsSection ReaderHighlightMenu HighlighterButton', {
    ...ui, type: cursorChecks('问答、材料正文与讨论栏的荧光笔光标和退出还原。', 'test-highlighter-ui.mjs'),
    keys: partial('在卡片按 Tab 逐项核对标题、设置、笔和高亮列表。阅读器批注的快捷键另验。', 'test-node-disclosure-ui.mjs', 'test-highlighter-ui.mjs'),
    layout: partial('实测高亮展开时标题、数量、辅助按钮和模式选择，阅读器批注另验。', 'test-node-disclosure-ui.mjs'),
    layers: layer, graph, edit, data, read: partial('需对照选区和原文版本。', 'test-highlighter-ui.mjs', 'test-highlight-markdown-ui.mjs'),
  }, ['src/lib/document-highlights.ts']),
  row(reader, '材料、高光与时间线总览', 'HighlightsOverviewModal MaterialsOverviewModal TimelineBar TimelineRail TimelineOverviewModal', {
    ...ui, layers: layer, edit, read: reading, graph, run, data,
    keys: partial('时间线定位覆盖触屏、鼠标和键盘。其余总览的焦点次序仍需复核。', 'test-action-reveal-ui.mjs', 'test-node-navigation-ui.mjs'),
    layout: partial('核对窄窗标题、行内操作和时间轴与常驻工具的避让，空结果和列表主次仍需复核。', 'test:layout-visibility', 'test-action-reveal-ui.mjs', 'test-node-navigation-ui.mjs'),
    scale: partial('时间轴核对实际边界、单击保持倍率、双击展开及超大卡起点。其他入口仍需对照。', 'test-node-navigation-ui.mjs'),
  }),
  row(reader, '原文档与冻结预览', 'DocumentAttachmentCard DocumentFreezeButton DocumentOriginalButton DocumentRichBody', {
    ...ui, read: reading, data, scale: partial('核对画布与阅读器间的原文定位。', 'test-document-viewport-ui.mjs'),
    perf: partial('需复核多文档冻结和恢复的峰值与延迟。', 'test-pdf-freeze-ui.mjs'),
  }, ['src/lib/canvas-pdf-scheduler.ts']),
  row(reader, 'PDF 原文与批注', 'PdfComment PdfDocumentView PdfOriginalPage PdfPageSurface PdfLayerPicker PdfPageTools HighlightBranchLink HighlightBranchPicker HighlightExcerpt PdfHighlightList', {
    ...ui, type: cursorChecks('文字页、扫描页、荧光笔切换、摘图选框移动与八个缩放手柄。', 'test-document-cursor-ui.mjs', 'test-pdf-document-ui.mjs', 'test-pdf-clip-ui.mjs'),
    layers: partial('摘图操作条在窄栏和页边可点击，批注选层与其他浮层共存仍需复核。', 'test-pdf-clip-ui.mjs', 'test-pdf-stacks-ui.mjs'),
    edit: covered('批注草稿外点保留、Esc 取消、显式保存与重叠批注选层。摘图可取消，复制不建节点，确认提取才创建。', 'test-layer-dismiss-ui.mjs', 'test-pdf-stacks-ui.mjs', 'test-pdf-clip-ui.mjs'),
    scale: partial('核对跨页选字、中文字符定位和旋转裁剪页。改变栏宽或缩放后，同一区域的 300 DPI 摘图应一致。仍需复核不同设备。', 'test-pdf-document-ui.mjs', 'test-pdf-text-selection-ui.mjs', 'test-pdf-cjk-selection-ui.mjs', 'test-pdf-clip-ui.mjs'),
    read: partial('核对原版翻页与缩放、滚动页码、大文件导入、正文识别和跨页摘录来源。长文档切换后的阅读位置仍需复核。', 'test-pdf-document-ui.mjs', 'test:office-documents-ui', 'test-large-pdf-import-ui.mjs', 'test-pdf-text-selection-ui.mjs'),
    data: partial('核对摘图来源与撤销、外部批注保存与重读。归档恢复仍需复核。', 'test-pdf-clip-ui.mjs', 'test-pdf-stacks-ui.mjs'),
    perf: partial('桌面端后台导入时检查平移和输入，多文件并发时的等待仍需复核。', 'test-large-pdf-background-ui.mjs'),
  }, ['src/lib/pdf-region-clip.ts', 'src/lib/pdf-text-layout.ts', 'src/lib/pdf-text-selection.ts',
    'src/lib/pdf-mark.ts', 'src/lib/pdf-native-highlights.ts', 'src/lib/pdf-annotations.ts',
    'src/lib/pdf-document-cache.ts', 'src/lib/pdf-page-render-queue.ts', 'src/lib/pdf-file-background.ts',
    'src/lib/pdf-file-worker.ts', 'src/lib/pdf-import-progress.ts', 'src/lib/large-pdf-jobs.ts']),
  row(reader, 'HTML 材料、裁剪与预览', 'HtmlAppPreview HtmlMaterialView MaterialClipRegion PageFrame', {
    ...ui, type: cursorChecks('网页与分页原文内部的荧光笔及原有光标还原。', 'test-html-highlights-ui.mjs'),
    layers: layer, data, read: partial('原版与提取文本分别验证。', 'test-html-report-ui.mjs', 'test-html-highlights-ui.mjs'),
  }, ['src/lib/html-highlights.ts', 'src/lib/html-material.ts']),
  row(reader, '办公文档编辑与审阅', 'DocumentEditPreview OfficeDocumentEditor OfficeDocumentPreview OfficeDocumentView OfficeNavigationMenu OfficeSheetTabs OfficeCloseDialog OfficeReview OfficeReviewDialog', {
    ...ui, type: cursorChecks('编辑器在阅读器与画布之间转交。', 'test-office-document-ui.mjs'),
    keys: partial('核对跳转菜单、工作表标签、幻灯片缩略图的方向键及返回阅读。审阅入口、长列表和关闭确认核对初始焦点、键盘前进及返回。原生内核内部焦点另验。', 'test:office-documents-ui', 'test:office-suite-ui', 'test-design-composition-ui.mjs', 'test-office-settings-ui.mjs', 'test-desktop-close.mjs'),
    layout: partial('审阅列表和文档关闭操作已实测，系统原生窗口的全部组合需在安装环境验证。', 'test-design-composition-ui.mjs', 'test:office-suite-ui'),
    layers: layer, edit, run, data, read: partial('用隔离草稿验证 DOCX 高亮定位、侧聊连续追问、返回长度及审阅凭证。真实编辑器的选区仍需实机验证。', 'test-office-reading.mjs', 'test:office-agent'),
    hosts: partial('开发机测试不能替代干净系统离线安装、真实输入、恢复和保真验收。', 'test:office-documents-ui', 'test:office-native-desktop'),
    perf: partial('仍需真实内核与大型文档压力实测。', 'test:office-native'),
  }, ['runtime/status-pages/office.html', 'src/lib/office-document-client.ts', 'src/lib/office-embedded.ts', 'src/lib/office-document-session.ts', 'src/lib/agents/office-package.ts', 'src/lib/agents/office-tools.ts', 'src/lib/agents/office-reading-query.ts', 'src/lib/office-blank.ts', 'src/lib/office-workbook.ts', 'src/lib/office-slides.ts']),
  row(reader, '画布文件、文件夹节点、文件菜单与本地链接', 'CanvasFileMenu CanvasFileProperties CanvasFilesPanel CanvasFilesResize CanvasFileTreeControls FolderNode FolderExplorer LinkedFolderTree ConversationLink ConversationLinkMenu FilePreview', {
    ...ui, type: cursorChecks('根目录和可拖动文件行。', 'test:canvas-file-menu'),
    layers: layer, edit, graph, read: reading, data: partial('文件身份、授权范围和移动有检查，系统回收站及外部移动需实机复核。', 'test:local-files', 'test:canvas-file-menu', 'test:file-links-ui', 'test-folder-node-ui.mjs'),
  }, ['runtime/canvas-file-tree.cjs', 'runtime/managed-documents.cjs']),
  row(agents, '切换来源、连接和本轮模型', 'CanvasModelList CanvasModelMenu VisionIcon AgentEffortField AgentModelCatalog AgentModelParameters AgentSourcePanel ApiModelCatalog ApiModelPanel ApiSourcePanel DraftExecutionPicker ModelPicker NodeExecutionBadge NodeExecutionPicker', {
    ...ui, type: cursorChecks('思考强度滑块按下和松开。', 'test-stopped-question-ui.mjs'),
    layout: partial('首问和当前节点都测来源、模型与思考强度的宽窄排列。外部账号和不限长度的来源名另验。', 'test-landing-execution-ui.mjs', 'test-node-execution-ui.mjs', 'test-node-model-picker-ui.mjs'),
    layers: layer, edit, data, run: partial('首问与重答要单独验证选择和权限。', 'test-node-model-picker-ui.mjs', 'test-question-revision-execution-ui.mjs'),
  }),
  row(agents, '连接、账号和判断模型', 'AnswerDefaultGroup AnswerDefaultOption AnswerSourceValue ApiConnectionField ConnectionInfo ConnectionModels ConnectionRecheck ConnectionMark ConnectionSummary ConnectionUsage WorkspaceAccountsPage WorkspaceApisPage AgentToolSettings AgentVerification AnswerModelSettings ApiCatalog ApiConnectionEditor ApiModelSelection ChoiceStrip ConnectionDetails ConnectionLogo ConnectionMenu ConnectionSettings ConnectionSources PlanLogin DefaultModelSettings JudgeToggle ToolsSettings JudgeSettings JudgeSources PlanAccountName PlanChatSettings ProviderConnectionForm WorkspaceProvidersPage WorkspaceJudgePage WorkspaceToolsPage SearchToggles', {
    ...settings, run: partial('配置和登录路径需要独立验证。', 'test-agent-api-connections-ui.mjs', 'test-model-connections-ui.mjs', 'test-copilot-connections.mjs', 'test-agent-api-connection.mjs', 'test:plan-chat'),
  }),
  row(agents, '工作目录、权限与画布规则', 'AgentConnectionSection AgentCwdChip DirectoryPath AgentEffortRow AgentEffortSettings AgentMemoryFiles AgentPermissionChip AgentRulesFile EffortControl WorkspaceAgentsPage', {
    ...settings, run: covered('明确保存画布规则才注入后续 Agent 指令。', 'test:agent-rules'),
  }, ['src/lib/agents/canvas-rules.ts']),
  row(agents, '审批与补充信息', 'ApprovalCard ApprovalPrompt ApprovalRecords DecisionsDisclosure FormQuestions CodexApprovalCard', {
    ...ui, edit, layers: layer, data, run: partial('授权边界、重连与会话复用需分别核对。', 'test-codex-approval-ui.mjs', 'test-codex-approval-transport.mjs'),
    layout: covered('两张相邻固定卡、展开授权范围、长选项、窄窗口和详情。按钮与选项在当前卡内可见并可点击。', 'test-node-disclosure-ui.mjs', 'test-agent-activity-ui.mjs', 'test-codex-approval-ui.mjs'),
    scale: partial('卡片缩放后重新量弹出选项与视口，系统通知的缩放另验。', 'test-codex-approval-ui.mjs'),
    keys: partial('核对选项方向键、Tab、Esc 和触发按钮的焦点。重连后的焦点恢复另验。', 'test-codex-approval-ui.mjs', 'test-node-disclosure-ui.mjs'),
  }),
  row(agents, '活动记录、任务与等待提示', 'ActivityMedia ActivityRow AgentActivityView AnswerProgress AnswerWorkSummary AgentRerunButton AgentSessionLine AgentTrace CodexVisual HandoffLine ImageGallery StreamingAnswer StructuredDetails TerminalOutput TaskMonitor SubscriptionUsage ToolProgressLine WaitingPill', {
    ...ui, type: cursorChecks('图片缩略图及其内部图片。', 'test-cursor-states-ui.mjs'),
    layout: partial('活动与审批并存、等待提示和短窗口操作已验。系统多屏位置仍需实机走查。', 'test-agent-activity-ui.mjs', 'test:waiting-popup'),
    layers: layer, run, data, read: partial('活动时间线需保持顺序、去重和独立滚动。', 'test:agent-activity-ui', 'test:agent-activity'),
  }, ['src/waiting-popup.tsx', 'src/store/running-tasks.ts']),
  row(agents, '记忆、回忆与相关主题', 'MemoryManagerModal DossierDrawer Fold MemoryPage ProfileDrawer Toggle RecallChip RecallResults HitCards RecallSection RecallSourceMeta RelatedSection TopicsPanel', {
    ...ui, layers: layer, edit, run, read: reading, data: partial('需区分跨画布记忆与画布内材料的保留范围。', 'test-memory-judge.mjs'),
  }),
  row(agents, '代码、笔记本与运行环境', 'NotebookCells NotebookView Output RunnableCodeEditor RunnableDetails RunnableEnvironmentPanel RunnableNode RunnableOutput RunnableWorkspace', {
    ...ui, type: cursorChecks('代码编辑器从加载到可编辑。', 'test:runnable-workspace'),
    layout: partial('小窗口新建、编辑和运行核对工具遮挡。大输出和长环境名另验。', 'test-runnable-nodes-ui.mjs', 'test-canvas-creation-ui.mjs'),
    layers: layer, edit, data, graph, read: reading, run: covered('运行、观察、输出预览和工作区。', 'test:runnable-nodes'),
    perf: partial('需对照大型输出、并发运行和环境释放耗时。'),
  }, ['runtime/node-run-service.cjs', 'runtime/node-jupyter.cjs']),
  row(tools, '设置导航、外观与偏好', 'AppearanceChoices InterfacePreferences ProjectReadme NodePreferences CanvasAppearanceChoices NodeDetailChoices NodeShadowChoices RulerPresetChoices RulerSample RulerDesignPanel RulerSlider RulerViews RulerPresetStrip RulerReadingCurves VisualPreferences OverviewCanvasSettings OverviewCanvasViewer ProjectThumbnail OverviewCard VisualWorkspace Comparison CanvasSettingSwitch BrowserNotificationSettings SettingsHelp SettingsNavigation WorkspaceGeneralPage WorkspaceNodesPage WorkspaceSettings CodeSettings HighlightPromptSettings OfficeSettings', {
    ...settings, run,
    keys: covered('设置窗口的焦点循环、Esc 和焦点恢复。办公设置的子确认默认取消。标尺预览可用方向键切换分区、浏览预设和微调曲线。', 'test-layer-dismiss-ui.mjs', 'test:office-settings-ui', 'test-ruler-preview-ui.mjs'),
    edit: partial('检查项目说明切换语言时的界面偏好、预览还原、退出、直接应用及标尺方案另存。其他设置按各自提交边界复验。', 'test-project-readme-ui.mjs', 'test-visual-preview-ui.mjs', 'test-ruler-preview-ui.mjs'),
    data: partial('检查标尺默认值、自定义方案与重开后的参数。跨版本恢复需另验。', 'test-overview-ruler.mjs', 'test-ruler-preview-ui.mjs'),
    graph: partial('核对参数切换时的预览视角、滚动位置与连线端口。不同文档编排需另验。', 'test-visual-preview-ui.mjs', 'test-ruler-preview-ui.mjs'),
  }, ['src/visual-entry.tsx', 'src/lib/visual-settings.ts', 'src/lib/ruler-design.ts', 'src/lib/overview-ruler-style.ts']),
  row(tools, '尺寸规则与函数编辑', 'CanvasPropertyDetail ReadonlyPropertyDetail SourcePropertyDetail CanvasTypographySettings DesignRuleOverview FunctionCurveEditor FunctionEditorController PropertyOverviewMap CompactPropertyScene CoordinatePropertyScene EdgePropertyScene FramePropertyScene InterfacePropertyScene NodePropertyScene OverviewPropertyScene PreviewMeasure PreviewNode PropertyPreview PropertyPreviewScene PropertyMeasurement PropertySampleFields RulePropertyFields', {
    ...settings, type: cursorChecks('曲线控制点各方向、无效输入与预览拖动。', 'test:canvas-type-ui'),
    scale: covered('属性目录、求值与实际预览。', 'test:property-detail', 'test:node-display:ui'),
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
    ...ui, edit, keys: partial('搜索覆盖组合输入、快速换词、按键与列表上限。提示跟随指针和焦点，诊断页面另查。', 'test-search-navigation-ui.mjs', 'test-tooltip-ui.mjs'),
    layout: partial('核对长搜索列表的可见末项、提示翻转和进度反馈。长诊断信息仍需复核。', 'test-search-navigation-ui.mjs', 'test-tooltip-ui.mjs', 'test-design-composition-ui.mjs'),
    perf: partial('连续生成期间检查搜索标记及时更新。长时间吞吐与极大画布仍需对照。', 'test-search-navigation-ui.mjs', 'test-prompt-queue-ui.mjs'),
    layers: partial('检查提示的换行与翻转、通知与备份操作共存，诊断界面仍需复核。', 'test-tooltip-ui.mjs', 'test-design-composition-ui.mjs'),
  }, ['src/lib/feedback-placement.ts']),
  row(tools, '节点候选菜单（未接入）', 'NodeMention', {
    ...base, theme: null, layers: gap('工作台可以操作候选列表，主界面尚无入口可执行端到端验收。'),
    keys: covered('样例覆盖方向键、组合输入、Enter、Tab、Esc 与指针选取后的焦点。', 'test:visual-catalog'),
    edit: partial('样例检查筛选、高亮、插入点和后缀。引用对象的实际提交仍需主界面验证。', 'test:visual-catalog'),
  }, ['src/lib/mentions.ts']),
  row(services, '备份、分享与窗口退出', 'BackupDialog ShareDialog WindowExitDialog', {
    ...ui, layers: layer, edit,
    keys: partial('键盘确认、逐层取消、写入中保持焦点和缩窗后命中。系统文件选择器仍需实机走查。', 'test-design-composition-ui.mjs', 'test-window-exit-ui.mjs', 'test-desktop-close.mjs'),
    layout: covered('备份的忙碌态和完成通知、分享选项重开、长文件名保存失败与两层退出。', 'test-design-composition-ui.mjs'),
    data: partial('备份写入、分享文件的只读属性和退出有测试，需明确独立数据与全库备份的差别。', 'test:backup', 'test-file-sharing-ui.mjs', 'test-window-exit-ui.mjs', 'test-desktop-close.mjs'),
  }, ['src/lib/local-backup.ts', 'src/lib/export.ts', 'src/lib/docx-export.ts', 'src/lib/window-exit.ts']),
  row(services, '离线 HTML 与只读阅读', 'OfflineCanvas OfflineDetails OfflineFrames OfflineReader CanvasExportReader', {
    ...ui, type: cursorChecks('平移经过子控件以及松开复原。', 'test-canvas-html-ui.mjs'),
    layers: layer, graph, read: reading, data, hosts: partial('离线核对正文、代码与公式字体。各类文档与引用的保真度仍需分别验证。', 'test-canvas-html-ui.mjs', 'test:canvas-html-dark', 'test-canvas-html-fidelity.mjs'),
  }, ['src/lib/canvas-html-assets.ts', 'src/lib/canvas-html-content.tsx', 'src/lib/canvas-html-document-pages.ts', 'src/lib/canvas-html-native-graph.tsx', 'src/lib/canvas-html-pdf.ts', 'src/lib/canvas-html-readonly.ts', 'src/lib/canvas-html-ruler.js', 'src/lib/canvas-html-surface.ts', 'src/lib/canvas-html-viewer.js']),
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
    ...ui, layout: partial('核对样式来源、控件结构、交互样张与实际页面，工作台单独验收。', 'test:design', 'test:design-ui', 'test-design-composition-ui.mjs'), hosts: partial('工作台覆盖公开组件，部分入口只有产品页链接。', 'storybook:check', 'test:render-parity'),
    keys: partial('实测工作台菜单、编辑和候选列表的焦点与选取，其他组合仍需分别走查。', 'test:storybook-catalog', 'test:visual-catalog'),
  }, ['src/design-system/StyleGuide.tsx', 'src/design-system/main.tsx', 'src/design-system/controls.css', 'src/design-system/editors.css', 'src/lib/dialog-layout.ts', 'workbench/catalog.ts']),
];
