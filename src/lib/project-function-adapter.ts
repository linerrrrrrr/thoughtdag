import { createFunctionProfiles } from './function-profiles.ts';
import type { ProfileTokens } from './function-profiles.ts';
import type { CanvasFunctionDocument } from './function-preferences.ts';
import { createScreenFunctionResolver } from './function-runtime.ts';

interface Metric { size: number; line: number }
/** Structural subset of DesignRuleTokens; pass the existing measured object directly. */
export interface ProjectFunctionTokens {
  density: number;
  type: Record<'body' | 'control' | 'meta', Metric>;
}
type ResolveFunction = (id: string, zoom: number) => number;
export interface ProjectFunctionAdapterOptions {
  document: CanvasFunctionDocument;
  tokens: ProjectFunctionTokens;
  geometry: Omit<ProfileTokens, 'bodySize' | 'controlSize' | 'metaSize' | 'density'>;
  defaultValue: (id: string, zoom: number, resolve?: ResolveFunction) => number;
  preview?: { id: string; zoom: number; value: number };
  onInvalid?: (id: string, zoom: number, reason: string) => void;
}

/**
 * Only source rules own overrides. Dependent rules run the catalog's geometry
 * against the same source resolver as the selected rule.
 */
export function createProjectFunctionAdapter(options: ProjectFunctionAdapterOptions) {
  const { tokens, document, preview } = options;
  const profiles = createFunctionProfiles({ ...options.geometry, bodySize: tokens.type.body.size,
    controlSize: tokens.type.control.size, metaSize: tokens.type.meta.size, density: tokens.density });
  const resolveSource = createScreenFunctionResolver({
    document, onInvalid: options.onInvalid,
    bounds: id => profiles[id],
    defaults: options.defaultValue,
  });
  const resolve: ResolveFunction = (id, zoom) => {
    if (preview?.id === id && preview.zoom === zoom) return preview.value;
    return Object.hasOwn(profiles, id) ? resolveSource(id, zoom) : options.defaultValue(id, zoom, resolve);
  };
  return { profiles, resolve };
}
