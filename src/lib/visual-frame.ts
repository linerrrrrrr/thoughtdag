import type { ReplayCase } from './visual-replay';
import type { VisualSettings } from './visual-settings';
import type { Lighting } from './appearance';
import type { Lang } from '../i18n';
import type { PersistedState } from '../store/types';
import type { OverviewScene } from './overview-canvases';

export const visualSceneKey = 'thoughtdag:visual-scene:v1';
export function inVisualFrame(): boolean {
  return typeof window !== 'undefined' && window.frameElement?.matches('[data-visual-frame], [data-canvas-demo]') === true;
}
export interface VisualScene {
  // Read-only PDF renditions keyed by the original Office file's SHA-256.
  graph: PersistedState & { officePreviews?: Record<string, string> };
  center: { x: number; y: number; zoom: number };
}

export type PreviewTheme = 'light' | 'dark';
export interface OverviewControls {
  focus: () => void;
  startPoint: VisualScene['center'];
}
export interface PreviewControls {
  appearance: (style: VisualSettings, theme: Lighting) => void;
  documents: { label: string; name: string; focus: () => void }[];
  focus: (view: string) => void;
  focusRuler: (panel: { left: number; right: number }, target?: 'all' | 'chapter' | 'highlight') => boolean;
  sample: (sample: ReplayCase, source: ReplayCase['source']) => void;
  play: (source: ReplayCase['source'], sample: ReplayCase) => Promise<void>;
  stop: () => void;
}
export interface PreviewFrame extends HTMLIFrameElement {
  overview?: {
    lang: Lang; theme: PreviewTheme; scene: OverviewScene;
    ready: (controls: OverviewControls) => void;
    fail: () => void;
    close: () => void;
  };
  preview?: {
    lang: Lang; theme: PreviewTheme; style: VisualSettings; sample: ReplayCase;
    load: () => Promise<OverviewScene | undefined>;
    ready: (controls: PreviewControls) => void;
    fail: () => void;
  };
}

export function previewOwner() {
  const frame = window.frameElement as PreviewFrame | null;
  return frame?.hasAttribute('data-visual-frame') ? frame.overview ?? frame.preview : undefined;
}
