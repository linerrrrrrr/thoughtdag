export interface CanvasTypography {
  bodySize: number;
  bodyExponent: number;
  summaryExponent: number;
}

export const DEFAULT_CANVAS_TYPOGRAPHY: Readonly<CanvasTypography> = {
  bodySize: 16,
  bodyExponent: 1,
  summaryExponent: 0,
};

export const SUMMARY_MIN_ZOOM = 0.32;
export const COMPACT_MIN_ZOOM = 0.22;
export const OVERVIEW_LAYOUT_FULL_ZOOM = 0.44;
export const OVERVIEW_LAYOUT_MIN_ZOOM = 0.11;
export const OVERVIEW_TIGHT_ZOOM = SUMMARY_MIN_ZOOM;

/** Reduce the space around overview text before its natural height crowds nearby nodes. */
export function overviewLayoutScale(zoom: number): number {
  return Math.min(1, Math.max(zoom, OVERVIEW_LAYOUT_MIN_ZOOM) / OVERVIEW_LAYOUT_FULL_ZOOM);
}

export const CANVAS_TYPE_LIMITS = {
  bodySize: { min: 12, max: 24, step: 1 },
  bodyExponent: { min: 0, max: 1, step: .05 },
  summaryExponent: { min: 0, max: 1, step: .05 },
} as const;

function bounded(field: keyof CanvasTypography, value: unknown): number {
  const { min, max } = CANVAS_TYPE_LIMITS[field];
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : DEFAULT_CANVAS_TYPOGRAPHY[field];
}

export function normalizeCanvasTypography(value: unknown): CanvasTypography {
  const data = (value ?? {}) as Partial<CanvasTypography>;
  return {
    bodySize: bounded('bodySize', data.bodySize),
    bodyExponent: bounded('bodyExponent', data.bodyExponent),
    summaryExponent: bounded('summaryExponent', data.summaryExponent),
  };
}

/** Local multipliers before the viewport scales each node. Summary cards also apply overview compensation. */
export function canvasTypeScale(settings: CanvasTypography, zoom: number) {
  return {
    conversation: (settings.bodySize / 16) * Math.min(zoom, 1) ** settings.bodyExponent / zoom,
    summary: Math.max(zoom, SUMMARY_MIN_ZOOM) ** settings.summaryExponent,
    summaryCompensation: 1 / Math.max(zoom, SUMMARY_MIN_ZOOM),
    compactCompensation: 1 / Math.max(zoom, COMPACT_MIN_ZOOM),
  };
}

/** Both the canvas and its settings preview feed the registered surface styles. */
export function canvasTypeVariables(settings: CanvasTypography, zoom: number, compactCompensation?: number) {
  const scale = canvasTypeScale(settings, zoom);
  return {
    '--canvas-conversation-scale': scale.conversation,
    '--canvas-summary-type-scale': scale.summary,
    '--canvas-summary-compensation': scale.summaryCompensation,
    '--canvas-compact-compensation': compactCompensation ?? scale.compactCompensation,
    '--canvas-overview-layout-scale': overviewLayoutScale(zoom),
    '--canvas-overview-tight': zoom <= OVERVIEW_TIGHT_ZOOM ? 1 : 0,
  };
}
