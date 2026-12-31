import { lazy, type ComponentType } from 'react';
import type { Example } from '../example-types';
import { NodePreferences } from '../../src/components/CanvasPreferences';
import ConnectionLayoutControls from '../../src/components/ConnectionLayoutControls';
import { wrapCanvasExample } from './canvas-fixture';
import { OpenChild } from './content/fixtures';
import * as tool from './canvas-tools';
import * as node from './canvas-nodes';
import * as side from './canvas-side-chat';
import * as selection from './canvas-selection';
import * as part from './canvas-parts';

const FileCanvas = lazy(() => import('../page-inspector/ProductPage').then(module => ({ default: module.ProductPage })));
function FilesExample() { return <FileCanvas scene="canvas" openFiles />; }
function TreeLevelsExample() {
  return <OpenChild selector='[data-tree-depth="expand"]' contextMenu>
    <FilesExample />
  </OpenChild>;
}
function FileMenuExample() {
  return <OpenChild selector='[data-tree-path]:not([data-tree-path=""]):not([aria-expanded])' contextMenu>
    <FilesExample />
  </OpenChild>;
}
function FilePropertiesExample() {
  return <OpenChild selector='[data-canvas-file-menu] [data-command="properties"]'>
    <FileMenuExample />
  </OpenChild>;
}
function entry(group: string, title: string, description: string, render: ComponentType): Example {
  return { group, title, description, render };
}
function example(group: string, title: string, description: string, body: ComponentType, file?: string): Example {
  return { ...entry(group, title, description, wrapCanvasExample(body)), ...(file && { source: 'src/components/' + file + '.tsx' }) };
}
const controls = '画布工具';
const nodes = '画布节点';
const edges = '画布连线';
const selections = '画布选区与分区';
const library = '画布库';

