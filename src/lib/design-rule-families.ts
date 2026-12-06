/** Order follows the callouts around each specimen, top row then bottom row. */
export const ruleScenes = {
  node: ['shell', 'reading', 'handles', 'bodyInsets', 'overviewType', 'compactLayout'],
  canvas: ['coordinates', 'edges', 'frames', 'ports', 'clearance', 'ruler'],
  interface: ['toolbar', 'interfaceType', 'corners', 'settings', 'rhythm', 'collection'],
} as const;

export type RuleScene = keyof typeof ruleScenes;
export type RuleFamily = (typeof ruleScenes)[RuleScene][number];

export function ruleScene(family: RuleFamily): RuleScene {
  if (ruleScenes.node.some(part => part === family)) return 'node';
  if (ruleScenes.canvas.some(part => part === family)) return 'canvas';
  return 'interface';
}

function family(zh: string, en: string, proofZh: string, proofEn: string) {
  return { label: { zh, en }, proof: { zh: proofZh, en: proofEn } };
}

export const ruleFamilies = {
  shell: family('外框与圆角', 'Shell & corners',
    '固定宽高同乘画布倍率，所以屏幕宽高比等于保存的宽高比。外圆角取短边的 6% 与圆角上限中的较小值。内圆角再扣除边框，最低为零。',
    'Fixed width and height both multiply by zoom, preserving their ratio. The outer radius is limited by 6% of the shorter side and the radius cap. The inner radius subtracts the stroke, with a floor of zero.'),
  reading: family('完整节点排版', 'Full node type',
    '设画布倍率为 z。阅读层先除以 z，相机再乘以 z，两项相消。每个字级的字号和行高都乘同一阅读倍率，所以同一字级的行高与字号之比始终等于原始行高系数。',
    'The reading layer divides by zoom and the camera multiplies by zoom. These factors cancel. Font size and line height then share one reading factor, preserving the original line-height ratio for every role.'),
  handles: family('按钮与节点边缘', 'Buttons & node edges',
    '按钮随正文阅读倍率变化。节点四条边的拖动区域沿整个边缘延伸，宽度为 10 屏幕像素。角落区域最多占 16 屏幕像素，节点很小时会随边长缩小。',
    'Buttons use the reading factor. Each side has a continuous 10-screen-pixel resize target. Corner targets span up to 16 screen pixels and shrink on very small nodes.'),
  bodyInsets: family('正文边距与对齐', 'Body insets & alignment',
    '从正文区上沿量到首行，经过的距离恰好是上内边距，两者共用一个值。横向从节点外缘量起，还要经过边框。示例边框宽 1 画布单位，因此在 50% 时左侧偏移比水平内边距多 0.5 px。',
    'From the top of the body region to its first line, the only distance is the top padding. From the outer left edge there is also a stroke. A one-unit stroke makes the left offset 0.5 px larger than the horizontal padding at 50% zoom.'),
  overviewType: family('概览文字', 'Overview type',
    '摘要标题和摘录共用摘要倍率，它们的字号比等于两个原始字级之比。简略名称有自己的补偿下限。以默认字级、密度和指数为例，在 22% 时，摘录约为 7.22 px，简略名称为 10.5 px。',
    'The summary title and excerpt share a factor, so their size ratio equals their original type-size ratio. Compact names have a different compensation floor. At 22% zoom with defaults the excerpt is about 7.22 px and the compact name is 10.5 px.'),
  compactLayout: family('简略卡布局', 'Compact layout',
    '留白系数随画布倍率从 11% 到 44% 由 ¼ 增至 1，两端保持边界值。上下内距与标题栏最小高度都和它成正比。按钮和图标另有最小边长，文件标签的排列还取决于可用宽度。',
    'The spacing factor rises from ¼ to 1 between 11% and 44% zoom and stays at those limits outside that range. Vertical padding and minimum heading height both scale with it. Buttons and icons have minima, and file identity placement also depends on width.'),
  coordinates: family('坐标与网格', 'Coordinates & grid',
    '点的位置等于相机平移加上画布坐标乘倍率。两点坐标相减时，平移项相消，所以网格间距只乘倍率。图中的点以零平移为例。',
    'Screen position is pan plus world coordinate times zoom. Subtracting two positions cancels pan, leaving grid spacing proportional to zoom. The point example uses zero pan.'),
  edges: family('连线', 'Edges',
    'z 是画布倍率，100% 时 z = 1。用 z 除以转折处的倍率，得到相对倍率。线宽和默认命中宽度有下限，相对倍率小于 1 时取 1。批注和序号字号有上限，相对倍率大于 1 时取 1。选中线宽从 100% 时的 2.5 px 增至 200% 时的 5 px，同期批注字号保持原值。',
    'At 100% zoom, z = 1. Dividing z by the breakpoint gives the relative zoom. The stroke and default hit width have a floor, so ratios below 1 use 1. The annotation and order label have a ceiling, so ratios above 1 use 1. From 100% to 200% the selected stroke grows from 2.5 px to 5 px while the annotation stays the same size.'),
  frames: family('分区标题', 'Frame title',
    '标题补偿同时受相机倍率、可用宽度和可用高度限制。固定倍率，缩窄分区也能改变标题大小。示例以 160 × 24 的标题组计算。',
    'Frame title compensation is bounded by zoom, available width and available height. Narrowing the frame can change the title size at fixed zoom. The sample uses a 160 × 24 title group.'),
  ports: family('连接端口', 'Ports',
    '端口和命中区在画布坐标中分别定义，再同乘相机倍率。只要端口样式固定，命中宽度与可见宽度之比就与倍率无关。',
    'Port and target widths are defined separately in canvas units, then multiplied by the same zoom. For a given port style their ratio is independent of zoom.'),
  clearance: family('节点间净空', 'Node clearance',
    '两轴都可用「起点距离减去可见跨度」计算净空。简略 Markdown 节点的可见宽度等于保存宽度，可见高度由单行名称、边框与内距决定。两个节点即使有相同的保存间距，屏幕净空也可能不同。',
    'On either axis, clearance is the distance between origins minus the visible span. A compact Markdown node keeps its saved width, while its one-line name, padding and stroke set its height. Equal saved gaps can produce different visible clearances.'),
  ruler: family('阅读标尺', 'Reading ruler',
    '章和节的刻度厚 1 个画布单位，中轴宽 2 个画布单位。两者随中轴偏移和刻度长度一起缩放。高亮刻度与选中的续接上文连线等粗，100% 时为 2.5 px，32% 及以下保持 0.8 px。',
    'Chapter and section ticks are one canvas unit thick. The track is two units wide. Both scale with the axis offset and tick length. Highlight ticks match the selected continuation stroke, measuring 2.5 px at 100% zoom and 0.8 px at or below 32%.'),
  toolbar: family('工具栏', 'Toolbar',
    '这些长度位于界面坐标系。逻辑尺寸乘界面密度就是屏幕尺寸。保持界面密度和样式时，改变画布倍率对它们的影响为零。',
    'Toolbar lengths are in interface coordinates. Each logical length is multiplied by interface density. At fixed density and style, changing camera zoom has zero effect.'),
  interfaceType: family('界面排版', 'Interface type',
    '同一字级的逻辑行高等于字号乘行高系数。屏幕行高除以屏幕字号时，公共的界面密度相消，商始终是该字级的行高系数。',
    'Logical line height is font size times the role’s line-height ratio. Dividing screen line height by screen font size cancels interface density and recovers that ratio.'),
  corners: family('组件圆角', 'Corners',
    '各圆角先在组件自己的逻辑空间取值，再乘界面密度。工具栏的同心外圆角由内侧控件圆角、工具栏内距和一层边框相加得到。',
    'Each component resolves its logical radius before applying interface density. The concentric toolbar radius adds the control radius, toolbar inset and one stroke.'),
  settings: family('设置页间距', 'Settings spacing',
    '同一窗口中，四级纵向间距都只乘界面密度。页边距的基准值来自当前内容列，窗口变窄时可能变化，此时要重新测量。',
    'In a given window, the four vertical spacing roles share interface density. The page margin is measured from the current content column and can change when the window narrows.'),
  rhythm: family('间距与基线', 'Spacing & baseline',
    '相关项间距、分组间距和面板内距各取自己的逻辑值，再乘界面密度。同行文字对齐同一基线时，两条基线的坐标相减恒为零。',
    'Related-item gap, group spacing and panel inset use their own logical lengths and the same density. When two text roles share a baseline, subtracting their baseline positions always gives zero.'),
  collection: family('集合页间距', 'Collection spacing',
    '标题到首项复用分组间距，条目内文字复用控件间距，结果分区另有基准。三者乘同一界面密度，所以对应基准值的比例在屏幕上保持。',
    'The heading gap uses section spacing, item details use control spacing, and result groups have their own base. All three multiply by interface density, preserving the proportions of their sources.'),
} satisfies Record<RuleFamily, ReturnType<typeof family>>;
