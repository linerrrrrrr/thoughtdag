import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { normalizePath, type Plugin } from 'vite';
import { docxLineBreaks } from './vite-docx-line-breaks';
import { docxCapabilities } from './vite-docx-capabilities';
import { docxEquations } from './vite-docx-equations';

/** The downloaded HTML embeds one script, including the live canvas scale functions. */
function offlineCanvasScript(): Plugin {
  const name = 'virtual:thoughtdag-offline-canvas';
  const moduleId = '\0' + name;
  const root = fileURLToPath(new URL('../', import.meta.url));
  let sources = new Set<string>();
  return {
    name: 'thoughtdag-offline-canvas',
    resolveId(id) {
      if (id === name) return moduleId;
    },
    async load(id) {
      if (id !== moduleId) return;
      const { outputFiles, metafile } = await build({
        absWorkingDir: root, entryPoints: ['src/lib/canvas-html-viewer.js'],
        bundle: true, write: false, format: 'iife', target: 'es2022',
        metafile: true, legalComments: 'none',
      });
      sources = new Set(Object.keys(metafile.inputs).map(path => normalizePath(resolve(root, path))));
      for (const path of sources) this.addWatchFile(path);
      return 'export default ' + JSON.stringify(outputFiles[0].text);
    },
    handleHotUpdate({ file, server, modules }) {
      const script = sources.has(normalizePath(file)) && server.moduleGraph.getModuleById(moduleId);
      if (script) return [...modules, script];
    },
  };
}

export function renderingPlugins(reactOptions?: Parameters<typeof react>[0]) {
  return [react(reactOptions), tailwindcss(), docxLineBreaks(), docxCapabilities(), docxEquations(), offlineCanvasScript()];
}

// The document package resolves its ZIP worker relative to the module.
// Prebundling relocates that module without its adjacent assets directory.
export const renderingOptimizeDeps = {
  exclude: ['superdoc', '@superdoc/docx-engine', 'superdoc-legacy', 'superdoc-legacy/ui'],
  // The line-break plugin injects this dependency after Vite's initial scan.
  // Optimize it up front so opening a CJK document cannot restart optimization.
  include: ['linebreak'],
};
