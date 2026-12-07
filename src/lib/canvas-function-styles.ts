import { edgeHitWidth, EDGE_HIT_MIN_ZOOM, EDGE_ORDER_MIN_ZOOM, EDGE_STROKE_MIN_ZOOM, SELECTED_EDGE_WIDTH } from './canvas-dimensions';
import { canvasTypeVariables, SUMMARY_MIN_ZOOM } from './canvas-typography';
import { designRuleById, type RuleContext } from './design-rule-catalog';
import type { CanvasFunctionDocument } from './function-preferences';
import { readingScaleFromScreenSize } from './function-runtime';
import { createProjectFunctionAdapter, type ProjectFunctionAdapterOptions } from './project-function-adapter';

export function canvasFunctionAdapter(document: CanvasFunctionDocument, context: Omit<RuleContext, 'zoom' | 'settings'>,
  preview?: ProjectFunctionAdapterOptions['preview']) {
  return createProjectFunctionAdapter({
    tokens: context.tokens, document, preview,
    geometry: { selectedStroke: SELECTED_EDGE_WIDTH, edgeStrokeMinZoom: EDGE_STROKE_MIN_ZOOM,
      edgeOrderMinZoom: EDGE_ORDER_MIN_ZOOM, edgeHitBase: edgeHitWidth(1),
      edgeHitMinimum: edgeHitWidth(EDGE_HIT_MIN_ZOOM) * EDGE_HIT_MIN_ZOOM, summaryMinZoom: SUMMARY_MIN_ZOOM },
    defaultValue: (id, zoom, resolve) => designRuleById(id).evaluate({ ...context, resolve, zoom, settings: document.settings }),
  });
}

/** Sample once per viewport update. Nodes, edges and export inherit the resulting local units. */
export function canvasFunctionStyles(document: CanvasFunctionDocument, context?: Omit<RuleContext, 'zoom' | 'settings'>) {
  const resolve = context && canvasFunctionAdapter(document, context).resolve;
  const { overrides } = document;
  return (zoom: number) => {
    const styles: Record<string, number | string> = canvasTypeVariables(document.settings, zoom);
    if (!resolve || !context) return styles;
    const { type, density } = context.tokens;
    if (overrides.body) styles['--canvas-conversation-scale'] = readingScaleFromScreenSize(resolve('body', zoom), type.body.size, zoom);
    if (overrides.summary) styles['--canvas-summary-type-scale'] = resolve('summary', zoom) /
      (type.control.size * density * zoom * Number(styles['--canvas-summary-compensation']));
    if (overrides.compact) styles['--canvas-compact-compensation'] = resolve('compact', zoom) / (type.control.size * density * zoom);
    if (overrides.edgeStroke) styles['--function-edge-stroke'] = resolve('edgeStroke', zoom) / (zoom * SELECTED_EDGE_WIDTH);
    if (overrides.edgeLabel) styles['--function-edge-label'] = resolve('edgeLabel', zoom) / (zoom * type.control.size);
    if (overrides.edgeOrder) styles['--function-edge-order'] = resolve('edgeOrder', zoom) / (zoom * type.meta.size);
    if (overrides.edgeHit) styles['--function-edge-hit'] = resolve('edgeHit', zoom) / zoom + 'px';
    return styles;
  };
}
