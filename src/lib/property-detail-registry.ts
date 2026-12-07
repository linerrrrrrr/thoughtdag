import { designRules, type DesignRule } from './design-rule-catalog';
import { editableFunctionIds } from './function-profiles';
import { assertPropertyPreviewCoverage, propertyPreviewDescriptor } from './property-preview-model';

export type PropertyDetailCapability =
  | { kind: 'source' }
  | { kind: 'derived'; sourceId: string }
  | { kind: 'rule' };

/** Editing permissions describe behavior, never an alternative page template. */
export function propertyDetailCapabilities(rule: DesignRule): PropertyDetailCapability {
  if (editableFunctionIds.has(rule.id)) return { kind: 'source' };
  const sourceId = rule.typographySource === 'reading' ? 'body'
    : rule.typographySource === 'summary' ? 'summary'
    : rule.projection?.space === 'compact' || rule.id === 'nodeRowGap' ? 'compact'
    : rule.id === 'rulerHighlightThickness' ? 'edgeStroke' : undefined;
  return sourceId ? { kind: 'derived', sourceId } : { kind: 'rule' };
}

// Adding a catalog rule requires a deliberate preview choice. There is no fallback.
assertPropertyPreviewCoverage(designRules.map(rule => rule.id));

export const propertyDetailRegistry = designRules.map(rule => ({
  id: rule.id,
  family: rule.family,
  capability: propertyDetailCapabilities(rule),
  preview: propertyPreviewDescriptor(rule.id),
  inputs: rule.inputs,
  pairAxis: rule.sample === 'rowGap' ? 'y' as const : rule.sample === 'columnGap' ? 'x' as const : undefined,
}));

const entries = new Map(propertyDetailRegistry.map(entry => [entry.id, entry]));
export function propertyDetailById(id: string) {
  const entry = entries.get(id);
  if (!entry) throw new Error(`Unknown property detail: ${id}`);
  return entry;
}
