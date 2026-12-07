import { canvasTypeScale, COMPACT_MIN_ZOOM, SUMMARY_MIN_ZOOM, overviewLayoutScale, OVERVIEW_LAYOUT_FULL_ZOOM, OVERVIEW_LAYOUT_MIN_ZOOM, OVERVIEW_TIGHT_ZOOM, type CanvasTypography } from './canvas-typography';
import { layoutAxisGap } from './layout-spacing';
import type { CanvasLayoutOptions } from './canvas-layout';
import {
  edgeHitWidth, edgeLabelScale, edgeOrderScale, edgeStrokeScale, nodeHorizontalInset, nodeInnerRadius,
  nodeOuterRadius, projectLength, SHAPE_EDGE_HIT, SHAPE_CORNER_HIT, rulerGeometry, SELECTED_EDGE_WIDTH,
  EDGE_HIT_MIN_ZOOM, EDGE_ORDER_MIN_ZOOM, EDGE_STROKE_MIN_ZOOM,
} from './canvas-dimensions';
import { canvasGrid } from './canvas-grid';
import { frameHeaderScale } from './frame-sizing';
import { typeRoles, type DesignRuleTokens, type TypeRole } from './design-rule-tokens';
import type { RuleFamily } from './design-rule-families';

export { readDesignRuleTokens, type DesignRuleTokens } from './design-rule-tokens';

export const defaultRulePreview = { width: 520, height: 300, zoomPercent: 100, pan: { x: 0, y: 0 } };

const edgeRulePlateaus = {
  edgeStroke: { side: 'below', zoom: EDGE_STROKE_MIN_ZOOM },
  edgeHit: { side: 'below', zoom: EDGE_HIT_MIN_ZOOM },
  edgeLabel: { side: 'above', zoom: 1 },
  edgeOrder: { side: 'above', zoom: EDGE_ORDER_MIN_ZOOM },
} as const;
export type EdgeRuleId = keyof typeof edgeRulePlateaus;
export function isEdgeRule(id: string): id is EdgeRuleId {
  return Object.hasOwn(edgeRulePlateaus, id);
}

export type RuleSample = 'width' | 'height' | 'radius' | 'insetX' | 'insetY' | 'text' | 'lineHeight'
  | 'gap' | 'rowGap' | 'columnGap' | 'compactInterior' | 'stroke' | 'handle' | 'hit' | 'positionX' | 'positionY' | 'size' | 'baseline';
export interface NodePairInputs extends Pick<CanvasLayoutOptions, 'density' | 'direction'> {
  placement: 'auto' | 'manual';
  nextX?: number;
  nextY?: number;
}
export interface RuleContext {
  /** Camera scale (1 = 100%). Width and height use canvas coordinates. */
  zoom: number;
  width: number;
  height: number;
  settings: CanvasTypography;
  tokens: DesignRuleTokens;
  pair?: NodePairInputs;
  resolve?: (id: string, zoom: number) => number;
}
export interface DesignRule {
  id: string;
  family: RuleFamily;
  sample: RuleSample;
  inputs?: 'width' | 'height' | 'size';
  typeMetric?: { role: TypeRole; metric: 'size' | 'line' };
  projection?: RuleProjection;
  /** Saved typography preferences that participate in this measurement. */
  typographySource?: 'reading' | 'summary';
  label: { zh: string; en: string };
  formula: { zh: string; en: string };
  /** Final length in screen CSS pixels. */
  evaluate: (context: RuleContext) => number;
}

/** Sample the actual renderer's value where this edge dimension stops changing. */
export function edgePlateau(rule: DesignRule, context: RuleContext) {
  if (!isEdgeRule(rule.id)) return undefined;
  const { zoom, side } = edgeRulePlateaus[rule.id];
  return { zoom, side, percent: Math.round(zoom * 100), size: rule.evaluate({ ...context, zoom }) };
}

const wording = (zh: string, en: string) => ({ zh, en });
type Copy = ReturnType<typeof wording>;

