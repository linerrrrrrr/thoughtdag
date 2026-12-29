import { isAbsolute, relative, resolve } from 'node:path';
import { statSync } from 'node:fs';
import { build } from 'vite';
import { renderingPlugins } from '../vite-rendering.ts';

// Both delivery modes load the product rendering plugins without mounting
// the development server's database, model connections or local runner.
export function demoConfig() {
  return {
    configFile: false, envDir: false, envPrefix: 'THOUGHTDAG_DEMO_', publicDir: false, logLevel: 'error',
    plugins: renderingPlugins(),
    resolve: { alias: [
      { find: /^idb-keyval$/, replacement: resolve('.storybook/storage.fixture.ts') },
      { find: /^\/favicon\.svg(?=\?|$)/, replacement: resolve('public/favicon.svg') },
      { find: /^(?:\.\.\/|\.\/)+(?:lib\/)?agents\/host$/, replacement: resolve('.storybook/agent-host.fixture.ts') },
    ] },
    define: { __THOUGHTDAG_DISK_STORAGE_REQUIRED__: false, 'import.meta.env.VITE_API_BASE': '""' },
    worker: { format: 'es', rollupOptions: { output: { inlineDynamicImports: true } } },
  };
}

// A file: document cannot load sibling ES modules. Keep lazy imports and cycles
// intact by giving the emitted chunks names in the embedded import map.
export async function bundle() {
  const config = demoConfig();
  const dependencies = new Set();
  config.plugins.push({
    name: 'canvas-demo-inputs',
    generateBundle() {
      // Tailwind also watches unrelated repo files. Track the imported modules
      // and assets here so editing a demo spec never rebuilds the whole App.
      for (const id of this.getModuleIds()) {
        const path = id.split('?')[0];
        if (!isAbsolute(path)) continue;
        const file = relative(process.cwd(), path).replaceAll('\\', '/');
        if (isAbsolute(file) || file.startsWith('../') || file.includes('node_modules/')) continue;
        if (statSync(path, { throwIfNoEntry: false })?.isFile()) dependencies.add(file);
      }
    },
  });
  const { output } = await build({
    ...config,
    experimental: {
      renderBuiltUrl(file, { hostType }) {
        if (hostType === 'js') return { runtime: 'globalThis.demoAssets[' + JSON.stringify(file) + ']' };
      },
    },
    build: {
      write: false, modulePreload: false, cssCodeSplit: false, assetsInlineLimit: 16 * 1024 * 1024,
      target: 'es2022', reportCompressedSize: false,
      rollupOptions: {
        input: resolve('scripts/canvas-demo/app.jsx'),
        output: { entryFileNames: 'app.js', chunkFileNames: 'c-[hash].js' },
      },
    },
  });
  const modules = {}, assets = {};
  let css = '';
  for (const part of output) {
    if (part.type === 'chunk') {
      modules[part.fileName] = part.code.replace(/(["'])\.\/((?:c-[\w-]+|app)\.js)\1/g, '$1demo/$2$1');
    } else if (part.fileName.endsWith('.css')) {
      css += part.source;
    } else {
      assets[part.fileName] = Buffer.from(part.source).toString('base64');
    }
  }
  return { runtime: { modules, assets, css }, dependencies: [...dependencies].sort() };
}
