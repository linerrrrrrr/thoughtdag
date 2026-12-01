import { canvasTypeScale, COMPACT_MIN_ZOOM, SUMMARY_MIN_ZOOM, type CanvasTypography } from './canvas-typography';
import {
  edgeHitWidth, edgeLabelScale, edgeOrderScale, edgeStrokeScale, nodeHorizontalInset, nodeInnerRadius,
  nodeOuterRadius, projectLength, resizeMarkSize, RESIZE_HIT_SIZE, SELECTED_EDGE_WIDTH,
  EDGE_ORDER_MIN_ZOOM, EDGE_STROKE_MIN_ZOOM,
} from './canvas-dimensions';
import { canvasGrid } from './canvas-grid';
import { frameHeaderScale } from './frame-sizing';
import { rulerGeometry } from './overview-ruler';
import { typeRoles, type DesignRuleTokens, type TypeRole } from './design-rule-tokens';

export { readDesignRuleTokens, type DesignRuleTokens } from './design-rule-tokens';

export type RuleSample = 'width' | 'height' | 'radius' | 'insetX' | 'insetY' | 'text' | 'lineHeight'
  | 'gap' | 'stroke' | 'handle' | 'hit' | 'positionX' | 'positionY' | 'size' | 'baseline';
export interface RuleContext {
  /** Camera scale (1 = 100%). Width and height use canvas coordinates. */
  zoom: number;
  width: number;
  height: number;
  settings: CanvasTypography;
  tokens: DesignRuleTokens;
}
export interface DesignRule {
  id: string;
  group: 'node' | 'world' | 'interaction' | 'interface' | 'settings' | 'collection';
  sample: RuleSample;
  inputs?: 'width' | 'size';
  label: { zh: string; en: string };
  formula: { zh: string; en: string };
  /** Final length in screen CSS pixels. */
  evaluate: (context: RuleContext) => number;
}

const wording = (zh: string, en: string) => ({ zh, en });
type Copy = ReturnType<typeof wording>;
function rule(id: string, group: DesignRule['group'], sample: RuleSample, label: Copy, formula: Copy,
  evaluate: DesignRule['evaluate'], inputs?: DesignRule['inputs']): DesignRule {
  return { id, group, sample, label, formula, evaluate, inputs };
}

function readingScale(c: RuleContext) {
  return canvasTypeScale(c.settings, c.zoom).conversation;
}
function readingPixels(length: number, c: RuleContext) {
  return projectLength(length * readingScale(c), c.zoom);
}
function logicalInset(c: RuleContext) {
  const t = c.tokens.length;
  return nodeHorizontalInset(c.width / readingScale(c), t.toolbarInset, t.controlGap, t.surfaceInset);
}
function radius(c: RuleContext) {
  return nodeOuterRadius(Math.min(c.width, c.height), c.tokens.length.nodeRadius);
}
function overview(c: RuleContext, role: TypeRole, compact = false) {
  const s = canvasTypeScale(c.settings, c.zoom);
  const scale = compact ? s.compactCompensation : s.summaryCompensation * s.summary;
  return projectLength(c.tokens.type[role].size * c.tokens.density * scale, c.zoom);
}

const screenType = wording('界面字级 × 界面密度；画布缩放时保持不变。', 'Interface type size × interface density, constant across canvas zoom.');
const screenLine = wording('字级 × 行高系数 × 界面密度。', 'Type size × line-height ratio × interface density.');
const screenLength = wording('逻辑尺寸 × 界面密度；画布缩放时保持不变。', 'Logical length × interface density, constant across canvas zoom.');
const summaryRule = wording('设 m = max(倍率, 0.32)。屏幕字号 = 字级 × 界面密度 × 倍率 × m 的（摘要指数 − 1）次方。',
  'Let m = max(zoom, 0.32). Screen size = type size × interface density × zoom × m raised to (summary exponent − 1).');
const nodeTypeRule = wording('节点内的语义字号 × 阅读缩放 × 画布倍率。', 'Node type size × reading scale × canvas zoom.');
const nodeLineRule = wording('节点内的逻辑行高 × 阅读缩放 × 画布倍率。', 'Node line height × reading scale × canvas zoom.');
const roles = Object.keys(typeRoles) as TypeRole[];
const screenRoles = roles.flatMap(role => {
  const [zh, en] = typeRoles[role];
  const suffix = role[0].toUpperCase() + role.slice(1);
  return [
    rule('interface' + suffix, 'interface', 'text', wording('界面' + zh + '字号', 'Interface ' + en + ' size'),
      screenType, c => c.tokens.type[role].size * c.tokens.density),
    rule('interface' + suffix + 'Line', 'interface', 'lineHeight', wording('界面' + zh + '行高', 'Interface ' + en + ' line height'),
      screenLine, c => c.tokens.type[role].line * c.tokens.density),
  ];
});