export const canvasExamples: Record<string, Example> = {
  CanvasFilesPanel: entry(controls, '画布文件', '在样例画布中整理 PDF 和文档，或打开它们在磁盘上的文件夹。', FilesExample),
  CanvasFilesResize: entry(controls, '调整画布文件窗口', '拖动右下角调整窗口大小，双击可最大化或还原。', FilesExample),
  CanvasFileTreeControls: entry(controls, '目录树层级', '悬停在全部展开或全部收起上，选择层级或逐层调整目录树。', TreeLevelsExample),
  CanvasFileMenu: entry(controls, '画布文件右键菜单', '右键单击文件或文件夹，选择打开方式、剪切、复制、重命名或删除。', FileMenuExample),
  CanvasFileProperties: entry(controls, '画布文件属性', '在文件树里右键选择属性，查看路径、大小、日期和关联节点。', FilePropertiesExample),
  CanvasChat: example(controls, '画布问答', '阅读已有的画布问答、编辑新问题，或将回答放回样例画布。', tool.ChatExample),
  CanvasControls: example(controls, '画布导航控件', '用加减按钮缩放、适应画布或切换抓手模式，再拖动画布。', tool.ControlsExample),
  CanvasDetailControl: example(controls, '画布详略菜单', '打开详情菜单，切换整张画布及选中节点的显示层级。', tool.DetailExample),
  CanvasDetailChoices: example(controls, '详略单选组', '切换自动、紧凑、摘要和完整四种显示层级。', tool.DetailChoiceExample, 'CanvasDetailControl'),
  NodeDetailControls: example(nodes, '节点详略锁定', '为一个节点指定显示层级，或恢复跟随画布。', tool.NodeDetailExample, 'CanvasDetailControl'),
  CanvasLayoutPanel: example(controls, '画布布局面板', '切换方向、密度和排版线型，预览并应用到示例图。', tool.LayoutExample),
  CanvasLayoutChoices: example(controls, '布局分段选项', '用单选控件在纵向和横向布局间切换。', tool.LayoutChoiceExample),
  CanvasLibrary: example(library, '画布库', '选择文件夹、搜索画布，或在样例库里创建文件夹。', tool.LibraryExample),
  CanvasLibraryCard: example(library, '画布预览卡', '单击卡片进入画布，独立按钮打开概览，双击名称改名。卡片右下角可改名、归档、复制、移动或删除，点击 UUID 复制标识。', tool.LibraryCardExample),
  CanvasLibraryDialog: example(library, '画布库操作对话框', '为示例画布库新建文件夹，可以提交名称或取消。', tool.LibraryDialogExample),
  NodePreferences: example(controls, '节点偏好', '切换节点的默认显示设置并观察选中态。', NodePreferences, 'CanvasPreferences'),
  NodeShadowChoices: example(controls, '节点阴影和选中效果', '对比对话、文档和选中文档的投影与描边。', part.NodeShadowExample, 'CanvasPreferences'),
  RulerSample: example(controls, '概览标尺样式预览', '在节点偏好中对比刻度形状，选择双轨后调整轨道宽度。', NodePreferences, 'RulerSample'),
  InterfacePreferences: example(controls, '界面与操作选项', '切换界面语言、调整缩放比例，设置滚轮和划词操作。', part.InterfaceExample, 'CanvasPreferences'),
  CanvasToolbarOverflowAction: example(controls, '工具栏收纳项', '打开更多菜单，或从工具栏直接操作同一个入口。', tool.OverflowExample),
  CanvasWheelZoom: example(controls, '画布滚轮缩放', '将指针移到画布，按住 Ctrl 或 ⌘ 并滚动，观察节点和连线的缩放。', tool.WheelExample),
  ConnectionLayoutControls: example(edges, '连线接入方式', '对照端口与输入坞的图示，更改连线布局及附件显示。', ConnectionLayoutControls),
  ConnectionProperties: example(edges, '连线属性', '修改样例连线的标签、关系或走线方式，或定位其端点。', tool.EdgePropertiesExample),
  EdgeRelationOptions: example(edges, '连线关系选项', '切换仅关联、单节点引用、续接上文或双向传递，查看目标节点实际收到的前文。', tool.RelationExample, 'EdgeInspectorControls'),
  EdgeRouteOptions: example(edges, '线型选项', '在曲线和折线之间切换。', tool.RouteExample, 'EdgeInspectorControls'),
  EdgeRoutingControls: example(edges, '连线走向设置', '拖动预览中的任一节点，比较不同线型、转弯时机和避让距离的效果。', part.RoutingSettingsExample, 'EdgeRoutingControls'),
  EdgeCurvePreview: example(edges, '曲线转向预览', '拖动中段弯曲程度滑块，对照路径与端点参考线。', tool.CurveExample),
  EdgeAvoidancePreview: example(edges, '连线避障预览', '拖动避让距离滑块，观察连线与其他节点的间距。', tool.AvoidanceExample),
  ThoughtEdgeView: example(edges, '画布连线 · 仅关联', '拖动节点查看点线走向，切换连线用途，对照目标节点收到的问答和附件。', tool.RelationExample),
  ThoughtNode: example(nodes, '问答节点', '阅读提问与回答，编辑节点内容或调整分栏。', node.ThoughtExample),
  SideChatActions: example(nodes, '节点侧聊入口', '点击回答上的侧聊按钮，打开或收起这个节点已有的对话。', side.ActionsExample, 'side-chat/SideChatActions'),
  SideChatMenu: example(nodes, '节点操作里的侧聊', '从节点操作菜单新建一段对话，或回到上次的侧聊。', side.MenuExample, 'side-chat/SideChatActions'),
  ReturnToSide: example(nodes, '放回侧聊', '把独立的对话节点放回原节点左侧，检查问题和引用。', side.ReturnExample, 'side-chat/SideChatActions'),
  SideChatSlot: example(nodes, '停靠的侧聊', '拖动右侧节点或缩放画布，观察侧聊与节点的间隙。', side.DockExample, 'side-chat/SideChatSlot'),
  MountedSideChats: example(nodes, '侧聊与来源节点', '在选文小窗和左侧停靠之间切换，核对来源。', side.PopupExample, 'side-chat/SideChatSlot'),
  SideWindow: example(nodes, '选文提问小窗', '查看引用，输入追问或停靠到节点左侧。', side.PopupExample, 'side-chat/SideChatSlot'),
  CardWorkspace: example(nodes, '侧聊文档工作区', '检查对话与文档的并排布局，关闭后回到文档预览。', side.StudioExample, 'side-chat/CardWorkspace'),
  CardPanel: example(nodes, '侧聊文档预览', '从预览标题栏进入文档工作区。', side.CardExample, 'side-chat/CardWorkspace'),
  ChatHeading: example(nodes, '文档旁的对话切换', '打开侧聊列表，选择关联的对话。', side.StudioExample, 'side-chat/CardWorkspace'),
  FilePicker: example(nodes, '侧聊文件菜单', '打开文件菜单，查看文档和演示文稿的操作。', side.StudioExample, 'side-chat/CardWorkspace'),
  CardStudio: example(nodes, '侧聊文档编辑', '检查标题、保存和退出操作。离线样例未连接编辑服务。', side.StudioExample, 'side-chat/CardWorkspace'),
  CardStudioHost: example(nodes, '侧聊文档窗口', '在独立的编辑窗口中切换侧聊，关闭后返回原来的预览。', side.StudioExample, 'side-chat/SideChatSlot'),
  SideStudio: example(nodes, '分出支线', '在左侧阅读原对话，在右侧编辑问答。确认创建才会增加节点。', side.BranchExample, 'side-chat/SideStudio'),
  StudioTools: example(nodes, '制卡与支线窗口操作', '最大化窗口、还原，再关闭返回原来的对话。', side.BranchExample, 'side-chat/SideStudio'),
  SideSwitch: example(nodes, '切换侧聊', '切换到另一段对话，观察图标和对话内容。', side.DockExample, 'side-chat/SideChatSlot'),
  SideRail: example(nodes, '侧聊工具栏', '点左侧双箭头收起侧聊，再点一次收起工具栏。', side.DockExample, 'side-chat/SideChatSlot'),
  SideDestination: example(nodes, '侧聊显示方式', '将对话转为选文小窗或画布上的独立节点。', side.DockExample, 'side-chat/SideChatSlot'),
  SideChatPick: example(controls, '画布划词提问', '左侧工具栏已开启划词提问。在任一节点的回答中拖选文字即可打开提问小窗，按 Esc 可退出划词。', side.PickExample, 'side-chat/SideChatSelection'),
  SideChatSelection: example(nodes, '在侧聊中划词', '选中侧聊回答里的文字，再点提问打开小窗。', side.DockExample, 'side-chat/SideChatSelection'),
  SideChatWidth: example(nodes, '侧聊宽度', '拖动侧聊左边缘调整宽度，双击恢复自动宽度。', side.DockExample, 'side-chat/SideChatWidth'),
  SideChatBody: example(nodes, '侧聊正文', '在上方阅读引用和回答，在下方继续提问。', side.DockExample, 'side-chat/SideChatBody'),
  SideChatTurn: example(nodes, '侧聊问答', '阅读已有问答，复制回答或在回答中划词。', side.DockExample, 'side-chat/SideChatBody'),
  SideChatQuestion: example(nodes, '侧聊问题', '查看提问气泡与上方引用的排列。', side.DockExample, 'side-chat/SideChatMessage'),
  SideChatAnswer: example(nodes, '侧聊回答', '缩窄侧聊，查看回答换行并选中文字。', side.DockExample, 'side-chat/SideChatMessage'),
  SideChatComposer: example(nodes, '侧聊输入框', '输入草稿，切换对话后返回，或打开模型菜单。', side.DockExample, 'side-chat/SideChatBody'),
  SideChatInput: example(nodes, '侧聊追问', '点击发送，将消息加到输入框上方的队列末尾。', side.QueueExample, 'side-chat/SideChatBody'),
  SideChatQueue: example(nodes, '侧聊消息队列', '拖动手柄调整顺序，或移除单条消息。此示例未连接模型。', side.QueueExample, 'side-chat/SideChatQueue'),
  SideChatStop: example(nodes, '停止回答', '查看侧聊顶栏里的停止入口。此示例未连接模型。', side.QueueExample, 'side-chat/SideChatQueue'),
  PromptQueueMode: example(nodes, '消息发送方式', '消息入队后，点击排队切换为引导，再次点击可切回。', side.ModeExample, 'prompt-queue/PromptQueueRow'),
  ThoughtNodeHeader: example(nodes, '问答节点顶栏', '左侧显示来源、模型与推理强度。点击箭头收展正文，双击顶栏打开或收起右侧详情。', node.ThoughtHeaderExample, 'ThoughtNode'),
  NodeHeaderActions: example(nodes, '顶栏操作区', '点击清单按钮查看详情或打开概览标尺。点击删除按钮后可确认或取消。', node.ThoughtHeaderExample, 'NodeHeaderControls'),
  ContentNode: example(nodes, '材料节点', '在画布上拖动 Markdown 节点，或双击内容进入编辑。', node.ContentExample),
  RunnableNode: example(nodes, '可运行节点', '查看 Notebook 单元格的代码与上次运行的结果，编辑并保存新的代码。', node.RunnableExample),
  NodeConnectionHandles: example(nodes, '节点连接端口', '从一个节点的输出端口拖到另一个节点，创建新的连线。', node.HandlesExample),
  NodeContextMenu: example(nodes, '节点右键菜单', '在菜单中重命名节点或执行节点操作。关闭后可以再次右键。', node.ContextMenuExample),
  NodeContextSources: example(nodes, '节点上下文来源', '点击左上角的编号可复制编号，点击旁边的来源按钮可查看两路输入和汇入顺序。', node.SourcesExample),
  NodeDetailsButton: example(nodes, '节点阅读入口', '单击菜单中的详情项打开或收起右侧详情页。', node.DetailsExample),
  NodeHighlightsSection: example(nodes, '节点高亮片段', '展开已有高亮，切换标记模式，也可用荧光笔选取正文。', node.HighlightsExample),
  NodeInputRegion: example(nodes, '节点输入坞', '展开或收起上游输入分组，检查组成当前节点上下文的来源。', node.InputExample),
  NodeMetadataEditor: example(nodes, '节点标题与摘要编辑器', '点击编辑入口，修改显示名称和摘要，再保存或取消。', node.MetadataExample),
  NodeOverview: example(nodes, '节点概览', '切换紧凑显示，观察概览标题和摘要随详略变化。', node.OverviewExample),
  NodeOverviewBody: example(nodes, '节点概览正文', '切换显示摘要，比较标题与正文的排布。', node.OverviewBodyExample, 'NodeOverview'),
  NodeResizeControls: example(nodes, '拖动节点边缘', '将指针移到选中节点的四边或四角，沿边缘拖动改变尺寸。', node.ThoughtExample),
  NodeTokenUsage: example(nodes, '节点用量条', '对照不同回答长度，查看问题、回答和推理在用量条中的占比。', node.TokenExample),
  OverviewRuler: example(nodes, '节点概览标尺', '蓝色标示章，灰色标示节，黄色标示高亮。点击右侧刻度定位原文。', node.OverviewRulerExample),
  RulerLayer: example(nodes, '章节与高亮刻度', '切换节点的详细程度，检查右侧刻度能否定位和拖线。', node.OverviewRulerExample, 'OverviewRuler'),
  ZoomText: example(nodes, '随缩放变化的摘要', '拖动缩放滑块，观察摘要如何随画布比例改变层级。', node.ZoomExample),
  LadderMorph: example(nodes, '分层摘要过渡', '在四个层级间拖动，观察相同词语在摘要过渡中的位置。', node.LadderExample, 'ZoomText'),
  FrameNode: example(selections, '画布分区', '拖动分区、编辑标题，或拖动边缘调整区域大小。', node.FrameExample),
  FrameNavigationMenu: example(selections, '分区导航菜单', '点击分区名称，在下方定位对应的示例分区。', selection.FrameNavigationExample, 'FrameNode'),
  FrameSettings: example(selections, '分区设置', '调整分区名称、颜色和移动方式。', selection.FrameSettingsExample),
  FrameSelectionActions: example(selections, '分区内容选择', '保留先前选中的节点，尝试加选分区内容或只保留节点。', selection.FrameSelectionExample, 'FrameSettings'),
  FrameObjectActions: example(selections, '分区对象操作', '复制分区或连同内容一起复制，用计数确认操作结果。', selection.FrameActionsExample, 'FrameSettings'),
  SelectionArrangeMenu: example(selections, '选区排列菜单', '打开对齐或层级菜单，在下面的画布查看结果。', selection.ArrangeExample),
  ArrangeItems: example(selections, '对齐与分布选项', '选择基准，再对齐示例中的两个节点。', selection.ArrangeItemsExample, 'SelectionArrangeMenu'),
  SelectionInspector: example(selections, '选区属性面板', '在属性面板中调整节点几何与外观，或收起面板。', selection.SelectionInspectorExample),
  SelectionRegion: example(selections, '画布框选区域', '拖动选区的蓝色填色区域，移动选框和所选对象。', selection.RegionExample),
  SelectionRegionResizeHandle: example(selections, '框选范围手柄', '鼠标拖框或按 Ctrl／Shift 加选节点后，拖动外框的边可调整选取范围，拖动角可同时调整宽高。松手后按新范围选取。缩到一点后，拖动右下角可重新展开。', selection.RegionExample, 'SelectionRegion'),
  SelectionResizeControls: example(selections, '批量调整节点边缘', '拖动选中节点自身的边或角可批量调节节点尺寸。也可以使用选区旁的尺寸摇杆。', selection.SelectionResizeExample),
  CanvasAlignmentGuides: example(selections, '智能辅助线', '先拖动选区或调整对象边角，再按住 Ctrl 或 ⌘ 查看对齐与吸附。', selection.SelectionResizeExample),
  SelectionSpringPad: example(selections, '选区尺寸摇杆', '按住圆点向右推，笔记和对话一起变宽。保持按住并向左推，两者立即收窄。回到中心暂停，松手后可一步撤销。', selection.SpringPadExample),
  SelectionTargetControl: example(selections, '框选对象切换', '切换框内的节点、连线和分区，也可以同时选中节点和分区。', selection.SelectionTargetExample),
  SelectionKinds: example(selections, '选区类型计数', '按类型查看框选范围中的对象数量。', selection.SelectionTargetExample, 'SelectionTargetControl'),
  PickedSelectionControl: example(selections, '混合点选筛选', '切换节点与分区，点击「全部」恢复点选的对象。', selection.PickedSelectionExample, 'SelectionTargetControl'),
  SelectionToolbar: example(selections, '选区对象操作', '查看多选节点的尺寸、排列与批量操作。', selection.SelectionToolbarExample),
  AppearanceChoices: example(controls, '配色与背景选项', '选择明暗配色或纸张背景，观察组内的选中状态与小样。', part.AppearanceExample, 'CanvasPreferences'),
  ExtractionEditor: example(nodes, '图片提取文本编辑器', '在示例图片节点中编辑已提取的文字，然后保存或取消。', part.ExtractionExample, 'ContentNode'),
  ConnectionForm: example(edges, '连线属性表单', '输入连线标签，切换关系及路径，修改即时反映在样例连线上。', tool.EdgePropertiesExample, 'ConnectionProperties'),
  LayoutSample: example(edges, '连接布局图例', '对照节点端口与输入坞图例，点击图例所在的单选项切换布局。', part.LayoutSampleExample, 'ConnectionLayoutControls'),
  FrameName: example(selections, '分区名称输入框', '修改名称后按回车，或按 Esc 取消编辑。', part.FrameNameExample, 'FrameSettings'),
  SettingsHelp: example(edges, '连线参数说明', '悬停或用 Tab 聚焦参数旁的问号。点按展开说明后，按 Esc 收起。', part.RoutingValueExample, 'EdgeRoutingControls'),
  RoutingValue: example(edges, '连线数值控件', '用数值框和滑块调整同一项设置，核对数值与预览。', part.RoutingValueExample, 'EdgeRoutingControls'),
  SourceGroup: example(nodes, '节点输入来源分组', '展开或收起上游对话和附件来源，查看分组内明细。', node.InputExample, 'NodeInputRegion'),
  LayerItems: example(selections, '层级排列命令', '使用菜单将选中节点移到前景或背景，关闭后可再次打开。', part.LayerItemsExample, 'SelectionArrangeMenu'),
  SelectionActionPopover: example(selections, '选区排列浮层', '在选区打开排列浮层，使用方向键浏览命令并执行或退出。', part.ActionPopoverExample, 'SelectionArrangeMenu'),
  GeometryEditor: example(selections, '节点几何编辑器', '输入选中节点的尺寸再提交，也可以按 Esc 放弃输入。', part.GeometryExample, 'SelectionToolbar'),
  TodoProperties: example(selections, '待办节点属性', '查看已完成的待办数量，切换对话和清单的排列方式。', selection.TodoPropertiesExample, 'SelectionToolbar'),
  LabelLayer: example(edges, '连线标签层', '点击画布上写有「检索依据」的标签选中连线；移动端点观察标签跟随。', part.LabelExample, 'ThoughtEdgeView'),
  NodeHighlightMessages: example(nodes, '高亮分支消息', '单击提问上方的荧光色消息，单独编辑该分支的提示词。', part.HighlightBranchExample),
  BranchMessage: example(nodes, '单条高亮消息', '在固定的高亮原文前后输入，按 Shift+Enter 换行，按回车确定。', part.HighlightBranchExample, 'NodeHighlightMessages'),
  CanvasLibraryNavigation: example(library, '画布库常驻目录', '窄屏目录常驻在画布列表上方。选择文件夹，再通过路径返回画布库。', part.LibraryNavigationExample, 'CanvasLibrary'),
  ContentPalette: example(controls, '画布左侧工具栏', '点击「划词提问」后在回答中拖选文字。展开文档或代码菜单，点击或拖动选项创建节点。选中节点后可在选区属性中创建分区。', part.CanvasWorkspaceExample),
  CanvasCreationMenu: example(controls, '文档与代码菜单', '在文档菜单中创建空文档节点、Markdown 节点或空白文件。切换到代码菜单可新建脚本、单元格或命令。', part.CreationMenuExample),
  PaletteDragPreview: example(controls, '创建工具拖动预览', '按 Esc 收起拖动预览，再打开文档菜单，将「新建 Markdown 节点」拖到画布上。', part.PaletteDragExample),
  CanvasMiniMap: example(controls, '画布导航小地图', '拖动小地图中的可视范围平移画布，或用滚轮调整视野。', part.CanvasWorkspaceExample),
};