interface RuleProjection {
  space: 'canvas' | 'interface' | 'reading' | 'summary' | 'compact';
  base: (context: RuleContext) => number;
}
function project(space: RuleProjection['space'], base: RuleProjection['base']): RuleProjection {
  return { space, base };
}

/** Screen pixels per source unit. Only lengths in the same space share this factor. */
export function projectionFactor(space: RuleProjection['space'], c: RuleContext) {
  if (c.resolve && space === 'reading') return c.resolve('body', c.zoom) / c.tokens.type.body.size;
  if (c.resolve && space === 'summary') return c.resolve('summary', c.zoom) / c.tokens.type.control.size;
  if (c.resolve && space === 'compact') return c.resolve('compact', c.zoom) / c.tokens.type.control.size;
  if (space === 'canvas') return c.zoom;
  if (space === 'interface') return c.tokens.density;
  const scale = canvasTypeScale(c.settings, c.zoom);
  if (space === 'reading') return projectLength(scale.conversation, c.zoom);
  const local = space === 'compact' ? scale.compactCompensation : scale.summaryCompensation * scale.summary;
  return projectLength(local * c.tokens.density, c.zoom);
}

function rule(id: string, family: RuleFamily, sample: RuleSample, label: Copy, formula: Copy,
  calculation: DesignRule['evaluate'] | RuleProjection, inputs?: DesignRule['inputs']): DesignRule {
  if (typeof calculation === 'function') return { id, family, sample, label, formula, inputs, evaluate: calculation };
  const { space } = calculation;
  return { id, family, sample, label, formula, inputs, projection: calculation,
    typographySource: space === 'reading' || space === 'summary' ? space : undefined,
    evaluate: c => calculation.base(c) * projectionFactor(calculation.space, c) };
}

function readingScale(c: RuleContext) {
  return projectionFactor('reading', c) / c.zoom;
}
function logicalInset(c: RuleContext) {
  const t = c.tokens.length;
  return nodeHorizontalInset(c.width / readingScale(c), t.toolbarInset, t.controlGap, t.surfaceInset);
}
function radius(c: RuleContext) {
  return nodeOuterRadius(Math.min(c.width, c.height), c.tokens.length.nodeRadius);
}
export function compactGeometry(c: RuleContext) {
  const { length, borderStep } = c.tokens;
  const scale = projectionFactor('compact', c) / c.zoom;
  const layout = overviewLayoutScale(c.zoom);
  const stroke = Math.max(1, Math.floor(scale / borderStep + 1e-8)) * borderStep;
  const inset = nodeHorizontalInset(c.width / scale, length.toolbarInset, length.controlGap, length.surfaceInset);
  const paddingX = inset * layout;
  const available = (c.width - 2 * stroke) / scale - 2 * paddingX;
  // NodeOverview's inline-size container tests the content box, after padding and border.
  const inlineIdentity = c.zoom <= OVERVIEW_TIGHT_ZOOM && available <= 224;
  const headingMin = length.controlSize * layout;
  return {
    scale, stroke, inset, inlineIdentity, paddingX, paddingY: length.toolbarInset * layout,
    headingMin, action: Math.max(length.overviewControlMin, headingMin),
    icon: Math.max(length.overviewIconMin, length.overviewIcon * layout),
    identityGap: (inlineIdentity ? length.related : length.controlGap) * layout,
  };
}

function compactRule(id: string, key: 'paddingX' | 'paddingY' | 'headingMin' | 'action' | 'icon' | 'identityGap',
  label: Copy, formula: Copy, inputs?: DesignRule['inputs']) {
  return rule(id, 'compactLayout', 'compactInterior', label, formula, project('compact', c => compactGeometry(c)[key]), inputs);
}

/** Two equal, fixed-footprint Markdown nodes locked to a compact one-line name.
 * The measured composition has no actions, file identity or second line.
 * The browser snaps its border to the measured CSS layout increment before camera projection. */