const nodeRoles = (['title', 'control', 'meta'] as const).flatMap(role => {
  const [zh, en] = typeRoles[role];
  const id = 'node' + role[0].toUpperCase() + role.slice(1);
  return [
    rule(id, 'node', 'text', wording('完整节点' + zh + '字号', 'Full node ' + en + ' size'),
      nodeTypeRule, c => readingPixels(c.tokens.type[role].size, c)),
    rule(id + 'Line', 'node', 'lineHeight', wording('完整节点' + zh + '行高', 'Full node ' + en + ' line height'),
      nodeLineRule, c => readingPixels(c.tokens.type[role].line, c)),
  ];
});

function interfaceLength(key: keyof DesignRuleTokens['length'], sample: RuleSample, zh: string, en: string, group: 'interface' | 'collection' = 'interface') {
  return rule('interface-' + key, group, sample, wording(zh, en), screenLength, c => c.tokens.length[key] * c.tokens.density);
}
function settingsGap(key: keyof DesignRuleTokens['settingsGap'], zh: string, en: string) {
  return rule('settings-' + key, 'settings', 'gap', wording(zh, en), screenLength, c => c.tokens.settingsGap[key] * c.tokens.density);
}
function gridGap(key: keyof typeof canvasGrid, zh: string, en: string) {
  return rule('grid-' + key, 'world', 'gap', wording(zh, en), wording('网格基础间距 × 画布倍率。', 'Grid gap × canvas zoom.'),
    c => projectLength(canvasGrid[key], c.zoom));
}

function portDimension(key: 'port' | 'overviewPort' | 'portRadius' | 'portHit' | 'overviewPortHit', sample: RuleSample, zh: string, en: string) {
  return rule(key, 'interaction', sample, wording(zh, en),
    wording('端口的画布尺寸 × 画布倍率。', 'Port dimension in canvas units × canvas zoom.'),
    c => projectLength(c.tokens.length[key], c.zoom));
}

