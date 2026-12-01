export const MINIMAP_NODE_CLASS_PREFIX = 'tdag-minimap-';

/** Keep the native SVG rectangle identifiable even when multiple nodes share a position. */
export function minimapNodeClass({ id }: { id: string }): string {
  return MINIMAP_NODE_CLASS_PREFIX + encodeURIComponent(JSON.stringify(id));
}
