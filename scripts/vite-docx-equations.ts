import type { Plugin } from 'vite';

/** The pinned legacy painter already renders native OMML. Its cache keys only
 * compare flattened math text, however, and can keep the previous structure
 * after an edit. Include the immutable equation tree at each cache boundary. */
export function docxEquations(): Plugin {
  const equality = 'if (runA.textContent !== runB.textContent) return false;';
  const measure = 'if (run.kind === "math") return `math:${run.textContent}:${run.width}:${run.height}`;';
  const header = 'if (run.kind === "math") parts.push(`math:${run.textContent}`);';
  const cell = 'for (const run of paragraphBlock.runs) {\n\t\t\t\t\t\tconst text = "text" in run && typeof run.text === "string" ? run.text : "";';
  const paint = 'const runsVersion = block.runs.map((run) => {\n\t\t\tif (run.kind === "image") return renderedInlineImageRunVersion(run);';
  const paintCell = 'for (const run of runs) {\n\t\t\t\t\t\t\tif ("sdt" in run) hash$3 = hashString(hash$3, getSdtMetadataVersion(run.sdt));';
  const headerTable = 'parts.push(block.id);\n\t\tif (block.kind === "paragraph") for (const run of block.runs) {';
  return {
    name: 'thoughtdag-docx-equations',
    enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').includes('/superdoc-legacy/dist/chunks/')
        || !source.includes('var paragraphBlocksEqual = ')) return;
      if ([equality, measure, header, cell, paint, paintCell, headerTable].some(marker => source.split(marker).length !== 2)
        || source.includes('docxEquationLayoutKey')) {
        this.error('The pinned DOCX equation caches changed. Check native math invalidation before updating them.');
      }
      return {
        code: "import { docxEquationLayoutKey, docxEquationRunsEqual } from '/src/lib/docx-equation-layout.ts';\n" + source
          .replace(equality, 'if (!docxEquationRunsEqual(runA, runB)) return false;')
          .replace(measure, 'if (run.kind === "math") return `math:${docxEquationLayoutKey(run)}`;')
          .replace(header, 'if (run.kind === "math") parts.push(`math:${docxEquationLayoutKey(run)}`);')
          .replace(headerTable, 'parts.push(block.id);\n\t\tif (block.kind === "table") parts.push(hashRuns(block));\n\t\tif (block.kind === "paragraph") for (const run of block.runs) {')
          .replace(paint, 'const runsVersion = block.runs.map((run) => {\n\t\t\tif (run.kind === "math") return `math:${docxEquationLayoutKey(run)}`;\n\t\t\tif (run.kind === "image") return renderedInlineImageRunVersion(run);')
          .replace(paintCell, paintCell + '\n\t\t\t\t\t\t\tif (run.kind === "math") hash$3 = hashString(hash$3, docxEquationLayoutKey(run));')
          .replace(cell, 'for (const run of paragraphBlock.runs) {\n\t\t\t\t\t\tif (run.kind === "math") { cellHashes.push(`math:${docxEquationLayoutKey(run)}`); continue; }\n\t\t\t\t\t\tconst text = "text" in run && typeof run.text === "string" ? run.text : "";'),
        map: null,
      };
    },
  };
}