export function markdownPairGeometry(axis: 'x' | 'y', c: RuleContext) {
  const pair = c.pair ?? { placement: 'auto', density: 'standard', direction: 'vertical' };
  const extent = axis === 'x' ? c.width : c.height;
  const autoStart = extent + layoutAxisGap(axis, pair);
  const nextStart = pair.placement === 'manual' ? (axis === 'x' ? pair.nextX : pair.nextY) ?? autoStart : autoStart;
  const { scale, stroke, paddingY, headingMin } = compactGeometry(c);
  const lineBox = Math.max(c.tokens.type.control.line, headingMin);
  const compactHeight = (2 * paddingY + lineBox) * scale + 2 * stroke;
  const savedGap = Math.abs(nextStart) - extent;
  const visibleGap = projectLength(Math.abs(nextStart) - (axis === 'x' ? c.width : compactHeight), c.zoom);
  return { nextStart, compactHeight, savedGap, projectedGap: projectLength(savedGap, c.zoom), visibleGap };
}

const screenType = wording('界面字级 × 界面密度；画布缩放时保持不变。', 'Interface type size × interface density, constant across canvas zoom.');
const screenLine = wording('字级 × 行高系数 × 界面密度。', 'Type size × line-height ratio × interface density.');
const screenLength = wording('逻辑尺寸 × 界面密度；画布缩放时保持不变。', 'Logical length × interface density, constant across canvas zoom.');
const summaryRule = wording('设 m = max(倍率, 0.32)。屏幕字号 = 字级 × 界面密度 × 倍率 × m 的（摘要指数 − 1）次方。',
  'Let m = max(zoom, 0.32). Screen size = type size × interface density × zoom × m raised to (summary exponent − 1).');
const nodeTypeRule = wording('屏幕字号 = 当前文字角色的逻辑字号 × 阅读倍率。', 'Screen font size = logical font size for this role × reading factor.');
const nodeLineRule = wording('屏幕行高 = 当前文字角色的逻辑行高 × 阅读倍率。', 'Screen line height = logical line height for this role × reading factor.');
function typographyRules(space: 'reading' | 'interface', roles: readonly TypeRole[]) {
  const reading = space === 'reading';
  return roles.flatMap(role => (['size', 'line'] as const).map(metric => {
    const line = metric === 'line';
    const suffix = role[0].toUpperCase() + role.slice(1);
    const id = reading && role === 'body' ? (line ? 'bodyLineHeight' : 'body') :
      (reading ? 'node' : 'interface') + suffix + (line ? 'Line' : '');
    const [zh, en] = typeRoles[role];
    const label = wording((reading ? '完整节点' : '界面') + zh + (line ? '行高' : '字号'),
      (reading ? 'Full node ' : 'Interface ') + en + (line ? ' line height' : ' size'));
    const formula = reading ? (line ? nodeLineRule : nodeTypeRule) : (line ? screenLine : screenType);
    return { ...rule(id, reading ? 'reading' : 'interfaceType', line ? 'lineHeight' : 'text', label, formula,
      project(space, c => c.tokens.type[role][metric])), typeMetric: { role, metric } };
  }));
}

function interfaceLength(family: 'toolbar' | 'rhythm' | 'corners' | 'collection', key: keyof DesignRuleTokens['length'], sample: RuleSample, zh: string, en: string) {
  return rule('interface-' + key, family, sample, wording(zh, en), screenLength, project('interface', c => c.tokens.length[key]));
}
function settingsGap(key: keyof DesignRuleTokens['settingsGap'], zh: string, en: string) {
  return rule('settings-' + key, 'settings', 'gap', wording(zh, en), screenLength, project('interface', c => c.tokens.settingsGap[key]));
}
function gridGap(key: keyof typeof canvasGrid, zh: string, en: string) {
  return rule('grid-' + key, 'coordinates', 'gap', wording(zh, en), wording('网格基础间距 × 画布倍率。', 'Grid gap × canvas zoom.'),
    project('canvas', () => canvasGrid[key]));
}

