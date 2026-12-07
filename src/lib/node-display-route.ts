import { defaultRulePreview, designRules, type NodePairInputs } from './design-rule-catalog';
import { ruleScene, ruleScenes, type RuleFamily, type RuleScene } from './design-rule-families';

export const NODE_DISPLAY_SESSION_KEY = 'node-display-views';
export interface NumericDraft { text: string; value: number; invalid: boolean }
export interface RuleView {
  zoom: number;
  pan: typeof defaultRulePreview.pan;
  width: NumericDraft;
  height: NumericDraft;
  coordinates: Partial<Record<'nextX' | 'nextY', NumericDraft>>;
  pair: NodePairInputs;
  formulaOpen: boolean;
}
export interface NodeDisplayRoute {
  scene: RuleScene;
  ruleId: string | null;
  views: Record<string, RuleView>;
  lastRuleByFamily?: Partial<Record<RuleFamily, string>>;
}

export function numericDraft(value: number): NumericDraft {
  return { text: String(value), value, invalid: false };
}

export function editNumericDraft(previous: NumericDraft, text: string, dimension: boolean): NumericDraft {
  const value = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()) ? Number(text) : NaN;
  const valid = Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER && (!dimension || value > 0);
  return { text, value: valid ? value : previous.value, invalid: !valid };
}

export function newRuleView(pair: NodePairInputs): RuleView {
  return {
    zoom: defaultRulePreview.zoomPercent,
    pan: defaultRulePreview.pan,
    width: numericDraft(defaultRulePreview.width),
    height: numericDraft(defaultRulePreview.height),
    coordinates: {},
    pair: { ...pair },
    formulaOpen: false,
  };
}

export function selectDisplayRule(route: NodeDisplayRoute, id: string, pair: NodePairInputs): NodeDisplayRoute {
  const rule = designRules.find(item => item.id === id);
  if (!rule) return route;
  const views = route.views[id] ? route.views : { ...route.views, [id]: newRuleView(pair) };
  return { ...route, scene: ruleScene(rule.family), ruleId: id, views,
    lastRuleByFamily: { ...route.lastRuleByFamily, [rule.family]: id } };
}

export function updateRuleView(route: NodeDisplayRoute, ownerId: string, change: Partial<RuleView>): NodeDisplayRoute {
  const view = route.views[ownerId];
  return view ? { ...route, views: { ...route.views, [ownerId]: { ...view, ...change } } } : route;
}

export function restoreDisplayRoute(raw: string | undefined, pair: NodePairInputs): NodeDisplayRoute {
  const blank: NodeDisplayRoute = { scene: 'node', ruleId: null, views: {} };
  if (!raw) return blank;
  try {
    const saved = JSON.parse(raw) as Partial<NodeDisplayRoute>;
    if (!saved || !saved.scene || !Object.hasOwn(ruleScenes, saved.scene) || !saved.views) return blank;
    const views: Record<string, RuleView> = {};
    for (const { id } of designRules) {
      const view = saved.views[id];
      if (!view || !view.pair || !['auto', 'manual'].includes(view.pair.placement) ||
        !['compact', 'standard', 'relaxed'].includes(view.pair.density) || !['vertical', 'horizontal'].includes(view.pair.direction)) continue;
      const restored = newRuleView({ placement: view.pair.placement, density: view.pair.density, direction: view.pair.direction });
      for (const dimension of ['width', 'height'] as const) {
        const entry = view[dimension];
        if (!entry || typeof entry.text !== 'string') continue;
        const fallback = editNumericDraft(restored[dimension], String(entry.value), true);
        restored[dimension] = editNumericDraft(fallback, entry.text, true);
      }
      for (const axis of ['nextX', 'nextY'] as const) {
        const entry = view.coordinates?.[axis];
        if (!entry || typeof entry.text !== 'string' || !Number.isFinite(entry.value)) continue;
        restored.coordinates[axis] = editNumericDraft(numericDraft(entry.value), entry.text, false);
        restored.pair[axis] = restored.coordinates[axis].value;
      }
      if (view.pan && Number.isFinite(view.pan.x) && Number.isFinite(view.pan.y)) restored.pan = view.pan;
      if (Number.isFinite(view.zoom)) restored.zoom = Math.max(4, Math.min(200, view.zoom));
      restored.formulaOpen = view.formulaOpen === true;
      views[id] = restored;
    }
    const lastRuleByFamily: Partial<Record<RuleFamily, string>> = {};
    for (const rule of designRules) {
      if (saved.lastRuleByFamily?.[rule.family] === rule.id) lastRuleByFamily[rule.family] = rule.id;
    }
    const route = { scene: saved.scene, ruleId: null, views, lastRuleByFamily };
    return saved.ruleId ? selectDisplayRule(route, saved.ruleId, pair) : route;
  } catch { return blank; }
}