export const designRules: readonly DesignRule[] = [
  rule('body', 'node', 'text', wording('完整正文字号', 'Full body text'),
    wording(
      '正文基准字号 × min(倍率, 1) 的正文指数次方，随浏览器根字号换算。',
      'Base body size × min(zoom, 1) raised to the body exponent, adjusted for root font size.',
    ),
    c => readingPixels(c.tokens.type.body.size, c)),
  rule('summary', 'node', 'text', wording('摘要摘录字号', 'Summary excerpt'),
    summaryRule,
    c => overview(c, 'control')),
  rule('compact', 'node', 'text', wording('简略名称字号', 'Compact name'),
    wording(
      '控件字号 × 界面密度 × min(1, 倍率 ÷ 0.22)。',
      'Control size × interface density × min(1, zoom ÷ 0.22).',
    ),
    c => overview(c, 'control', true)),
  rule('summaryTitle', 'node', 'text', wording('摘要标题字号', 'Summary title'),
    summaryRule,
    c => overview(c, 'title')),
  rule('bodyLineHeight', 'node', 'lineHeight', wording('完整正文行高', 'Full body line height'),
    nodeLineRule,
    c => readingPixels(c.tokens.type.body.line, c)),
  ...nodeRoles,
  rule('nodeActionSize', 'node', 'size', wording('完整节点标准按钮尺寸', 'Full node standard button size'),
    wording(
      '标准控件尺寸 × 阅读缩放 × 画布倍率。',
      'Standard control size × reading scale × canvas zoom.',
    ),
    c => readingPixels(c.tokens.length.controlSize, c)),
  rule('width', 'node', 'width', wording('节点屏幕宽度', 'Node width on screen'),
    wording(
      '保存宽度 × 画布倍率。',
      'Saved width × canvas zoom.',
    ),
    c => projectLength(c.width, c.zoom), 'width'),
  rule('height', 'node', 'height', wording('节点屏幕高度', 'Node height on screen'),
    wording(
      '固定高度 × 画布倍率。自动高度取决于内容排版。',
      'Fixed height × canvas zoom. Auto height depends on content layout.',
    ),
    c => projectLength(c.height, c.zoom), 'size'),
  rule('outerRadius', 'node', 'radius', wording('节点外圆角', 'Node outer radius'),
    wording(
      'min(节点圆角上限, 可见短边 × 6%) × 倍率。',
      'min(node radius limit, 6% of the shorter visible side) × zoom.',
    ),
    c => projectLength(radius(c), c.zoom), 'size'),
  rule('innerRadius', 'node', 'radius', wording('节点内圆角', 'Node inner radius'),
    wording(
      '外圆角减去外框线宽，最低为零，随画布投影。示例外框线宽为 1。',
      'Outer radius minus shell stroke, bounded at zero and projected onto the screen. Sample stroke: 1 canvas unit.',
    ),
    c => readingPixels(nodeInnerRadius(radius(c), 1, readingScale(c)), c), 'size'),
  rule('insetX', 'node', 'insetX', wording('正文区水平内边距', 'Body horizontal padding'),
    wording(
      '阅读列宽 ≤ 256 时取 8，≤ 384 时取 12，更宽时取 16。屏幕内边距再乘阅读缩放和画布倍率。示例使用无输入栏的完整列。',
      'Use 8 at a reading width up to 256, 12 up to 384, then 16. Multiply by reading scale and zoom. The sample uses a full column without an input rail.',
    ),
    c => readingPixels(logicalInset(c), c), 'width'),
  rule('insetY', 'node', 'insetY', wording('正文区垂直内边距', 'Body vertical padding'),
    wording(
      '内容区内边距 × 阅读缩放 × 画布倍率。',
      'Surface inset × reading scale × canvas zoom.',
    ),
    c => readingPixels(c.tokens.length.surfaceInset, c)),
  rule('contentX', 'node', 'positionX', wording('正文列左侧对齐位置', 'Body column left alignment'),
    wording(
      '相对无输入栏节点的左外缘：1 单位边框的投影 + 水平内边距。',
      'From the left outer edge of a node without an input rail: projected 1-unit border + horizontal padding.',
    ),
    c => projectLength(1, c.zoom) + readingPixels(logicalInset(c), c), 'width'),
  rule('contentY', 'node', 'positionY', wording('正文区顶部对齐位置', 'Body content top offset'),
    wording(
      '相对正文区自身上沿：垂直内边距的屏幕投影。',
      'From the top of the body region: its vertical padding projected onto the screen.',
    ),
    c => readingPixels(c.tokens.length.surfaceInset, c)),
  rule('worldX', 'world', 'positionX', wording('画布点的屏幕 X', 'Canvas point on screen: X'),
    wording(
      '平移 X + 画布 X × 倍率。示例位于 (24, 20)，平移为零。',
      'Pan X + world X × zoom. Sample point (24, 20), zero pan.',
    ),
    c => projectLength(24, c.zoom)),
  rule('worldY', 'world', 'positionY', wording('画布点的屏幕 Y', 'Canvas point on screen: Y'),
    wording(
      '平移 Y + 画布 Y × 倍率。示例位于 (24, 20)，平移为零。',
      'Pan Y + world Y × zoom. Sample point (24, 20), zero pan.',
    ),
    c => projectLength(20, c.zoom)),
  gridGap('dots', '点阵间距', 'Dot grid spacing'),
  gridGap('fine', '细网格间距', 'Minor grid spacing'),
  gridGap('major', '粗网格间距', 'Major grid spacing'),
  rule('handleMark', 'interaction', 'handle', wording('尺寸手柄可见长度', 'Visible resize grip'),
    wording(
      '14 × 画布倍率，屏幕长度限制在 12 至 16 px。',
      '14 × canvas zoom, bounded to 12–16 screen px.',
    ),
    c => resizeMarkSize(c.zoom)),
  rule('handleHit', 'interaction', 'hit', wording('尺寸手柄命中宽度', 'Resize grip hit width'),
    wording(
      '保持固定的屏幕命中宽度。',
      'Constant target width in screen pixels.',
    ),
    () => RESIZE_HIT_SIZE),
  rule('edgeStroke', 'interaction', 'stroke', wording('选中连线的线宽', 'Selected edge stroke'),
    wording(
      '选中线宽 × 倍率，缩小到 32% 后保持线宽。',
      'Selected stroke × zoom, with a floor at 32%.',
    ),
    c => projectLength(SELECTED_EDGE_WIDTH * edgeStrokeScale(c.zoom), c.zoom)),
  rule('edgeHit', 'interaction', 'hit', wording('连线命中宽度', 'Edge hit width'),
    wording(
      '默认命中带随画布缩放，屏幕宽度至少为 14 px。',
      'The default interaction path scales with the canvas and keeps a minimum screen width of 14 px.',
    ),
    c => projectLength(edgeHitWidth(c.zoom), c.zoom)),
  rule('edgeLabel', 'interaction', 'text', wording('连线批注字号', 'Edge annotation'),
    wording(
      '控件字级随画布缩放，到 100% 封顶。',
      'Control size follows zoom up to 100%.',
    ),
    c => projectLength(c.tokens.type.control.size * edgeLabelScale(c.zoom), c.zoom)),
  rule('edgeOrder', 'interaction', 'text', wording('合流序号字号', 'Merge order label'),
    wording(
      '元信息字级随画布缩放，从 60% 起保持屏幕字号。',
      'Metadata size scales with the canvas and stays constant from 60%.',
    ),
    c => projectLength(c.tokens.type.meta.size * edgeOrderScale(c.zoom), c.zoom)),
  rule('frameLabel', 'interaction', 'text', wording('分区标题字号', 'Frame title'),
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
  rule('rulerGap', 'interaction', 'gap', wording('标尺到节点的间距', 'Ruler offset'),
    wording(
      '标尺到节点外缘的画布距离 × 倍率。',
      'Canvas distance to the outer edge × zoom.',
    ),
    c => projectLength(rulerGeometry.gap, c.zoom)),
  rule('rulerTick', 'interaction', 'width', wording('高亮标尺刻度宽度', 'Highlight ruler tick width'),
    wording(
      '刻度的画布宽度 × 倍率。',
      'Canvas tick width × zoom.',
    ),
    c => projectLength(rulerGeometry.tickWidth, c.zoom)),
  ...screenRoles,
  rule('interfacePageInset', 'settings', 'insetX', wording('当前设置页页边距', 'Current settings page margin'),
    wording(
      '读取当前页面内容列的实际左内边距，再乘界面密度。',
      'Current settings content inset × interface density.',
    ),
    c => c.tokens.pageInset * c.tokens.density),
  rule('baseline', 'interface', 'baseline', wording('同行文字基线差', 'Text baseline difference'),
    wording(
      '两种字级按同一基线对齐，目标基线差为零。',
      'Align both type roles on their first baseline. Target difference: zero.',
    ),
    () => 0),
  interfaceLength('canvasInset', 'insetX', '工具栏距视口边缘', 'Toolbar viewport inset'),
  interfaceLength('controlSize', 'size', '标准控件尺寸', 'Standard control size'),
  interfaceLength('controlGap', 'gap', '相邻控件间距', 'Adjacent control gap'),
  interfaceLength('toolbarInset', 'insetY', '工具栏内边距', 'Toolbar padding'),
  interfaceLength('surfaceInset', 'insetX', '面板内容内边距', 'Panel content inset'),
  interfaceLength('sectionGap', 'gap', '界面分组间距', 'Interface group gap'),
  interfaceLength('related', 'gap', '相关元素间距', 'Related element gap'),
  interfaceLength('collectionGroup', 'gap', '集合结果分区间距', 'Collection result group gap', 'collection'),
  interfaceLength('collectionHeading', 'gap', '集合标题到首项间距', 'Collection heading to first item', 'collection'),
  interfaceLength('collectionDetail', 'gap', '集合条目文字间距', 'Collection item text gap', 'collection'),
  interfaceLength('panelRadius', 'radius', '面板圆角', 'Panel radius'),
  interfaceLength('toolbarRadius', 'radius', '工具栏圆角', 'Toolbar radius'),
  interfaceLength('overlayRadius', 'radius', '浮层圆角', 'Overlay radius'),
  interfaceLength('contentRadius', 'radius', '内容块圆角', 'Content radius'),
  interfaceLength('tagRadius', 'radius', '标签圆角', 'Tag radius'),
  interfaceLength('controlRadius', 'radius', '控件圆角', 'Control radius'),
  settingsGap('hint', '字段到说明的间距', 'Field to hint gap'),
  settingsGap('heading', '设置标题到首项的间距', 'Settings heading to first field'),
  settingsGap('row', '设置项行距', 'Settings row gap'),
  settingsGap('section', '设置分区间距', 'Settings section gap'),
];

const byId = new Map(designRules.map(item => [item.id, item]));
export function designRuleValue(id: string, context: RuleContext) {
  const selected = byId.get(id);
  if (!selected) throw new Error('Unknown design rule: ' + id);
  return selected.evaluate(context);
}

/** Include both sides of inset changes so a line chart draws the step. Locate
 * thresholds through the live rule, including non-default reading exponents. */
export function designRuleKnots(selected: DesignRule, context: RuleContext): number[] {
  const points = new Set([.04, COMPACT_MIN_ZOOM, SUMMARY_MIN_ZOOM, EDGE_STROKE_MIN_ZOOM, EDGE_ORDER_MIN_ZOOM, 1, 2]);
  if (selected.id === 'insetX' || selected.id === 'contentX') {
    function split(left: number, right: number, low: number, high: number) {
      if (low === high) return;
      if (right - left < .000001) { points.add(left); points.add(right); return; }
      const mid = (left + right) / 2;
      const value = logicalInset({ ...context, zoom: mid });
      split(left, mid, low, value);
      split(mid, right, value, high);
    }
    split(.04, 2, logicalInset({ ...context, zoom: .04 }), logicalInset({ ...context, zoom: 2 }));
  }
  return [...points].sort((a, b) => a - b);
}
