import { designRules } from './design-rule-catalog';

/** A preview is a semantic specimen, never a fallback selected by a label or CSS suffix. */
export type PropertyPreviewKind = PropertyPreviewDescriptor['kind'];

export type PropertyPreviewDescriptor =
  | { kind: 'shell'; part: 'width' | 'height' | 'outer' | 'inner' }
  | { kind: 'bodyInsets'; part: 'paddingX' | 'paddingY' | 'contentX' }
  | { kind: 'reading'; part: 'body' | 'title' | 'control' | 'meta' }
  | { kind: 'overview'; part: 'summary' | 'compact' | 'title' }
  | { kind: 'handles'; part: 'action' | 'corner' | 'side' }
  | { kind: 'compact'; part: 'paddingY' | 'paddingX' | 'heading' | 'action' | 'icon' | 'identity' }
  | { kind: 'clearance'; part: 'x' | 'y' }
  | { kind: 'coordinates'; part: 'x' | 'y' | 'dots' | 'fine' | 'major' }
  | { kind: 'edges'; part: 'stroke' | 'hit' | 'label' | 'order' }
  | { kind: 'frame'; part: 'label' }
  | { kind: 'ports'; part: 'full' | 'overview' | 'radius' | 'fullHit' | 'overviewHit' }
  | { kind: 'ruler'; part: 'gap' | 'tick' | 'thickness' | 'highlight' | 'track' }
  | { kind: 'interface'; part: 'type' | 'baseline' | 'pageInset' | 'canvasInset' | 'control' | 'controlGap'
    | 'toolbarInset' | 'surfaceInset' | 'sectionGap' | 'related' | 'collectionGroup' | 'collectionHeading'
    | 'collectionDetail' | 'panelRadius' | 'toolbarRadius' | 'overlayRadius' | 'contentRadius' | 'tagRadius'
    | 'controlRadius' | 'hint' | 'headingGap' | 'rowGap' | 'settingsSection' };

export function rejectPropertyPreview(value: never): never {
  throw new Error('Unimplemented property preview: ' + JSON.stringify(value));
}