function portDimension(key: 'port' | 'overviewPort' | 'portRadius' | 'portHit' | 'overviewPortHit', sample: RuleSample, zh: string, en: string) {
  return rule(key, 'ports', sample, wording(zh, en),
    wording('端口的画布尺寸 × 画布倍率。', 'Port dimension in canvas units × canvas zoom.'),
    project('canvas', c => c.tokens.length[key]));
}

export const designRules: readonly DesignRule[] = [
  rule('nodeRowGap', 'clearance', 'rowGap', wording('上下两个简略 Markdown 节点的净空', 'Vertical gap between compact Markdown nodes'),
    wording('两个节点的上沿距离 × 倍率 − 简略 Markdown 节点的屏幕高度。A 位于原点，两者均锁定简略、名称单行且无按钮。负值表示重叠。',
      'Distance between top edges × zoom − the compact Markdown node’s screen height. A starts at the origin. Both nodes are locked to compact with a one-line name and no actions. A negative gap indicates overlap.'),
    c => markdownPairGeometry('y', c).visibleGap, 'size'),
  rule('nodeColumnGap', 'clearance', 'columnGap', wording('左右两个简略 Markdown 节点的净空', 'Horizontal gap between compact Markdown nodes'),
    wording('（两个左边缘之间的距离 − 节点宽度）× 画布倍率。A 位于原点，两个节点等宽。负值表示重叠。',
      'Distance between left edges minus the node width, multiplied by zoom. A starts at the origin and both nodes have the same width. A negative gap indicates overlap.'),
    c => markdownPairGeometry('x', c).visibleGap, 'width'),
  ...typographyRules('reading', ['body', 'title', 'control', 'meta']),
  rule('summary', 'overviewType', 'text', wording('摘要摘录字号', 'Summary excerpt'),
    summaryRule,
    project('summary', c => c.tokens.type.control.size)),
  rule('compact', 'overviewType', 'text', wording('简略名称字号', 'Compact name'),
    wording(
      '控件字号 × 界面密度 × min(1, 倍率 ÷ 0.22)。',
      'Control size × interface density × min(1, zoom ÷ 0.22).',
    ),
    project('compact', c => c.tokens.type.control.size)),
  compactRule('compactPaddingY', 'paddingY', wording('简略卡上下内边距', 'Compact card vertical padding'),
    wording('上、下各一侧的内边距 = 工具栏内距 × 留白系数，再换算为屏幕尺寸。留白系数从 11% 时的 ¼ 增至 44% 时的 1。',
      'Padding on each edge = toolbar inset × spacing factor, projected to the screen. The factor rises from ¼ at 11% zoom to 1 at 44%.')),
  compactRule('compactPaddingX', 'paddingX', wording('简略卡左右内边距', 'Compact card horizontal padding'),
    wording('每侧内边距 = 按节点逻辑宽度分档的内距 × 留白系数，再换算为屏幕尺寸。',
      'Padding on each edge = the inset step for the logical node width × spacing factor, projected to the screen.'), 'width'),
  compactRule('compactHeadingMin', 'headingMin', wording('简略标题栏最小高度', 'Compact heading minimum height'),
    wording('标线高度 = 标准控件尺寸 × 留白系数，再换算为屏幕尺寸。标题栏还须容纳文字行盒和操作按钮，实际高度可高于标线。',
      'The marker shows standard control size × spacing factor, projected to the screen. The title line box and action can make the actual heading taller.')),
  compactRule('compactActionSize', 'action', wording('简略操作按钮边长', 'Compact action button size'),
    wording('将标准控件尺寸乘以留白系数，与按钮最小边长取较大值，再换算为屏幕尺寸。',
      'Take the greater of the minimum button size and the standard control size × spacing factor, then project to the screen.')),
  compactRule('compactIconSize', 'icon', wording('简略操作图标边长', 'Compact action icon size'),
    wording('将图标基准边长乘以留白系数，与图标最小边长取较大值，再换算为屏幕尺寸。',
      'Take the greater of the minimum icon size and the base icon size × spacing factor, then project to the screen.')),
  compactRule('compactIdentityGap', 'identityGap', wording('简略文件类型与标题间距', 'Compact file type to heading gap'),
    wording('分行时取类型标签下方的间距。同排时取标签右侧的间距。两者分别采用控件间距与相关项间距，乘以留白系数后投影。窄卡在 32% 及以下可同排。',
      'Stacked labels use the control gap below the type. Inline labels use the related-item gap beside it. Both follow the spacing factor and screen projection. Narrow cards can switch to one row at 32% zoom or below.'), 'width'),
  rule('summaryTitle', 'overviewType', 'text', wording('摘要标题字号', 'Summary title'),
    summaryRule,
    project('summary', c => c.tokens.type.title.size)),
  rule('nodeActionSize', 'handles', 'size', wording('完整节点标准按钮尺寸', 'Full node standard button size'),
    wording(
      '按钮的屏幕边长 = 标准控件尺寸 × 阅读倍率。',
      'Screen button size = standard control size × reading factor.',
    ),
    project('reading', c => c.tokens.length.controlSize)),
  rule('width', 'shell', 'width', wording('节点屏幕宽度', 'Node width on screen'),
    wording(
      '保存宽度 × 画布倍率。',
      'Saved width × canvas zoom.',
    ),
    project('canvas', c => c.width), 'width'),
  rule('height', 'shell', 'height', wording('节点屏幕高度', 'Node height on screen'),
    wording(
      '固定高度 × 画布倍率。自动高度取决于内容排版。',
      'Fixed height × canvas zoom. Auto height depends on content layout.',
    ),
    project('canvas', c => c.height), 'height'),
  rule('outerRadius', 'shell', 'radius', wording('节点外圆角', 'Node outer radius'),
    wording(
      'min(节点圆角上限, 可见短边 × 6%) × 倍率。',
      'min(node radius limit, 6% of the shorter visible side) × zoom.',
    ),
    project('canvas', radius), 'size'),
  rule('innerRadius', 'shell', 'radius', wording('节点内圆角', 'Node inner radius'),
    wording(
      '外圆角减去外框线宽，最低为零，随画布投影。示例外框线宽为 1。',
      'Outer radius minus shell stroke, bounded at zero and projected onto the screen. Sample stroke: 1 canvas unit.',
    ),
    project('canvas', c => nodeInnerRadius(radius(c), 1, 1)), 'size'),
  rule('insetX', 'bodyInsets', 'insetX', wording('正文区水平内边距', 'Body horizontal padding'),
    wording(
      '示例使用完整阅读列。列宽 ≤ 256 时取 8，≤ 384 时取 12，更宽时取 16。分档内距乘阅读倍率得到屏幕内距。',
      'For a full reading column, use 8 at widths up to 256, 12 up to 384, then 16. Multiply that inset by the reading factor.',
    ),
    project('reading', logicalInset), 'width'),
  rule('insetY', 'bodyInsets', 'insetY', wording('垂直内边距与正文顶部偏移', 'Vertical padding & body top offset'),
    wording(
      '正文顶部偏移 = 上内边距 = 内容区内距 × 阅读倍率。',
      'Body top offset = top padding = surface inset × reading factor.',
    ),
    project('reading', c => c.tokens.length.surfaceInset)),
  {
    ...rule('contentX', 'bodyInsets', 'positionX', wording('正文列左侧对齐位置', 'Body column left alignment'),
      wording(
        '相对无输入栏节点的左外缘：1 单位边框的投影 + 水平内边距。',
        'From the left outer edge of a node without an input rail: projected 1-unit border + horizontal padding.',
      ),
      c => projectLength(1, c.zoom) + designRuleValue('insetX', c), 'width'),
    typographySource: 'reading',
  },
  rule('worldX', 'coordinates', 'positionX', wording('画布点的屏幕 X', 'Canvas point on screen: X'),
    wording(
      '平移 X + 画布 X × 倍率。示例位于 (24, 20)，平移为零。',
      'Pan X + world X × zoom. Sample point (24, 20), zero pan.',
    ),
    project('canvas', () => 24)),
  rule('worldY', 'coordinates', 'positionY', wording('画布点的屏幕 Y', 'Canvas point on screen: Y'),
    wording(
      '平移 Y + 画布 Y × 倍率。示例位于 (24, 20)，平移为零。',
      'Pan Y + world Y × zoom. Sample point (24, 20), zero pan.',
    ),
    project('canvas', () => 20)),
  gridGap('dots', '点阵间距', 'Dot grid spacing'),
  gridGap('fine', '细网格间距', 'Minor grid spacing'),
  gridGap('major', '粗网格间距', 'Major grid spacing'),
  rule('cornerHit', 'handles', 'hit', wording('节点角落命中范围', 'Node corner hit area'),
    wording(
      '角落区域在屏幕上最多占 16 px；极小节点为相邻侧边留出空间。',
      'Each corner spans up to 16 screen pixels and shrinks on very small nodes.',
    ),
    c => Math.min(SHAPE_CORNER_HIT, 7 + Math.min(c.width, c.height) * c.zoom * 0.24), 'size'),
  rule('handleHit', 'handles', 'hit', wording('节点侧边命中宽度', 'Node side hit width'),
    wording(
      '保持固定的屏幕命中宽度。',
      'Constant target width in screen pixels.',
    ),
    () => SHAPE_EDGE_HIT),
  rule('edgeStroke', 'edges', 'stroke', wording('选中连线的线宽', 'Selected edge stroke'),
    wording(
      '选中线宽 × 倍率，缩小到 32% 后保持线宽。',
      'Selected stroke × zoom, with a floor at 32%.',
    ),
    c => projectLength(SELECTED_EDGE_WIDTH * edgeStrokeScale(c.zoom), c.zoom)),
  rule('edgeHit', 'edges', 'hit', wording('连线命中宽度', 'Edge hit width'),
    wording(
      '默认命中带随画布缩放，屏幕宽度至少为 14 px。',
      'The default interaction path scales with the canvas and keeps a minimum screen width of 14 px.',
    ),
    c => projectLength(edgeHitWidth(c.zoom), c.zoom)),
  rule('edgeLabel', 'edges', 'text', wording('连线批注字号', 'Edge annotation'),
    wording(
      '控件字级随画布缩放，到 100% 封顶。',
      'Control size follows zoom up to 100%.',
    ),
    c => projectLength(c.tokens.type.control.size * edgeLabelScale(c.zoom), c.zoom)),
  rule('edgeOrder', 'edges', 'text', wording('合流序号字号', 'Merge order label'),
    wording(
      '元信息字级随画布缩放，从 60% 起保持屏幕字号。',
      'Metadata size scales with the canvas and stays constant from 60%.',
    ),
    c => projectLength(c.tokens.type.meta.size * edgeOrderScale(c.zoom), c.zoom)),
  rule('frameLabel', 'frames', 'text', wording('分区标题字号', 'Frame title'),
    wording(
      '按可用宽高限制标题补偿，再乘画布倍率。示例为空分区，标题组原始大小为 160 × 24。',
      'Scale the title to the available room, then apply canvas zoom. Sample: empty frame, 160 × 24 title group.',
    ),
    c => projectLength(c.tokens.type.control.size * frameHeaderScale(c.zoom, c.width, c.height, 160, 24), c.zoom), 'size'),
  portDimension('port', 'size', '完整节点端口宽度', 'Full node port width'),
  portDimension('overviewPort', 'size', '概览端口宽度', 'Overview port width'),
  portDimension('portRadius', 'radius', '端口圆角', 'Port radius'),
  portDimension('portHit', 'hit', '完整节点端口命中宽度', 'Full node port hit width'),
  portDimension('overviewPortHit', 'hit', '概览端口命中宽度', 'Overview port hit width'),
  rule('rulerGap', 'ruler', 'gap', wording('标尺中轴到节点的距离', 'Ruler axis offset'),
    wording(
      '节点右边缘到标尺中轴的画布距离 × 倍率。',
      'Canvas distance from the right card edge to the ruler axis × zoom.',
    ),
    project('canvas', () => rulerGeometry.axisOffset)),
  rule('rulerTick', 'ruler', 'width', wording('标尺刻度长度', 'Ruler tick length'),
    wording(
      '刻度的画布长度 × 倍率。章、节和高亮以中轴为中心，两侧等长。',
      'Canvas tick length × zoom. Each chapter, section or highlight tick extends equally on either side of the axis.',
    ),
    project('canvas', () => rulerGeometry.tickWidth)),
  rule('rulerThickness', 'ruler', 'stroke', wording('章、节刻度厚度', 'Chapter and section tick thickness'),
    wording('章和节的刻度厚度为 1 个画布单位，屏幕厚度随画布倍率变化。',
      'Chapter and section ticks are one canvas unit thick. Their screen thickness scales with zoom.'),
    project('canvas', () => rulerGeometry.tickHeight)),
  rule('rulerHighlightThickness', 'ruler', 'stroke', wording('高亮刻度厚度', 'Highlight tick thickness'),
    wording('高亮刻度与选中的续接上文连线等粗。100% 时为 2.5 px，32% 及以下保持 0.8 px。',
      'Highlights match the selected continuation stroke, measuring 2.5 px at 100% zoom and 0.8 px at or below 32%.'),
    project('canvas', c => c.resolve ? c.resolve('edgeStroke', c.zoom) / c.zoom : rulerGeometry.highlightHeight * edgeStrokeScale(c.zoom))),
  rule('rulerTrack', 'ruler', 'width', wording('标尺轴线宽度', 'Ruler track width'),
    wording('轴线宽 2 个画布单位，是章、节刻度厚度的两倍。', 'The track is two canvas units wide, twice the thickness of a chapter or section tick.'),
    project('canvas', () => rulerGeometry.trackWidth)),
  ...typographyRules('interface', Object.keys(typeRoles) as TypeRole[]),
  rule('interfacePageInset', 'settings', 'insetX', wording('当前设置页页边距', 'Current settings page margin'),
    wording(
      '读取当前页面内容列的实际左内边距，再乘界面密度。',
      'Current settings content inset × interface density.',
    ),
    project('interface', c => c.tokens.pageInset)),
  rule('baseline', 'rhythm', 'baseline', wording('同行文字基线差', 'Text baseline difference'),
    wording(
      '两种字级按同一基线对齐，目标基线差为零。',
      'Align both type roles on their first baseline. Target difference: zero.',
    ),
    () => 0),
  interfaceLength('toolbar', 'canvasInset', 'insetX', '工具栏距视口边缘', 'Toolbar viewport inset'),
  interfaceLength('toolbar', 'controlSize', 'size', '标准控件尺寸', 'Standard control size'),
  interfaceLength('toolbar', 'controlGap', 'gap', '相邻控件间距', 'Adjacent control gap'),
  interfaceLength('toolbar', 'toolbarInset', 'insetY', '工具栏内边距', 'Toolbar padding'),
  interfaceLength('rhythm', 'surfaceInset', 'insetX', '面板内容内边距', 'Panel content inset'),
  interfaceLength('rhythm', 'sectionGap', 'gap', '界面分组间距', 'Interface group gap'),
  interfaceLength('rhythm', 'related', 'gap', '相关元素间距', 'Related element gap'),
  interfaceLength('collection', 'collectionGroup', 'gap', '集合结果分区间距', 'Collection result group gap'),
  interfaceLength('collection', 'collectionHeading', 'gap', '集合标题到首项间距', 'Collection heading to first item'),
  interfaceLength('collection', 'collectionDetail', 'gap', '集合条目文字间距', 'Collection item text gap'),
  interfaceLength('corners', 'panelRadius', 'radius', '面板圆角', 'Panel radius'),
  interfaceLength('corners', 'toolbarRadius', 'radius', '工具栏圆角', 'Toolbar radius'),
  interfaceLength('corners', 'overlayRadius', 'radius', '浮层圆角', 'Overlay radius'),
  interfaceLength('corners', 'contentRadius', 'radius', '内容块圆角', 'Content radius'),
  interfaceLength('corners', 'tagRadius', 'radius', '标签圆角', 'Tag radius'),
  interfaceLength('corners', 'controlRadius', 'radius', '控件圆角', 'Control radius'),
  settingsGap('hint', '字段到说明的间距', 'Field to hint gap'),
  settingsGap('heading', '设置标题到首项的间距', 'Settings heading to first field'),
  settingsGap('row', '设置项行距', 'Settings row gap'),
  settingsGap('section', '设置分区间距', 'Settings section gap'),
];

