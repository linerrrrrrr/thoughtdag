import { appSettings } from './disk-storage';
import { create } from 'zustand';

// Device appearance preferences change root attributes, never graph data.
// The shared viewer uses the viewer's preferences.

export type Lighting = 'light' | 'dark' | 'system';
export type Paper = 'plain' | 'grid';
export const NODE_SHADOWS = ['soft', 'floating', 'document'] as const;
export const SELECTION_SHADOWS = ['none', 'glow'] as const;
export type NodeShadow = typeof NODE_SHADOWS[number];
export type SelectionShadow = typeof SELECTION_SHADOWS[number];
export const DEFAULT_NODE_SHADOW: NodeShadow = 'document';
export const DEFAULT_SELECTION_SHADOW: SelectionShadow = 'none';

const LS_LIGHTING = 'thoughtdag.lighting';
const LS_PAPER = 'thoughtdag.paper';
const LS_NODE_SHADOW = 'thoughtdag.nodeShadow';
const LS_SELECTION_SHADOW = 'thoughtdag.selectionShadow';

function savedChoice<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  const saved = appSettings.getItem(key);
  return choices.find(choice => choice === saved) ?? fallback;
}

function rememberStartupLighting(lighting: Lighting): void {
  // A shared viewer skips the project's storage. Its settings belong to the guest session.
  if (window.location.hash.startsWith('#view=')) return;
  // index.html reads this hint before storage is ready. Keep it outside the
  // thoughtdag.* / thoughtdag:* settings namespaces imported into the database.
  try { localStorage.setItem('thoughtdag-startup-lighting', lighting); } catch { /* Optional first-paint hint. */ }
  void window.desktop?.setStartupLighting?.(lighting).catch(() => {});
}

function savedLighting(): Lighting {
  const value = appSettings.getItem(LS_LIGHTING);
  return value === 'dark' || value === 'system' ? value : 'light';
}

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function resolve(lighting: Lighting): 'light' | 'dark' {
  return lighting === 'system' ? (media?.matches ? 'dark' : 'light') : lighting;
}

function apply(lighting: Lighting, paper: Paper): 'light' | 'dark' {
  const resolved = resolve(lighting);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.paper = paper;
  return resolved;
}

interface AppearanceState {
  lighting: Lighting;
  paper: Paper;
  nodeShadow: NodeShadow;
  selectionShadow: SelectionShadow;
  /** the theme actually on screen — 'system' collapsed to light/dark.
      Subscribe to this to re-derive anything computed from token values
      (edge palettes resolve through it). */
  resolved: 'light' | 'dark';
  setLighting: (l: Lighting, options?: { persist?: boolean }) => void;
  setPaper: (p: Paper) => void;
  setNodeShadow: (value: NodeShadow) => void;
  setSelectionShadow: (value: SelectionShadow) => void;
}

export const useAppearance = create<AppearanceState>((set, get) => ({
  lighting: savedLighting(),
  paper: (appSettings.getItem(LS_PAPER) as Paper) || 'plain',
  nodeShadow: savedChoice(LS_NODE_SHADOW, NODE_SHADOWS, DEFAULT_NODE_SHADOW),
  selectionShadow: savedChoice(LS_SELECTION_SHADOW, SELECTION_SHADOWS, DEFAULT_SELECTION_SHADOW),
  resolved: 'light',
  setLighting: (lighting, { persist = true } = {}) => {
    if (persist) {
      appSettings.setItem(LS_LIGHTING, lighting);
      rememberStartupLighting(lighting);
    }
    set({ lighting, resolved: apply(lighting, get().paper) });
  },
  setPaper: (paper) => {
    appSettings.setItem(LS_PAPER, paper);
    apply(get().lighting, paper);
    set({ paper });
  },
  setNodeShadow: nodeShadow => {
    appSettings.setItem(LS_NODE_SHADOW, nodeShadow);
    document.documentElement.dataset.nodeShadow = nodeShadow;
    set({ nodeShadow });
  },
  setSelectionShadow: selectionShadow => {
    appSettings.setItem(LS_SELECTION_SHADOW, selectionShadow);
    document.documentElement.dataset.selectionShadow = selectionShadow;
    set({ selectionShadow });
  },
}));

/** Hand theme ownership from the startup page to the restored settings. */
export function initAppearance(): void {
  const s = useAppearance.getState();
  document.documentElement.dataset.nodeShadow = s.nodeShadow;
  document.documentElement.dataset.selectionShadow = s.selectionShadow;
  window.dispatchEvent(new Event('thoughtdag:appearance-ready'));
  useAppearance.setState({ resolved: apply(s.lighting, s.paper) });
  rememberStartupLighting(s.lighting);
  media?.addEventListener('change', () => {
    const st = useAppearance.getState();
    if (st.lighting === 'system') {
      useAppearance.setState({ resolved: apply(st.lighting, st.paper) });
    }
  });
}

/** Theme-resolved colors for conversation edges and context highlights.
    Edge styles are persisted with light-theme hex values; the render layer
    maps them through this palette so old graphs theme correctly without a
    data migration. */
export function edgePalette(): { accent: string; warm: string; trace: string; danger: string } {
  const cs = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    accent: read('--color-accent', '#6B5CE7'),
    warm: read('--color-warm', '#E08A3C'),
    trace: read('--color-trace', '#F59E0B'),
    danger: read('--color-danger', '#B91C1C'),
  };
}

/** Stored stroke hex → semantic slot, for the render-time mapping. */
export const LEGACY_EDGE_HEX: Record<string, keyof ReturnType<typeof edgePalette>> = {
  '#6B5CE7': 'accent',
  '#E08A3C': 'warm',
  '#F59E0B': 'trace',
  '#DC2626': 'danger',
  '#B91C1C': 'danger',
};
