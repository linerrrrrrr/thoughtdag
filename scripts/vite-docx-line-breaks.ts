import type { Plugin } from 'vite';

/** Connect the open-source measurer to the Unicode line breaker before the
 * painter consumes its line geometry. The pinned package ships this measurer
 * inside a Rollup chunk, alongside its other layout functions. */
export function docxLineBreaks(): Plugin {
  return {
    name: 'thoughtdag-docx-line-breaks',
    enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').includes('/superdoc-legacy/dist/chunks/')) return;
      if (source.includes('function resolveStyleDefinition(params, styleId)')) {
        // Keep an explicitly referenced Word style even if a synthesized
        // default heading has the same display name under a different ID.
        const from = source.indexOf('function resolveStyleDefinition(params, styleId)');
        const to = source.indexOf('function resolveRunProperties(', from);
        if (to < 0 || !source.slice(from, to).includes('canonicalHeadingStyleDef')) {
          this.error('The pinned DOCX style resolver changed. Check authored heading resolution.');
        }
        return {
          code: source.slice(0, from) + `function resolveStyleDefinition(params, styleId) {
  const styleDef = params.translatedLinkedStyles?.styles?.[styleId];
  return styleDef ? { styleId, styleDef } : undefined;
}
` + source.slice(to),
          map: null,
        };
      }
      if (!source.includes('singleSpaceWidth')) return;
      const words = 'const words = segment.split(" ");';
      const delimiter = 'const shouldIncludeDelimiterSpace = wordIndex < lastNonEmptyWordIndex;';
      const painter = 'copyFormat: () => ({ chain }) => {';
      const zoomUpdate = [
        'this.#layoutOptions.zoom = zoom;',
        'this.#applyZoom();',
        'this.#painterAdapter.setZoom(zoom);',
        'this.emit("zoomChange", { zoom });',
        'this.#shouldScrollSelectionIntoView = true;',
      ].join('\n\t\t');
      if ([words, delimiter, painter, zoomUpdate].some(pattern => source.split(pattern).length !== 2)) {
        this.error('The pinned DOCX renderer changed. Check the measure, zoom and toolbar integration.');
      }
      return {
        code: "import { docxLineUnits } from '/src/lib/docx-line-breaks.ts';\n" + source
          .replace(words, 'const units = docxLineUnits(segment); const words = units.map(unit => unit.text);')
          .replace(delimiter, 'const shouldIncludeDelimiterSpace = units[wordIndex].delimiterSpace;')
          .replace(painter, `cancelCopyFormat: () => () => {
        if (!this.storage.storedStyle) return false;
        clearFormatPainterStorage(this.storage);
        return true;
      },
      ${painter}`)
          // The contained viewport's coordinates scale uniformly. Hold its
          // reading position instead of scrolling back to the editing caret.
          .replace(zoomUpdate, `const view = this.scrollContainer;
    const zoomRatio = zoom / (this.#layoutOptions.zoom ?? 1);
    const top = view?.scrollTop ?? 0;
    const left = view?.scrollLeft ?? 0;
    this.#layoutOptions.zoom = zoom;
    this.#applyZoom();
    this.#painterAdapter.setZoom(zoom);
    if (view) {
      view.scrollTop = top * zoomRatio;
      view.scrollLeft = left * zoomRatio;
    }
    this.emit("zoomChange", { zoom });`),
        map: null,
      };
    },
  };
}