const byId = new Map(designRules.map(item => [item.id, item]));
export function designRuleById(id: string): DesignRule {
  // Measured from the body region's own top edge, contentY is exactly its padding.
  const selected = byId.get(id === 'contentY' ? 'insetY' : id);
  if (!selected) throw new Error('Unknown design rule: ' + id);
  return selected;
}

export function designRuleValue(id: string, context: RuleContext) {
  return context.resolve?.(id, context.zoom) ?? designRuleById(id).evaluate(context);
}

/** Include both sides of inset changes so a line chart draws the step. Locate
 * thresholds through the live rule, including non-default reading exponents. */
export function designRuleKnots(selected: DesignRule, context: RuleContext): number[] {
  const points = new Set([.04, COMPACT_MIN_ZOOM, SUMMARY_MIN_ZOOM, EDGE_STROKE_MIN_ZOOM, EDGE_ORDER_MIN_ZOOM, 1, 2]);
  if (isEdgeRule(selected.id)) points.add(edgeRulePlateaus[selected.id].zoom);
  if (selected.sample === 'rowGap' || selected.sample === 'compactInterior') {
    points.add(OVERVIEW_LAYOUT_MIN_ZOOM);
    points.add(OVERVIEW_LAYOUT_FULL_ZOOM);
  }
  if (selected.id === 'compactActionSize' || selected.id === 'compactIconSize') {
    const { overviewControlMin, controlSize, overviewIconMin, overviewIcon } = context.tokens.length;
    points.add(OVERVIEW_LAYOUT_FULL_ZOOM * (selected.id === 'compactActionSize' ? overviewControlMin / controlSize : overviewIconMin / overviewIcon));
  }
  if (selected.sample === 'rowGap' || selected.id === 'compactIdentityGap') {
    points.add(OVERVIEW_LAYOUT_FULL_ZOOM * context.tokens.type.control.line / context.tokens.length.controlSize);
    const { borderStep, density } = context.tokens;
    for (let n = 2; n <= density / (borderStep * COMPACT_MIN_ZOOM); n++) {
      const threshold = density / (n * borderStep);
      points.add(threshold);
      points.add(threshold + .000001);
    }
  }
  function markSteps(at: (zoom: number) => number) {
    function split(left: number, right: number, low: number, high: number) {
      if (low === high) return;
      if (right - left < .000001) { points.add(left); points.add(right); return; }
      const mid = (left + right) / 2;
      const value = at(mid);
      split(left, mid, low, value);
      split(mid, right, value, high);
    }
    const intervals = [...points].sort((a, b) => a - b);
    intervals.slice(1).forEach((end, i) => split(intervals[i], end, at(intervals[i]), at(end)));
  }
  if (selected.id === 'insetX' || selected.id === 'contentX')
    markSteps(zoom => logicalInset({ ...context, zoom }));
  if (selected.id === 'compactPaddingX' || selected.id === 'compactIdentityGap')
    markSteps(zoom => compactGeometry({ ...context, zoom }).inset);
  if (selected.id === 'compactIdentityGap')
    markSteps(zoom => Number(compactGeometry({ ...context, zoom }).inlineIdentity));
  return [...points].sort((a, b) => a - b);
}
