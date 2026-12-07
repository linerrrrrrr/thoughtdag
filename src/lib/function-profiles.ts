import { COMPACT_MIN_ZOOM } from './canvas-typography.ts';
import type { FunctionDefinition, FunctionRuleProfile } from './function-editor-model.ts';
import type { CanvasFunctionDocument } from './function-preferences.ts';

export const editableFunctionIds = new Set(['body', 'summary', 'compact', 'edgeStroke', 'edgeHit', 'edgeLabel', 'edgeOrder']);

export interface ProfileTokens {
  bodySize: number;
  controlSize: number;
  metaSize: number;
  density: number;
  selectedStroke: number;
  edgeStrokeMinZoom: number;
  edgeHitBase: number;
  edgeHitMinimum: number;
  edgeOrderMinZoom: number;
  summaryMinZoom: number;
}

/** These inputs must be measured/imported from existing project tokens and geometry constants. */
export function createFunctionProfiles(tokens: ProfileTokens): Record<string, FunctionRuleProfile> {
  for (const value of Object.values(tokens)) if (!(value > 0 && Number.isFinite(value))) throw new Error('Profile tokens must be finite and positive.');
  const profile = (id: string, defaultDefinition: FunctionDefinition, baseMax: number, yMax: number, minOutput = 0): FunctionRuleProfile => ({
    id, defaultDefinition, minZoom: .04, maxZoom: 2, minOutput, maxOutput: 10_000,
    baseRange: { min: minOutput > 0 ? .1 : 0, max: baseMax, step: .1 },
    thresholdRange: { min: .04, max: 1, step: .01 },
    exponentRange: { min: 0, max: 1, step: .05 }, defaultYAxis: { min: 0, max: yMax },
  });
  const body = profile('body', { kind: 'body', base: tokens.bodySize, exponent: 1 }, 48, tokens.bodySize * 1.5, 1e-6);
  body.baseRange = { min: tokens.bodySize * 12 / 16, max: tokens.bodySize * 24 / 16, step: tokens.bodySize / 16 };
  const overviewSize = tokens.controlSize * tokens.density;
  const summary = profile('summary', { kind: 'summary', base: overviewSize, exponent: 0, threshold: tokens.summaryMinZoom },
    48, overviewSize * 2, 1e-6);
  const compact = profile('compact', { kind: 'ceiling', cap: overviewSize, threshold: COMPACT_MIN_ZOOM },
    48, overviewSize * 2, 1e-6);
  const edgeStroke = profile('edgeStroke', { kind: 'floor', base: tokens.selectedStroke, threshold: tokens.edgeStrokeMinZoom }, 16, 6);
  const edgeHit = profile('edgeHit', { kind: 'floor', base: tokens.edgeHitBase, threshold: tokens.edgeHitMinimum / tokens.edgeHitBase }, 80, 44);
  edgeHit.baseRange.step = 1;
  const edgeLabel = profile('edgeLabel', { kind: 'ceiling', cap: tokens.controlSize, threshold: 1 }, 48, 20);
  const edgeOrder = profile('edgeOrder', { kind: 'ceiling', cap: tokens.metaSize, threshold: tokens.edgeOrderMinZoom }, 48, 16);
  return { body, summary, compact, edgeStroke, edgeHit, edgeLabel, edgeOrder };
}

/** Preserve legacy custom type values on first open; reset still points at factory defaults. */
export function appliedFunctionForProfile(profile: FunctionRuleProfile, document: CanvasFunctionDocument): FunctionDefinition | null {
  const override = document.overrides[profile.id];
  if (override) return structuredClone(override);
  const legacy = document.settings;
  if (profile.id === 'body' && profile.defaultDefinition.kind === 'body' && (legacy.bodySize !== 16 || legacy.bodyExponent !== 1)) {
    return { kind: 'body', base: profile.defaultDefinition.base * legacy.bodySize / 16, exponent: legacy.bodyExponent };
  }
  if (profile.id === 'summary' && profile.defaultDefinition.kind === 'summary' && legacy.summaryExponent !== 0) {
    return { ...profile.defaultDefinition, exponent: legacy.summaryExponent };
  }
  return null;
}
