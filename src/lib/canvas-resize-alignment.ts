import type { ThoughtNode } from '../types';
import {
  alignmentAxes, alignmentCandidates, alignmentGuides, alignmentValue, compareAlignment, indexAlignmentObjects, sameAlignmentCoordinate,
  type AlignmentConstraint, type AlignmentObject, type AlignmentPair, type Axis, type Point,
} from './canvas-alignment';
import type { Rect } from './frames';
import { getNodeContentHeightLimit } from './node-content-height';
import { createResizeGesture, type ResizeState } from './node-geometry';

type Geometry = ReturnType<typeof createResizeGesture>;
type Scene = { objects: AlignmentObject[]; index: ReturnType<typeof indexAlignmentObjects>; scale: number; revision: number };
const dimension = { x: 'width', y: 'height' } as const;
const zero: Point = { x: 0, y: 0 };

/** Candidate projections use immutable state. Measure requested widths
 * outside the trial, then retry with the resulting height oracle. */
function resizeMeasurements(measure: typeof getNodeContentHeightLimit) {
  const known = new Map<string, Map<number | undefined, number | undefined>>();
  const lookup = (id: string, width?: number) => {
    let widths = known.get(id);
    if (!widths) { widths = new Map(); known.set(id, widths); }
    if (!widths.has(width)) widths.set(width, measure(id, width));
    return widths.get(width);
  };
  return {
    lookup,
    trial(run: (read: typeof measure) => ResizeState) {
      // A capped ratio search can ask for new widths after each known height.
      // If it cannot be evaluated within this budget the candidate isn't proven.
      for (let attempt = 0; attempt < 24; attempt++) {
        const missing = new Map<string, Set<number | undefined>>();
        const result = run((id, width) => {
          const widths = known.get(id);
          if (widths?.has(width)) return widths.get(width);
          if (!missing.has(id)) missing.set(id, new Set());
          missing.get(id)!.add(width);
          return undefined;
        });
        if (!missing.size) return result;
        for (const [id, widths] of missing) for (const width of widths) lookup(id, width);
      }
    },
  };
}