export const propertyPreviewDescriptors = {
  nodeRowGap: { kind: 'clearance', part: 'y' },
  nodeColumnGap: { kind: 'clearance', part: 'x' },
  body: { kind: 'reading', part: 'body' },
  bodyLineHeight: { kind: 'reading', part: 'body' },
  nodeTitle: { kind: 'reading', part: 'title' },
  nodeTitleLine: { kind: 'reading', part: 'title' },
  nodeControl: { kind: 'reading', part: 'control' },
  nodeControlLine: { kind: 'reading', part: 'control' },
  nodeMeta: { kind: 'reading', part: 'meta' },
  nodeMetaLine: { kind: 'reading', part: 'meta' },
  summary: { kind: 'overview', part: 'summary' },
  compact: { kind: 'overview', part: 'compact' },
  summaryTitle: { kind: 'overview', part: 'title' },
  compactPaddingY: { kind: 'compact', part: 'paddingY' },
  compactPaddingX: { kind: 'compact', part: 'paddingX' },
  compactHeadingMin: { kind: 'compact', part: 'heading' },
  compactActionSize: { kind: 'compact', part: 'action' },
  compactIconSize: { kind: 'compact', part: 'icon' },
  compactIdentityGap: { kind: 'compact', part: 'identity' },
  nodeActionSize: { kind: 'handles', part: 'action' },
  cornerHit: { kind: 'handles', part: 'corner' },
  handleHit: { kind: 'handles', part: 'side' },
  width: { kind: 'shell', part: 'width' },
  height: { kind: 'shell', part: 'height' },
  outerRadius: { kind: 'shell', part: 'outer' },
  innerRadius: { kind: 'shell', part: 'inner' },
  insetX: { kind: 'bodyInsets', part: 'paddingX' },
  insetY: { kind: 'bodyInsets', part: 'paddingY' },
  contentX: { kind: 'bodyInsets', part: 'contentX' },
  worldX: { kind: 'coordinates', part: 'x' },
  worldY: { kind: 'coordinates', part: 'y' },
  'grid-dots': { kind: 'coordinates', part: 'dots' },
  'grid-fine': { kind: 'coordinates', part: 'fine' },
  'grid-major': { kind: 'coordinates', part: 'major' },
  edgeStroke: { kind: 'edges', part: 'stroke' },
  edgeHit: { kind: 'edges', part: 'hit' },
  edgeLabel: { kind: 'edges', part: 'label' },
  edgeOrder: { kind: 'edges', part: 'order' },
  frameLabel: { kind: 'frame', part: 'label' },
  port: { kind: 'ports', part: 'full' },
  overviewPort: { kind: 'ports', part: 'overview' },
  portRadius: { kind: 'ports', part: 'radius' },
  portHit: { kind: 'ports', part: 'fullHit' },
  overviewPortHit: { kind: 'ports', part: 'overviewHit' },
  rulerGap: { kind: 'ruler', part: 'gap' },
  rulerTick: { kind: 'ruler', part: 'tick' },
  rulerThickness: { kind: 'ruler', part: 'thickness' },
  rulerHighlightThickness: { kind: 'ruler', part: 'highlight' },
  rulerTrack: { kind: 'ruler', part: 'track' },
  interfaceBody: { kind: 'interface', part: 'type' },
  interfaceBodyLine: { kind: 'interface', part: 'type' },
  interfaceControl: { kind: 'interface', part: 'type' },
  interfaceControlLine: { kind: 'interface', part: 'type' },
  interfaceMeta: { kind: 'interface', part: 'type' },
  interfaceMetaLine: { kind: 'interface', part: 'type' },
  interfaceTitle: { kind: 'interface', part: 'type' },
  interfaceTitleLine: { kind: 'interface', part: 'type' },
  interfaceHeading: { kind: 'interface', part: 'type' },
  interfaceHeadingLine: { kind: 'interface', part: 'type' },
  interfaceSection: { kind: 'interface', part: 'type' },
  interfaceSectionLine: { kind: 'interface', part: 'type' },
  interfacePage: { kind: 'interface', part: 'type' },
  interfacePageLine: { kind: 'interface', part: 'type' },
  interfacePageInset: { kind: 'interface', part: 'pageInset' },
  baseline: { kind: 'interface', part: 'baseline' },
  'interface-canvasInset': { kind: 'interface', part: 'canvasInset' },
  'interface-controlSize': { kind: 'interface', part: 'control' },
  'interface-controlGap': { kind: 'interface', part: 'controlGap' },
  'interface-toolbarInset': { kind: 'interface', part: 'toolbarInset' },
  'interface-surfaceInset': { kind: 'interface', part: 'surfaceInset' },
  'interface-sectionGap': { kind: 'interface', part: 'sectionGap' },
  'interface-related': { kind: 'interface', part: 'related' },
  'interface-collectionGroup': { kind: 'interface', part: 'collectionGroup' },
  'interface-collectionHeading': { kind: 'interface', part: 'collectionHeading' },
  'interface-collectionDetail': { kind: 'interface', part: 'collectionDetail' },
  'interface-panelRadius': { kind: 'interface', part: 'panelRadius' },
  'interface-toolbarRadius': { kind: 'interface', part: 'toolbarRadius' },
  'interface-overlayRadius': { kind: 'interface', part: 'overlayRadius' },
  'interface-contentRadius': { kind: 'interface', part: 'contentRadius' },
  'interface-tagRadius': { kind: 'interface', part: 'tagRadius' },
  'interface-controlRadius': { kind: 'interface', part: 'controlRadius' },
  'settings-hint': { kind: 'interface', part: 'hint' },
  'settings-heading': { kind: 'interface', part: 'headingGap' },
  'settings-row': { kind: 'interface', part: 'rowGap' },
  'settings-section': { kind: 'interface', part: 'settingsSection' },
} as const satisfies Readonly<Record<string, PropertyPreviewDescriptor>>;

export function propertyPreviewDescriptor(id: string): PropertyPreviewDescriptor {
  if (!Object.hasOwn(propertyPreviewDescriptors, id)) throw new Error('Missing property preview: ' + id);
  return propertyPreviewDescriptors[id as keyof typeof propertyPreviewDescriptors];
}

/** Adding or removing a catalog item must change its semantic preview in the same change. */
export function assertPropertyPreviewCoverage(ids: readonly string[]): void {
  const catalog = new Set(ids);
  const previews = Object.keys(propertyPreviewDescriptors);
  const missing = ids.filter(id => !Object.hasOwn(propertyPreviewDescriptors, id));
  const stale = previews.filter(id => !catalog.has(id));
  if (missing.length || stale.length || catalog.size !== ids.length) {
    throw new Error(`Property preview coverage: missing [${missing}], stale [${stale}], duplicate catalog IDs ${ids.length - catalog.size}`);
  }
}

assertPropertyPreviewCoverage(designRules.map(rule => rule.id));

export function fitPropertyPreview(width: number, height: number, area: { width: number; height: number }, magnification = 1) {
  if (!area.width || !area.height) return 1;
  return Math.max(.001, Math.min(magnification, Math.max(1, area.width - 48) / Math.max(1, width),
    Math.max(1, area.height - 52) / Math.max(1, height)));
}
