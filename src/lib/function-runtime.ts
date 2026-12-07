import { createGuardedEvaluator } from './function-expression.ts';
import { compileDefinition, functionSource } from './function-editor-model.ts';
import type { FunctionDefinition } from './function-editor-model.ts';
import type { CanvasFunctionDocument } from './function-preferences.ts';

export interface OutputBounds { minOutput: number; maxOutput: number }
export interface ScreenResolverOptions {
  document: CanvasFunctionDocument;
  defaults: (id: string, zoom: number) => number;
  bounds: (id: string) => OutputBounds;
  dependencies?: Readonly<Record<string, { source: string; ratio: number }>>;
  onInvalid?: (id: string, zoom: number, reason: string) => void;
}
const CACHE_LIMIT = 96;
const guards = new Map<string, ReturnType<typeof createGuardedEvaluator>>();
function guardFor(definition: FunctionDefinition, bounds: OutputBounds) {
  const key = `${bounds.minOutput}:${bounds.maxOutput}:${functionSource(definition)}`;
  const hit = guards.get(key);
  if (hit) return hit;
  const guard = createGuardedEvaluator(compileDefinition(definition), bounds);
  guards.set(key, guard);
  if (guards.size > CACHE_LIMIT) guards.delete(guards.keys().next().value!);
  return guard;
}

/** Create once for a preference/token snapshot, then reuse in live and export renderers. */
export function createScreenFunctionResolver(options: ScreenResolverOptions) {
  const defaults = (id: string, zoom: number) => {
    const value = options.defaults(id, zoom);
    const { minOutput, maxOutput } = options.bounds(id);
    // Projecting a local minimum back to the screen can round down by one ULP.
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(value)) * 4;
    if (!Number.isFinite(value) || value < minOutput - tolerance || value > maxOutput + tolerance) {
      throw new Error(`Invalid built-in rule: ${id}`);
    }
    return Math.min(maxOutput, Math.max(minOutput, value));
  };
  const resolve = (id: string, zoom: number, stack: ReadonlySet<string>): number => {
    if (!Number.isFinite(zoom) || zoom <= 0) throw new Error('Zoom must be finite and positive.');
    if (stack.has(id)) throw new Error(`Cyclic function dependency: ${id}`);
    const definition = options.document.overrides[id];
    if (definition) {
      try {
        const evaluated = guardFor(definition, options.bounds(id))(zoom);
        if (evaluated.ok) return evaluated.value;
        options.onInvalid?.(id, zoom, evaluated.error.message);
      } catch (error) { options.onInvalid?.(id, zoom, error instanceof Error ? error.message : String(error)); }
    }
    const dependency = options.dependencies?.[id];
    if (dependency) {
      const value = resolve(dependency.source, zoom, new Set([...stack, id])) * dependency.ratio;
      const bounds = options.bounds(id);
      if (Number.isFinite(value) && value >= bounds.minOutput && value <= bounds.maxOutput) return value;
      options.onInvalid?.(id, zoom, 'A dependent function is outside its permitted output range.');
    }
    return defaults(id, zoom);
  };
  return (id: string, zoom: number) => resolve(id, zoom, new Set<string>());
}

export function screenToCanvasLength(screen: number, zoom: number): number {
  if (!Number.isFinite(screen) || !Number.isFinite(zoom) || zoom <= 0) throw new Error('Invalid screen-to-canvas conversion.');
  return screen / zoom;
}

/** Relative stroke scaling preserves thinner unselected edges and explicit edge base widths. */
export function edgeRuntimeValues(
  zoom: number, resolve: (id: string, zoom: number) => number,
  tokens: { selectedStroke: number; controlSize: number; metaSize: number; defaultHitWidth: number; minimumHitScreen: number },
  interactionWidth?: number,
  hasHitOverride = false,
) {
  for (const value of Object.values(tokens)) if (!(value > 0 && Number.isFinite(value))) throw new Error('Edge bases must be positive.');
  if (interactionWidth !== undefined && (!Number.isFinite(interactionWidth) || interactionWidth < 0)) throw new Error('Invalid edge interaction width.');
  const selectedStroke = resolve('edgeStroke', zoom);
  const hit = resolve('edgeHit', zoom);
  return {
    strokeScale: screenToCanvasLength(selectedStroke, zoom) / tokens.selectedStroke,
    labelScale: screenToCanvasLength(resolve('edgeLabel', zoom), zoom) / tokens.controlSize,
    orderScale: screenToCanvasLength(resolve('edgeOrder', zoom), zoom) / tokens.metaSize,
    // Undefined distinguishes the default band from an explicit per-edge override.
    interactionWidth: hasHitOverride && interactionWidth === undefined
      ? screenToCanvasLength(hit, zoom)
      : Math.max(interactionWidth ?? tokens.defaultHitWidth, screenToCanvasLength(tokens.minimumHitScreen, zoom)),
    rulerHighlightHeight: screenToCanvasLength(resolve('rulerHighlightThickness', zoom), zoom),
  };
}

export function readingScaleFromScreenSize(screenBodySize: number, logicalBodySize: number, zoom: number): number {
  if (!(logicalBodySize > 0) || !(screenBodySize > 0) || !Number.isFinite(logicalBodySize) || !Number.isFinite(screenBodySize)) throw new Error('Reading scales require finite, strictly positive body sizes.');
  return screenToCanvasLength(screenBodySize, zoom) / logicalBodySize;
}
