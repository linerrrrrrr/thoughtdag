import { appSettings } from './disk-storage';
import { CANVAS_MIN_BESIDE_PANEL, READER_STRIP_WIDTH } from './reader-dock';
// Base URL of the LLM proxy. Dev defaults to the local server.mjs; a
// production build defaults to SAME-ORIGIN /api/* (the deployment's worker
// serves it) — zero-config correct on any host. Override with VITE_API_BASE
// when the proxy runs elsewhere (e.g. a static build against a LAN proxy).
export const API_BASE = import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? 'http://localhost:3001' : '');

// PDFs above this page count default to text-only context (Vision page images
// would cost ~1500 tokens per page).
export const PDF_VISION_PAGE_THRESHOLD = 10;

// Undo stack depth (full-graph snapshots).
export const HISTORY_LIMIT = 50;

// Independent cards use a fixed width in canvas units, regardless of zoom.
export const DEFAULT_NODE_WIDTH = 800;

// Legacy conversation cards saved without an explicit width.
export const NODE_CSS_WIDTH = 520;

// Arrowheads keep their own canvas size when a context path is highlighted.
export const EDGE_ARROW_GEOMETRY = { width: 24, height: 24, markerUnits: 'userSpaceOnUse' };

// Layout column pitch — wider than the card so edges have breathing room.
// Gaps sit at the tight end: enough air for the wires and the edge chips,
// no more — a denser canvas keeps more of the graph in one glance.
export const LAYOUT_COL_WIDTH = 540;
export const LAYOUT_H_GAP = 64;
// 72 was lifted from a real working canvas — the density its author settled
// into by hand; a third more air (2026-09) so the map-zoom plaques, which
// outgrow the work card, meet their neighbours less often.
export const LAYOUT_V_GAP = 96;

// Collapsed node card height, used by layout estimation and collapse shifting.
export const COLLAPSED_NODE_HEIGHT = 80;
// Layout footprint of a collapsed node. NOT the 80px work-tier strip: at
// map zoom the same node renders as a takeaway plaque (eyebrow + headline
// + tool marks ≈ 230px world height), and laying out by the strip made
// every imported chain overlap the moment the user zoomed to the map.
export const COLLAPSED_LAYOUT_HEIGHT = 240;

// JS mirror of the @theme design tokens in src/index.css — for ReactFlow
// edge styles / markers / minimap, which take literal color values.
// Keep in sync with index.css.
export const COLORS = {
  surface: '#F4F5F7',
  card: '#FFFFFF',
  line: '#CDD3DD',
  inkMuted: '#515E70',
  accent: '#6B5CE7',   // continue edges, primary actions
  warm: '#E08A3C',     // warm accents
  trace: '#F59E0B',    // legacy edge and illustration color
  danger: '#B91C1C',   // destructive actions and errors
} as const;

// Frame palette — FIXED set (no picker): frames are navigation objects, so
// color is function, not decoration. Tokens referenced by FrameNode + the
// frame navigator.
export const FRAME_COLORS: Record<string, { border: string; bg: string; dot: string }> = {
  gray: { border: 'border-ink/15', bg: 'bg-ink/[0.03]', dot: 'bg-ink/30' },
  violet: { border: 'border-accent/40', bg: 'bg-accent/[0.05]', dot: 'bg-accent' },
  amber: { border: 'border-amber-400/60', bg: 'bg-amber-400/[0.07]', dot: 'bg-amber-400' },
  green: { border: 'border-emerald-500/40', bg: 'bg-emerald-500/[0.05]', dot: 'bg-emerald-500' },
  sky: { border: 'border-sky-500/40', bg: 'bg-sky-500/[0.05]', dot: 'bg-sky-500' },
  rose: { border: 'border-rose-400/50', bg: 'bg-rose-400/[0.06]', dot: 'bg-rose-400' },
};

// The stored preference is clamped to the current window when the column is shown.
export const PANEL_WIDTH_KEY = 'thoughtdag.panelWidth';
export const PANEL_MIN_WIDTH = 380;
export const PANEL_DEFAULT_WIDTH = 520;
export const PANEL_MAX_WINDOW_FRACTION = 0.7;
// Both reading columns can open independently. Keep room for the canvas tools and the folded reader.
export const PANEL_CANVAS_RESERVE = CANVAS_MIN_BESIDE_PANEL + READER_STRIP_WIDTH;
export const PANEL_MIN_WINDOW_WIDTH = 960; // Keep in sync with the narrow-panel CSS guard.

export function clampPanelWidth(width: number, windowWidth: number): number {
  return Math.max(PANEL_MIN_WIDTH, Math.min(width, windowWidth * PANEL_MAX_WINDOW_FRACTION, windowWidth - PANEL_CANVAS_RESERVE));
}

export function loadPanelWidth(): number {
  const raw = appSettings.getItem(PANEL_WIDTH_KEY);
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) ? n : PANEL_DEFAULT_WIDTH;
}
