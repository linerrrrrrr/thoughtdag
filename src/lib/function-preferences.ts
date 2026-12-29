import { compileDefinition, functionSource } from './function-editor-model.ts';
import type { FunctionDefinition } from './function-editor-model.ts';

import { DEFAULT_CANVAS_TYPOGRAPHY, normalizeCanvasTypography, type CanvasTypography } from './canvas-typography.ts';

export type LegacyCanvasTypography = CanvasTypography;
export interface CanvasFunctionDocument {
  version: 1;
  settings: LegacyCanvasTypography;
  overrides: Record<string, FunctionDefinition>;
}
export const DEFAULT_LEGACY_TYPOGRAPHY: Readonly<LegacyCanvasTypography> = DEFAULT_CANVAS_TYPOGRAPHY;
export const FUNCTION_PREFERENCES_KEY = 'thoughtdag.canvasTypography';
export const FUNCTION_DRAFT_KEY = 'canvas-function-editor-v1';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whitelist fields instead of spreading persisted objects into runtime state. */
function readDefinition(value: unknown): FunctionDefinition | null {
  if (!object(value)) return null;
  const finite = (name: string) => typeof value[name] === 'number' && Number.isFinite(value[name]);
  let result: FunctionDefinition;
  if (value.kind === 'linear' && finite('base')) result = { kind: 'linear', base: value.base as number };
  else if (value.kind === 'floor' && finite('base') && finite('threshold')) result = { kind: 'floor', base: value.base as number, threshold: value.threshold as number };
  else if (value.kind === 'ceiling' && finite('cap') && finite('threshold')) result = { kind: 'ceiling', cap: value.cap as number, threshold: value.threshold as number };
  else if (value.kind === 'body' && finite('base') && finite('exponent')) result = { kind: 'body', base: value.base as number, exponent: value.exponent as number };
  else if (value.kind === 'summary' && finite('base') && finite('exponent') && finite('threshold')) result = { kind: 'summary', base: value.base as number, exponent: value.exponent as number, threshold: value.threshold as number };
  else if ((value.kind === 'expression' || value.kind === undefined) && typeof value.source === 'string') result = { kind: 'expression', source: value.source };
  else if (value.kind === 'transform' && typeof value.baseSource === 'string' && finite('gain') && finite('offset')) result = { kind: 'transform', baseSource: value.baseSource, gain: value.gain as number, offset: value.offset as number };
  else if (value.kind === 'piecewise' && Array.isArray(value.points) && value.points.length <= 128 && value.points.every(p => object(p) && typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y))) {
    result = { kind: 'piecewise', points: value.points.map(p => ({ x: p.x as number, y: p.y as number })) };
  } else return null;
  try { compileDefinition(result); return result; } catch { return null; }
}

export type PreferenceRead =
  | { status: 'ready' | 'migrated' | 'empty'; document: CanvasFunctionDocument; rejectedRuleIds: string[] }
  | { status: 'invalid-json' | 'unsupported-version'; document: null; rejectedRuleIds: string[] };

/** Reading never writes. A newer schema must not be overwritten with defaults. */
export function readFunctionPreferences(raw: string | null, allowedRuleIds: ReadonlySet<string>): PreferenceRead {
  let value: unknown;
  if (raw === null) return { status: 'empty', document: { version: 1, settings: { ...DEFAULT_LEGACY_TYPOGRAPHY }, overrides: {} }, rejectedRuleIds: [] };
  try { value = JSON.parse(raw); } catch { return { status: 'invalid-json', document: null, rejectedRuleIds: [] }; }
  if (!object(value)) return { status: 'invalid-json', document: null, rejectedRuleIds: [] };
  if ('version' in value && value.version !== 1) return { status: 'unsupported-version', document: null, rejectedRuleIds: [] };
  const modern = value.version === 1;
  const document: CanvasFunctionDocument = { version: 1, settings: normalizeCanvasTypography(modern ? value.settings : value), overrides: {} };
  const rejectedRuleIds: string[] = [];
  if (modern && object(value.overrides)) for (const [id, candidate] of Object.entries(value.overrides)) {
    if (!allowedRuleIds.has(id) || id === '__proto__' || id === 'constructor' || id === 'prototype') { rejectedRuleIds.push(id); continue; }
    const definition = readDefinition(candidate);
    if (definition) Object.defineProperty(document.overrides, id, { value: definition, enumerable: true, configurable: true, writable: true });
    else rejectedRuleIds.push(id);
  }
  return { status: modern ? 'ready' : 'migrated', document, rejectedRuleIds };
}

export function commitFunction(document: CanvasFunctionDocument, id: string, definition: FunctionDefinition | null): CanvasFunctionDocument {
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') throw new Error('Invalid function identifier.');
  const next = structuredClone(document);
  if (definition) {
    const clean = readDefinition(definition);
    if (!clean) throw new Error('Invalid function definition.');
    next.overrides[id] = clean;
  } else {
    delete next.overrides[id];
    // Reset inherited legacy parameters in the same document transaction.
    if (id === 'body') { next.settings.bodySize = 16; next.settings.bodyExponent = 1; }
    if (id === 'summary') next.settings.summaryExponent = 0;
  }
  return next;
}

export function serializeFunctionPreferences(document: CanvasFunctionDocument): string {
  // ASTs, compiled functions, errors, text buffers and gestures are intentionally absent.
  return JSON.stringify(document);
}

/** Only the source and the legacy fields it owns participate in its apply transaction. */
export function functionSourceStamp(document: CanvasFunctionDocument, id: string): string {
  const override = document.overrides[id];
  const { bodySize, bodyExponent, summaryExponent } = document.settings;
  const legacy = id === 'body' ? [bodySize, bodyExponent] : id === 'summary' ? [summaryExponent] : [];
  return JSON.stringify([override ? functionSource(override) : null, ...legacy]);
}