export function createResizeAlignment(geometry: Geometry, main: ThoughtNode, parentOffset: Point,
  measure = getNodeContentHeightLimit, pad = false) {
  const { initial, axes, project } = geometry;
  let raw = initial, natural = initial, presented = initial;
  let direction = zero;
  let pair: AlignmentPair = {};
  let correctedAxes = new Set<Axis>();
  let released: { pair: AlignmentPair; revision: number } | undefined;
  const rect = (state: ResizeState): Rect => {
    const { node, width, height } = state.get(main.id)!;
    return { x: parentOffset.x + node.position.x - (node.origin?.[0] ?? 0) * width,
      y: parentOffset.y + node.position.y - (node.origin?.[1] ?? 0) * height, width, height };
  };
  const fits = (result: ResizeState, constraint: AlignmentConstraint, scale: number) =>
    (constraint.axis !== 'y' || result.get(main.id)!.measuredHeight)
    && sameAlignmentCoordinate(alignmentValue(rect(result), constraint), constraint.value, scale);

  function apply(live: ReadonlyMap<string, ThoughtNode>, rawStep: Point, naturalStep: Point, physical: Point, scene?: Scene,
    readings = resizeMeasurements(measure)) {
    const moved = !!(rawStep.x || rawStep.y);
    if (physical.x || physical.y) direction = physical;
    if (moved) released = undefined;
    const sameStep = rawStep.x === naturalStep.x && rawStep.y === naturalStep.y && natural === raw;
    raw = project(raw, live, rawStep.x, rawStep.y, direction, readings.lookup);
    natural = sameStep ? raw : project(natural, live, naturalStep.x, naturalStep.y, direction, readings.lookup);
    if (!scene) {
      presented = natural;
      return { sizes: presented, guides: [] };
    }
    const { scale, objects, revision } = scene;
    if (released?.revision === revision) {
      pair = released.pair;
      return { sizes: presented, guides: alignmentGuides(pair, rect(presented), objects, scale) };
    }
    const pre = presented;
    const prior = pair;
    const mainState = new Map([[main.id, pre.get(main.id)!]]);
    const mainLive = new Map([[main.id, live.get(main.id)!]]);
    const trial = (input: Point) => readings.trial(read => project(mainState, mainLive, input.x, input.y, direction, read));
    const same = (a: number, b: number) => sameAlignmentCoordinate(a, b, scale);
    const driver = geometry.ratioDriver(main.id, direction);
    const inputFor = (axis: Axis, value: number, input: Point, hold: boolean) => {
      const controlled = driver ?? axis;
      const base = rect(initial);
      const widthRatio = base[dimension[controlled]] / base[dimension[axis]];
      const wanted = value * widthRatio;
      const actual = rect(pre)[dimension[controlled]];
      const fallback = (wanted - actual) / axes[controlled];
      const zeroed = { ...input, [controlled]: 0 };
      const proposed = trial(input);
      const evaluated = proposed && rect(proposed)[dimension[controlled]];
      const choices = (hold ? [0, fallback] : [input[controlled], evaluated === undefined ? fallback
        : input[controlled] + (wanted - evaluated) / axes[controlled], fallback]);
      if (!hold) choices.sort((a, b) => Math.abs(a - input[controlled]) - Math.abs(b - input[controlled]));
      for (const step of new Set(choices)) {
        const next = step === 0 ? zeroed : { ...input, [controlled]: step };
        const result = trial(next);
        if (result && same(rect(result)[dimension[axis]], value)) return next;
      }
    };
    const noSnap = { ...naturalStep };
    for (const axis of correctedAxes) {
      const input = inputFor(axis, rect(natural)[dimension[axis]], noSnap, false);
      if (input) Object.assign(noSnap, input);
    }
    const activeAxes = pad ? { x: direction.x ? axes.x : 0, y: direction.y ? axes.y : 0 } : axes;
    const candidates = alignmentCandidates({ rect: rect(raw), axes: activeAxes, frame: main.data.stepKind === 'frame',
      unknownHeight: !raw.get(main.id)!.measuredHeight }, scene.index, scale, prior);
    let input = noSnap;
    let primary: AlignmentConstraint | undefined;
    pair = {};
    const tried = new Set<string>();
    for (const candidate of [...candidates.x, ...candidates.y].sort(compareAlignment)) {
      if (pair[candidate.axis]) continue;
      const axis = candidate.axis;
      const current = rect(pre);
      const wanted = candidate.kind === 'size' ? candidate.value
        : current[dimension[axis]] + (candidate.value - alignmentValue(current, candidate)) * axes[axis];
      const key = `${axis}:${wanted}:${candidate.locked}`;
      if (tried.has(key)) continue;
      tried.add(key);
      const next = inputFor(axis, wanted, input, candidate.locked);
      const tested = next && trial(next);
      if (!tested || !next || !fits(tested, candidate, scale) || primary && !fits(tested, primary, scale)) continue;
      input = next;
      primary ??= candidate;
      pair[axis] = candidate;
      if (pair.x && pair.y) break;
    }
    presented = project(pre, live, input.x, input.y, direction, readings.lookup);
    correctedAxes = new Set(alignmentAxes.filter(axis => axes[axis] && !same(rect(natural)[dimension[axis]], rect(presented)[dimension[axis]])));
    return { sizes: presented, guides: alignmentGuides(pair, rect(presented), objects, scale) };
  }
  return {
    apply,
    // Only synchronous samples from one input event share a layout. The next
    // event must measure again even when its requested width hasn't changed.
    batch(live: ReadonlyMap<string, ThoughtNode>, scene?: Scene) {
      const readings = resizeMeasurements(measure);
      return (raw: Point, natural: Point, physical = raw) => apply(live, raw, natural, physical, scene, readings);
    },
    rebase(revision: number) {
      released = { pair, revision };
      pair = {};
      correctedAxes.clear();
      raw = natural = presented = new Map([...presented].map(([id, item]) => [id, { ...item, ratioLimit: undefined }]));
    },
    get sizes() { return presented; },
    validate(scene: Scene, actual?: Rect) {
      const guides = actual ? alignmentGuides(pair, actual, scene.objects, scene.scale) : [];
      pair = Object.fromEntries(guides.map(guide => [guide.axis, pair[guide.axis]]));
      return guides;
    },
  };
}
