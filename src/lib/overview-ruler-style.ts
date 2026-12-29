import { create } from 'zustand';
import { appSettings } from './disk-storage.ts';
import { normalizeRulerAppearance, withRulerPreset, type RulerAppearance } from './ruler-design.ts';
export { normalizeRulerAppearance, OVERVIEW_RULER_STYLES, RULER_TRACK_WIDTH } from './ruler-design.ts';
export type { RulerAppearance, OverviewRulerStyle } from './ruler-design.ts';

// This local preference never changes node content or graph data.
const KEY = 'thoughtdag.overviewRuler';
function readAppearance() {
  try { return normalizeRulerAppearance(JSON.parse(appSettings.getItem(KEY) ?? '{}')); }
  catch { return normalizeRulerAppearance(null); }
}

const useAppearance = create<RulerAppearance>(() => readAppearance());
export const useOverviewRulerStyle = () => useAppearance(state => state.style);
export const useRulerTrackWidth = () => useAppearance(state => state.trackWidth);
export const getOverviewRulerStyle = () => useAppearance.getState().style;
export const getRulerTrackWidth = () => useAppearance.getState().trackWidth;

export const useRulerAppearance = () => useAppearance();
export const getRulerAppearance = useAppearance.getState;

// The comparison frame has its own store. A preview never commits settings.
export function previewRulerAppearance(value: RulerAppearance) {
  const next = normalizeRulerAppearance(value);
  if (JSON.stringify(next) !== JSON.stringify(useAppearance.getState())) useAppearance.setState(next, true);
}
export function setRulerAppearance(patch: Partial<RulerAppearance>) {
  const last = useAppearance.getState();
  const base = patch.style ? withRulerPreset(last, patch.style) : last;
  const next = normalizeRulerAppearance({ ...base, ...patch });
  if (JSON.stringify(last) === JSON.stringify(next)) return;
  try { appSettings.setItem(KEY, JSON.stringify(next)); }
  catch { /* A restricted browser can still use the choice in this session. */ }
  useAppearance.setState(next, true);
}
