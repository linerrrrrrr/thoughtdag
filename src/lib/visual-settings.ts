import { useAppearance, type Lighting } from './appearance';
import { useEdgeRoutingPreferences } from './edge-routing-preferences';
import { getRulerAppearance, previewRulerAppearance, setRulerAppearance } from './overview-ruler-style';
import { useUiStore, type VisualPreview } from './ui-store';

// Transfer only drawing preferences. Credentials, connections and projects stay in the host.
export function readVisualSettings() {
  const { nodeShadow, selectionShadow, lighting, paper } = useAppearance.getState();
  return {
    nodeShadow, selectionShadow, lighting, paper,
    detail: useUiStore.getState().canvasDetail,
    ruler: getRulerAppearance(),
    routing: useEdgeRoutingPreferences.getState().settings,
  };
}

export type VisualSettings = ReturnType<typeof readVisualSettings>;

// Called in the isolated frame. The light/dark inspection toggle never changes the draft.
export function previewSettings(style: VisualSettings, theme: Lighting) {
  const prefs = useAppearance.getState();
  if (prefs.lighting !== theme) prefs.setLighting(theme, { persist: false });
  if (prefs.paper !== style.paper) prefs.setPaper(style.paper);
  if (prefs.nodeShadow !== style.nodeShadow) prefs.setNodeShadow(style.nodeShadow);
  if (prefs.selectionShadow !== style.selectionShadow) prefs.setSelectionShadow(style.selectionShadow);
  const ui = useUiStore.getState();
  if (ui.canvasDetail !== style.detail) ui.setCanvasDetail(style.detail);
  previewRulerAppearance(style.ruler);
  if (useEdgeRoutingPreferences.getState().settings !== style.routing) {
    useEdgeRoutingPreferences.setState({ settings: style.routing });
  }
}

// A comparison only owns the settings presented by its originating page.
export function applyVisualSettings(section: VisualPreview['section'], style: VisualSettings) {
  const prefs = useAppearance.getState();
  switch (section) {
    case 'visual':
      prefs.setNodeShadow(style.nodeShadow);
      prefs.setSelectionShadow(style.selectionShadow);
      break;
    case 'general':
      prefs.setLighting(style.lighting);
      prefs.setPaper(style.paper);
      break;
    case 'nodes': {
      useUiStore.getState().setCanvasDetail(style.detail);
      setRulerAppearance(style.ruler);
      break;
    }
    case 'edges':
      useEdgeRoutingPreferences.getState().setSettings(style.routing);
      break;
  }
}
